import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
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

describe("Test directory layout & isolation contract", () => {
  it("enforces frontend src/ co-located __tests__/ placement and naming rules", () => {
    const srcRoot = path.join(REPO_ROOT, "src");
    const libRoot = path.join(srcRoot, "lib");
    const libSubdirs = fs
      .readdirSync(libRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== "__tests__")
      .map((d) => d.name.toLowerCase());

    const violations: string[] = [];
    const testFiles = walkFilesRecursive(srcRoot).filter((abs) => {
      const rel = toPosixRel(abs);
      return (
        /(^|\/)__tests__\//.test(rel) ||
        /\.(test|spec)\.[^/]+$/.test(path.basename(abs))
      );
    });

    expect(testFiles.length).toBeGreaterThan(0);

    for (const abs of testFiles) {
      const rel = toPosixRel(abs);
      const base = path.basename(abs);
      const parentDirName = path.basename(path.dirname(abs));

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

    const integrationFiles = walkFilesRecursive(
      path.join(REPO_ROOT, "tests", "integration")
    );
    expect(integrationFiles.length).toBeGreaterThan(0);
    for (const abs of integrationFiles) {
      expect(path.basename(abs)).toMatch(/\.test\.(ts|mjs)$/);
    }

    const scriptFiles = walkFilesRecursive(
      path.join(REPO_ROOT, "tests", "scripts")
    );
    expect(scriptFiles.length).toBeGreaterThan(0);
    for (const abs of scriptFiles) {
      expect(path.basename(abs)).toMatch(/\.test\.ts$/);
    }
  });

  it("enforces pure Sidecar test taxonomy (unit, integration, smoke) and forbids frontend src/ or esbuild imports", () => {
    const sidecarEntries = listImmediateEntries("agent-sidecar/test");
    expect(
      sidecarEntries.map((e) => ({
        name: e.name,
        isDir: e.isDirectory(),
      }))
    ).toEqual([
      { name: "integration", isDir: true },
      { name: "smoke", isDir: true },
      { name: "unit", isDir: true },
    ]);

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

    const allSidecarTestFiles = [
      ...unitFiles,
      ...integrationFiles,
      ...smokeFiles,
    ];
    const isolationViolations: string[] = [];
    for (const abs of allSidecarTestFiles) {
      const rel = toPosixRel(abs);
      const src = fs.readFileSync(abs, "utf8");
      if (
        /from\s+["'](?:\.\.\/)+src\//.test(src) ||
        /import\(\s*["'](?:\.\.\/)+src\//.test(src)
      ) {
        isolationViolations.push(`${rel}: imports frontend src/`);
      }
      if (/from\s+["']esbuild["']/.test(src)) {
        isolationViolations.push(`${rel}: imports esbuild`);
      }
    }

    expect(isolationViolations).toEqual([]);
  });

  it("enforces Rust src-tauri/ test taxonomy (co-located tests.rs / *_tests.rs and black-box tests/)", () => {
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

    const rustSrcFiles = walkFilesRecursive(path.join(REPO_ROOT, "src-tauri", "src"));
    for (const abs of rustSrcFiles) {
      const base = path.basename(abs);
      if (base.toLowerCase().includes("test")) {
        expect(base).toMatch(/^(?:tests\.rs|.+_tests\.rs)$/);
      }
    }
  });

  it("locks runner and TypeScript configuration parity for all test zones", () => {
    const tsconfig = readRepoJsonFile<{ include?: string[] }>("tsconfig.json");
    expect(tsconfig.include ?? []).toEqual(
      expect.arrayContaining(["src", "tests/contracts", "tests/setup"])
    );

    const vitestCfg = readRepoTextFile("vitest.config.ts");
    expect(vitestCfg).toContain('"src/**/*.test.ts"');
    expect(vitestCfg).toContain('"src/**/*.test.tsx"');
    expect(vitestCfg).toContain('"tests/**/*.test.ts"');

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
    const verifyFeCmd = rootPkg.scripts?.["verify:fe"] ?? "";
    expect(verifyFeCmd).toContain("npm run test:fe");
    expect(verifyFeCmd).toContain("npm run test:sidecar");
    expect(verifyFeCmd).toContain("npm run test:integration");
  });
});
