import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALLOWLIST,
  DEFAULT_MAX_LINES,
  EXCLUDE_DIRS,
  EXCLUDE_REL_DIRS,
  SCAN_EXTENSIONS,
  checkFileSizes,
  countPhysicalLines,
  isTestFilePath,
  parseArgs,
} from "../../scripts/check-file-size.mjs";

const SCRIPT_ABS = path.resolve(process.cwd(), "scripts", "check-file-size.mjs");

function makeLines(count, eol = "\n", trailing = true) {
  if (count === 0) return "";
  const body = Array.from({ length: count }, (_, idx) => `line ${idx + 1}`).join(eol);
  return trailing ? `${body}${eol}` : body;
}

function withTempRepo(files, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-file-size-"));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const absPath = path.join(root, relPath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, "utf8");
    }
    return fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe("scripts/check-file-size.mjs", () => {
  it("counts physical lines accurately for empty, LF/CRLF, and trailing-newline files", () => {
    expect(countPhysicalLines("")).toBe(0);
    expect(countPhysicalLines("single")).toBe(1);
    expect(countPhysicalLines("single\n")).toBe(1);
    expect(countPhysicalLines("single\r\n")).toBe(1);
    expect(countPhysicalLines("\n")).toBe(1);
    expect(countPhysicalLines("a\nb")).toBe(2);
    expect(countPhysicalLines("a\nb\n")).toBe(2);
    expect(countPhysicalLines("a\r\nb\r\n")).toBe(2);
    expect(countPhysicalLines("a\nb\n\n")).toBe(3);
    expect(countPhysicalLines(makeLines(800, "\n", true))).toBe(800);
    expect(countPhysicalLines(makeLines(800, "\r\n", false))).toBe(800);
  });

  it("passes at exactly 800 lines across all scanned extensions and fails at 801 lines", () => {
    const exactLimitFiles: Record<string, string> = {};
    for (const ext of SCAN_EXTENSIONS) {
      exactLimitFiles[`src/exact${ext}`] = makeLines(800);
    }
    exactLimitFiles["docs/ignored.md"] = makeLines(1200);
    exactLimitFiles["data/ignored.json"] = makeLines(1200);

    withTempRepo(exactLimitFiles, (root) => {
      const res = checkFileSizes({ rootDir: root, allowlist: [] });
      expect(res.ok).toBe(true);
      expect(res.scannedCount).toBe(SCAN_EXTENSIONS.length);
      expect(res.violations).toEqual([]);
      expect(res.allowlistErrors).toEqual([]);
    });

    withTempRepo(
      {
        "src/ok.ts": makeLines(800),
        "src/tooBig.ts": makeLines(801),
        "src-tauri/src/alsoBig.rs": makeLines(805),
      },
      (root) => {
        const res = checkFileSizes({ rootDir: root, allowlist: [] });
        expect(res.ok).toBe(false);
        expect(res.violations).toEqual([
          {
            path: "src-tauri/src/alsoBig.rs",
            lines: 805,
            maxLines: 800,
            allowlisted: false,
          },
          {
            path: "src/tooBig.ts",
            lines: 801,
            maxLines: 800,
            allowlisted: false,
          },
        ]);
      }
    );
  });

  it("excludes build/vendor directories and exact src-tauri/tests/fixtures without skipping other fixtures/", () => {
    const files: Record<string, string> = {
      "src/small.ts": makeLines(10),
    };
    for (const dir of EXCLUDE_DIRS) {
      files[`${dir}/huge.ts`] = makeLines(1500);
      files[`nested/${dir}/huge.rs`] = makeLines(1500);
    }
    for (const relDir of EXCLUDE_REL_DIRS) {
      files[`${relDir}/odxml/sample.ts`] = makeLines(1500);
    }

    withTempRepo(files, (root) => {
      const res = checkFileSizes({ rootDir: root, allowlist: [] });
      expect(res.ok).toBe(true);
      expect(res.scannedCount).toBe(1);
      expect(res.files.map((f) => f.path)).toEqual(["src/small.ts"]);
    });

    withTempRepo(
      {
        "src-tauri/tests/fixtures/huge.ts": makeLines(1200),
        "src/fixtures/huge.ts": makeLines(801),
      },
      (root) => {
        const res = checkFileSizes({ rootDir: root, allowlist: [] });
        expect(res.ok).toBe(false);
        expect(res.violations.map((v) => v.path)).toEqual(["src/fixtures/huge.ts"]);
      }
    );
  });

  it("identifies all prohibited test path patterns across POSIX and Windows paths", () => {
    expect(isTestFilePath("src/components/__tests__/foo.tsx")).toBe(true);
    expect(isTestFilePath("src\\lib\\odxml\\__tests__\\helpers\\builder.ts")).toBe(true);
    expect(isTestFilePath("src/foo.test.ts")).toBe(true);
    expect(isTestFilePath("src/foo.spec.ts")).toBe(true);
    expect(isTestFilePath("tests/scripts/check-file-size.test.ts")).toBe(true);
    expect(isTestFilePath("tests/setup/fixtureIo.mjs")).toBe(true);
    expect(isTestFilePath("agent-sidecar/test/helpers/rpcSmokeHarness.mjs")).toBe(true);
    expect(isTestFilePath("src-tauri/tests/ipc_contract.rs")).toBe(true);
    expect(isTestFilePath("src-tauri/src/style_store/tests.rs")).toBe(true);
    expect(isTestFilePath("src-tauri/src/workspace/watcher_tests.rs")).toBe(true);

    expect(isTestFilePath("src/presets/stylePresets.ts")).toBe(false);
    expect(isTestFilePath("src/lib/testHelperUtils.ts")).toBe(false);
    expect(isTestFilePath("src-tauri/src/style_store/mod.rs")).toBe(false);
  });

  it("allows valid declarative-data-table allowlist entries within maxLines and rejects exceeding maxLines", () => {
    const allowlist = [
      {
        path: "src/presets/stylePresets.ts",
        maxLines: 900,
        category: "declarative-data-table",
        reason: "Pure declarative style table.",
      },
    ];

    withTempRepo(
      {
        "src/presets/stylePresets.ts": makeLines(850),
        "src/regular.ts": makeLines(100),
      },
      (root) => {
        const res = checkFileSizes({ rootDir: root, allowlist });
        expect(res.ok).toBe(true);
        expect(res.violations).toEqual([]);
        expect(res.allowlistErrors).toEqual([]);
        expect(res.allowlistedFiles).toEqual([
          {
            path: "src/presets/stylePresets.ts",
            lines: 850,
            maxLines: 900,
            allowlisted: true,
            category: "declarative-data-table",
            reason: "Pure declarative style table.",
          },
        ]);
      }
    );

    withTempRepo(
      {
        "src/presets/stylePresets.ts": makeLines(901),
      },
      (root) => {
        const res = checkFileSizes({ rootDir: root, allowlist });
        expect(res.ok).toBe(false);
        expect(res.allowlistErrors).toEqual([]);
        expect(res.violations).toEqual([
          {
            path: "src/presets/stylePresets.ts",
            lines: 901,
            maxLines: 900,
            allowlisted: true,
            category: "declarative-data-table",
            reason: "Pure declarative style table.",
          },
        ]);
      }
    );
  });

  it("rejects stale, missing, test-file, and schema-invalid allowlist entries", () => {
    withTempRepo(
      {
        "src/shrunk.ts": makeLines(800),
      },
      (root) => {
        const res = checkFileSizes({
          rootDir: root,
          allowlist: [
            {
              path: "src/shrunk.ts",
              maxLines: 900,
              category: "declarative-data-table",
              reason: "Should be removed once <= 800.",
            },
          ],
        });
        expect(res.ok).toBe(false);
        expect(res.allowlistErrors).toHaveLength(1);
        expect(res.allowlistErrors[0]).toMatch(/Stale allowlist entry/i);
      }
    );

    withTempRepo(
      {
        "src/ok.ts": makeLines(10),
      },
      (root) => {
        const res = checkFileSizes({
          rootDir: root,
          allowlist: [
            {
              path: "src/missing.ts",
              maxLines: 900,
              category: "declarative-data-table",
              reason: "Missing file.",
            },
          ],
        });
        expect(res.ok).toBe(false);
        expect(res.allowlistErrors[0]).toMatch(/does not exist on disk/i);
      }
    );

    withTempRepo(
      {
        "src/components/__tests__/big.test.tsx": makeLines(820),
        "tests/contracts/big.test.ts": makeLines(820),
        "agent-sidecar/test/unit/big.test.mjs": makeLines(820),
        "src-tauri/src/foo/tests.rs": makeLines(820),
        "src-tauri/src/foo/bar_tests.rs": makeLines(820),
        "src/badSchema.ts": makeLines(820),
      },
      (root) => {
        const res = checkFileSizes({
          rootDir: root,
          allowlist: [
            {
              path: "src/components/__tests__/big.test.tsx",
              maxLines: 900,
              category: "declarative-data-table",
              reason: "Attempted test exemption.",
            },
            {
              path: "tests/contracts/big.test.ts",
              maxLines: 900,
              category: "declarative-data-table",
              reason: "Attempted test exemption.",
            },
            {
              path: "agent-sidecar/test/unit/big.test.mjs",
              maxLines: 900,
              category: "declarative-data-table",
              reason: "Attempted test exemption.",
            },
            {
              path: "src-tauri/src/foo/tests.rs",
              maxLines: 900,
              category: "declarative-data-table",
              reason: "Attempted test exemption.",
            },
            {
              path: "src-tauri/src/foo/bar_tests.rs",
              maxLines: 900,
              category: "declarative-data-table",
              reason: "Attempted test exemption.",
            },
            {
              path: "src/badSchema.ts",
              maxLines: 800,
              category: "business-logic",
              reason: "   ",
            },
          ],
        });
        expect(res.ok).toBe(false);
        expect(res.violations).toHaveLength(6);
        expect(res.allowlistErrors.some((e) => e.includes("test file path"))).toBe(true);
        expect(res.allowlistErrors.some((e) => e.includes("invalid category"))).toBe(true);
        expect(res.allowlistErrors.some((e) => e.includes("non-empty reason"))).toBe(true);
        expect(res.allowlistErrors.some((e) => e.includes("invalid maxLines"))).toBe(true);
      }
    );

    withTempRepo(
      {
        "src/presets/stylePresets.ts": makeLines(815),
      },
      (root) => {
        const res = checkFileSizes({
          rootDir: root,
          allowlist: [
            {
              path: "../outside.ts",
              maxLines: 900,
              category: "declarative-data-table",
              reason: "Escaping path.",
            },
            {
              path: "src/presets/stylePresets.ts",
              maxLines: 900,
              category: "declarative-data-table",
              reason: "First entry.",
            },
            {
              path: "src/presets/stylePresets.ts",
              maxLines: 900,
              category: "declarative-data-table",
              reason: "Duplicate entry.",
            },
          ],
        });
        expect(res.ok).toBe(false);
        expect(res.allowlistErrors.some((e) => e.includes("stay inside repository root"))).toBe(true);
        expect(res.allowlistErrors.some((e) => e.includes("Duplicate allowlist entry"))).toBe(true);
      }
    );
  });

  it("parses CLI arguments and executes CLI cleanly with --top and error exits", () => {
    expect(parseArgs([])).toEqual({ top: null, help: false });
    expect(parseArgs(["--top"])).toEqual({ top: 20, help: false });
    expect(parseArgs(["--top", "5"])).toEqual({ top: 5, help: false });
    expect(parseArgs(["--top=12"])).toEqual({ top: 12, help: false });
    expect(() => parseArgs(["--top", "0"])).toThrow();
    expect(() => parseArgs(["--unknown"])).toThrow();

    const runTop5 = spawnSync(process.execPath, [SCRIPT_ABS, "--top", "5"], {
      cwd: process.cwd(),
      encoding: "utf8",
    });
    expect(runTop5.status).toBe(0);
    expect(runTop5.stdout).toContain("[check-file-size] Top 5 largest scanned files");
    expect(runTop5.stdout).toContain("[check-file-size] PASS:");

    const runTopDefault = spawnSync(process.execPath, [SCRIPT_ABS, "--top"], {
      cwd: process.cwd(),
      encoding: "utf8",
    });
    expect(runTopDefault.status).toBe(0);
    expect(runTopDefault.stdout).toContain("[check-file-size] Top 20 largest scanned files");

    const runBad = spawnSync(process.execPath, [SCRIPT_ABS, "--unknown"], {
      cwd: process.cwd(),
      encoding: "utf8",
    });
    expect(runBad.status).toBe(1);
    expect(runBad.stderr).toContain("[check-file-size] ERROR:");
  });

  it("passes on the real repository with zero violations and only stylePresets.ts allowlisted", () => {
    expect(DEFAULT_MAX_LINES).toBe(800);
    expect(ALLOWLIST).toEqual([
      {
        path: "src/presets/stylePresets.ts",
        maxLines: 900,
        category: "declarative-data-table",
        reason:
          "Pure declarative built-in style preset table intentionally kept whole per AGENTS.md.",
      },
    ]);

    const res = checkFileSizes();
    expect(res.ok).toBe(true);
    expect(res.violations).toEqual([]);
    expect(res.allowlistErrors).toEqual([]);
    expect(res.allowlistedFiles.map((f) => f.path)).toEqual([
      "src/presets/stylePresets.ts",
    ]);
    expect(res.scannedCount).toBeGreaterThanOrEqual(400);
  });
});
