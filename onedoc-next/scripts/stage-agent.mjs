import { spawnSync } from "node:child_process";
import {
  copyFileSync, existsSync, globSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Stage only this package's emitted modules and lockfile-pinned production
// dependencies. Never distribute a developer's working directory or npm config.
const root = fileURLToPath(new URL("../", import.meta.url));
const source = join(root, "agent-sidecar");
const release = resolve(root, "src-tauri", "target", "release");
const destination = join(release, "agent-sidecar");
const marker = ".onedoc-next-package";
const identity = "onedoc-next-pi-sidecar/v1\n";

function assertGenerated(folder) {
  const stats = lstatSync(folder);
  if (!stats.isDirectory() || stats.isSymbolicLink() || realpathSync(folder) !== folder ||
    readFileSync(join(folder, marker), "utf8") !== identity) {
    throw new Error("Unexpected release folder. Choose a clean build directory.");
  }
}

if (!process.env.npm_execpath || realpathSync(release) !== release ||
  !lstatSync(join(release, "onedoc-next.exe")).isFile()) throw new Error("Run npm run desktop:build first.");
if (existsSync(destination)) assertGenerated(destination);

const staging = mkdtempSync(join(release, ".stage-pi-"));
const next = join(staging, "agent-sidecar");
const previous = join(staging, "previous");
try {
  mkdirSync(next);
  for (const name of ["package.json", "package-lock.json"]) {
    copyFileSync(join(source, name), join(next, name));
  }
  for (const file of globSync("**/*.ts", { cwd: join(source, "src") })) {
    if (file.endsWith(".d.ts")) continue;
    const js = file.slice(0, -3) + ".js";
    const target = join(next, "dist", js);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(source, "dist", js), target);
  }
  if (!lstatSync(join(next, "dist", "server.js")).isFile()) throw new Error("Missing Pi entry.");
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(OPENAI_|ONEDOC_|NODE_OPTIONS$|NODE_PATH$)/i.test(key)) delete env[key];
  }
  const install = spawnSync(process.execPath, [
    process.env.npm_execpath, "ci", "--offline", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund",
  ], { cwd: next, stdio: "inherit", env });
  if (install.error) throw install.error;
  if (install.status !== 0) throw new Error("Run npm --prefix agent-sidecar ci to populate the package cache.");
  for (const pkg of ["pi-agent-core", "pi-ai"]) {
    const manifest = join(next, "node_modules", "@earendil-works", pkg, "package.json");
    if (JSON.parse(readFileSync(manifest, "utf8")).version !== "1.6.0") throw new Error("Unexpected Pi version.");
  }
  writeFileSync(join(next, marker), identity, { flag: "wx" });
  if (existsSync(destination)) {
    assertGenerated(destination);
    renameSync(destination, previous);
  }
  try {
    renameSync(next, destination);
  } catch (error) {
    if (existsSync(previous)) renameSync(previous, destination);
    throw error;
  }
  if (existsSync(previous)) {
    assertGenerated(previous);
    rmSync(previous, { recursive: true });
  }
} finally {
  // Leave an earlier verified package intact if a rollback itself failed.
  if (!existsSync(previous)) rmSync(staging, { recursive: true });
}
console.log("Staged Next Pi beside onedoc-next.exe.");
