import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changes, planChanges } from "../../scripts/verify/changed.mjs";
import { fingerprint, fullStages, git, verifyFull } from "../../scripts/verify/full.mjs";

const directories: string[] = [];
function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-verification-"));
  directories.push(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "OneDoc Test");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "config", "commit.gpgsign", "false");
  git(root, "config", "core.autocrlf", "false");
  git(root, "config", "core.hooksPath", ".no-hooks");
  fs.writeFileSync(path.join(root, "README.md"), "original\n");
  git(root, "add", "README.md");
  git(root, "commit", "-qm", "base");
  return root;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("change discovery and planning", () => {
  it("includes branch, staged, unstaged and untracked paths and retains both sides of renames", () => {
    const root = repo();
    expect(changes(root).paths).toEqual([]);
    git(root, "checkout", "-qb", "task/example");
    git(root, "mv", "README.md", "renamed file.md");
    git(root, "commit", "-qm", "rename");
    fs.writeFileSync(path.join(root, "added.ts"), "staged");
    git(root, "add", "added.ts");
    fs.writeFileSync(path.join(root, "renamed file.md"), "local edit\n");
    fs.writeFileSync(path.join(root, "new file.ts"), "new");
    const diff = changes(root);
    expect(diff.ref).toBe("main");
    expect(diff.paths).toEqual(["README.md", "added.ts", "new file.ts", "renamed file.md"]);
    expect(changes(root, "HEAD").paths).toEqual(diff.paths.slice(1));
    expect(() => changes(root, "not-a-branch")).toThrow();
    expect(planChanges(diff.paths, root).full).toBeTruthy();
  });

  it("previews an actual CLI plan without running any commands or writing a receipt", () => {
    const root = repo();
    fs.writeFileSync(path.join(root, "README.md"), "updated\n");
    const cli = path.resolve("scripts/verify.mjs");
    const result = spawnSync(process.execPath, [cli, "changed", "--dry-run", "--base", "HEAD"],
      { cwd: root, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("npm run check:docs");
    expect(result.stdout).toContain("Preview only");
    expect(result.stdout).not.toContain("npm run verify");
    expect(fs.existsSync(path.join(root, ".git", "onedoc-verify"))).toBe(false);
  });

  it("selects transitive UI tests once and keeps unrelated runners out", () => {
    const test = "src/components/style-studio/__tests__/directStyleCapture.test.tsx";
    const plan = planChanges(["src/components/style-studio/directStyleCapture.ts", test, "README.md"]);
    expect(plan.desktop).toBe(true);
    const args = plan.commands.flat();
    expect(args.filter((file: string) => file === test)).toHaveLength(1);
    expect(args).toContain("src/components/style-studio/__tests__/directStyleActions.test.tsx");
    expect(args).toContain("--incremental");
    expect(args).not.toContain("build:sidecar");
    expect(args).not.toContain("cargo");
    expect(args).not.toContain("verify");
  });

  it("broadens uncovered inputs without losing other changes or duplicating builds", () => {
    const plan = planChanges(["src/index.css", "src/lib/docUtils.ts", "agent-sidecar/test/unit/transport.test.mjs"]);
    const args = plan.commands.flat();
    expect(args).toContain("test:fe");
    expect(args).toContain("tests/integration/workspace-sync-watcher.test.mjs");
    expect(args).toContain("agent-sidecar/test/unit/transport.test.mjs");
    expect(args.filter((name: string) => name === "build:sidecar")).toHaveLength(1);
  });

  it("uses Cargo unit filters and one separate target command for cross-language tests", () => {
    const plan = planChanges(["src-tauri/src/numbering/plan.rs", "tests/contracts/headingNumbering.golden.test.ts"]);
    const commands = plan.commands.filter(([tool]: string[]) => tool === "cargo");
    expect(commands).toHaveLength(2);
    expect(commands[0]).toContain("numbering::");
    expect(commands[1]).toContain("numbering_fixtures_contract");
    expect(plan.commands.flat()).toContain("tests/contracts/headingNumbering.golden.test.ts");
  });

  it("runs a workspace-only test directly without a Sidecar build", () => {
    const file = "tests/integration/workspace-sync-watcher.test.mjs";
    const plan = planChanges([file]);
    expect(plan.commands).toContainEqual(["node", "--test", file]);
    expect(plan.commands.flat()).not.toContain("build:sidecar");
  });

  it("keeps no changes, documentation, and full-risk changes distinct", () => {
    expect(planChanges([]).commands).toEqual([]);
    expect(planChanges(["AGENTS.md", ".agent-tasks/BOARD.md"]).commands).toEqual([["npm", "run", "check:docs"]]);
    for (const file of ["package.json", "scripts/verify.mjs", "tests/setup/memoryStorage.ts",
      "src/types/document.ts", "agent-sidecar/src/protocol/index.ts", "src/lib/deleted.ts"]) {
      expect(planChanges([file, "README.md"]).commands, file).toEqual([["npm", "run", "verify"]]);
    }
  });
});

describe("local full gate receipts", () => {
  beforeEach(() => {
    // Do not mix simulated gate messages into the enclosing verification log.
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  const full = ["verify:fe", "test:rust", "check:rust", "check:docs"];
  function runIn(root: string, options = {}) {
    const ran: string[] = [];
    verifyFull({ root, reuse: true, run: (name: string) => ran.push(name),
      identify: () => "toolchain", now: () => 1000, ...options });
    return ran;
  }

  it("reuses a clean task SHA after a fast-forward across linked worktrees and still checks docs", () => {
    expect(fullStages).toEqual(full);
    const root = repo();
    const other = path.join(root, "task");
    fs.appendFileSync(path.join(root, ".git/info/exclude"), "\n/task/\n");
    git(root, "worktree", "add", "-q", "-b", "task/test", other);
    git(other, "commit", "--allow-empty", "-qm", "task");
    expect(runIn(other)).toEqual(full);
    git(root, "merge", "--ff-only", "task/test");
    expect(runIn(root)).toEqual(["check:docs"]);
    expect(runIn(root, { reuse: false })).toEqual(full);
    git(root, "commit", "--allow-empty", "-qm", "next");
    expect(runIn(root)).toEqual(full);
  });

  it("rejects expired, future, malformed, dirty, unavailable and changed inputs", () => {
    const root = repo();
    expect(runIn(root)).toEqual(full);
    expect(runIn(root, { now: () => 900 })).toEqual(full);
    expect(runIn(root, { now: () => 1000 + 6 * 3600000 })).toEqual(full);
    const head = git(root, "rev-parse", "HEAD").trim();
    fs.writeFileSync(path.join(root, ".git/onedoc-verify", head + ".json"), "{");
    expect(runIn(root)).toEqual(full);
    expect(runIn(root, { identify: () => null })).toEqual(full);
    expect(runIn(root, { identify: () => "changed" })).toEqual(full);
    fs.writeFileSync(path.join(root, "untracked"), "new");
    expect(runIn(root, { identify: () => "changed" })).toEqual(full);
    git(root, "add", "untracked");
    expect(runIn(root, { identify: () => "changed" })).toEqual(full);
  });

  it("does not publish a result after an error, a failed recheck, or mid-run edits", () => {
    const root = repo();
    const fail = () => { throw new Error("failed"); };
    expect(runIn(root)).toEqual(full);
    expect(() => runIn(root, { run: fail })).toThrow("failed");
    expect(runIn(root)).toEqual(full);
    expect(() => runIn(root, { reuse: false, run: fail })).toThrow("failed");
    expect(runIn(root)).toEqual(full);
    expect(() => runIn(root, { run: () => fs.writeFileSync(path.join(root, "README.md"), "modified") }))
      .toThrow("changed during verification");
    git(root, "restore", "README.md");
    expect(runIn(root)).toEqual(full);
    expect(() => runIn(root, { run: () => runIn(root) })).toThrow("Concurrent verification");
  });

  it("keys local inputs on installed packages, tool versions and ignored environment files", () => {
    const root = repo();
    expect(fingerprint(root, ["v1"])).toBeNull();
    for (const dir of ["node_modules", "agent-sidecar/node_modules"]) {
      fs.mkdirSync(path.join(root, dir), { recursive: true });
      fs.writeFileSync(path.join(root, dir, ".package-lock.json"), "{}");
    }
    for (const key of Object.keys(process.env)) {
      if (/^(?:ONEDOC_.*(?:FIXTURES|_PATH)|PI_CLI_AUTH_STORAGE_PATH)$/i.test(key)) vi.stubEnv(key, undefined);
    }
    const key = fingerprint(root, ["v1"]);
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(fingerprint(root, ["v2"])).not.toBe(key);
    fs.writeFileSync(path.join(root, ".env.local"), "VITE_LOCAL=1");
    const changed = fingerprint(root, ["v1"]);
    expect(changed).not.toBe(key);
    fs.writeFileSync(path.join(root, "agent-sidecar/node_modules/.package-lock.json"), '{"changed":true}');
    expect(fingerprint(root, ["v1"])).not.toBe(changed);
    const local = path.join(root, "node_modules");
    const shared = path.join(root, "shared-modules");
    fs.renameSync(local, shared);
    fs.symlinkSync(shared, local, "junction");
    expect(fingerprint(root, ["v1"])).toBeNull();
    fs.unlinkSync(local);
    fs.renameSync(shared, local);
    vi.stubEnv("ONEDOC_NODE_PATH", "custom");
    expect(fingerprint(root, ["v1"])).toBeNull();
  });
});
