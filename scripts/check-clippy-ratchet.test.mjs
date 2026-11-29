import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildSummaryFromWarnings,
  compareAgainstBaseline,
  normalizeComparePath,
  normalizeFileKey,
  parseClippyOutput,
  validateBaseline,
} from "./check-clippy-ratchet.mjs";

const WIN_MANIFEST = "E:\\Projects\\OneDoc\\src-tauri\\Cargo.toml";
const WIN_CRATE_DIR = "E:\\Projects\\OneDoc\\src-tauri";

function artifactLine(overrides = {}) {
  return JSON.stringify({
    reason: "compiler-artifact",
    manifest_path: WIN_MANIFEST,
    target: { name: "onedoc_lib", kind: ["staticlib", "cdylib", "rlib"] },
    profile: { test: false },
    fresh: true,
    ...overrides,
  });
}

function warningLine(overrides = {}) {
  return JSON.stringify({
    reason: "compiler-message",
    manifest_path: WIN_MANIFEST,
    message: {
      level: "warning",
      code: { code: "clippy::let_and_return" },
      message: "returning the result of a `let` binding from a block",
      spans: [
        {
          file_name: "src\\docx_compiler.rs",
          line_start: 146,
          column_start: 5,
          is_primary: true,
        },
      ],
    },
    ...overrides,
  });
}

function buildFinishedLine(success = true) {
  return JSON.stringify({ reason: "build-finished", success });
}

function validTargetPreamble() {
  return [
    artifactLine({ profile: { test: false } }),
    artifactLine({ profile: { test: true } }),
    artifactLine({
      target: { name: "onedoc", kind: ["bin"] },
      profile: { test: false },
    }),
  ];
}

test("rejects exit 0 with empty stdout", () => {
  assert.throws(
    () =>
      parseClippyOutput("", {
        manifestPath: WIN_MANIFEST,
        crateDir: WIN_CRATE_DIR,
        platform: "win32",
        exitStatus: 0,
      }),
    /missing `build-finished`/
  );
});

test("rejects exit 0 when build-finished reports success: false", () => {
  const stdout = [...validTargetPreamble(), buildFinishedLine(false)].join("\n");
  assert.throws(
    () =>
      parseClippyOutput(stdout, {
        manifestPath: WIN_MANIFEST,
        crateDir: WIN_CRATE_DIR,
        platform: "win32",
        exitStatus: 0,
      }),
    /success: false/
  );
});

test("rejects when a later build-finished is true after an earlier success: false", () => {
  const stdout = [
    ...validTargetPreamble(),
    buildFinishedLine(false),
    buildFinishedLine(true),
  ].join("\n");
  assert.throws(
    () =>
      parseClippyOutput(stdout, {
        manifestPath: WIN_MANIFEST,
        crateDir: WIN_CRATE_DIR,
        platform: "win32",
        exitStatus: 0,
      }),
    /success: false/
  );
});

test("rejects when manifest filter matches zero target crate artifacts", () => {
  const stdout = [
    artifactLine({ manifest_path: "C:\\other\\Cargo.toml" }),
    buildFinishedLine(true),
  ].join("\n");
  assert.throws(
    () =>
      parseClippyOutput(stdout, {
        manifestPath: WIN_MANIFEST,
        crateDir: WIN_CRATE_DIR,
        platform: "win32",
        exitStatus: 0,
      }),
    /did not emit expected target crate artifacts/
  );
});

test("rejects when only custom-build or single lib target was checked", () => {
  const customOnly = [
    artifactLine({
      target: { name: "build-script-build", kind: ["custom-build"] },
      profile: { test: false },
    }),
    buildFinishedLine(true),
  ].join("\n");
  assert.throws(
    () =>
      parseClippyOutput(customOnly, {
        manifestPath: WIN_MANIFEST,
        crateDir: WIN_CRATE_DIR,
        platform: "win32",
        exitStatus: 0,
      }),
    /did not emit expected target crate artifacts/
  );

  const missingTestLib = [
    artifactLine({ profile: { test: false } }),
    buildFinishedLine(true),
  ].join("\n");
  assert.throws(
    () =>
      parseClippyOutput(missingTestLib, {
        manifestPath: WIN_MANIFEST,
        crateDir: WIN_CRATE_DIR,
        platform: "win32",
        exitStatus: 0,
      }),
    /libTest=false/
  );
});

test("rejects compiler-message missing manifest_path", () => {
  const stdout = [
    ...validTargetPreamble(),
    JSON.stringify({
      reason: "compiler-message",
      message: {
        level: "warning",
        code: { code: "dead_code" },
        message: "unused fn",
        spans: [
          {
            file_name: "src/lib.rs",
            line_start: 1,
            column_start: 1,
            is_primary: true,
          },
        ],
      },
    }),
    buildFinishedLine(true),
  ].join("\n");

  assert.throws(
    () =>
      parseClippyOutput(stdout, {
        manifestPath: WIN_MANIFEST,
        crateDir: WIN_CRATE_DIR,
        platform: "win32",
        exitStatus: 0,
      }),
    /compiler-message missing manifest_path/
  );
});

test("rejects non-JSON stdout lines and compiler error diagnostics", () => {
  assert.throws(
    () =>
      parseClippyOutput("not valid json\n" + buildFinishedLine(true), {
        manifestPath: WIN_MANIFEST,
        crateDir: WIN_CRATE_DIR,
        platform: "win32",
        exitStatus: 0,
      }),
    /Unexpected non-JSON line/
  );

  const errStdout = [
    ...validTargetPreamble(),
    JSON.stringify({
      reason: "compiler-message",
      manifest_path: WIN_MANIFEST,
      message: {
        level: "error",
        code: { code: "E0308" },
        message: "mismatched types",
        spans: [
          {
            file_name: "src/lib.rs",
            line_start: 10,
            column_start: 2,
            is_primary: true,
          },
        ],
      },
    }),
    buildFinishedLine(true),
  ].join("\n");

  assert.throws(
    () =>
      parseClippyOutput(errStdout, {
        manifestPath: WIN_MANIFEST,
        crateDir: WIN_CRATE_DIR,
        platform: "win32",
        exitStatus: 0,
      }),
    /errors=1/
  );
});

test("deduplicates cross-target warnings, ignores summary lines, and normalizes Windows paths/case", () => {
  const stdout = [
    ...validTargetPreamble(),
    warningLine(),
    // Same warning with absolute verbatim Windows path and different case
    warningLine({
      manifest_path: "\\\\?\\e:\\projects\\onedoc\\src-tauri\\Cargo.toml",
      message: {
        level: "warning",
        code: { code: "clippy::let_and_return" },
        message: "returning the result of a `let` binding from a block",
        spans: [
          {
            file_name: "\\\\?\\E:\\Projects\\OneDoc\\src-tauri\\SRC\\Docx_Compiler.rs",
            line_start: 146,
            column_start: 5,
            is_primary: true,
          },
        ],
      },
    }),
    // External crate warning must be excluded
    warningLine({
      manifest_path: "C:\\Users\\Q\\.cargo\\registry\\src\\foo\\Cargo.toml",
    }),
    // Cargo summary warning with no spans/code must be ignored
    JSON.stringify({
      reason: "compiler-message",
      manifest_path: WIN_MANIFEST,
      message: {
        level: "warning",
        code: null,
        message: "`onedoc` (lib) generated 1 warning",
        spans: [],
      },
    }),
    buildFinishedLine(true),
  ].join("\n");

  const parsed = parseClippyOutput(stdout, {
    manifestPath: WIN_MANIFEST,
    crateDir: WIN_CRATE_DIR,
    platform: "win32",
    exitStatus: 0,
  });

  assert.equal(parsed.total, 1);
  assert.deepEqual(parsed.byFile, { "src/docx_compiler.rs": 1 });
  assert.deepEqual(parsed.byLint, { "clippy::let_and_return": 1 });
  assert.deepEqual(parsed.byFileLint, {
    "src/docx_compiler.rs": { "clippy::let_and_return": 1 },
  });
});

test("normalizeFileKey and normalizeComparePath handle Windows verbatim UNC and relative paths", () => {
  assert.equal(
    normalizeComparePath("\\\\?\\UNC\\server\\share\\OneDoc\\Cargo.toml", "win32"),
    "//server/share/onedoc/cargo.toml"
  );
  assert.equal(
    normalizeFileKey("./src\\Lib.rs", WIN_CRATE_DIR, "win32"),
    "src/lib.rs"
  );
  assert.equal(
    normalizeFileKey(
      "e:\\projects\\onedoc\\src-tauri\\src\\models.rs",
      WIN_CRATE_DIR,
      "win32"
    ),
    "src/models.rs"
  );
  assert.equal(
    normalizeFileKey("/repo/src-tauri/src/MyFile.rs", "/repo/src-tauri", "linux"),
    "src/MyFile.rs"
  );
});

test("validateBaseline rejects inconsistent counts vs warnings list", () => {
  const goodSummary = buildSummaryFromWarnings([
    {
      file: "src/lib.rs",
      line: 10,
      column: 1,
      code: "clippy::collapsible_if",
      message: "collapsible if",
    },
  ]);
  const valid = { schemaVersion: 1, ...goodSummary };
  assert.doesNotThrow(() => validateBaseline(valid, "mem"));

  const tampered = { ...valid, total: 99 };
  assert.throws(
    () => validateBaseline(tampered, "mem"),
    /summary counts do not match warnings list/
  );

  const dupWarning = {
    file: "src/lib.rs",
    line: 10,
    column: 1,
    code: "clippy::collapsible_if",
    message: "collapsible if",
  };
  const duplicated = {
    schemaVersion: 1,
    ...buildSummaryFromWarnings([dupWarning, dupWarning]),
  };
  assert.throws(
    () => validateBaseline(duplicated, "mem"),
    /Duplicate clippy baseline warning/
  );
});

test("compareAgainstBaseline catches cross-file swaps even when total is unchanged", () => {
  const baseline = {
    schemaVersion: 1,
    ...buildSummaryFromWarnings([
      {
        file: "src/a.rs",
        line: 1,
        column: 1,
        code: "clippy::collapsible_if",
        message: "m1",
      },
    ]),
  };
  const current = {
    schemaVersion: 1,
    ...buildSummaryFromWarnings([
      {
        file: "src/b.rs",
        line: 2,
        column: 1,
        code: "clippy::collapsible_if",
        message: "m2",
      },
    ]),
  };

  const { violations } = compareAgainstBaseline(current, baseline);
  assert.ok(violations.length >= 2);
  assert.ok(violations.some((v) => v.includes('File "src/b.rs"')));
  assert.ok(
    violations.some((v) =>
      v.includes('Bucket "src/b.rs" [clippy::collapsible_if]')
    )
  );
});

test("CLI rejects UTF-8 BOM baseline and unknown arguments", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-clippy-test-"));
  try {
    const bomFile = path.join(tmpDir, "bom-baseline.json");
    fs.writeFileSync(bomFile, "\uFEFF{}", "utf8");

    const unknownArg = spawnSync(
      process.execPath,
      ["scripts/check-clippy-ratchet.mjs", "--bogus-flag"],
      { encoding: "utf8" }
    );
    assert.equal(unknownArg.status, 1);
    assert.match(unknownArg.stderr, /Unknown argument/);

    const bomRun = spawnSync(
      process.execPath,
      ["scripts/check-clippy-ratchet.mjs", "--baseline", bomFile],
      { encoding: "utf8" }
    );
    assert.equal(bomRun.status, 1);
    assert.match(bomRun.stderr, /UTF-8 BOM/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
