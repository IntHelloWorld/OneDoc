import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { runStage, verifyFull } from "./verify/full.mjs";

function execute([tool, ...args]) {
  if (tool === "npm") {
    runStage(args[1]);
    return;
  }
  const checkFilters = tool === "cargo" && args.includes("--lib");
  const result = spawnSync(tool === "node" ? process.execPath : tool, args, {
    stdio: checkFilters ? ["inherit", "pipe", "inherit"] : "inherit",
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (checkFilters && result.stdout) process.stdout.write(result.stdout);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(tool + " failed (" + (result.signal ?? result.status) + ")");
  if (checkFilters) {
    const filters = args.slice(args.indexOf("--") + 1);
    // libtest accepts a misspelled or obsolete substring and exits successfully.
    if (!filters.every((filter) => result.stdout.includes("test " + filter))) {
      console.warn("[verify] Unmatched Rust module. Running all Cargo tests.");
      runStage("test:rust");
      return "all-cargo";
    }
  }
}

async function changed(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { base: { type: "string" }, "dry-run": { type: "boolean" } },
  });
  const { changes, planChanges } = await import("./verify/changed.mjs");
  const root = process.cwd();
  const { paths, ref, base } = changes(root, values.base);
  console.log("[verify] " + ref + " (" + base + "), including local changes: " + paths.length + " files");
  if (paths.length === 0) {
    console.log("[verify] No changes. No tests executed.");
    return;
  }
  const plan = planChanges(paths, root);
  if (plan.full) console.log("[verify] Full verification required: " + plan.full);
  if (plan.broadened) console.log("[verify] All Vitest suites: no mapped test for " + plan.broadened);
  if (plan.desktop) console.log("[verify] Check the affected desktop journey separately (Tier 1).");
  const commands = [["git", "diff", "--check", base, "--"], ["git", "diff", "--cached", "--check"], ...plan.commands];
  let allCargo = false;
  for (const command of commands) {
    if (allCargo && command[0] === "cargo") continue;
    console.log("  > " + command.join(" "));
    if (!values["dry-run"] && execute(command) === "all-cargo") allCargo = true;
  }
  console.log(values["dry-run"] ? "[verify] Preview only. No gates executed." :
    plan.full ? "[verify] Full verification passed." : "[verify] Targeted checks passed. Full gate still required for landing.");
}

try {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "changed") await changed(args);
  else if (mode === "full") {
    const { values } = parseArgs({ args, options: { reuse: { type: "boolean" } } });
    verifyFull({ reuse: values.reuse });
  } else throw new Error("Use npm run verify or npm run verify:changed.");
} catch (error) {
  console.error("[verify] " + error.message);
  process.exitCode = 1;
}
