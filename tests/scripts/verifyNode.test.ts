import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  affectedFiles,
  buildReverseImports,
  selectNode,
} from "../../scripts/verify/node-tests.mjs";

const agent = "tests/integration/agent-engine-session-lifecycle.test.mjs";
const workspace = "tests/integration/workspace-sync-watcher.test.mjs";
const protocol = "agent-sidecar/src/protocol/index.ts";
const toolsContract = "tests/contracts/agentProtocolAndTools.test.ts";
const runtime = "agent-sidecar/test/unit/runtime.test.mjs";
const locking = "agent-sidecar/test/integration/credential-store-locking.test.mjs";

describe("affected imports", () => {
  it("includes seeds and transitive importers once, even with a cycle", () => {
    const reverse = new Map([
      ["a", ["b", "c"]],
      ["b", ["c", "d"]],
      ["c", ["a"]],
    ]);
    expect(affectedFiles(["a", "outside"], reverse)).toEqual(
      new Set(["a", "b", "c", "d", "outside"])
    );
  });

  it("resolves shared protocol aliases, JS re-exports and literal dynamic imports", () => {
    const schema = "agent-sidecar/src/protocol/toolSchemas.ts";
    const store = "src/store/useAppStore.ts";
    const files = [schema, protocol, toolsContract, store];
    const reverse = buildReverseImports(process.cwd(), files);
    expect(affectedFiles([schema], reverse)).toEqual(new Set([schema, protocol, toolsContract]));
    expect(affectedFiles([store], reverse)).toContain(toolsContract);
  });
});

describe("targeted Node test discovery", () => {
  it("traces emitted JS to TypeScript through the Sidecar runtime and server", () => {
    const plan = selectNode(["agent-sidecar/src/sessionCompaction.ts"]);
    expect(plan.sidecar).toContain(runtime);
    expect(plan.sidecar).toContain("agent-sidecar/test/integration/tools-and-compaction.test.mjs");
    expect(plan.sidecar).not.toContain(locking);
    expect(plan.integration).toContain(agent);
    expect(plan.integration).not.toContain(workspace);
    expect(plan.smoke).toBe(true);
  });

  it("collects each direct test and shared helper consumer once across runners", () => {
    const plan = selectNode([
      locking,
      "agent-sidecar/test/helpers/credentialStoreHelper.mjs",
      "tests/integration/helpers/workspaceSyncHarness.mjs",
      workspace,
    ]);
    expect(plan.sidecar.filter((file: string) => file === locking)).toHaveLength(1);
    expect(plan.sidecar).toContain("agent-sidecar/test/integration/credential-store-lock-safety.test.mjs");
    expect(plan.sidecar).not.toContain(runtime);
    expect(plan.integration.filter((file: string) => file === workspace)).toHaveLength(1);
    expect(plan.integration).not.toContain(agent);
    expect(plan.smoke).toBe(false);
    expect(plan.vitest).toContain("tests/contracts/testLayout.test.ts");
  });

  it("keeps the standalone RPC smoke entry out of node --test", () => {
    const plan = selectNode(["agent-sidecar/test/helpers/rpcSmokeHarness.mjs"]);
    expect(plan.smoke).toBe(true);
    expect(plan.sidecar).toEqual([]);
    expect(plan.integration).toEqual([]);
  });

  it("preserves explicit Node test edits alongside the frontend dependency set", () => {
    const plan = selectNode(
      [runtime, "agent-sidecar/test/smoke/rpc-smoke.mjs"],
      process.cwd(),
      new Set(["src/App.tsx"])
    );
    expect(plan.sidecar).toEqual([runtime]);
    expect(plan.integration).toEqual([]);
    expect(plan.smoke).toBe(true);
  });

  it("accounts for generated Agent entrypoints, store dependencies and mocked IPC", () => {
    const agentPlan = selectNode(["src/lib/agent/toolRegistry.ts"]);
    expect(agentPlan.integration).toContain(agent);
    expect(agentPlan.integration).not.toContain(workspace);
    expect(agentPlan.vitest).toContain(toolsContract);
    const ipc = selectNode(["src/lib/tauri/sidecarApi.ts"]);
    expect(ipc.integration).toEqual(expect.arrayContaining([agent, workspace]));
    const watcher = selectNode(["src-tauri/src/workspace/watcher.rs"]);
    expect(watcher.integration).toContain(workspace);
    expect(watcher.integration).not.toContain(agent);
    const input = "src/lib/docUtils.ts";
    const impacted = new Set([input, "src/store/useAppStore.ts"]);
    const store = selectNode([input], process.cwd(), impacted);
    expect(store.integration).toEqual(expect.arrayContaining([agent, workspace]));
    expect(store.sidecar).toEqual([]);
    expect(store.smoke).toBe(false);
  });

  it("widens for protocol changes and unaccounted modules despite another match", () => {
    const broad = selectNode([protocol]);
    expect(broad.sidecar).toEqual(expect.arrayContaining([runtime, locking]));
    expect(broad.integration).toEqual(expect.arrayContaining([agent, workspace]));
    expect(broad.smoke).toBe(true);
    expect(broad.vitest).toContain(toolsContract);
    const unknown = selectNode(["agent-sidecar/src/unreferenced.ts", runtime]);
    expect(unknown.sidecar).toEqual(broad.sidecar);
    expect(unknown.integration).toEqual(broad.integration);
    for (const file of [...broad.sidecar, ...broad.integration, ...broad.vitest]) {
      expect(fs.existsSync(file)).toBe(true);
      expect(file).not.toContain("\\");
    }
  });

  it("does not schedule Node suites for unrelated UI or frontend unit tests", () => {
    expect(selectNode(["src/App.tsx", "src/lib/agent/__tests__/toolRegistryAndLifecycle.test.ts"]))
      .toEqual({ sidecar: [], integration: [], smoke: false, vitest: [] });
  });
});
