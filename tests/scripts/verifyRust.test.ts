import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { selectRust } from "../../scripts/verify/rust.mjs";

const empty = { full: false, allRust: false, filters: [], targets: [], vitest: [] };

describe("native test selection", () => {
  it("ignores independent frontend work and keeps unit-only changes inside the owning module", () => {
    expect(selectRust(["src/components/style-studio/DirectStyleActions.tsx"])).toEqual(empty);
    expect(selectRust([
      "src-tauri/src/docx_compiler/tests/picture_tests.rs",
      "src-tauri/src/docx_compiler/tests/helpers.rs",
      "src-tauri/src/pdf_reader_tests.rs",
      "src-tauri/src/commands/template_studio_capture_tests.rs",
    ])).toEqual({ ...empty, filters: ["commands::", "docx_compiler::", "pdf_reader::"] });
  });

  it("follows production dependencies transitively and includes test-only users", () => {
    const c = selectRust(["src-tauri/src/docx_compiler/body_emitter.rs"]);
    expect(c.full || c.allRust).toBe(false);
    expect(c.filters).toEqual(expect.arrayContaining([
      "docx_compiler::", "docx_patcher::", "commands::", "render_service::", "od_format::",
    ]));
    expect(c.targets).toEqual(expect.arrayContaining([
      "docx_compiler_golden", "docx_inspector_golden", "docx_patcher_golden",
    ]));
    expect(c.filters).not.toContain("recovery::");
    expect(c.targets).not.toContain("numbering_fixtures_contract");
    const xml = selectRust(["src-tauri/src/ooxml/mod.rs"]);
    expect(xml.filters).toContain("template_pkg::");
    expect(xml.filters).toContain("workspace::");
  });

  it("pairs the shared contracts in both directions without duplicate invocations", () => {
    for (const [rust, front, fixture, bin, test] of [
      ["numbering/plan.rs", "numbering/planner.ts", "numbering/cross_references.json",
        "numbering_fixtures_contract", "headingNumbering.golden"],
      ["od_format/xml_writer.rs", "odxml/serializer.ts", "odxml/doc/03-empty-fields-omitted.in.xml",
        "odxml_fixtures", "odxmlFixtures.golden"],
      ["od_format/multi_body.rs", "multiBodyPolicy.ts", "odxml/multi-body/canonical.xml",
        "multi_body", "multiBody.golden"],
      ["recovery.rs", "tauri/recoveryApi.ts", "ipc/recovery_draft.json",
        "ipc_contract", "ipcContract.golden"],
    ]) {
      const contract = `tests/contracts/${test}.test.ts`;
      const paths = [
        `src-tauri/src/${rust}`, `src/lib/${front}`, `src-tauri/tests/fixtures/${fixture}`,
        `src-tauri/tests/${bin}.rs`, contract,
      ];
      for (const change of [...paths.map(path => [path]), paths]) {
        const result = selectRust(change);
        expect(result.full || result.allRust).toBe(false);
        expect(result.targets.filter((name: string) => name === bin)).toEqual([bin]);
        expect(result.vitest.filter((name: string) => name === contract)).toEqual([contract]);
      }
    }
  });

  it("covers readers outside the usual fixture pair", () => {
    const math = selectRust(["src-tauri/tests/fixtures/odxml/inline-math.json"]);
    expect(math.filters).toContain("models::inline_math::");
    expect(math.targets).toContain("inline_math");
    expect(math.vitest).toContain("tests/contracts/inlineMath.test.ts");
    const ipc = selectRust([
      "src-tauri/tests/fixtures/ipc/style_profile.json",
      "src-tauri/tests/fixtures/ipc/od_package_payload.json",
    ]);
    expect(ipc.filters).toContain("template_pkg::");
    expect(ipc.vitest).toContain("src/store/__tests__/useAppStore.characterization.test.ts");
    const style = selectRust(["src/lib/style/overrides.ts"]);
    expect(style.filters).toEqual(["style_store::"]);
    expect(style.vitest).toEqual(["tests/contracts/styleOverrides.golden.test.ts"]);
  });

  it("broadens shared native test changes and escalates risky or unrecognized inputs", () => {
    const common = selectRust(["src-tauri/tests/common/mod.rs", "src-tauri/src/recovery.rs"]);
    expect(common.allRust).toBe(true);
    expect(common.filters).toEqual([]);
    expect(common.targets).toEqual([]);
    for (const path of ["Cargo.toml", "Cargo.lock", "src/lib.rs", "src/main.rs",
      "src/common/fs_io.rs", "src/models/document.rs", "src/unclassified/mod.rs", "tests/fixtures/new/file"]) {
      expect(selectRust(["src-tauri/" + path]).full).toBe(true);
    }
  });

  it("keeps filters aligned with registered modules and their crate imports", () => {
    const lib = readFileSync("src-tauri/src/lib.rs", "utf8");
    const routes = new Map<string, { filters: string[], targets: string[] }>();
    for (const [, name] of lib.matchAll(/^pub mod (\w+);/gm)) {
      if (name === "models" || name === "common") continue;
      const base = "src-tauri/src/" + name;
      const file = existsSync(base + ".rs") ? base + ".rs" : base + "/mod.rs";
      const result = selectRust([file]);
      expect(result.full, file).toBe(false);
      expect(result.filters.length, file).toBeGreaterThan(0);
      for (const test of result.vitest) expect(existsSync(test), test).toBe(true);
      routes.set(name, result);
    }
    // Audit direct crate::name and crate::{a, b} imports here, so the fast
    // path does not need to read every Rust source file on each invocation.
    const src = "src-tauri/src";
    for (const path of readdirSync(src, { recursive: true, encoding: "utf8" })) {
      if (!path.endsWith(".rs")) continue;
      const owner = path.split(sep)[0].replace(/(?:_tests)?\.rs$/, "");
      if (!routes.has(owner) || owner === "ooxml") continue;
      const text = readFileSync(join(src, path), "utf8");
      for (const [, group] of text.matchAll(/\bcrate::(\w+|\{[^}]*\})/g)) {
        for (const dep of group.replace(/[{}]/g, "").split(",")) {
          const source = dep.trim().split(/[:\s]/)[0];
          if (!routes.has(source)) continue;
          expect(routes.get(source)?.filters, `${source} used in ${path}`).toContain(owner + "::");
        }
      }
    }
    for (const file of readdirSync("src-tauri/tests")) {
      if (!file.endsWith(".rs")) continue;
      const text = readFileSync(join("src-tauri/tests", file), "utf8");
      for (const [, source] of text.matchAll(/\bonedoc_lib::(\w+)/g)) {
        if (!routes.has(source)) continue;
        expect(routes.get(source)?.targets, `${source} used in ${file}`).toContain(file.slice(0, -3));
      }
    }
  });
});
