import type { Agent } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  isProviderMode,
  type ProviderMode,
  type RpcCommand,
  type SidecarProviderConfig,
  type ThinkingLevelOption,
} from "./protocol/index.js";
import type { RpcEventEmitter } from "./transport.js";

type ConfigureCommand = Extract<RpcCommand, { type: "configure" }>;

export interface RuntimeStateSnapshot {
  sessionId: string;
  isStreaming: boolean;
  messageCount: number;
  tools: string[];
  config: Omit<SidecarProviderConfig, "apiKey"> & { hasApiKey: boolean };
  configRevision: number;
  maxSeenConfigRevision: number;
}

function buildNormalizedConfigFingerprint(cfg: {
  mode: ProviderMode;
  provider: string;
  api: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  thinkingLevel: ThinkingLevelOption;
}): string {
  const isCustom = cfg.mode === "custom";
  return JSON.stringify({
    mode: cfg.mode,
    provider: cfg.provider.trim(),
    api: cfg.api.trim(),
    baseUrl: isCustom ? cfg.baseUrl.trim().replace(/\/+$/, "") : "",
    apiKey: isCustom ? cfg.apiKey : "",
    model: cfg.model.trim(),
    temperature: cfg.temperature,
    thinkingLevel: cfg.thinkingLevel,
  });
}

export interface RuntimeConfigController {
  getConfig: () => SidecarProviderConfig;
  getConfigCopy: () => SidecarProviderConfig;
  getCommittedConfigRevision: () => number;
  bumpWorkspaceBinding: () => void;
  updateSessionBinding: (patch: {
    sessionId: string;
    docKey?: string | null;
    workspacePath?: string | null;
  }) => void;
  buildStateSnapshot: (
    agent: Agent,
    currentSessionId: string
  ) => RuntimeStateSnapshot;
  emitState: (agent: Agent, currentSessionId: string) => RuntimeStateSnapshot;
  waitForIdle: () => Promise<void>;
  handleConfigure: (
    cmd: ConfigureCommand,
    deps: {
      agent: Agent;
      validateModel: (cfg: SidecarProviderConfig) => Promise<Model<Api>>;
      getCurrentSessionId: () => string;
      getCurrentDocKey: () => string | null;
    }
  ) => Promise<{
    mode: ProviderMode;
    provider: string;
    model: string;
    api: string;
    configRevision: number;
  }>;
}

export function createRuntimeConfigController(
  emit: RpcEventEmitter
): RuntimeConfigController {
  let config: SidecarProviderConfig = {
    mode: "builtin",
    provider: "anthropic",
    api: "anthropic-messages",
    baseUrl: "",
    apiKey: "",
    model: "claude-sonnet-4-5",
    temperature: 0.4,
    thinkingLevel: "off",
    workspacePath: null,
    sessionId: "default",
    docKey: null,
  };

  let configureQueue: Promise<void> = Promise.resolve();
  let latestRequestedConfigRevision = 0;
  let committedConfigRevision = 0;
  let hasCommittedConfig = false;
  let committedRawConfigFingerprint: string | null = null;
  let committedResolvedConfigFingerprint: string | null = null;
  let committedRequestWorkspacePath: string | null | undefined = undefined;
  let workspaceBindingSeq = 0;

  function enqueueConfigure<T>(task: () => Promise<T>): Promise<T> {
    const prev = configureQueue;
    const run = prev.then(task);
    configureQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  function buildStateSnapshot(
    agent: Agent,
    currentSessionId: string
  ): RuntimeStateSnapshot {
    const { apiKey, ...restCfg } = config;
    const maxSeenConfigRevision = Math.max(
      committedConfigRevision,
      latestRequestedConfigRevision
    );
    return {
      sessionId: currentSessionId,
      isStreaming: agent.state.isStreaming,
      messageCount: agent.state.messages.length,
      tools: agent.state.tools.map((t) => t.name),
      config: { ...restCfg, hasApiKey: Boolean(apiKey?.trim()) },
      configRevision: committedConfigRevision,
      maxSeenConfigRevision,
    };
  }

  function emitState(
    agent: Agent,
    currentSessionId: string
  ): RuntimeStateSnapshot {
    const snap = buildStateSnapshot(agent, currentSessionId);
    emit({
      type: "state",
      ...snap,
    });
    return snap;
  }

  return {
    getConfig: () => config,
    getConfigCopy: () => ({ ...config }),
    getCommittedConfigRevision: () => committedConfigRevision,
    bumpWorkspaceBinding: () => {
      workspaceBindingSeq += 1;
    },
    updateSessionBinding: (patch) => {
      config = {
        ...config,
        sessionId: patch.sessionId,
        ...(patch.docKey !== undefined ? { docKey: patch.docKey } : {}),
        ...(patch.workspacePath !== undefined
          ? { workspacePath: patch.workspacePath }
          : {}),
      };
    },
    buildStateSnapshot,
    emitState,
    waitForIdle: () => configureQueue,
    handleConfigure: (cmd, deps) => {
      const requestedRev = cmd.configRevision;
      const wsSeqAtStart = workspaceBindingSeq;
      const maxSeenAtArrival = Math.max(
        committedConfigRevision,
        latestRequestedConfigRevision
      );
      let claimedNewRevision = false;
      if (
        typeof requestedRev === "number" &&
        requestedRev > maxSeenAtArrival
      ) {
        latestRequestedConfigRevision = requestedRev;
        claimedNewRevision = true;
      }

      return enqueueConfigure(async () => {
        if (!isProviderMode(cmd.mode)) {
          throw new Error(`不支持的接入通道 mode: ${String(cmd.mode)}`);
        }

        // Provider/model configure MUST NEVER snapshot or write back session
        // identity (`currentSessionId` / `currentDocKey`) across async validation.
        const candidateConfig: SidecarProviderConfig = {
          ...config,
          mode: cmd.mode,
          provider: cmd.provider,
          api: cmd.api,
          baseUrl: cmd.mode === "custom" ? cmd.baseUrl : "",
          apiKey: cmd.mode === "custom" ? cmd.apiKey : "",
          model: cmd.model,
          temperature: cmd.temperature,
          thinkingLevel: cmd.thinkingLevel,
          workspacePath:
            cmd.workspacePath !== undefined
              ? cmd.workspacePath
              : config.workspacePath,
        };
        const candidateFingerprint =
          buildNormalizedConfigFingerprint(candidateConfig);

        if (typeof requestedRev === "number") {
          const latestSeen = Math.max(
            committedConfigRevision,
            latestRequestedConfigRevision
          );
          if (requestedRev < latestSeen) {
            throw new Error(
              `[CONFIG_REVISION_STALE] 配置请求已被更新的配置代次取代 (revision=${requestedRev}, latest=${latestSeen})`
            );
          }
          if (requestedRev <= committedConfigRevision) {
            const wsMatchesCommitted =
              cmd.workspacePath === undefined ||
              cmd.workspacePath === committedRequestWorkspacePath ||
              cmd.workspacePath === config.workspacePath;
            const isIdenticalReplay =
              hasCommittedConfig &&
              requestedRev === committedConfigRevision &&
              wsMatchesCommitted &&
              (candidateFingerprint === committedRawConfigFingerprint ||
                candidateFingerprint === committedResolvedConfigFingerprint);
            if (isIdenticalReplay) {
              return {
                mode: config.mode,
                provider: config.provider,
                model: config.model,
                api: config.api,
                configRevision: committedConfigRevision,
              };
            }
            throw new Error(
              `[CONFIG_REVISION_CONFLICT] 配置代次 ${requestedRev} 已被占用且配置内容与已提交配置不一致（当前已提交代次=${committedConfigRevision}），新配置必须使用严格递增的 configRevision`
            );
          }
          if (!claimedNewRevision) {
            throw new Error(
              `[CONFIG_REVISION_CONFLICT] 配置代次 ${requestedRev} 已被更早的配置请求占用，请使用严格递增的 configRevision`
            );
          }
        }

        // Validate (mode, provider, model, custom URL/protocol) BEFORE mutating active state
        const resolvedModel = await deps.validateModel(candidateConfig);

        // Re-verify configRevision AFTER async validation so a slow configure(A)
        // can NEVER overwrite a newer configure(B) that arrived in the meantime!
        if (typeof requestedRev === "number") {
          const latestSeen = Math.max(
            committedConfigRevision,
            latestRequestedConfigRevision
          );
          if (
            requestedRev < latestSeen ||
            requestedRev <= committedConfigRevision
          ) {
            throw new Error(
              `[CONFIG_REVISION_STALE] 配置请求在校验期间已被更新的配置代次取代 (revision=${requestedRev}, latest=${latestSeen})`
            );
          }
        }

        // Adopt cmd.workspacePath ONLY if no session operation updated workspace
        // binding while this configure was queued or awaiting validation.
        const nextWorkspacePath =
          cmd.workspacePath !== undefined &&
          workspaceBindingSeq === wsSeqAtStart
            ? cmd.workspacePath
            : config.workspacePath;

        const currentSessionId = deps.getCurrentSessionId();
        const currentDocKey = deps.getCurrentDocKey();

        config = {
          ...config,
          mode: candidateConfig.mode,
          provider: candidateConfig.provider,
          api: resolvedModel.api as SidecarProviderConfig["api"],
          baseUrl:
            candidateConfig.mode === "custom"
              ? resolvedModel.baseUrl || candidateConfig.baseUrl
              : "",
          apiKey: candidateConfig.mode === "custom" ? candidateConfig.apiKey : "",
          model: resolvedModel.id,
          temperature: candidateConfig.temperature,
          thinkingLevel: candidateConfig.thinkingLevel,
          workspacePath: nextWorkspacePath,
          sessionId: currentSessionId,
          docKey: currentDocKey,
        };
        deps.agent.state.model = resolvedModel;
        deps.agent.state.thinkingLevel = config.thinkingLevel;
        if (typeof requestedRev === "number") {
          committedConfigRevision = requestedRev;
          latestRequestedConfigRevision = Math.max(
            latestRequestedConfigRevision,
            requestedRev
          );
        } else {
          const nextRev =
            Math.max(committedConfigRevision, latestRequestedConfigRevision) +
            1;
          committedConfigRevision = nextRev;
          latestRequestedConfigRevision = nextRev;
        }
        hasCommittedConfig = true;
        committedRawConfigFingerprint = candidateFingerprint;
        committedResolvedConfigFingerprint =
          buildNormalizedConfigFingerprint(config);
        committedRequestWorkspacePath = cmd.workspacePath;
        emitState(deps.agent, currentSessionId);
        return {
          mode: config.mode,
          provider: config.provider,
          model: resolvedModel.id,
          api: resolvedModel.api,
          configRevision: committedConfigRevision,
        };
      });
    },
  };
}
