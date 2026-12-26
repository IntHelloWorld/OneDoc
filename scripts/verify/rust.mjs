import { readdirSync } from "node:fs";
import { join } from "node:path";

// Reverse dependencies of the library's top-level modules. Keep test-only
// imports separate: a module using a compiler helper in tests does not make
// the compiler a runtime dependency of every caller of that module.
const consumers = {
  commands: [],
  docx_compiler: ["docx_patcher", "pdf_exporter", "render_service", "workspace", "commands"],
  docx_inspector: ["render_service", "workspace", "commands"],
  docx_patcher: ["commands"],
  font_checker: ["commands"],
  numbering: ["docx_compiler", "docx_inspector", "docx_patcher", "pdf_exporter", "render_service"],
  od_format: ["docx_patcher", "pdf_exporter", "render_service", "workspace", "commands"],
  ooxml: ["docx_compiler", "docx_inspector", "docx_patcher", "template_pkg", "render_service"],
  pdf_exporter: ["commands"],
  pdf_reader: ["render_service", "workspace", "commands"],
  pi_sidecar: ["commands"],
  recovery: ["commands"],
  render_service: ["commands"],
  style_store: ["docx_compiler", "od_format", "render_service", "workspace", "commands"],
  template_pkg: ["docx_compiler", "docx_inspector", "docx_patcher", "od_format", "render_service", "commands"],
  workspace: ["commands"],
};

const testConsumers = {
  docx_compiler: ["docx_inspector", "od_format", "template_pkg"],
  docx_inspector: ["docx_compiler", "template_pkg"],
  docx_patcher: ["template_pkg"],
  numbering: ["od_format"],
  od_format: ["template_pkg"],
  style_store: ["docx_inspector", "docx_patcher", "pdf_exporter", "template_pkg"],
  template_pkg: ["pdf_exporter"],
};

// Cargo test binaries do not share libtest's module names. Include the
// dependencies of tests/common as well as each binary's own imports.
const binaries = {
  docx_compiler_golden: ["docx_compiler", "template_pkg", "style_store"],
  docx_inspector_golden: ["docx_inspector", "docx_compiler", "style_store"],
  docx_patcher_golden: ["docx_patcher", "docx_inspector", "style_store"],
  inline_math: ["docx_compiler", "docx_inspector", "od_format", "style_store"],
  ipc_contract: ["commands", "docx_inspector", "font_checker", "pdf_exporter", "pi_sidecar",
    "recovery", "render_service", "workspace"],
  multi_body: ["od_format"],
  numbering_fixtures_contract: ["numbering"],
  odxml_fixtures: ["od_format", "workspace", "style_store"],
  superscript: ["docx_compiler", "docx_inspector", "od_format", "style_store"],
};

const pairs = {
  multi_body: "tests/contracts/multiBody.golden.test.ts",
  ipc_contract: "tests/contracts/ipcContract.golden.test.ts",
  numbering_fixtures_contract: "tests/contracts/headingNumbering.golden.test.ts",
  odxml_fixtures: "tests/contracts/odxmlFixtures.golden.test.ts",
  inline_math: "tests/contracts/inlineMath.test.ts",
  superscript: "src/lib/odxml/__tests__/superscript.test.ts",
};
const style = "tests/contracts/styleOverrides.golden.test.ts";
const studio = "tests/contracts/studioE11Contract.test.ts";
const writing = "tests/contracts/writingPolicy.test.ts";

export function selectRust(paths, root = process.cwd()) {
  const affected = new Set();
  const filters = new Set();
  const targets = new Set();
  const vitest = new Set();
  let full = false;
  let allRust = false;

  for (const path of paths) {
    if (path.startsWith("src-tauri/src/") && path.endsWith(".rs")) {
      const name = path.split("/")[2].replace(/(?:_tests)?\.rs$/, "");
      const unit = /(?:\/tests\/|[\/_]tests\.rs$)/.test(path);
      if (unit && (Object.hasOwn(consumers, name) || name === "models" || name === "common")) {
        filters.add(name + "::");
      } else if (Object.hasOwn(consumers, name)) {
        affected.add(name);
      } else {
        // Common utilities, models, entry points and new modules affect the whole stack.
        full = true;
      }
      continue;
    }

    const binary = /^src-tauri\/tests\/(\w+)\.rs$/.exec(path);
    if (binary) targets.add(binary[1]);
    else if (path === "src-tauri/tests/common/ipc_builders.rs") targets.add("ipc_contract");
    else if (path === "src-tauri/tests/common/docx_inspector_builders.rs") targets.add("docx_inspector_golden");
    else if (path.startsWith("src-tauri/tests/common/")) allRust = true;
    else if (path.startsWith("src-tauri/tests/fixtures/ipc/")) {
      targets.add("ipc_contract");
      if (path.endsWith("/style_profile.json")) filters.add("template_pkg::");
      if (path.endsWith("/od_package_payload.json")) {
        vitest.add("src/store/__tests__/useAppStore.characterization.test.ts");
      }
    } else if (path.startsWith("src-tauri/tests/fixtures/numbering/")) {
      targets.add("numbering_fixtures_contract");
    } else if (path.startsWith("src-tauri/tests/fixtures/odxml/")) {
      if (path.includes("/odxml/multi-body/")) {
        targets.add("multi_body");
      } else if (path.endsWith("/inline-math.json")) {
        targets.add("inline_math");
        filters.add("models::inline_math::");
      } else targets.add("odxml_fixtures");
    } else if (path.startsWith("src-tauri/")) full = true;

    // Mirror the shared tests even when only the TypeScript half changed.
    for (const [target, test] of Object.entries(pairs)) {
      if (path === test) targets.add(target);
    }
    if (path.includes("/__tests__/")) continue;
    if (/^src\/(lib\/tauri|types)\//.test(path)) targets.add("ipc_contract");
    if (path.startsWith("src/lib/numbering/")) targets.add("numbering_fixtures_contract");
    if (/^src\/lib\/(odxml\/|imagePolicy\.ts$|headingRuns\.ts$|tableGrid\.ts$)/.test(path)) {
      targets.add("odxml_fixtures");
      targets.add("multi_body");
    }
    if (/^src\/lib\/(multiBodyPolicy|writingFields|writingPolicy)\.ts$/.test(path)) {
      targets.add("multi_body");
    }
    if (path === "src/lib/inlineMath.ts" || path === pairs.inline_math) {
      targets.add("inline_math");
      filters.add("models::inline_math::");
    }
    if (path === style || /^src\/(lib\/(style|crypto)\/|presets\/stylePresets\.ts$|types\/style\.ts$)/.test(path)) {
      filters.add("style_store::");
      vitest.add(style);
    }
    if (path === studio || /^src\/(types\/studio|lib\/tauri\/studioApi)/.test(path)) {
      filters.add("commands::");
      vitest.add(studio);
    }
    if (path === writing || /^src\/lib\/writing(Fields|Policy)\.ts$/.test(path)) {
      filters.add("models::");
      filters.add("commands::");
      vitest.add(writing);
    }
  }

  // Set iteration visits newly added consumers until the graph is closed.
  for (const name of affected) {
    for (const caller of consumers[name]) affected.add(caller);
    if (name !== "ooxml") filters.add(name + "::");
    for (const caller of testConsumers[name] ?? []) filters.add(caller + "::");
  }
  if (affected.size) {
    for (const file of readdirSync(join(root, "src-tauri/tests"))) {
      if (!file.endsWith(".rs")) continue;
      const target = file.slice(0, -3);
      // Run new test binaries until their coverage is classified.
      if (!/^\w+$/.test(target)) allRust = true;
      else if (!Object.hasOwn(binaries, target) || binaries[target].some(name => affected.has(name))) {
        targets.add(target);
      }
    }
    if (affected.has("style_store")) vitest.add(style);
    if (affected.has("template_pkg") || affected.has("od_format")) vitest.add(writing);
    if (affected.has("commands")) vitest.add(studio);
  }
  for (const [target, test] of Object.entries(pairs)) {
    if (allRust || targets.has(target)) vitest.add(test);
  }
  return {
    full, allRust,
    filters: allRust ? [] : [...filters].sort(),
    targets: allRust ? [] : [...targets].sort(),
    vitest: [...vitest].sort(),
  };
}
