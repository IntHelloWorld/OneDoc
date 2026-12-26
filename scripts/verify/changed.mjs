import fs from "node:fs";
import path from "node:path";
import { git } from "./full.mjs";
import { affectedFiles, buildReverseImports, selectNode } from "./node-tests.mjs";
import { selectRust } from "./rust.mjs";

function defaultBase(root) {
  const branch = git(root, "branch", "--show-current").trim();
  const refs = new Set(git(root, "for-each-ref", "--format=%(refname)",
    "refs/heads/main", "refs/remotes/origin/main").trim().split("\n"));
  if (branch !== "main" && refs.has("refs/heads/main")) return "main";
  if (refs.has("refs/remotes/origin/main")) return "origin/main";
  if (branch === "main") return "HEAD";
  throw new Error("No main or origin/main reference. Specify --base <ref> or run npm run verify.");
}

export function changes(root, ref = defaultBase(root)) {
  const commit = git(root, "rev-parse", "--verify", "--end-of-options", ref + "^{commit}").trim();
  const base = git(root, "merge-base", commit, "HEAD").trim();
  // Count both sides of renames. Keep index changes even if a subsequent
  // worktree edit would cancel them in the aggregate diff.
  const files = new Set();
  for (const args of [
    ["diff", "--no-renames", "--name-only", "-z", base, "HEAD", "--"],
    ["diff", "--no-renames", "--name-only", "-z", "--cached", "--"],
    ["diff", "--no-renames", "--name-only", "-z", "--"],
    ["ls-files", "--others", "--exclude-standard", "-z"],
  ]) {
    for (const file of git(root, ...args).split("\0")) if (file) files.add(file);
  }
  return { ref, base, paths: [...files].sort() };
}

const docs = /^(?:(?:docs|\.agents|\.agent-tasks|\.github)\/.+|AGENTS|README(?:\.zh-CN)?)\.md$/;
const frontend = /^src\/.+\.(?:tsx?|css)$/;
const vitestFile = /^(?:src\/(?:.+\/)?__tests__\/.+\.test\.tsx?|tests\/(?:contracts|scripts)\/.+\.test\.ts)$/;
const sidecar = /^agent-sidecar\/(?:src\/.+\.ts|test\/(?:(?:unit|integration)\/.+\.test\.mjs|helpers\/.+\.mjs|smoke\/rpc-smoke\.mjs))$/;
const integration = /^tests\/integration\/(?:helpers\/[^/]+\.mjs|.+\.test\.mjs)$/;
const protocol = "agent-sidecar/src/protocol/";

function frontendTests(paths, root) {
  const tests = new Set(paths.filter((file) => vitestFile.test(file)));
  const sources = paths.filter((file) => frontend.test(file) && !tests.has(file));
  const impacted = new Set(paths);
  if (!sources.length) return { tests, impacted };

  // Share the repository's TypeScript parser with Node selection. This also
  // follows type-only imports that disappear during Vitest's transformation.
  const files = fs.globSync(["src/**/*.ts", "src/**/*.tsx", "tests/contracts/**/*.ts"], { cwd: root })
    .map((file) => file.replaceAll("\\", "/"));
  const reverse = buildReverseImports(root, files);
  let all;
  for (const source of sources) {
    const affected = affectedFiles([source], reverse);
    let covered = false;
    for (const file of affected) {
      impacted.add(file);
      if (vitestFile.test(file)) {
        tests.add(file);
        covered = true;
      }
    }
    if (!covered) all ??= source;
  }
  return { tests, impacted, all };
}

function unsupported(file, root) {
  if (!fs.lstatSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()) return true;
  if (file.endsWith(".d.ts") || file.startsWith(protocol) ||
      /^src\/types\/(?:document|style)\.ts$/.test(file)) return true;
  return !(frontend.test(file) || vitestFile.test(file) || sidecar.test(file) ||
    integration.test(file) || file.startsWith("src-tauri/"));
}

export function planChanges(paths, root = process.cwd()) {
  const code = paths.filter((file) => !docs.test(file));
  const desktop = code.some((file) =>
    !/(?:\/__tests__\/|\/tests\/|_tests\.rs$)/.test(file) &&
    /^(?:src\/(?:App\.tsx|index\.css|components\/|hooks\/|lib\/tauri\/)|src-tauri\/src\/(?:commands\/|render_service\/|lib\.rs)|agent-sidecar\/src\/protocol\/)/.test(file)
  );
  const full = (reason) => ({ full: reason, desktop, commands: [["npm", "run", "verify"]] });
  if (!code.length) {
    return { desktop, commands: paths.length ? [["npm", "run", "check:docs"]] : [] };
  }

  const risky = code.find((file) => unsupported(file, root));
  if (risky) return full("configuration, shared input, removal or unclassified file: " + risky);
  const rust = selectRust(code, root);
  if (rust.full) return full("shared or unclassified native input");
  const fe = frontendTests(code, root);
  const node = selectNode(code, root, fe.impacted);
  const tests = new Set([...fe.tests, ...rust.vitest, ...node.vitest]);
  const native = rust.allRust || rust.filters.length || rust.targets.length;
  const hasFrontend = code.some((file) => frontend.test(file));
  const commands = [];
  const add = (...args) => commands.push(args);
  const npm = (name) => add("npm", "run", name);
  const js = (file, ...args) => add("node", file, ...args);
  const cargo = (...args) => add("cargo", "test", "--manifest-path", "src-tauri/Cargo.toml", ...args);

  if (hasFrontend || code.some((file) => file.startsWith("tests/contracts/"))) {
    js("node_modules/typescript/bin/tsc", "--noEmit", "--incremental",
      "--tsBuildInfoFile", "node_modules/.cache/onedoc-verify.tsbuildinfo");
  }
  if (hasFrontend) npm("check:cycles");
  if (code.some((file) => file.includes("/__tests__/") || file.startsWith("tests/") ||
      /\/(?:tests\/|(?:\w+_)?tests\.rs$)/.test(file))) {
    tests.add("tests/contracts/testLayout.test.ts");
  }
  if (fe.all) {
    npm("test:fe");
  } else if (tests.size) {
    for (const file of tests) {
      if (!vitestFile.test(file) || !fs.existsSync(path.join(root, file))) {
        throw new Error("Missing or invalid mapped Vitest suite: " + file);
      }
    }
    js("node_modules/vitest/vitest.mjs", "run", ...[...tests].sort());
  }
  if (code.some((file) => file.endsWith(".css"))) js("node_modules/vite/bin/vite.js", "build");

  // The workspace harness loads frontend sources directly. All other Node
  // suites may consume emitted Sidecar modules or launch its server.
  if (node.sidecar.length || node.smoke ||
      node.integration.some((file) => !file.startsWith("tests/integration/workspace-sync-"))) {
    npm("build:sidecar");
  }
  if (node.sidecar.length) js("--test", ...node.sidecar);
  if (node.smoke) js("agent-sidecar/test/smoke/rpc-smoke.mjs");
  if (node.integration.length) js("--test", ...node.integration);

  if (native) {
    npm("check:rust:fmt");
    if (rust.allRust) cargo();
    else {
      if (rust.filters.length) cargo("--lib", "--", ...rust.filters);
      if (rust.targets.length) cargo(...rust.targets.flatMap((target) => ["--test", target]));
    }
  }
  if (!fe.all && !tests.size && !native && !node.sidecar.length && !node.integration.length && !node.smoke) {
    return full("no matching suite");
  }
  npm("check:file-size");
  npm("check:docs");
  return { commands, desktop, broadened: fe.all };
}
