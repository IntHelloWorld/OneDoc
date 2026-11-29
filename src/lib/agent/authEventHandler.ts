import { useAppStore } from "../../store/useAppStore";
import { getCatalogModelsForMode } from "../providerUtils";
import { isTauriRuntime, openExternalUrl } from "../tauriBridge";
import type {
  AuthPromptUi,
  ProviderConfig,
  ProviderMode,
} from "../../types/agent";
import { validateConfigureAck } from "./ackValidators";
import { scheduleStateReconcileAfterUnknownOutcome } from "./reconciler";
import {
  buildConfigureCommand,
  buildConfigureExpectation,
  sendPiCommandWithAck,
} from "./rpcTransport";
import {
  agentRuntime,
  allocateNextConfigRevision,
  getProviderConfigSignature,
  pendingConnTests,
} from "./runtimeState";

export function handleAuthAndCompactionEvent(
  ev: Record<string, unknown>,
  evType: string,
  evInstanceId: number,
  store: ReturnType<typeof useAppStore.getState>
): boolean {
  if (evType === "auth_event") {
    const loginId = String(ev.loginId ?? "");
    const inner = (ev.event ?? {}) as Record<string, unknown>;
    const kind = String(inner.type ?? "");
    store.setAuthFlow((prev) => {
      if (!prev || prev.loginId !== loginId) return prev;
      if (kind === "auth_url") {
        const url = String(inner.url ?? "");
        if (url && prev.authUrl !== url && isTauriRuntime()) {
          void openExternalUrl(url).catch((err) => {
            console.warn("[agentEngine] openExternalUrl failed:", err);
          });
        }
        return {
          ...prev,
          authUrl: url,
          instructions: inner.instructions
            ? String(inner.instructions)
            : prev.instructions,
        };
      }
      if (kind === "device_code") {
        const userCode = String(inner.userCode ?? "");
        const verificationUri = String(inner.verificationUri ?? "");
        if (verificationUri && isTauriRuntime()) {
          void openExternalUrl(verificationUri).catch((err) => {
            console.warn("[agentEngine] openExternalUrl failed:", err);
          });
        }
        return {
          ...prev,
          deviceCode: { userCode, verificationUri },
        };
      }
      if (kind === "info" || kind === "progress") {
        const msg = String(inner.message ?? "");
        return {
          ...prev,
          progressMessages: msg
            ? [...prev.progressMessages.slice(-4), msg]
            : prev.progressMessages,
        };
      }
      return prev;
    });
    return true;
  }

  if (evType === "auth_prompt") {
    const loginId = String(ev.loginId ?? "");
    const promptId = String(ev.promptId ?? "");
    const p = (ev.prompt ?? {}) as Omit<AuthPromptUi, "promptId">;
    store.setAuthFlow((prev) => {
      if (!prev || prev.loginId !== loginId) return prev;
      return {
        ...prev,
        prompt: {
          promptId,
          type: p.type,
          message: p.message,
          placeholder: p.placeholder,
          options: p.options,
        },
      };
    });
    return true;
  }

  if (evType === "auth_prompt_cancelled") {
    const loginId = String(ev.loginId ?? "");
    const promptId = String(ev.promptId ?? "");
    store.setAuthFlow((prev) => {
      if (!prev || prev.loginId !== loginId) return prev;
      if (prev.prompt?.promptId !== promptId) return prev;
      return { ...prev, prompt: undefined };
    });
    return true;
  }

  if (evType === "auth_complete") {
    const loginId = String(ev.loginId ?? "");
    const providerId = String(ev.providerId ?? "");
    const credType = String(ev.credentialType ?? "oauth");
    const flow = store.authFlow;
    const intent = agentRuntime.activeLoginIntent;

    // Checkpoint 1 (M07): stale, cancelled, or superseded login completion MUST NOT
    // mutate active authFlow, send configure, or overwrite providerConfig.
    if (
      !loginId ||
      !intent ||
      intent.loginId !== loginId ||
      !flow ||
      flow.loginId !== loginId
    ) {
      return true;
    }

    const providerLabel =
      flow.providerName ||
      store.providerCatalog.find((p) => p.id === providerId)?.name ||
      providerId;

    const currentConfigSig = getProviderConfigSignature(store.providerConfig);
    const manualActivationOccurred =
      agentRuntime.configActivationVersion !== intent.activationVersion ||
      currentConfigSig !== intent.initialConfigSig;

    if (manualActivationOccurred) {
      store.setAuthFlow((prev) => {
        if (!prev || prev.loginId !== loginId) return prev;
        return {
          ...prev,
          prompt: undefined,
          status: "success",
          autoActivated: false,
        };
      });
      if (
        agentRuntime.activeLoginIntent?.loginId === loginId &&
        agentRuntime.activeLoginIntent?.generation === intent.generation
      ) {
        agentRuntime.activeLoginIntent = null;
      }
      store.showToast(
        "info",
        credType === "oauth"
          ? `已登录 ${providerLabel}（订阅账号 OAuth），保留您期间手动启用的模型配置`
          : `已配置 ${providerLabel}（API Key），保留您期间手动启用的模型配置`
      );
      return true;
    }

    const expectedGeneration = intent.generation;
    const expectedActivationVersion = intent.activationVersion;
    const expectedConfigSig = intent.initialConfigSig;

    // Never report autoActivated: true BEFORE configure ACK succeeds!
    store.setAuthFlow((prev) => {
      if (!prev || prev.loginId !== loginId) return prev;
      return {
        ...prev,
        prompt: undefined,
        status: "success",
        autoActivated: false,
      };
    });

    const catItem = store.providerCatalog.find((p) => p.id === providerId);
    const nextMode: ProviderMode = credType === "oauth" ? "oauth" : "apikey";
    const channelModels = getCatalogModelsForMode(catItem, nextMode);
    if (catItem && channelModels.length > 0) {
      const keepCurrentModel =
        store.providerConfig.id === catItem.id
          ? channelModels.find((m) => m.id === store.providerConfig.model)
          : undefined;
      const m = keepCurrentModel ?? channelModels[0];
      const nextCfg: ProviderConfig = {
        ...store.providerConfig,
        mode: nextMode,
        id: catItem.id,
        name:
          nextMode === "oauth"
            ? catItem.oauthName || catItem.name
            : catItem.name,
        api: m.api,
        baseUrl: "",
        apiKey: "",
        model: m.id,
      };
      const autoConfigureRevision = allocateNextConfigRevision();
      void sendPiCommandWithAck(
        buildConfigureCommand(nextCfg, autoConfigureRevision),
        15000,
        (data) =>
          validateConfigureAck(
            data,
            buildConfigureExpectation(nextCfg, autoConfigureRevision)
          ),
        undefined,
        { expectedInstanceId: evInstanceId }
      )
        .then(() => {
          // Checkpoint 2 (M07 / P1-10): re-verify login generation and manual activation
          // intent AFTER configure ACK arrives and BEFORE committing providerConfig!
          const latestStore = useAppStore.getState();
          const stillCurrentIntent =
            agentRuntime.activeLoginIntent?.loginId === loginId &&
            agentRuntime.activeLoginIntent?.generation === expectedGeneration &&
            agentRuntime.configActivationVersion === expectedActivationVersion &&
            latestStore.authFlow?.loginId === loginId &&
            getProviderConfigSignature(latestStore.providerConfig) ===
              expectedConfigSig;
          if (!stillCurrentIntent) {
            // If login was cancelled or superseded without a newer manual configure,
            // restore sidecar to the still-active UI providerConfig and surface any failure.
            if (agentRuntime.configActivationVersion === expectedActivationVersion) {
              const compCfg = latestStore.providerConfig;
              const compRevision = allocateNextConfigRevision();
              void sendPiCommandWithAck(
                buildConfigureCommand(compCfg, compRevision),
                15000,
                (data) =>
                  validateConfigureAck(
                    data,
                    buildConfigureExpectation(compCfg, compRevision)
                  ),
                undefined,
                { expectedInstanceId: evInstanceId }
              ).catch((compErr) => {
                console.warn(
                  "[agentEngine] Failed to restore providerConfig after cancelled/superseded login:",
                  compErr
                );
                useAppStore
                  .getState()
                  .showToast(
                    "error",
                    `恢复原模型配置同步失败，正在重新核对后端状态: ${
                      compErr instanceof Error
                        ? compErr.message
                        : String(compErr)
                    }`
                  );
                scheduleStateReconcileAfterUnknownOutcome(["configure"]);
              });
            }
            return true;
          }
          agentRuntime.activeLoginIntent = null;
          latestStore.setAuthFlow((prev) =>
            prev && prev.loginId === loginId
              ? { ...prev, autoActivated: true }
              : prev
          );
          latestStore.setProviderConfig(nextCfg);
          latestStore.showToast(
            "success",
            credType === "oauth"
              ? `已登录 ${providerLabel}（订阅账号 OAuth），已自动启用该配置`
              : `已配置 ${providerLabel}（API Key），已自动启用该配置`
          );
        })
        .catch((err) => {
          const latestStore = useAppStore.getState();
          if (
            agentRuntime.activeLoginIntent?.loginId === loginId &&
            agentRuntime.activeLoginIntent?.generation === expectedGeneration
          ) {
            agentRuntime.activeLoginIntent = null;
          }
          if (latestStore.authFlow?.loginId === loginId) {
            latestStore.setAuthFlow((prev) =>
              prev && prev.loginId === loginId
                ? { ...prev, autoActivated: false }
                : prev
            );
            if (agentRuntime.configActivationVersion !== expectedActivationVersion) {
              latestStore.showToast(
                "info",
                credType === "oauth"
                  ? `已登录 ${providerLabel}（订阅账号 OAuth），保留您期间手动启用的模型配置`
                  : `已配置 ${providerLabel}（API Key），保留您期间手动启用的模型配置`
              );
            } else {
              latestStore.showToast(
                "error",
                `登录成功，但自动激活 ${providerLabel} 失败: ${
                  err instanceof Error ? err.message : String(err)
                }`
              );
            }
          }
        });
    } else {
      if (
        agentRuntime.activeLoginIntent?.loginId === loginId &&
        agentRuntime.activeLoginIntent?.generation === expectedGeneration
      ) {
        agentRuntime.activeLoginIntent = null;
      }
      store.showToast(
        "success",
        credType === "oauth"
          ? `已登录 ${providerLabel}（订阅账号 OAuth）`
          : `已配置 ${providerLabel}（API Key）`
      );
    }
    return true;
  }

  if (evType === "auth_error") {
    const loginId = String(ev.loginId ?? "");
    const errMsg = String(ev.error ?? "登录失败");
    if (agentRuntime.activeLoginIntent?.loginId === loginId) {
      agentRuntime.activeLoginIntent = null;
    }
    store.setAuthFlow((prev) => {
      if (!prev || prev.loginId !== loginId) return prev;
      return {
        ...prev,
        prompt: undefined,
        status: "error",
        error: errMsg,
      };
    });
    return true;
  }

  if (evType === "test_connection_result") {
    const reqId = String(ev.requestId ?? "");
    const waiter = pendingConnTests.get(reqId);
    if (
      waiter &&
      (waiter.instanceId === null || waiter.instanceId === evInstanceId)
    ) {
      globalThis.clearTimeout(waiter.timer);
      pendingConnTests.delete(reqId);
      waiter.resolve({
        ok: Boolean(ev.ok),
        message: String(ev.message ?? ""),
      });
    }
    return true;
  }

  if (evType === "compacted") {
    const removed = Number(ev.removedCount ?? 0);
    if (removed > 0) {
      store.showToast("success", `Pi Agent 已压缩 ${removed} 条早期会话上下文`);
    } else {
      store.showToast("info", String(ev.summary ?? "当前会话较短，暂无需压缩"));
    }
    return true;
  }

  return false;
}
