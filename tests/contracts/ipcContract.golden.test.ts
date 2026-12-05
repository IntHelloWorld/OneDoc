import { describe, expect, it } from "vitest";
import type {
  CancelRenderResult,
  DocDocument,
  DocxParagraphInfo,
  DocxPatchOperation,
  DocxPatchResult,
  FontCheckResult,
  OdPackagePayload,
  PdfExportResult,
  RecoveryDraft,
  RenderDocxPdfResult,
  RenderEnginesStatus,
  RenderProgressEvent,
} from "../../src/types/document";
import type { DocxStyleAnalysis, StyleProfile } from "../../src/types/style";
import type { WorkspaceSearchHit, WorkspaceWatchStatus } from "../../src/types/workspace";
import type { PiSidecarStatus } from "../../src/types/agent";
import {
  listRepoDir,
  readRepoJsonFile,
  readRepoTextFile,
} from "../setup/fixtureIo.mjs";

function extractRustRegisteredCommands(libRsSource: string): string[] {
  const match = libRsSource.match(
    /tauri::generate_handler!\s*\[([\s\S]*?)\]/
  );
  if (!match) {
    throw new Error(
      "Could not locate tauri::generate_handler![...] in src-tauri/src/lib.rs"
    );
  }
  const body = match[1].replace(/\/\/.*$/gm, "");
  return body
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const parts = entry.split("::");
      return parts[parts.length - 1].trim();
    })
    .sort();
}

function extractTsInvokedCommands(tauriBridgeSource: string): string[] {
  const cleaned = tauriBridgeSource
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  const commands = new Set<string>();
  const re = /\binvoke(?:<[\s\S]*?>)?\s*\(\s*["']([a-z0-9_]+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    commands.add(m[1]);
  }
  return [...commands].sort();
}

function assertRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Expected plain object for ${label}`);
  }
  return value as Record<string, unknown>;
}

function assertExactKeys(
  obj: Record<string, unknown>,
  expectedKeys: readonly string[],
  label: string
): void {
  expect(Object.keys(obj).sort(), `${label} key set`).toEqual(
    [...expectedKeys].sort()
  );
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[],
  label: string
): void {
  const keys = Object.keys(obj);
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  for (const req of requiredKeys) {
    expect(keys, `${label} missing required key "${req}"`).toContain(req);
  }
  for (const key of keys) {
    expect(allowed.has(key), `${label} has unexpected key "${key}"`).toBe(true);
  }
}

function assertNoNullValues(value: unknown, pathLabel: string): void {
  expect(value, `${pathLabel} must not be null (OD-3 B)`).not.toBeNull();
  if (Array.isArray(value)) {
    value.forEach((item, idx) =>
      assertNoNullValues(item, `${pathLabel}[${idx}]`)
    );
  } else if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      assertNoNullValues(v, `${pathLabel}.${k}`);
    }
  }
}

describe("IPC contract: Rust generate_handler! == TS lib/tauri invoke() command set", () => {
  it("matches Rust and TypeScript Tauri command sets 1-to-1 (exact 46 == 46 after E01-T04)", () => {
    const libRs = readRepoTextFile("src-tauri", "src", "lib.rs");
    const tauriApiFiles = listRepoDir("src", "lib", "tauri").filter((f) =>
      f.endsWith(".ts")
    );
    const tsSources = tauriApiFiles
      .map((f) => readRepoTextFile("src", "lib", "tauri", f))
      .join("\n");

    const rustCommands = extractRustRegisteredCommands(libRs);
    const tsCommands = extractTsInvokedCommands(tsSources);

    expect(rustCommands).toHaveLength(46);
    expect(tsCommands).toEqual(rustCommands);
  });
});

const IPC_FIXTURE_PARTS = ["src-tauri", "tests", "fixtures", "ipc"] as const;

const G1_FIXTURE_VALIDATORS: Record<string, (raw: unknown) => void> = {
  "doc_document.json": (raw) => {
    const rec = assertRecord(raw, "doc_document.json");
    assertExactKeys(
      rec,
      ["id", "title", "styleProfileId", "blocks", "updatedAt"],
      "doc_document.json"
    );
    const dto = rec as unknown as DocDocument satisfies DocDocument;
    expect(typeof dto.id).toBe("string");
    expect(typeof dto.title).toBe("string");
    expect(typeof dto.styleProfileId).toBe("string");
    expect(typeof dto.updatedAt).toBe("string");
    expect(dto.blocks).toHaveLength(13);
    expect(dto.blocks.map((b) => b.type).sort()).toEqual([
      "code_block",
      "divider",
      "heading",
      "image",
      "list",
      "page_break",
      "paragraph",
      "quote",
      "section_break",
      "subtitle",
      "table",
      "title",
      "toc",
    ]);
  },

  "style_profile.json": (raw) => {
    const rec = assertRecord(raw, "style_profile.json");
    assertExactKeys(
      rec,
      [
        "id",
        "name",
        "description",
        "category",
        "schemaVersion",
        "page",
        "headerFooter",
        "colors",
        "typography",
        "numbering",
        "table",
      ],
      "style_profile.json"
    );
    const dto = rec as unknown as StyleProfile satisfies StyleProfile;
    expect(typeof dto.id).toBe("string");
    expect(dto.page.widthMm).toBe(210);
    expect(dto.page.heightMm).toBe(297);
    expect(Object.keys(dto.typography).sort()).toEqual([
      "body",
      "caption",
      "h1",
      "h2",
      "h3",
      "h4",
      "quote",
      "subtitle",
      "tableCell",
      "tableHeader",
      "title",
    ]);
  },

  "od_package_payload.json": (raw) => {
    const rec = assertRecord(raw, "od_package_payload.json");
    assertExactKeys(
      rec,
      [
        "path",
        "manifest",
        "document",
        "docXml",
        "templateSnapshot",
        "docOverrides",
        "assets",
        "warnings",
      ],
      "od_package_payload.json"
    );
    const dto = rec as unknown as OdPackagePayload satisfies OdPackagePayload;
    expect(dto.manifest.format).toBe("onedoc-document");
    expect(dto.manifest.schemaVersion).toBe(1);
    expect(typeof dto.docXml).toBe("string");
    expect(dto.document.blocks).toHaveLength(13);
    expect(Array.isArray(dto.warnings)).toBe(true);
  },

  "docx_style_analysis.json": (raw) => {
    const rec = assertRecord(raw, "docx_style_analysis.json");
    assertExactKeys(
      rec,
      ["profile", "summary", "clusters", "warnings"],
      "docx_style_analysis.json"
    );
    const dto = rec as unknown as DocxStyleAnalysis satisfies DocxStyleAnalysis;
    expect(dto.clusters.length).toBeGreaterThanOrEqual(2);
    for (const cluster of dto.clusters) {
      assertAllowedKeys(
        assertRecord(cluster, "InferredRoleCluster"),
        [
          "clusterId",
          "suggestedRole",
          "confidence",
          "paragraphCount",
          "sampleTexts",
          "spec",
        ],
        ["detectedNumberingPattern"],
        `cluster ${cluster.clusterId}`
      );
      expect(typeof cluster.clusterId).toBe("string");
      expect(typeof cluster.confidence).toBe("number");
      if ("detectedNumberingPattern" in cluster) {
        expect(typeof cluster.detectedNumberingPattern).toBe("string");
      }
    }
    expect("detectedNumberingPattern" in dto.clusters[0]).toBe(true);
    expect("detectedNumberingPattern" in dto.clusters[1]).toBe(false);
  },

  "docx_paragraph_info.json": (raw) => {
    expect(Array.isArray(raw), "docx_paragraph_info.json must be array").toBe(
      true
    );
    const items = raw as unknown[];
    expect(items.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < items.length; i += 1) {
      const rec = assertRecord(items[i], `docx_paragraph_info[${i}]`);
      assertAllowedKeys(
        rec,
        ["index", "text", "inTable", "hasDrawing"],
        ["styleId"],
        `docx_paragraph_info[${i}]`
      );
      const dto =
        rec as unknown as DocxParagraphInfo satisfies DocxParagraphInfo;
      expect(typeof dto.index).toBe("number");
      expect(typeof dto.text).toBe("string");
      if ("styleId" in rec) {
        expect(typeof dto.styleId).toBe("string");
      }
      expect(typeof dto.inTable).toBe("boolean");
      expect(typeof dto.hasDrawing).toBe("boolean");
    }
  },

  "docx_patch_operation.json": (raw) => {
    expect(Array.isArray(raw), "docx_patch_operation.json must be array").toBe(
      true
    );
    const items = raw as unknown[];
    expect(items).toHaveLength(5);
    const seenOps: string[] = [];

    for (let i = 0; i < items.length; i += 1) {
      const rec = assertRecord(items[i], `docx_patch_operation[${i}]`);
      expect(typeof rec.op).toBe("string");
      seenOps.push(String(rec.op));

      switch (rec.op) {
        case "replace_paragraph":
          assertAllowedKeys(
            rec,
            ["op", "paragraphIndex", "newText"],
            ["asTrackChange"],
            `docx_patch_operation[${i}]`
          );
          break;
        case "find_replace":
          assertAllowedKeys(
            rec,
            ["op", "find", "replace"],
            ["occurrence", "asTrackChange"],
            `docx_patch_operation[${i}]`
          );
          break;
        case "insert_after":
          assertAllowedKeys(
            rec,
            ["op", "paragraphIndex", "text"],
            ["styleId", "asTrackChange"],
            `docx_patch_operation[${i}]`
          );
          break;
        case "delete_paragraph":
          assertAllowedKeys(
            rec,
            ["op", "paragraphIndex"],
            ["asTrackChange"],
            `docx_patch_operation[${i}]`
          );
          break;
        case "add_comment":
          assertAllowedKeys(
            rec,
            ["op", "paragraphIndex", "comment"],
            ["targetText", "author"],
            `docx_patch_operation[${i}]`
          );
          break;
        default:
          throw new Error(`Unexpected DocxPatchOperation op: ${String(rec.op)}`);
      }

      const dto =
        rec as unknown as DocxPatchOperation satisfies DocxPatchOperation;
      expect(dto.op).toBe(rec.op);
    }

    expect(seenOps.sort()).toEqual([
      "add_comment",
      "delete_paragraph",
      "find_replace",
      "insert_after",
      "replace_paragraph",
    ]);
  },

  "docx_patch_result.json": (raw) => {
    const rec = assertRecord(raw, "docx_patch_result.json");
    assertExactKeys(
      rec,
      [
        "outputPath",
        "appliedCount",
        "trackChangesCount",
        "commentsAdded",
        "warnings",
      ],
      "docx_patch_result.json"
    );
    const dto = rec as unknown as DocxPatchResult satisfies DocxPatchResult;
    expect(typeof dto.outputPath).toBe("string");
    expect(typeof dto.appliedCount).toBe("number");
    expect(typeof dto.trackChangesCount).toBe("number");
    expect(typeof dto.commentsAdded).toBe("number");
    expect(Array.isArray(dto.warnings)).toBe(true);
  },

  "pdf_export_result.json": (raw) => {
    const rec = assertRecord(raw, "pdf_export_result.json");
    assertAllowedKeys(
      rec,
      ["ok", "fallbackPrint", "message"],
      ["outputPath", "engine"],
      "pdf_export_result.json"
    );
    const dto = rec as unknown as PdfExportResult satisfies PdfExportResult;
    expect(typeof dto.ok).toBe("boolean");
    if ("outputPath" in rec) expect(typeof dto.outputPath).toBe("string");
    if ("engine" in rec) expect(typeof dto.engine).toBe("string");
    expect(typeof dto.fallbackPrint).toBe("boolean");
    expect(typeof dto.message).toBe("string");
  },

  "font_check_result.json": (raw) => {
    expect(Array.isArray(raw), "font_check_result.json must be array").toBe(
      true
    );
    const items = raw as unknown[];
    expect(items.length).toBeGreaterThanOrEqual(3);
    for (let i = 0; i < items.length; i += 1) {
      const rec = assertRecord(items[i], `font_check_result[${i}]`);
      assertAllowedKeys(
        rec,
        ["font", "installed", "status"],
        ["resolvedFamily", "matchedFile"],
        `font_check_result[${i}]`
      );
      const dto = rec as unknown as FontCheckResult satisfies FontCheckResult;
      expect(typeof dto.font).toBe("string");
      expect(typeof dto.installed).toBe("boolean");
      expect(["exact", "alias", "missing"]).toContain(dto.status);
      if ("resolvedFamily" in rec) {
        expect(typeof dto.resolvedFamily).toBe("string");
      }
      if ("matchedFile" in rec) {
        expect(typeof dto.matchedFile).toBe("string");
      }
    }
    const aliasItem = assertRecord(items[0], "font_check_result[0]");
    const missingItem = assertRecord(items[1], "font_check_result[1]");
    const exactItem = assertRecord(items[2], "font_check_result[2]");
    expect(aliasItem.status).toBe("alias");
    expect(aliasItem.installed).toBe(true);
    expect(typeof aliasItem.resolvedFamily).toBe("string");
    expect(missingItem.status).toBe("missing");
    expect(missingItem.installed).toBe(false);
    expect(exactItem.status).toBe("exact");
    expect(exactItem.installed).toBe(true);
    expect(typeof exactItem.resolvedFamily).toBe("string");
  },

  "workspace_search_hit.json": (raw) => {
    expect(Array.isArray(raw), "workspace_search_hit.json must be array").toBe(
      true
    );
    const items = raw as unknown[];
    expect(items.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < items.length; i += 1) {
      const rec = assertRecord(items[i], `workspace_search_hit[${i}]`);
      assertExactKeys(
        rec,
        [
          "path",
          "relativePath",
          "name",
          "kind",
          "lineNumber",
          "snippet",
          "matchCount",
        ],
        `workspace_search_hit[${i}]`
      );
      const dto =
        rec as unknown as WorkspaceSearchHit satisfies WorkspaceSearchHit;
      expect(typeof dto.path).toBe("string");
      expect(typeof dto.lineNumber).toBe("number");
      expect(typeof dto.matchCount).toBe("number");
    }
  },

  "pi_sidecar_status.json": (raw) => {
    const rec = assertRecord(raw, "pi_sidecar_status.json");
    assertAllowedKeys(
      rec,
      ["running", "instanceId"],
      ["entryPath", "lastError"],
      "pi_sidecar_status.json"
    );
    const dto = rec as unknown as PiSidecarStatus satisfies PiSidecarStatus;
    expect(typeof dto.running).toBe("boolean");
    expect(typeof dto.instanceId).toBe("number");
    if ("entryPath" in rec) expect(typeof dto.entryPath).toBe("string");
    if ("lastError" in rec) expect(typeof dto.lastError).toBe("string");
  },

  "workspace_watch_status.json": (raw) => {
    const rec = assertRecord(raw, "workspace_watch_status.json");
    assertAllowedKeys(
      rec,
      ["watchId", "active", "state"],
      ["rootPath", "reason"],
      "workspace_watch_status.json"
    );
    const dto =
      rec as unknown as WorkspaceWatchStatus satisfies WorkspaceWatchStatus;
    expect(typeof dto.watchId).toBe("number");
    expect(typeof dto.active).toBe("boolean");
    expect(typeof dto.state).toBe("string");
    if ("rootPath" in rec) expect(typeof dto.rootPath).toBe("string");
    if ("reason" in rec) expect(typeof dto.reason).toBe("string");
  },

  "recovery_draft.json": (raw) => {
    expect(Array.isArray(raw), "recovery_draft.json must be array").toBe(true);
    const items = raw as unknown[];
    expect(items).toHaveLength(2);
    for (let i = 0; i < items.length; i += 1) {
      const rec = assertRecord(items[i], `recovery_draft[${i}]`);
      assertAllowedKeys(
        rec,
        ["docId", "xml", "savedAt"],
        ["path", "baseUpdatedAt", "editRevision"],
        `recovery_draft[${i}]`
      );
      const dto = rec as unknown as RecoveryDraft satisfies RecoveryDraft;
      expect(typeof dto.docId).toBe("string");
      expect(typeof dto.xml).toBe("string");
      expect(typeof dto.savedAt).toBe("string");
      if ("path" in rec) expect(typeof dto.path).toBe("string");
      if ("baseUpdatedAt" in rec) expect(typeof dto.baseUpdatedAt).toBe("string");
      if ("editRevision" in rec) expect(typeof dto.editRevision).toBe("number");
    }
    const first = assertRecord(items[0], "recovery_draft[0]");
    const second = assertRecord(items[1], "recovery_draft[1]");
    expect("path" in first).toBe(true);
    expect("baseUpdatedAt" in first).toBe(true);
    expect("editRevision" in first).toBe(true);
    expect("path" in second).toBe(false);
    expect("baseUpdatedAt" in second).toBe(false);
    expect("editRevision" in second).toBe(false);
  },
};

describe("IPC contract: G1 Rust-serialized JSON fixtures (all 13 DTOs)", () => {
  const files = listRepoDir(...IPC_FIXTURE_PARTS).filter((f) =>
    f.endsWith(".json")
  );

  it("registers an explicit validator for every G1 fixture file (exact 13 == 13, zero fallbacks)", () => {
    expect(files).toHaveLength(13);
    expect(files).toEqual(Object.keys(G1_FIXTURE_VALIDATORS).sort());
  });

  for (const file of files) {
    it(`validates ${file} keys, zero-null wire contract, runtime types, and TS contract`, () => {
      const validator = G1_FIXTURE_VALIDATORS[file];
      if (!validator) {
        throw new Error(`Unregistered G1 IPC fixture: ${file}`);
      }
      const raw = readRepoJsonFile(...IPC_FIXTURE_PARTS, file);
      assertNoNullValues(raw, file);
      validator(raw);
    });
  }

  it("Rust G1 IPC fixtures omit Option::None optional fields instead of emitting explicit null (OD-3 B)", () => {
    const pdf = readRepoJsonFile<Record<string, unknown>>(
      ...IPC_FIXTURE_PARTS,
      "pdf_export_result.json"
    );
    const fonts = readRepoJsonFile<Record<string, unknown>[]>(
      ...IPC_FIXTURE_PARTS,
      "font_check_result.json"
    );
    const paras = readRepoJsonFile<Record<string, unknown>[]>(
      ...IPC_FIXTURE_PARTS,
      "docx_paragraph_info.json"
    );
    const sidecar = readRepoJsonFile<Record<string, unknown>>(
      ...IPC_FIXTURE_PARTS,
      "pi_sidecar_status.json"
    );
    const watch = readRepoJsonFile<Record<string, unknown>>(
      ...IPC_FIXTURE_PARTS,
      "workspace_watch_status.json"
    );
    expect("outputPath" in pdf).toBe(false);
    expect("engine" in pdf).toBe(false);
    expect("resolvedFamily" in fonts[1]).toBe(false);
    expect("matchedFile" in fonts[1]).toBe(false);
    expect("styleId" in paras[1]).toBe(false);
    expect("lastError" in sidecar).toBe(false);
    expect("reason" in watch).toBe(false);
  });

  it("enforces zero-null wire contract on E01-T04 render DTOs and progress events", () => {
    const sampleResult: RenderDocxPdfResult = {
      ok: true,
      pdfPath: "/app_data/render-cache/abcd.pdf",
      cached: true,
      engine: "libreOffice",
      pages: 2,
      durationMs: 4,
      requestId: 10,
    };
    const sampleEngines: RenderEnginesStatus = {
      available: true,
      activeEngine: {
        kind: "word",
        displayName: "Microsoft Word",
        version: "16.0",
        isTruthGrade: true,
        isDefaultDocxHost: true,
      },
      engines: [],
      truthPreviewSupported: true,
      circuitBroken: false,
    };
    const sampleCancel: CancelRenderResult = {
      docKey: "od:demo",
      cancelledQueued: false,
      cancelledActive: true,
    };
    const sampleProgress: RenderProgressEvent = {
      docKey: "od:demo",
      instanceId: 1,
      stage: "rendering",
      engine: "wps",
    };
    assertNoNullValues(sampleResult, "RenderDocxPdfResult");
    assertNoNullValues(sampleEngines, "RenderEnginesStatus");
    assertNoNullValues(sampleCancel, "CancelRenderResult");
    assertNoNullValues(sampleProgress, "RenderProgressEvent");
  });
});
