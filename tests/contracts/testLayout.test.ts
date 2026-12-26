import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import vitestConfig from "../../vitest.config";
import {
  REPO_ROOT,
  readRepoJsonFile,
  readRepoTextFile,
} from "../setup/fixtureIo.mjs";

function toPosixRel(absPath: string): string {
  return path.relative(REPO_ROOT, absPath).replace(/\\/g, "/");
}

function walkFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "target") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFilesRecursive(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function listImmediateEntries(relDir: string): fs.Dirent[] {
  return fs
    .readdirSync(path.join(REPO_ROOT, relDir), { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
}

const SIDECAR_REQUIRED_DIRS = ["integration", "smoke", "unit"] as const;
const SIDECAR_ALLOWED_DIRS = new Set<string>([
  "helpers",
  ...SIDECAR_REQUIRED_DIRS,
]);

function findFrontendSrcLayoutViolations(
  relPaths: string[],
  libSubdirs: string[]
): { candidateCount: number; actualTestCount: number; violations: string[] } {
  const violations: string[] = [];
  const candidateFiles = relPaths.filter((rel) => {
    const base = path.posix.basename(rel);
    return (
      /(^|\/)__tests__\//.test(rel) ||
      /\.(test|spec)\.[^/]+$/.test(base)
    );
  });

  let actualTestCount = 0;

  for (const rel of candidateFiles) {
    const base = path.posix.basename(rel);
    const parentDirName = path.posix.basename(path.posix.dirname(rel));
    const isInHelpers = /(^|\/)__tests__\/helpers\//.test(rel);

    if (isInHelpers) {
      if (rel.startsWith("src/types/")) {
        violations.push(
          `${rel}: type/IPC contract tests and test helpers belong in tests/contracts/ or tests/setup/`
        );
      }
      if (/(^|\/)__tests__\/helpers\/.+\//.test(rel)) {
        violations.push(
          `${rel}: nested subdirectories inside __tests__/helpers/ are forbidden`
        );
      } else if (!/(^|\/)__tests__\/helpers\/[^/]+\.tsx?$/.test(rel)) {
        violations.push(
          `${rel}: __tests__/helpers/ only allows direct *.ts or *.tsx files`
        );
      }
      if (/\.(test|spec)\./i.test(base)) {
        violations.push(
          `${rel}: test/spec files are forbidden inside __tests__/helpers/`
        );
      }
      if (/^(wave\d|pr[-_]?\d)/i.test(base)) {
        violations.push(`${rel}: transient wave/PR naming is forbidden`);
      }
      if (rel.startsWith("src/lib/__tests__/helpers/")) {
        const stem = base.replace(/\.tsx?$/, "").toLowerCase();
        for (const sub of libSubdirs) {
          if (stem === sub || stem.startsWith(sub)) {
            violations.push(
              `${rel}: subsystem helper for "${sub}" belongs in src/lib/${sub}/__tests__/helpers/`
            );
          }
        }
      }
      continue;
    }

    actualTestCount += 1;

    if (!/\.test\.tsx?$/.test(base)) {
      violations.push(`${rel}: must end with .test.ts or .test.tsx`);
    }
    if (parentDirName !== "__tests__") {
      violations.push(`${rel}: must sit directly inside a __tests__/ directory`);
    }
    if (/\.golden\.test\.tsx?$/.test(base)) {
      violations.push(`${rel}: Golden tests belong in tests/contracts/`);
    }
    if (rel.startsWith("src/types/")) {
      violations.push(`${rel}: type/IPC contract tests belong in tests/contracts/`);
    }
    if (/^(wave\d|pr[-_]?\d)/i.test(base)) {
      violations.push(`${rel}: transient wave/PR naming is forbidden`);
    }
    if (rel.startsWith("src/lib/__tests__/")) {
      const stem = base.replace(/\.test\.tsx?$/, "").toLowerCase();
      for (const sub of libSubdirs) {
        if (stem === sub || stem.startsWith(sub)) {
          violations.push(
            `${rel}: subsystem test for "${sub}" belongs in src/lib/${sub}/__tests__/`
          );
        }
      }
    }
  }

  return {
    candidateCount: candidateFiles.length,
    actualTestCount,
    violations,
  };
}

function findIntegrationLayoutViolations(relPaths: string[]): {
  testFileCount: number;
  violations: string[];
} {
  const violations: string[] = [];
  let testFileCount = 0;

  for (const rel of relPaths) {
    const base = path.posix.basename(rel);
    if (rel.startsWith("tests/integration/helpers/")) {
      if (!/^tests\/integration\/helpers\/[^/]+\.mjs$/.test(rel)) {
        violations.push(
          `${rel}: tests/integration/helpers/ only allows direct *.mjs files`
        );
      }
      if (/\.(test|spec)\./i.test(base)) {
        violations.push(
          `${rel}: test/spec files are forbidden inside tests/integration/helpers/`
        );
      }
      continue;
    }

    if (!base.endsWith(".test.mjs")) {
      violations.push(
        `${rel}: integration test files must match *.test.mjs`
      );
      continue;
    }
    testFileCount += 1;
  }

  if (testFileCount === 0) {
    violations.push(
      "tests/integration/: must contain at least one *.test.mjs file"
    );
  }

  return { testFileCount, violations };
}

function findSidecarRootDirViolations(
  entries: ReadonlyArray<{ name: string; isDir: boolean }>
): string[] {
  const violations: string[] = [];
  const presentDirs = new Set<string>();

  for (const entry of entries) {
    if (!entry.isDir) {
      violations.push(`agent-sidecar/test/${entry.name}: loose files at root are forbidden`);
      continue;
    }
    if (!SIDECAR_ALLOWED_DIRS.has(entry.name)) {
      violations.push(
        `agent-sidecar/test/${entry.name}: unexpected directory (allowed: helpers, integration, smoke, unit)`
      );
      continue;
    }
    presentDirs.add(entry.name);
  }

  for (const req of SIDECAR_REQUIRED_DIRS) {
    if (!presentDirs.has(req)) {
      violations.push(`agent-sidecar/test/: missing required directory "${req}"`);
    }
  }

  return violations;
}

function findSidecarHelperLayoutViolations(relPaths: string[]): string[] {
  const violations: string[] = [];
  for (const rel of relPaths) {
    const base = path.posix.basename(rel);
    if (!/^agent-sidecar\/test\/helpers\/[^/]+\.mjs$/.test(rel)) {
      violations.push(
        `${rel}: agent-sidecar/test/helpers/ only allows direct *.mjs files`
      );
    }
    if (/\.(test|spec)\./i.test(base)) {
      violations.push(
        `${rel}: test/spec files are forbidden inside agent-sidecar/test/helpers/`
      );
    }
  }
  return violations;
}

function findSidecarIsolationViolations(rel: string, src: string): string[] {
  const violations: string[] = [];
  if (
    /from\s+["'](?:\.\.\/)+src\//.test(src) ||
    /import\(\s*["'](?:\.\.\/)+src\//.test(src) ||
    /import\s+["'](?:\.\.\/)+src\//.test(src)
  ) {
    violations.push(`${rel}: imports frontend src/`);
  }
  if (
    /from\s+["']esbuild["']/.test(src) ||
    /import\(\s*["']esbuild["']\s*\)/.test(src) ||
    /import\s+["']esbuild["']/.test(src)
  ) {
    violations.push(`${rel}: imports esbuild`);
  }
  return violations;
}

function findRustSrcTestLayoutViolations(relPaths: string[]): string[] {
  const violations: string[] = [];

  for (const rel of relPaths) {
    const base = path.posix.basename(rel);
    const parentDirName = path.posix.basename(path.posix.dirname(rel));

    if (/^src-tauri\/src\/tests\//.test(rel)) {
      violations.push(
        `${rel}: top-level src-tauri/src/tests/ is forbidden (use src-tauri/src/<mod>/tests/)`
      );
      continue;
    }

    if (/^src-tauri\/src\/.+\/tests\//.test(rel)) {
      if (parentDirName !== "tests") {
        violations.push(
          `${rel}: nested subdirectories inside src-tauri/src/<mod>/tests/ are forbidden`
        );
      } else if (!/^(?:mod\.rs|helpers\.rs|.+_tests\.rs)$/.test(base)) {
        violations.push(
          `${rel}: files inside src-tauri/src/<mod>/tests/ must match mod.rs, helpers.rs, or *_tests.rs`
        );
      }
      continue;
    }

    if (base.toLowerCase().includes("test") && !/^(?:tests\.rs|.+_tests\.rs)$/.test(base)) {
      violations.push(
        `${rel}: flat Rust unit test files must be named tests.rs or *_tests.rs`
      );
    }
  }

  return violations;
}

describe("Test directory layout & isolation contract", () => {
  it("enforces frontend src/ co-located __tests__/ placement and naming rules", () => {
    const srcRoot = path.join(REPO_ROOT, "src");
    const libRoot = path.join(srcRoot, "lib");
    const libSubdirs = fs
      .readdirSync(libRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== "__tests__")
      .map((d) => d.name.toLowerCase());

    const srcRelPaths = walkFilesRecursive(srcRoot).map(toPosixRel);
    const { candidateCount, actualTestCount, violations } =
      findFrontendSrcLayoutViolations(srcRelPaths, libSubdirs);

    expect(candidateCount).toBeGreaterThan(0);
    expect(actualTestCount).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it("enforces root tests/ taxonomy (setup, contracts, integration, scripts; zero loose root files)", () => {
    const rootEntries = listImmediateEntries("tests");
    expect(
      rootEntries.map((e) => ({
        name: e.name,
        isDir: e.isDirectory(),
      }))
    ).toEqual([
      { name: "contracts", isDir: true },
      { name: "integration", isDir: true },
      { name: "scripts", isDir: true },
      { name: "setup", isDir: true },
    ]);

    const setupFiles = walkFilesRecursive(path.join(REPO_ROOT, "tests", "setup"));
    expect(setupFiles.length).toBeGreaterThan(0);
    for (const abs of setupFiles) {
      const base = path.basename(abs);
      expect(base).toMatch(/\.(ts|mjs|d\.mts)$/);
      expect(base).not.toMatch(/\.(test|spec)\./);
    }

    const contractFiles = walkFilesRecursive(
      path.join(REPO_ROOT, "tests", "contracts")
    );
    expect(contractFiles.length).toBeGreaterThan(0);
    for (const abs of contractFiles) {
      expect(path.basename(abs)).toMatch(/\.test\.ts$/);
    }

    const integrationRelPaths = walkFilesRecursive(
      path.join(REPO_ROOT, "tests", "integration")
    ).map(toPosixRel);
    const integrationResult = findIntegrationLayoutViolations(integrationRelPaths);
    expect(integrationResult.testFileCount).toBeGreaterThan(0);
    expect(integrationResult.violations).toEqual([]);

    const scriptFiles = walkFilesRecursive(
      path.join(REPO_ROOT, "tests", "scripts")
    );
    expect(scriptFiles.length).toBeGreaterThan(0);
    for (const abs of scriptFiles) {
      expect(path.basename(abs)).toMatch(/\.test\.ts$/);
    }
  });

  it("enforces pure Sidecar test taxonomy (unit, integration, smoke, optional helpers/) and forbids frontend src/ or esbuild imports", () => {
    const sidecarEntries = listImmediateEntries("agent-sidecar/test");
    expect(
      findSidecarRootDirViolations(
        sidecarEntries.map((e) => ({
          name: e.name,
          isDir: e.isDirectory(),
        }))
      )
    ).toEqual([]);

    const unitFiles = walkFilesRecursive(
      path.join(REPO_ROOT, "agent-sidecar", "test", "unit")
    );
    expect(unitFiles.length).toBeGreaterThan(0);
    for (const abs of unitFiles) {
      expect(path.basename(abs)).toMatch(/\.test\.mjs$/);
    }

    const integrationFiles = walkFilesRecursive(
      path.join(REPO_ROOT, "agent-sidecar", "test", "integration")
    );
    expect(integrationFiles.length).toBeGreaterThan(0);
    for (const abs of integrationFiles) {
      expect(path.basename(abs)).toMatch(/\.test\.mjs$/);
    }

    const smokeFiles = walkFilesRecursive(
      path.join(REPO_ROOT, "agent-sidecar", "test", "smoke")
    );
    expect(smokeFiles.length).toBeGreaterThan(0);
    for (const abs of smokeFiles) {
      expect(path.basename(abs)).toMatch(/\.mjs$/);
    }

    const sidecarHelpersDir = path.join(
      REPO_ROOT,
      "agent-sidecar",
      "test",
      "helpers"
    );
    const helperFiles = fs.existsSync(sidecarHelpersDir)
      ? walkFilesRecursive(sidecarHelpersDir)
      : [];
    expect(
      findSidecarHelperLayoutViolations(helperFiles.map(toPosixRel))
    ).toEqual([]);

    const allSidecarTestFiles = [
      ...unitFiles,
      ...integrationFiles,
      ...smokeFiles,
      ...helperFiles,
    ];
    const isolationViolations: string[] = [];
    for (const abs of allSidecarTestFiles) {
      const rel = toPosixRel(abs);
      const src = fs.readFileSync(abs, "utf8");
      isolationViolations.push(...findSidecarIsolationViolations(rel, src));
    }

    expect(isolationViolations).toEqual([]);
  });

  it("enforces Rust src-tauri/ test taxonomy (flat tests.rs / *_tests.rs, <mod>/tests/ submodules, and black-box tests/)", () => {
    const tauriTestEntries = listImmediateEntries("src-tauri/tests");
    for (const entry of tauriTestEntries) {
      if (entry.isDirectory()) {
        expect(["common", "fixtures"]).toContain(entry.name);
      } else {
        expect(entry.name).toMatch(/\.rs$/);
      }
    }

    const fixtureDirs = listImmediateEntries("src-tauri/tests/fixtures");
    expect(
      fixtureDirs.map((e) => ({
        name: e.name,
        isDir: e.isDirectory(),
      }))
    ).toEqual([
      { name: "ipc", isDir: true },
      { name: "numbering", isDir: true },
      { name: "odxml", isDir: true },
    ]);

    const rustSrcRelPaths = walkFilesRecursive(
      path.join(REPO_ROOT, "src-tauri", "src")
    ).map(toPosixRel);
    expect(findRustSrcTestLayoutViolations(rustSrcRelPaths)).toEqual([]);
  });

  it("validates positive and negative boundary rules for helpers/ and Rust tests/ submodules", () => {
    const fePass = findFrontendSrcLayoutViolations(
      [
        "src/components/__tests__/pdfViewerPanes.test.tsx",
        "src/components/__tests__/helpers/pdfViewerMocks.ts",
        "src/components/__tests__/helpers/pdfTestHarness.tsx",
        "src/lib/odxml/__tests__/reconcileAndMultiEdit.test.ts",
        "src/lib/odxml/__tests__/helpers/fixtureBuilders.ts",
        "src/lib/__tests__/helpers/pureFixtures.ts",
      ],
      ["odxml"]
    );
    expect(fePass.actualTestCount).toBe(2);
    expect(fePass.violations).toEqual([]);

    const feFail = findFrontendSrcLayoutViolations(
      [
        "src/components/__tests__/helpers/bad.test.ts",
        "src/components/__tests__/helpers/bad.spec.tsx",
        "src/components/__tests__/helpers/nested/helper.ts",
        "src/components/__tests__/helpers/helper.mjs",
        "src/types/__tests__/helpers/typeHelper.ts",
        "src/components/__tests__/nested/actual.test.ts",
        "src/lib/__tests__/helpers/odxmlHelper.ts",
      ],
      ["odxml"]
    );
    expect(feFail.violations).toEqual([
      "src/components/__tests__/helpers/bad.test.ts: test/spec files are forbidden inside __tests__/helpers/",
      "src/components/__tests__/helpers/bad.spec.tsx: test/spec files are forbidden inside __tests__/helpers/",
      "src/components/__tests__/helpers/nested/helper.ts: nested subdirectories inside __tests__/helpers/ are forbidden",
      "src/components/__tests__/helpers/helper.mjs: __tests__/helpers/ only allows direct *.ts or *.tsx files",
      "src/types/__tests__/helpers/typeHelper.ts: type/IPC contract tests and test helpers belong in tests/contracts/ or tests/setup/",
      "src/components/__tests__/nested/actual.test.ts: must sit directly inside a __tests__/ directory",
      'src/lib/__tests__/helpers/odxmlHelper.ts: subsystem helper for "odxml" belongs in src/lib/odxml/__tests__/helpers/',
    ]);

    const intPass = findIntegrationLayoutViolations([
      "tests/integration/agent-engine-core.test.mjs",
      "tests/integration/nested/workspace.test.mjs",
      "tests/integration/helpers/agentEngineHarness.mjs",
    ]);
    expect(intPass.testFileCount).toBe(2);
    expect(intPass.violations).toEqual([]);

    const intFail = findIntegrationLayoutViolations([
      "tests/integration/helpers/bad.test.mjs",
      "tests/integration/helpers/bad.spec.mjs",
      "tests/integration/helpers/nested/harness.mjs",
      "tests/integration/helpers/harness.ts",
      "tests/integration/loose.mjs",
      "tests/integration/wrong-runner.test.ts",
    ]);
    expect(intFail.testFileCount).toBe(0);
    expect(intFail.violations).toEqual([
      "tests/integration/helpers/bad.test.mjs: test/spec files are forbidden inside tests/integration/helpers/",
      "tests/integration/helpers/bad.spec.mjs: test/spec files are forbidden inside tests/integration/helpers/",
      "tests/integration/helpers/nested/harness.mjs: tests/integration/helpers/ only allows direct *.mjs files",
      "tests/integration/helpers/harness.ts: tests/integration/helpers/ only allows direct *.mjs files",
      "tests/integration/loose.mjs: integration test files must match *.test.mjs",
      "tests/integration/wrong-runner.test.ts: integration test files must match *.test.mjs",
      "tests/integration/: must contain at least one *.test.mjs file",
    ]);

    const intEmpty = findIntegrationLayoutViolations([
      "tests/integration/helpers/onlyHelper.mjs",
    ]);
    expect(intEmpty.violations).toEqual([
      "tests/integration/: must contain at least one *.test.mjs file",
    ]);

    expect(
      findSidecarRootDirViolations([
        { name: "integration", isDir: true },
        { name: "smoke", isDir: true },
        { name: "unit", isDir: true },
      ])
    ).toEqual([]);
    expect(
      findSidecarRootDirViolations([
        { name: "helpers", isDir: true },
        { name: "integration", isDir: true },
        { name: "smoke", isDir: true },
        { name: "unit", isDir: true },
      ])
    ).toEqual([]);
    expect(
      findSidecarRootDirViolations([
        { name: "extra", isDir: true },
        { name: "integration", isDir: true },
        { name: "loose.mjs", isDir: false },
        { name: "smoke", isDir: true },
      ])
    ).toEqual([
      "agent-sidecar/test/extra: unexpected directory (allowed: helpers, integration, smoke, unit)",
      "agent-sidecar/test/loose.mjs: loose files at root are forbidden",
      'agent-sidecar/test/: missing required directory "unit"',
    ]);

    expect(
      findSidecarHelperLayoutViolations([
        "agent-sidecar/test/helpers/rpcSmokeHarness.mjs",
      ])
    ).toEqual([]);
    expect(
      findSidecarHelperLayoutViolations([
        "agent-sidecar/test/helpers/bad.test.mjs",
        "agent-sidecar/test/helpers/bad.spec.mjs",
        "agent-sidecar/test/helpers/nested/harness.mjs",
        "agent-sidecar/test/helpers/harness.ts",
      ])
    ).toEqual([
      "agent-sidecar/test/helpers/bad.test.mjs: test/spec files are forbidden inside agent-sidecar/test/helpers/",
      "agent-sidecar/test/helpers/bad.spec.mjs: test/spec files are forbidden inside agent-sidecar/test/helpers/",
      "agent-sidecar/test/helpers/nested/harness.mjs: agent-sidecar/test/helpers/ only allows direct *.mjs files",
      "agent-sidecar/test/helpers/harness.ts: agent-sidecar/test/helpers/ only allows direct *.mjs files",
    ]);

    expect(
      findSidecarIsolationViolations(
        "agent-sidecar/test/helpers/bad.mjs",
        'import { x } from "../../../src/lib/agent";\nimport esbuild from "esbuild";'
      )
    ).toEqual([
      "agent-sidecar/test/helpers/bad.mjs: imports frontend src/",
      "agent-sidecar/test/helpers/bad.mjs: imports esbuild",
    ]);
    expect(
      findSidecarIsolationViolations(
        "agent-sidecar/test/helpers/badDynamic.mjs",
        'const a = await import("../../../src/store/useAppStore");\nconst b = await import("esbuild");'
      )
    ).toEqual([
      "agent-sidecar/test/helpers/badDynamic.mjs: imports frontend src/",
      "agent-sidecar/test/helpers/badDynamic.mjs: imports esbuild",
    ]);

    expect(
      findRustSrcTestLayoutViolations([
        "src-tauri/src/docx_inspector/tests/mod.rs",
        "src-tauri/src/docx_inspector/tests/helpers.rs",
        "src-tauri/src/docx_inspector/tests/style_tests.rs",
        "src-tauri/src/workspace/watcher_tests.rs",
        "src-tauri/src/style_store/tests.rs",
        "src-tauri/src/docx_inspector/mod.rs",
      ])
    ).toEqual([]);
    expect(
      findRustSrcTestLayoutViolations([
        "src-tauri/src/tests/mod.rs",
        "src-tauri/src/docx_inspector/tests/tests.rs",
        "src-tauri/src/docx_inspector/tests/utils.rs",
        "src-tauri/src/docx_inspector/tests/nested/style_tests.rs",
        "src-tauri/src/docx_inspector/test_helper.rs",
      ])
    ).toEqual([
      "src-tauri/src/tests/mod.rs: top-level src-tauri/src/tests/ is forbidden (use src-tauri/src/<mod>/tests/)",
      "src-tauri/src/docx_inspector/tests/tests.rs: files inside src-tauri/src/<mod>/tests/ must match mod.rs, helpers.rs, or *_tests.rs",
      "src-tauri/src/docx_inspector/tests/utils.rs: files inside src-tauri/src/<mod>/tests/ must match mod.rs, helpers.rs, or *_tests.rs",
      "src-tauri/src/docx_inspector/tests/nested/style_tests.rs: nested subdirectories inside src-tauri/src/<mod>/tests/ are forbidden",
      "src-tauri/src/docx_inspector/test_helper.rs: flat Rust unit test files must be named tests.rs or *_tests.rs",
    ]);
  });

  it("locks runner and TypeScript configuration parity for all test zones", () => {
    const tsconfig = readRepoJsonFile<{ include?: string[] }>("tsconfig.json");
    expect(tsconfig.include ?? []).toEqual(
      expect.arrayContaining(["src", "tests/contracts", "tests/setup"])
    );

    expect(vitestConfig.test?.include).toEqual([
      "src/**/*.test.ts",
      "src/**/*.test.tsx",
      "tests/contracts/**/*.test.ts",
      "tests/scripts/**/*.test.ts",
    ]);

    const checkCyclesSrc = readRepoTextFile("scripts", "check-cycles.mjs");
    expect(checkCyclesSrc).toContain('entry.name === "__tests__"');
    expect(checkCyclesSrc).toContain("/(^|\\/)__tests__\\//.test(relPath)");

    const sidecarPkg = readRepoJsonFile<{ scripts?: Record<string, string> }>(
      "agent-sidecar",
      "package.json"
    );
    const sidecarTestCmd = sidecarPkg.scripts?.test ?? "";
    expect(sidecarTestCmd).toContain("test/unit/**/*.test.mjs");
    expect(sidecarTestCmd).toContain("test/integration/**/*.test.mjs");
    expect(sidecarTestCmd).toContain("test/smoke/rpc-smoke.mjs");

    const rootPkg = readRepoJsonFile<{ scripts?: Record<string, string> }>(
      "package.json"
    );
    const testIntegrationCmd = rootPkg.scripts?.["test:integration"] ?? "";
    expect(testIntegrationCmd).toBe("npm run build:sidecar && npm run test:integration:built");
    expect(rootPkg.scripts?.["test:integration:built"]).toBe('node --test "tests/integration/**/*.test.mjs"');
    expect(rootPkg.scripts?.["test:sidecar"]).toBe("npm run build:sidecar && npm --prefix agent-sidecar test");
    expect(sidecarPkg.scripts?.build).toBe("tsc -p tsconfig.json");

    const verifyFeCmd = rootPkg.scripts?.["verify:fe"] ?? "";
    expect(verifyFeCmd.split(" && ")).toEqual([
      "npm run typecheck:fe", "npm run test:fe", "npm run test:sidecar",
      "npm run test:integration:built", "npm run check:cycles", "npm run check:file-size", "vite build",
    ]);
    expect(rootPkg.scripts?.verify).toBe("node scripts/verify.mjs full");
    expect(rootPkg.scripts?.["verify:changed"]).toBe("node scripts/verify.mjs changed");
  });
});
