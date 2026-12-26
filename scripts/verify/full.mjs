import { createHash, randomUUID } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const fullStages = ["verify:fe", "test:rust", "check:rust", "check:docs"];
const maxAge = 6 * 60 * 60 * 1000;

export function git(root, ...args) {
  return execFileSync("git", args, {
    cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
  });
}

export function runStage(script) {
  // Use the same npm as the caller, including on Windows where npm.cmd requires a shell.
  if (!process.env.npm_execpath) throw new Error("Launch verification via npm run.");
  const result = spawnSync(process.execPath, [process.env.npm_execpath, "run", script], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(script + " failed (" + (result.signal ?? result.status) + ")");
}

function toolVersions(root) {
  return [
    process.version, process.env.npm_config_user_agent, process.platform, process.arch, os.release(),
    ...[["rustc", "-vV"], ["cargo", "-V"], ["cargo", "clippy", "-V"], ["cargo", "fmt", "--version"]]
      .map(([tool, ...args]) => execFileSync(tool, args, { cwd: root, encoding: "utf8" }).trim()),
  ];
}

// HEAD covers the tracked inputs. Also bind the receipt to local installation
// metadata, build flags and ignored environment files without saving their values.
export function fingerprint(root, versions = toolVersions(root)) {
  // External fixtures and executables may change in place outside Git.
  if (Object.keys(process.env).some((key) => /^(?:ONEDOC_.*(?:FIXTURES|_PATH)|PI_CLI_AUTH_STORAGE_PATH)$/i.test(key))) {
    return null;
  }
  const hash = createHash("sha256");
  const env = Object.keys(process.env).filter((name) =>
    /^(?:ONEDOC_|PI_|VITE_|TAURI_|RUST|CARGO_|NODE_|NPM_CONFIG_|CI$|TZ$|LANG$|LC_|RAYON_)/i.test(name)
    && !/^npm_config_local_prefix$/i.test(name)
  ).sort().map((key) => [key, process.env[key]]);
  const search = process.env.PATH?.split(path.delimiter).filter((p) => !/node_modules[\\/]\.bin$/i.test(p));
  hash.update(JSON.stringify([versions, env, search, fullStages]));
  for (const dir of ["", "agent-sidecar"]) {
    const modules = path.join(root, dir, "node_modules");
    // Vite can reject out-of-root assets behind a junction even when the
    // lock metadata matches the other checkout byte for byte.
    if (!fs.lstatSync(modules, { throwIfNoEntry: false })?.isDirectory()) return null;
    const lock = path.join(modules, ".package-lock.json");
    if (!fs.statSync(lock, { throwIfNoEntry: false })?.isFile()) return null;
    hash.update(fs.readFileSync(lock));
  }
  const local = fs.readdirSync(root).filter((name) => /^\.env(?:\.|$)/.test(name));
  for (const file of [...local.sort(), ".cargo/config", ".cargo/config.toml", ".npmrc", "agent-sidecar/.npmrc"]) {
    const filename = path.join(root, file);
    if (fs.existsSync(filename)) {
      hash.update(JSON.stringify([file, fs.readFileSync(filename, "utf8")]));
    }
  }
  return hash.digest("hex");
}

function snapshot(root, identify) {
  const head = git(root, "rev-parse", "--verify", "HEAD").trim();
  if (git(root, "status", "--porcelain=v1", "-z", "--untracked-files=all")) return null;
  const inputs = identify(root);
  return inputs ? { head, inputs } : null;
}

function matches(a, b) {
  return Boolean(a && b && a.head === b.head && a.inputs === b.inputs);
}

function readReceipt(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    if (!(error instanceof SyntaxError)) throw error;
    console.warn("[verify] Invalid local verification record. Running all stages.");
    return null;
  }
}

function writeReceipt(file, receipt) {
  const temp = file + "." + randomUUID();
  fs.writeFileSync(temp, JSON.stringify(receipt) + "\n", { flag: "wx" });
  fs.renameSync(temp, file);
}

// Only a complete successful run can issue a receipt. An opt-in repeat on a
// linked worktree must still check the branch-dependent INV-8 on that worktree.
export function verifyFull({
  root = process.cwd(), reuse = false, run = runStage, identify = fingerprint, now = Date.now,
} = {}) {
  if (!fs.existsSync(path.join(root, ".git"))) {
    console.log("[verify] No repository metadata. Running all stages without reuse.");
    fullStages.forEach((stage) => run(stage));
    return;
  }
  const common = git(root, "rev-parse", "--path-format=absolute", "--git-common-dir").trim();
  const before = snapshot(root, identify);
  if (!before) {
    console.log("[verify] Running all stages without reuse (dirty tree or unverifiable local inputs).");
    fullStages.forEach((stage) => run(stage));
    return;
  }
  const dir = path.join(common, "onedoc-verify");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, before.head + ".json");
  const receipt = reuse ? readReceipt(file) : null;
  const age = now() - receipt?.finishedAt;
  const hit = matches(before, receipt) && Number.isSafeInteger(receipt.finishedAt)
    && age >= 0 && age < maxAge && receipt.passed === true;

  // Invalidate before starting so that a failed or interrupted rerun cannot
  // leave a prior green result available for the same checkout.
  const attempt = randomUUID();
  writeReceipt(file, { attempt, passed: false });
  if (hit) {
    console.log("[verify] Reusing full verification for " + before.head + " from " +
      new Date(receipt.finishedAt).toISOString() + ". Rechecking branch and documentation.");
    run("check:docs");
  } else {
    console.log("[verify] Running all stages for " + before.head);
    fullStages.forEach((stage) => run(stage));
  }

  if (!matches(before, snapshot(root, identify))) {
    throw new Error("HEAD, working tree or verification inputs changed during verification.");
  }
  // An older attempt finishing late must not supersede a newer attempt.
  if (readReceipt(file)?.attempt !== attempt) {
    throw new Error("Concurrent verification for this commit. Check the newer run.");
  }
  writeReceipt(file, hit ? receipt : { ...before, passed: true, finishedAt: now() });
}
