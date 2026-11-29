import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import {
  createSidecarRuntime,
  type SidecarRuntime,
  type SidecarRuntimeOptions,
} from "./runtime.js";

export { createSidecarRuntime, type SidecarRuntime, type SidecarRuntimeOptions };

function isExecutedAsMain(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) return false;
  try {
    const selfPath = fs.realpathSync(fileURLToPath(import.meta.url));
    const argPath = fs.realpathSync(path.resolve(entryArg));
    return process.platform === "win32"
      ? selfPath.toLowerCase() === argPath.toLowerCase()
      : selfPath === argPath;
  } catch {
    const selfPath = path.resolve(fileURLToPath(import.meta.url));
    const argPath = path.resolve(entryArg);
    return process.platform === "win32"
      ? selfPath.toLowerCase() === argPath.toLowerCase()
      : selfPath === argPath;
  }
}

if (isExecutedAsMain()) {
  const runtime = createSidecarRuntime();
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on("line", (line) => {
    void runtime.dispatchLine(line);
  });

  rl.on("close", () => {
    process.exit(0);
  });

  runtime.emitInitialReadyAndCatalog();
}
