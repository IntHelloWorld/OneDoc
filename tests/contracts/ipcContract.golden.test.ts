import { describe, expect, it } from "vitest";
import type {
  CancelRenderResult,
  DocDocument,
  FontCheckResult,
  OdPackagePayload,
  PdfExportResult,
  RecoveryDraft,
  RenderDocxPdfResult,
  RenderEnginesStatus,
  RenderProgressEvent,
} from "../../src/types/document";
import type {
  DocxStyleAnalysis,
  DotxRoleMap,
  DoubleNumberingReport,
  ExemplarStylePool,
  StyleClaimApplyRequest,
  StyleClaimApplyResult,
  StyleClaimPlan,
  StyleClaimPlanRequest,
  StyleProfile,
  StudioTemplateSaveRequest,
  TemplateLeakAuditReport,
  TemplateLeakAuditRequest,
} from "../../src/types/style";
import type {
  DocxBodyStructureReport,
  RenderStudioDraftPdfResult,
  StudioDraftSessionInfo,
} from "../../src/types/studioCompare";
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
  it("matches Rust and TypeScript Tauri command sets 1-to-1 (exact 63 == 63)", () => {
    const libRs = readRepoTextFile("src-tauri", "src", "lib.rs");
    const tauriApiFiles = listRepoDir("src", "lib", "tauri").filter((f) =>
      f.endsWith(".ts")
    );
    const tsSources = tauriApiFiles
      .map((f) => readRepoTextFile("src", "lib", "tauri", f))
      .join("\n");

    const rustCommands = extractRustRegisteredCommands(libRs);
    const tsCommands = extractTsInvokedCommands(tsSources);

    expect(rustCommands).toHaveLength(63);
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

describe("IPC contract: G1 Rust-serialized JSON fixtures (all 10 DTOs)", () => {
  const files = listRepoDir(...IPC_FIXTURE_PARTS).filter((f) =>
    f.endsWith(".json")
  );

  it("registers an explicit validator for every G1 fixture file (exact 10 == 10, zero fallbacks)", () => {
    expect(files).toHaveLength(10);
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

  it("enforces zero-null wire contract on E09-T02 zoning and studio DTOs", () => {
    const sampleReport: DocxBodyStructureReport = {
      totalTopLevelChildren: 4,
      existingSlotChildIndices: [],
      groups: [
        {
          groupId: "g-1",
          kind: "heading",
          title: "Chapter 1",
          previewText: "Chapter 1 Intro",
          range: { startChildIdx: 1, endChildIdxExclusive: 3 },
          childCount: 2,
          anchorBlockId: "odp2",
          headingLevel: 1,
          containsToc: false,
          hasSectionBreak: false,
          hasPageBreak: false,
        },
      ],
      cutBoundaries: [
        { cutIdx: 0, allowed: true, anchorBlockId: "odp1" },
        { cutIdx: 1, allowed: false, disabledReason: "Inside table" },
      ],
      tocNotices: [
        {
          code: "StaleToc",
          message: "Existing TOC detected",
          range: { startChildIdx: 0, endChildIdxExclusive: 1 },
          anchorBlockId: "odp1",
        },
      ],
      fieldsSummary: {
        totalCount: 1,
        placeholderKeys: ["client"],
        docpropertyKeys: [],
        corePropertyKeys: [],
        fields: [
          {
            key: "client",
            label: "Client",
            sourceKind: "customToken",
            locations: ["prefixBody"],
            required: true,
          },
        ],
      },
      recommendedRange: { startChildIdx: 1, endChildIdxExclusive: 4 },
      warnings: [],
    };
    const sampleDraftResult: RenderStudioDraftPdfResult = {
      sessionId: "s-1",
      revision: 2,
      docKey: "od:studio-draft",
      ok: true,
      cached: false,
      durationMs: 12,
      scoped: false,
      pdfPath: "/tmp/draft.pdf",
      warnings: [],
      slotMeta: {
        kind: "userSelectedRange",
        hasPrefix: true,
        hasSuffix: true,
        slotSectionIndex: 0,
      },
    };
    const sampleStyleForAudit = readRepoJsonFile<StyleProfile>(
      ...IPC_FIXTURE_PARTS,
      "style_profile.json"
    );
    const sampleAuditReq: TemplateLeakAuditRequest = {
      sourceFilePath: "/tmp/source.docx",
      netPackage: true,
      stripMetadata: false,
      profileOverride: sampleStyleForAudit,
      zoneSelection: {
        mode: "userTopLevelRange",
        startChildIdx: 1,
        endChildIdxExclusive: 3,
      },
    };
    const sampleAuditReportEmpty: TemplateLeakAuditReport = {
      fixedZoneTexts: [],
      embeddedImages: [],
      outlineHeadings: [],
      customProperties: [],
      sanitizationNotices: [],
      headerFooterLock: { locked: false, lockedParts: [], reasons: [] },
      docPropsItems: [],
    };
    const sampleAuditReportWithDocProps: TemplateLeakAuditReport = {
      ...sampleAuditReportEmpty,
      docPropsItems: [
        { part: "docProps/core.xml", key: "creator", value: "OneDoc" },
      ],
    };
    const sampleSaveReq: StudioTemplateSaveRequest = {
      name: "Report",
      category: "gov",
      effectiveProfile: {} as StyleProfile,
      applyToLibrary: true,
      upgradeCurrentDocument: false,
      sourceFilePath: "/tmp/source.docx",
      zoneSelection: { mode: "styleOnly" },
    };
    assertNoNullValues(sampleReport, "DocxBodyStructureReport");
    assertNoNullValues(sampleDraftResult, "RenderStudioDraftPdfResult");
    assertNoNullValues(sampleAuditReq, "TemplateLeakAuditRequest");
    assertNoNullValues(sampleAuditReportEmpty, "TemplateLeakAuditReport.empty");
    assertNoNullValues(sampleAuditReportWithDocProps, "TemplateLeakAuditReport.docProps");
    assertNoNullValues(sampleSaveReq, "StudioTemplateSaveRequest");
  });

  it("enforces zero-null wire contract on E10-T03 exemplar style pool, claim plan, and double-numbering DTOs", () => {
    const sampleStyle = readRepoJsonFile<StyleProfile>(
      ...IPC_FIXTURE_PARTS,
      "style_profile.json"
    );
    const samplePool: ExemplarStylePool = {
      cards: [
        {
          sourceStyleId: "para:Heading1",
          displayName: "标题 1",
          sourceKind: "paragraph",
          previewSpec: sampleStyle.typography.h1,
          sampleExcerpt: "第一章 项目说明",
          occurrenceCount: 2,
          autoAssignedRoles: ["h1"],
          wordStyleId: "Heading1",
          detectedNumberingPattern: "第{zh1}章 ",
        },
        {
          sourceStyleId: "tableHeader",
          displayName: "表格表头",
          sourceKind: "tableHeader",
          previewSpec: sampleStyle.typography.tableHeader,
          sampleExcerpt: "指标 | 数值",
          occurrenceCount: 1,
          autoAssignedRoles: ["tableHeader"],
          headerBg: "#1E3A8A",
        },
      ],
      roleSlots: [
        {
          role: "h1",
          assignedSourceStyleIds: ["para:Heading1"],
          primarySourceStyleId: "para:Heading1",
          presetFallback: false,
          needsConfirmation: false,
        },
        {
          role: "caption",
          assignedSourceStyleIds: [],
          presetFallback: true,
          needsConfirmation: false,
        },
      ],
      matchedRoleCount: 1,
      pendingConfirmCount: 0,
    };
    const samplePlanReq: StyleClaimPlanRequest = {
      currentDraft: sampleStyle,
      pool: samplePool,
      submission: {
        assignments: [
          { role: "h1", sourceStyleIds: ["para:Heading1"] },
          { role: "caption", sourceStyleIds: [] },
        ],
        mode: "preserveManual",
      },
      manualOverridePointers: ["/typography/h1/sizePt"],
    };
    const samplePlan: StyleClaimPlan = {
      mode: "preserveManual",
      willUpdateCount: 1,
      willPreserveManualCount: 1,
      updatedRoles: ["h1"],
      preservedManualRoles: ["h1"],
      roleItems: [
        {
          role: "h1",
          action: "partial_preserve_manual",
          primarySourceStyleId: "para:Heading1",
          mergedSourceStyleIds: ["para:Heading1"],
          isOneToManyDerived: false,
          presetFallback: false,
          updatedPointers: ["/typography/h1/color"],
          preservedManualPointers: ["/typography/h1/sizePt"],
        },
        {
          role: "caption",
          action: "preset_fallback",
          mergedSourceStyleIds: [],
          isOneToManyDerived: false,
          presetFallback: true,
          updatedPointers: [],
          preservedManualPointers: [],
        },
      ],
      primaryContentOwnerBySource: {},
    };
    const sampleRoleMap: DotxRoleMap = {
      h1: "Heading1",
      tableHeader: "tableHeader",
      tableBody: "Normal",
      headerFooter: "headerFooter:default",
      roleAliases: { h2: ["SubStyleA", "LegacyH2"] },
      primaryContentOwners: { "para:Normal": "body" },
    };
    const sampleApplyReq: StyleClaimApplyRequest = {
      ...samplePlanReq,
      existingRoleMap: sampleRoleMap,
    };
    const sampleApplyRes: StyleClaimApplyResult = {
      profile: sampleStyle,
      roleMap: sampleRoleMap,
      plan: samplePlan,
    };
    const sampleDoubleNumbering: DoubleNumberingReport = {
      hasNativeHeadingNumbering: true,
      affectedRoles: [
        {
          role: "h1",
          styleId: "Heading1",
          styleName: "heading 1",
          numId: "1",
          ilvl: 0,
          expectedHeading: "第一章 项目说明",
          actualCombinedPreview: "第一章 第一章 项目说明",
          severity: "confirmed",
        },
      ],
      recommendedChoice: "native",
      summary: "confirmed",
      severity: "confirmed",
      sampleExpectedHeading: "第一章 项目说明",
      sampleActualCombinedPreview: "第一章 第一章 项目说明",
    };
    const sampleSessionInfo: Pick<
      StudioDraftSessionInfo,
      "doubleNumbering" | "exemplarStylePool"
    > = {
      doubleNumbering: sampleDoubleNumbering,
      exemplarStylePool: samplePool,
    };

    assertNoNullValues(samplePool, "ExemplarStylePool");
    assertNoNullValues(samplePlanReq, "StyleClaimPlanRequest");
    assertNoNullValues(samplePlan, "StyleClaimPlan");
    assertNoNullValues(sampleApplyReq, "StyleClaimApplyRequest");
    assertNoNullValues(sampleApplyRes, "StyleClaimApplyResult");
    assertNoNullValues(sampleDoubleNumbering, "DoubleNumberingReport");
    assertNoNullValues(sampleSessionInfo, "StudioDraftSessionInfo(E10-T03)");
  });
});
