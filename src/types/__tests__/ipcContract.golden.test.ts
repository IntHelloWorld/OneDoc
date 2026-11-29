import { describe, expect, it } from "vitest";
import type {
  DocDocument,
  DocxParagraphInfo,
  DocxPatchOperation,
  DocxPatchResult,
  FontCheckResult,
  OdPackagePayload,
  PdfExportResult,
} from "../document";
import type { DocxStyleAnalysis, StyleProfile } from "../style";
import type { WorkspaceSearchHit } from "../workspace";
import type { PiSidecarStatus } from "../agent";
import type { WorkspaceWatchStatus } from "../../lib/tauriBridge";
import {
  listRepoDir,
  readRepoJsonFile,
  readRepoTextFile,
} from "../../../tests/setup/fixtureIo.mjs";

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

/**
 * Strip ONLY explicitly documented OD-3 B historical `null` keys (Rust `Option<T>`
 * serialized as `null` prior to Phase 1 `#[serde(skip_serializing_if = "Option::is_none")]`)
 * so we can run strict TypeScript `satisfies` against unmodified Phase 0 TS DTOs.
 */
function stripDocumentedOd3Nulls(
  obj: Record<string, unknown>,
  allowedNullKeys: readonly string[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const allowedSet = new Set(allowedNullKeys);
  for (const [k, v] of Object.entries(obj)) {
    if (v === null && allowedSet.has(k)) {
      continue;
    }
    out[k] = v;
  }
  return out;
}

describe("IPC contract: Rust generate_handler! == TS tauriBridge invoke() command set", () => {
  it("matches Rust and TypeScript Tauri command sets 1-to-1", () => {
    const libRs = readRepoTextFile("src-tauri", "src", "lib.rs");
    const tauriBridge = readRepoTextFile("src", "lib", "tauriBridge.ts");

    const rustCommands = extractRustRegisteredCommands(libRs);
    const tsCommands = extractTsInvokedCommands(tauriBridge);

    expect(rustCommands.length).toBeGreaterThanOrEqual(44);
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
      assertExactKeys(
        assertRecord(cluster, "InferredRoleCluster"),
        [
          "clusterId",
          "suggestedRole",
          "confidence",
          "paragraphCount",
          "sampleTexts",
          "spec",
          "detectedNumberingPattern",
        ],
        `cluster ${cluster.clusterId}`
      );
      expect(typeof cluster.clusterId).toBe("string");
      expect(typeof cluster.confidence).toBe("number");
      expect(
        cluster.detectedNumberingPattern === null ||
          typeof cluster.detectedNumberingPattern === "string"
      ).toBe(true);
    }
  },

  "docx_paragraph_info.json": (raw) => {
    expect(Array.isArray(raw), "docx_paragraph_info.json must be array").toBe(
      true
    );
    const items = raw as unknown[];
    expect(items.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < items.length; i += 1) {
      const rec = assertRecord(items[i], `docx_paragraph_info[${i}]`);
      assertExactKeys(
        rec,
        ["index", "text", "styleId", "inTable", "hasDrawing"],
        `docx_paragraph_info[${i}]`
      );
      expect(typeof rec.index).toBe("number");
      expect(typeof rec.text).toBe("string");
      // OD-3 B historical wire drift: Rust `Option<String>` currently serializes `None` as `null`
      expect(rec.styleId === null || typeof rec.styleId === "string").toBe(true);
      expect(typeof rec.inTable).toBe("boolean");
      expect(typeof rec.hasDrawing).toBe("boolean");
      const normalized = stripDocumentedOd3Nulls(rec, [
        "styleId",
      ]) as unknown as DocxParagraphInfo satisfies DocxParagraphInfo;
      expect(normalized.index).toBe(rec.index);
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
          assertExactKeys(
            rec,
            ["op", "paragraphIndex", "newText", "asTrackChange"],
            `docx_patch_operation[${i}]`
          );
          break;
        case "find_replace":
          assertExactKeys(
            rec,
            ["op", "find", "replace", "occurrence", "asTrackChange"],
            `docx_patch_operation[${i}]`
          );
          break;
        case "insert_after":
          assertExactKeys(
            rec,
            ["op", "paragraphIndex", "text", "styleId", "asTrackChange"],
            `docx_patch_operation[${i}]`
          );
          break;
        case "delete_paragraph":
          assertExactKeys(
            rec,
            ["op", "paragraphIndex", "asTrackChange"],
            `docx_patch_operation[${i}]`
          );
          break;
        case "add_comment":
          assertExactKeys(
            rec,
            ["op", "paragraphIndex", "targetText", "comment", "author"],
            `docx_patch_operation[${i}]`
          );
          break;
        default:
          throw new Error(`Unexpected DocxPatchOperation op: ${String(rec.op)}`);
      }

      // OD-3 B historical wire drift: Rust serializes optional fields (`asTrackChange`, `styleId`, `author`, `occurrence`, `targetText`) as explicit `null`.
      const normalized = stripDocumentedOd3Nulls(rec, [
        "asTrackChange",
        "styleId",
        "author",
        "occurrence",
        "targetText",
      ]) as unknown as DocxPatchOperation satisfies DocxPatchOperation;
      expect(normalized.op).toBe(rec.op);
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
    assertExactKeys(
      rec,
      ["ok", "outputPath", "engine", "fallbackPrint", "message"],
      "pdf_export_result.json"
    );
    expect(typeof rec.ok).toBe("boolean");
    // OD-3 B historical wire drift: Rust `Option<String>` emits explicit `null`
    expect(rec.outputPath === null || typeof rec.outputPath === "string").toBe(
      true
    );
    expect(rec.engine === null || typeof rec.engine === "string").toBe(true);
    expect(typeof rec.fallbackPrint).toBe("boolean");
    expect(typeof rec.message).toBe("string");
    const normalized = stripDocumentedOd3Nulls(rec, [
      "outputPath",
      "engine",
    ]) as unknown as PdfExportResult satisfies PdfExportResult;
    expect(normalized.ok).toBe(rec.ok);
  },

  "font_check_result.json": (raw) => {
    expect(Array.isArray(raw), "font_check_result.json must be array").toBe(
      true
    );
    const items = raw as unknown[];
    expect(items.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < items.length; i += 1) {
      const rec = assertRecord(items[i], `font_check_result[${i}]`);
      assertExactKeys(
        rec,
        ["font", "installed", "matchedFile"],
        `font_check_result[${i}]`
      );
      expect(typeof rec.font).toBe("string");
      expect(typeof rec.installed).toBe("boolean");
      // OD-3 B historical wire drift: Rust `Option<String>` emits explicit `null`
      expect(
        rec.matchedFile === null || typeof rec.matchedFile === "string"
      ).toBe(true);
      const normalized = stripDocumentedOd3Nulls(rec, [
        "matchedFile",
      ]) as unknown as FontCheckResult satisfies FontCheckResult;
      expect(normalized.font).toBe(rec.font);
    }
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
    assertExactKeys(
      rec,
      ["running", "instanceId", "entryPath", "lastError"],
      "pi_sidecar_status.json"
    );
    const dto = rec as unknown as PiSidecarStatus satisfies PiSidecarStatus;
    expect(typeof dto.running).toBe("boolean");
    expect(typeof dto.instanceId).toBe("number");
    expect(dto.entryPath === null || typeof dto.entryPath === "string").toBe(
      true
    );
    expect(dto.lastError === null || typeof dto.lastError === "string").toBe(
      true
    );
  },

  "workspace_watch_status.json": (raw) => {
    const rec = assertRecord(raw, "workspace_watch_status.json");
    assertExactKeys(
      rec,
      ["watchId", "active", "state", "rootPath", "reason"],
      "workspace_watch_status.json"
    );
    const dto =
      rec as unknown as WorkspaceWatchStatus satisfies WorkspaceWatchStatus;
    expect(typeof dto.watchId).toBe("number");
    expect(typeof dto.active).toBe("boolean");
    expect(typeof dto.state).toBe("string");
    expect(dto.rootPath === null || typeof dto.rootPath === "string").toBe(
      true
    );
    expect(dto.reason === null || typeof dto.reason === "string").toBe(true);
  },
};

describe("IPC contract: G1 Rust-serialized JSON fixtures (all 12 DTOs)", () => {
  const files = listRepoDir(...IPC_FIXTURE_PARTS).filter((f) =>
    f.endsWith(".json")
  );

  it("registers an explicit validator for every G1 fixture file (exact 12 == 12, zero fallbacks)", () => {
    expect(files).toHaveLength(12);
    expect(files).toEqual(Object.keys(G1_FIXTURE_VALIDATORS).sort());
  });

  for (const file of files) {
    it(`validates ${file} keys, runtime types, and TS contract`, () => {
      const validator = G1_FIXTURE_VALIDATORS[file];
      if (!validator) {
        throw new Error(`Unregistered G1 IPC fixture: ${file}`);
      }
      const raw = readRepoJsonFile(...IPC_FIXTURE_PARTS, file);
      validator(raw);
    });
  }

  // OD-3 B characterization: currently Rust serializes Option::None as explicit `null` in 4 DTOs
  // while TS optional fields use `?: T` without `| null`; Phase 1 adds `skip_serializing_if = "Option::is_none"`.
  it("characterizes OD-3 B current Rust Option::None explicit null wire output in G1 fixtures", () => {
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
    expect(pdf.outputPath).toBeNull();
    expect(pdf.engine).toBeNull();
    expect(fonts[1].matchedFile).toBeNull();
    expect(paras[1].styleId).toBeNull();
  });

  it.fails(
    "[OD-3 B Phase 1] Rust G1 IPC fixtures omit None optional fields instead of emitting explicit null",
    () => {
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
      expect("outputPath" in pdf).toBe(false);
      expect("engine" in pdf).toBe(false);
      expect("matchedFile" in fonts[1]).toBe(false);
      expect("styleId" in paras[1]).toBe(false);
    }
  );
});
