import { realpathSync } from "node:fs";
import { isBuiltin, registerHooks } from "node:module";
import { isAbsolute, relative, sep } from "node:path";

// This process has a dedicated stdin/stdout pair. Never expose an exception,
// SDK failure or raw frame through Node's default exception reporter.
function fail(): never {
  process.exit(1);
}

process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);
process.stdout.on("error", fail);

async function main() {
  const env = { ...process.env };
  for (const name of Object.keys(process.env)) {
    if (name.toLowerCase() !== "systemroot") delete process.env[name];
  }
  // Node can otherwise resolve even a transitive dependency in an ancestor's
  // node_modules when the installation is incomplete. Install before Pi loads.
  const root = realpathSync(new URL("../", import.meta.url));
  registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (isBuiltin(result.url)) return result;
      if (!result.url.startsWith("file:")) fail();
      const path = relative(root, realpathSync(new URL(result.url)));
      if (isAbsolute(path) || path === ".." || path.startsWith(".." + sep)) fail();
      return result;
    },
  });
  const { emitEvent, receive } = await import("./transport.js");
  const { createSidecarRuntime } = await import("./runtime.js");
  const runtime = createSidecarRuntime({ env, emit: emitEvent });
  try {
    await receive(process.stdin, runtime.dispatch);
  } finally {
    runtime.shutdown();
  }
}

void main().catch(fail);
