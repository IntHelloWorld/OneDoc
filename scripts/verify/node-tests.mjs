import fs from "node:fs";
import path from "node:path";
import { extractImports, resolveRelativeImport } from "../check-cycles.mjs";

const PROTOCOL = "agent-sidecar/src/protocol/index.ts";
const SMOKE = "agent-sidecar/test/smoke/rpc-smoke.mjs";
const AGENT = "tests/integration/helpers/agentEngineHarness.mjs";
const WORKSPACE = "tests/integration/helpers/workspaceSyncHarness.mjs";

// The tests import emitted JS. Resolve those imports against source, even on a
// fresh checkout where dist is absent or an incremental build left stale files.
export function buildReverseImports(root, files, referenced = []) {
  const sources = new Set(files);
  const known = new Set([...sources, ...referenced]);
  const emitted = new Map();
  for (const file of sources) {
    if (file.startsWith("agent-sidecar/src/") && file.endsWith(".ts")) {
      const js = file.replace("/src/", "/dist/").replace(/\.ts$/, ".js");
      known.add(js);
      emitted.set(js, file);
    }
  }
  const reverse = new Map();
  for (const file of sources) {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    for (const { specifier } of extractImports(source, { isTsx: file.endsWith(".tsx") })) {
      const target = specifier === "@onedoc/agent-protocol"
        ? PROTOCOL
        : resolveRelativeImport(file, specifier, known);
      if (!target) continue;
      const dependency = emitted.get(target) ?? target;
      if (!reverse.has(dependency)) reverse.set(dependency, new Set());
      reverse.get(dependency).add(file);
    }
  }
  return reverse;
}

export function affectedFiles(paths, reverseImports) {
  const result = new Set(paths);
  for (const file of result) {
    for (const importer of reverseImports.get(file) ?? []) result.add(importer);
  }
  return result;
}

export function selectNode(paths, root = process.cwd(), impacted = []) {
  const seeds = new Set([...paths, ...impacted]);
  const vitest = new Set();
  const sidecar = [];
  const integration = [];
  let allSidecar = false;
  let allIntegration = false;
  let smoke = false;

  // These harnesses build an entrypoint at runtime, replace the IPC layer, or
  // spawn the server. Their imports are invisible to static module discovery.
  for (const file of paths) {
    if (/^(agent-sidecar\/test|tests\/integration)\//.test(file)) {
      vitest.add("tests/contracts/testLayout.test.ts");
    }
    if (file.startsWith("agent-sidecar/test/smoke/")) smoke = true;
    if (file.startsWith("agent-sidecar/src/")) {
      smoke = true;
      if (file.startsWith("agent-sidecar/src/protocol/")) {
        allSidecar = allIntegration = true;
      }
      if (/^agent-sidecar\/src\/(protocol\/|tools\.ts|runtime|server\.ts|transport\.ts)/.test(file)) {
        seeds.add(AGENT);
      }
    }
    if (file.includes("/__tests__/")) continue;
    if (/^src\/(store\/|lib\/tauri\/|types\/)/.test(file)) {
      seeds.add(AGENT).add(WORKSPACE);
    }
    if (/^src\/lib\/(agent\/|provider)/.test(file)) seeds.add(AGENT);
    if (/^src\/lib\/(workspace\/|pathUtils\.ts)/.test(file)) seeds.add(WORKSPACE);
    if (/^src-tauri\/src\/(workspace\/|commands\/workspace\.rs|recovery\.rs)/.test(file) &&
        !/(?:\/tests\/|[\/_]tests\.rs$)/.test(file)) seeds.add(WORKSPACE);
    if (/^src-tauri\/src\/(pi_sidecar\/|commands\/agent\.rs)/.test(file)) {
      seeds.add(AGENT);
      smoke = true;
    }
  }
  if (seeds.has("src/store/useAppStore.ts")) seeds.add(AGENT).add(WORKSPACE);
  if (seeds.has("src/lib/agent/index.ts")) seeds.add(AGENT);
  if (seeds.has(AGENT)) {
    vitest.add("tests/contracts/agentProtocolAndTools.test.ts");
    vitest.add("tests/contracts/agentRpcProtocol.test.ts");
  }

  const files = fs.globSync([
    "agent-sidecar/src/**/*.ts",
    "agent-sidecar/test/**/*.mjs",
    "tests/integration/**/*.mjs",
  ], { cwd: root }).map((file) => file.replaceAll("\\", "/")).sort();
  const reverse = buildReverseImports(root, files, seeds);
  const affected = affectedFiles(seeds, reverse);
  // A new module or helper with no discoverable test consumer must broaden
  // its own suite, even when another changed file already matched a test.
  for (const file of paths) {
    if (!/^(agent-sidecar\/(src|test\/helpers)|tests\/integration\/helpers)\//.test(file)) continue;
    const consumers = affectedFiles([file], reverse);
    if ([...consumers].some((item) => item.endsWith(".test.mjs") || item === SMOKE)) continue;
    if (file.startsWith("agent-sidecar/")) allSidecar = true;
    if (!file.startsWith("agent-sidecar/test/")) allIntegration = true;
  }
  for (const file of files) {
    if (!file.endsWith(".test.mjs")) continue;
    if (file.startsWith("tests/integration/")) {
      if (allIntegration || affected.has(file)) integration.push(file);
    } else if (allSidecar || affected.has(file)) {
      sidecar.push(file);
    }
  }
  return {
    sidecar,
    integration,
    smoke: smoke || allSidecar || affected.has(SMOKE),
    vitest: [...vitest].sort(),
  };
}
