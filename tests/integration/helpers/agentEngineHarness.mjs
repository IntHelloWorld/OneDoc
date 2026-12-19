import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");

let bundleCounter = 0;

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Loads the REAL production `src/lib/agent` + `src/store/useAppStore.ts`
 * + `src/lib/providerUtils.ts` via esbuild, replacing ONLY `@tauri-apps/*` and
 * `src/lib/tauri/*` with controllable test doubles that capture the exact event
 * listeners registered by `ensurePiSidecarWired()`.
 */
export async function loadRealAgentEngineHarness({ isDesktop }) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-engine-test-"));
  const bridgeState = {
    isDesktop,
    instanceCounter: 0,
    running: false,
    enforceExpectedInstanceId: false,
    sentCommands: [],
    sentCalls: [],
    agentEventHandlers: [],
    toolRequestHandlers: [],
    sidecarExitHandlers: [],
    unlistenCounts: {
      agentEvent: 0,
      toolRequest: 0,
      sidecarExit: 0,
    },
    failNextSubscribeSidecarExit: false,
    startCalls: 0,
    onStartSidecar: null,
    onSendCommand: null,
  };

  globalThis.__ONEDOC_TEST_BRIDGE__ = bridgeState;

  const memoryStorage = new Map();
  globalThis.localStorage = {
    getItem(k) {
      return memoryStorage.has(k) ? memoryStorage.get(k) : null;
    },
    setItem(k, v) {
      memoryStorage.set(k, String(v));
    },
    removeItem(k) {
      memoryStorage.delete(k);
    },
    clear() {
      memoryStorage.clear();
    },
  };
  globalThis.window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    location: new URL("https://preview.example/"),
  };

  const tauriDir = path.join(REPO_ROOT, "src/lib/tauri");
  const tauriApiSources = fs
    .readdirSync(tauriDir)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => fs.readFileSync(path.join(tauriDir, f), "utf-8"))
    .join("\n");
  const emittedNames = new Set([
    "isTauriRuntime",
    "piStartSidecar",
    "piSidecarStatus",
    "piSendCommand",
    "piStopSidecar",
    "subscribePiAgentEvent",
    "subscribePiToolRequest",
    "subscribePiSidecarExit",
    "subscribeWorkspaceChanged",
    "subscribeWorkspaceWatchError",
  ]);
  const extraStubs = [];
  for (const match of tauriApiSources.matchAll(
    /export\s+(?:async\s+)?function\s+([A-Za-z0-9_]+)/g
  )) {
    const fnName = match[1];
    if (!emittedNames.has(fnName)) {
      // TypeScript overload declarations share one runtime export.
      emittedNames.add(fnName);
      extraStubs.push(`export async function ${fnName}() { return null; }`);
    }
  }

  const stubBridgeSource = `
    const st = globalThis.__ONEDOC_TEST_BRIDGE__;
    export function isTauriRuntime() { return st.isDesktop; }
    export async function piStartSidecar() {
      st.startCalls += 1;
      if (st.onStartSidecar) {
        return await st.onStartSidecar();
      }
      const instanceId = ++st.instanceCounter;
      st.running = true;
      return { running: true, instanceId, entryPath: "/mock/server.js" };
    }
    export async function piSidecarStatus() {
      return { running: st.running && st.instanceCounter > 0, instanceId: st.instanceCounter, entryPath: "/mock/server.js" };
    }
    export async function piSendCommand(cmd, expectedInstanceId) {
      st.sentCalls.push({ cmd, expectedInstanceId: expectedInstanceId ?? null });
      if (
        st.enforceExpectedInstanceId &&
        typeof expectedInstanceId === "number" &&
        (!st.running || st.instanceCounter !== expectedInstanceId)
      ) {
        throw new Error(
          "[SIDECAR_INSTANCE_MISMATCH] 期望 Sidecar 实例 #" +
            expectedInstanceId +
            "，但当前实例为 #" +
            st.instanceCounter +
            " (running=" +
            st.running +
            ")"
        );
      }
      st.sentCommands.push(cmd);
      if (st.onSendCommand) {
        const res = await st.onSendCommand(cmd, expectedInstanceId ?? null);
        if (typeof res === "number") return res;
      }
      return st.instanceCounter;
    }
    export async function piStopSidecar() {}
    export async function subscribePiAgentEvent(handler) {
      st.agentEventHandlers.push(handler);
      return () => {
        st.unlistenCounts.agentEvent += 1;
        const idx = st.agentEventHandlers.indexOf(handler);
        if (idx !== -1) st.agentEventHandlers.splice(idx, 1);
      };
    }
    export async function subscribePiToolRequest(handler) {
      st.toolRequestHandlers.push(handler);
      return () => {
        st.unlistenCounts.toolRequest += 1;
        const idx = st.toolRequestHandlers.indexOf(handler);
        if (idx !== -1) st.toolRequestHandlers.splice(idx, 1);
      };
    }
    export async function subscribePiSidecarExit(handler) {
      if (st.failNextSubscribeSidecarExit) {
        st.failNextSubscribeSidecarExit = false;
        throw new Error("Simulated subscribePiSidecarExit failure");
      }
      st.sidecarExitHandlers.push(handler);
      return () => {
        st.unlistenCounts.sidecarExit += 1;
        const idx = st.sidecarExitHandlers.indexOf(handler);
        if (idx !== -1) st.sidecarExitHandlers.splice(idx, 1);
      };
    }
    export async function subscribeWorkspaceChanged() { return () => {}; }
    export async function subscribeWorkspaceWatchError() { return () => {}; }
    ${extraStubs.join("\n")}
  `;

  const entrySource = `
    export * from ${JSON.stringify(path.join(REPO_ROOT, "src/lib/agent/index.ts"))};
    export { useAppStore } from ${JSON.stringify(path.join(REPO_ROOT, "src/store/useAppStore.ts"))};
  `;

  const entryPath = path.join(tempDir, "entry.ts");
  const outPath = path.join(tempDir, "bundle.mjs");
  fs.writeFileSync(entryPath, entrySource, "utf-8");

  await esbuild.build({
    entryPoints: [entryPath],
    outfile: outPath,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    plugins: [
      {
        name: "stub-tauri-bridge",
        setup(build) {
          build.onResolve({ filter: /^@onedoc\/agent-protocol$/ }, () => ({
            path: path.join(REPO_ROOT, "agent-sidecar/src/protocol/index.ts"),
          }));
          build.onResolve({ filter: /^\./ }, (args) => {
            if (!args.resolveDir) return null;
            const resolved = path.resolve(args.resolveDir, args.path);
            const relToTauri = path.relative(tauriDir, resolved);
            if (
              relToTauri === "" ||
              (!relToTauri.startsWith("..") && !path.isAbsolute(relToTauri))
            ) {
              return {
                path: "virtual:tauri",
                namespace: "stub",
              };
            }
            return null;
          });
          build.onResolve({ filter: /^@tauri-apps\// }, (args) => ({
            path: args.path,
            namespace: "stub-tauri-pkg",
          }));
          build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: stubBridgeSource,
            loader: "js",
          }));
          build.onLoad({ filter: /.*/, namespace: "stub-tauri-pkg" }, () => ({
            contents:
              "export async function invoke() {} export async function listen() { return () => {}; } export async function ask() { throw new Error('Unexpected dialog'); } export async function open() { return null; } export async function save() { return null; } export function getCurrentWindow() { return { minimize: async () => {}, toggleMaximize: async () => {}, close: async () => {}, isMaximized: async () => false, onResized: async () => () => {} }; }",
            loader: "js",
          }));
        },
      },
    ],
  });

  bundleCounter += 1;
  const mod = await import(`${pathToFileURL(outPath).href}?t=${Date.now()}-${bundleCounter}`);

  return {
    mod,
    bridgeState,
    emitRpcEvent(ev) {
      for (const fn of [...bridgeState.agentEventHandlers]) fn(ev);
    },
    emitToolRequest(req) {
      return Promise.all(
        [...bridgeState.toolRequestHandlers].map((fn) => fn(req))
      );
    },
    emitSidecarExit(ev) {
      for (const fn of [...bridgeState.sidecarExitHandlers]) fn(ev);
    },
    cleanup() {
      delete globalThis.__ONEDOC_TEST_BRIDGE__;
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

export function makeConfigureAckData(cmd) {
  return {
    mode: cmd.mode,
    provider: cmd.provider,
    model: cmd.model,
    api: cmd.api,
    configRevision: typeof cmd.configRevision === "number" ? cmd.configRevision : 0,
  };
}

export function makeGetStateAckData(overrides = {}) {
  const rev =
    typeof overrides.configRevision === "number" ? overrides.configRevision : 0;
  return {
    sessionId: "sess-initial",
    isStreaming: false,
    messageCount: 0,
    tools: [],
    config: {
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:14b",
      temperature: 0.4,
      thinkingLevel: "off",
      hasApiKey: false,
    },
    configRevision: rev,
    maxSeenConfigRevision: rev,
    ...overrides,
  };
}

export function createControlledStreamFn(onCall) {
  return (model, context, options) => {
    const ctrl = onCall(model, context, options);
    let resolveResult;
    const resultPromise = new Promise((res) => {
      resolveResult = res;
    });
    const zeroUsage = {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    return {
      async *[Symbol.asyncIterator]() {
        const partial = {
          role: "assistant",
          content: [{ type: "text", text: "" }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: zeroUsage,
          stopReason: "stop",
          timestamp: Date.now(),
        };
        yield { type: "start", partial };
        if (ctrl?.gate) {
          await ctrl.gate.promise;
        }
        const text = ctrl?.replyText ?? `Reply from ${model.id}`;
        const finalMsg = {
          ...partial,
          content: [{ type: "text", text }],
          stopReason: ctrl?.stopReason ?? "stop",
        };
        resolveResult(finalMsg);
        yield { type: "done", reason: finalMsg.stopReason, message: finalMsg };
      },
      result: () => resultPromise,
    };
  };
}
