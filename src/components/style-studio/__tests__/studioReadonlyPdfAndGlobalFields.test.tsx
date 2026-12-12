// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { forwardRef, useImperativeHandle, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const testState = vi.hoisted(() => ({
  isTauri: true,
}));

const pdfViewerMock = vi.hoisted(() => ({
  viewerOpts: [] as Array<Record<string, unknown>>,
}));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: vi.fn(),
}));

vi.mock("pdfjs-dist/web/pdf_viewer.mjs", () => ({
  EventBus: class {
    on() {}
    off() {}
    dispatch() {}
  },
  FindState: { NOT_FOUND: 1, WRAPPED: 2, FOUND: 0 },
  GenericL10n: class {},
  PDFFindController: class {},
  PDFLinkService: class {
    setViewer() {}
    setDocument() {}
  },
  PDFViewer: class {
    constructor(opts: Record<string, unknown>) {
      pdfViewerMock.viewerOpts.push(opts);
    }
    setDocument() {}
  },
}));

vi.mock("../../pdf/PdfJsSurface", async () => {
  const React = await import("react");
  return {
    PdfJsSurface: forwardRef(function MockPdfJsSurface(
      props: {
        pdfPath: string | null;
        resetKey?: string;
        disableTextSelection?: boolean;
        onSelectTargetAnchor?: (
          anchorId: string,
          meta: {
            page: number;
            yRatio: number;
            zoneHint?: "header" | "footer";
            nearestBlockId?: string;
          }
        ) => void;
        onActiveScrollContainerChange?: (el: HTMLDivElement | null) => void;
      },
      ref: React.ForwardedRef<{
        getScrollContainer: () => HTMLDivElement | null;
        scrollToBlock: () => boolean;
        scrollToPage: () => boolean;
        scrollToPageRatio: () => boolean;
        getViewportPagePosition: () => { page: number; yRatio: number } | null;
        measureAnchors: () => { anchors: []; maxScrollY: number };
      }>
    ) {
      const containerRef = useRef<HTMLDivElement | null>(null);
      React.useEffect(() => {
        props.onActiveScrollContainerChange?.(containerRef.current);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      useImperativeHandle(ref, () => ({
        getScrollContainer: () => containerRef.current,
        scrollToBlock: () => true,
        scrollToPage: () => true,
        scrollToPageRatio: () => true,
        getViewportPagePosition: () => ({ page: 1, yRatio: 0.2 }),
        measureAnchors: () => ({ anchors: [], maxScrollY: 0 }),
      }));
      return (
        <div
          ref={containerRef}
          data-testid={`mock-pdf-${props.resetKey ?? "default"}`}
          data-pdf-path={props.pdfPath ?? ""}
          data-disable-text-selection={
            props.disableTextSelection ? "true" : "false"
          }
        >
          {props.onSelectTargetAnchor && (
            <>
              <button type="button" data-testid="mock-pane-a-click-odp0" onClick={() => props.onSelectTargetAnchor?.("odp0", { page: 1, yRatio: 0.25, nearestBlockId: "odp0" })}>odp0</button>
              <button type="button" data-testid="mock-pane-a-click-table-fallback" onClick={() => props.onSelectTargetAnchor?.("odp1", { page: 1, yRatio: 0.45, nearestBlockId: "odp1" })}>odp1</button>
              <button type="button" data-testid="mock-pane-a-click-hf-sec2" onClick={() => props.onSelectTargetAnchor?.("odp4", { page: 2, yRatio: 0.05, zoneHint: "header", nearestBlockId: "odp4" })}>hf-sec2</button>
            </>
          )}
        </div>
      );
    }),
  };
});

const tauriMocks = vi.hoisted(() => ({
  inspectDocxBodyStructure: vi.fn(),
  openStudioDraftSession: vi.fn(),
  renderStudioDraftPdf: vi.fn(),
  closeStudioDraftSession: vi.fn(async () => true),
  inspectFixedZoneTextView: vi.fn(),
  applyFixedZoneFieldRewrites: vi.fn(),
  auditDotxTemplateLeak: vi.fn(),
  saveStudioTemplate: vi.fn(),
  listDotxTemplates: vi.fn(async () => []),
  exportDotxEditCopy: vi.fn(),
  openLocalFile: vi.fn(async () => {}),
  checkInstalledFonts: vi.fn(async () => []),
  compileOdPreviewBase64: vi.fn(async () => ({ pdfBase64: "", warnings: [] })),
  renderDocxPdf: vi.fn(async () => ({
    ok: true,
    pdfPath: "/tmp/truth.pdf",
    cached: true,
    durationMs: 5,
    pages: 2,
    isTruthGrade: true,
    warnings: [],
  })),
  subscribeRenderProgress: vi.fn(async () => () => {}),
  getRenderEngines: vi.fn(async () => ({
    available: true,
    engines: [
      {
        kind: "word" as const,
        displayName: "Microsoft Word",
        version: "16.0",
        isTruthGrade: true,
        isDefaultDocxHost: true,
      },
    ],
    truthPreviewSupported: true,
    circuitBroken: false,
  })),
  cancelRenderJob: vi.fn(async () => ({
    docKey: "od:studio-draft",
    cancelledQueued: false,
    cancelledActive: false,
  })),
  saveRecoveryDraft: vi.fn(async () => true),
  deleteRecoveryDraft: vi.fn(async () => true),
  listRecoveryDrafts: vi.fn(async () => []),
}));

vi.mock("../../../lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/tauri")>();
  return {
    ...actual,
    isTauriRuntime: () => testState.isTauri,
    inspectDocxBodyStructure: tauriMocks.inspectDocxBodyStructure,
    openStudioDraftSession: tauriMocks.openStudioDraftSession,
    renderStudioDraftPdf: tauriMocks.renderStudioDraftPdf,
    closeStudioDraftSession: tauriMocks.closeStudioDraftSession,
    inspectFixedZoneTextView: tauriMocks.inspectFixedZoneTextView,
    applyFixedZoneFieldRewrites: tauriMocks.applyFixedZoneFieldRewrites,
    auditDotxTemplateLeak: tauriMocks.auditDotxTemplateLeak,
    saveStudioTemplate: tauriMocks.saveStudioTemplate,
    listDotxTemplates: tauriMocks.listDotxTemplates,
    exportDotxEditCopy: tauriMocks.exportDotxEditCopy,
    openLocalFile: tauriMocks.openLocalFile,
    checkInstalledFonts: tauriMocks.checkInstalledFonts,
    compileOdPreviewBase64: tauriMocks.compileOdPreviewBase64,
    renderDocxPdf: tauriMocks.renderDocxPdf,
    subscribeRenderProgress: tauriMocks.subscribeRenderProgress,
    getRenderEngines: tauriMocks.getRenderEngines,
    cancelRenderJob: tauriMocks.cancelRenderJob,
    saveRecoveryDraft: tauriMocks.saveRecoveryDraft,
    deleteRecoveryDraft: tauriMocks.deleteRecoveryDraft,
    listRecoveryDrafts: tauriMocks.listRecoveryDrafts,
  };
});

import {
  BUILTIN_STYLE_PRESETS,
  cloneStyleProfile,
} from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import type { FixedZoneTextView, StyleProfile } from "../../../types/style";
import type {
  DocxBodyStructureReport,
  StudioDraftSessionInfo,
} from "../../../types/studioCompare";
import {
  createViewerSlot,
  resolveClickBlockInSlot,
} from "../../pdf/pdfSurfaceHelpers";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { StudioFixedZoneFieldsPanel } from "../StudioFixedZoneFieldsPanel";
import { useStudioFixedZoneFields } from "../useStudioFixedZoneFields";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";

const INITIAL_STORE_STATE = useAppStore.getState();

function resetStoreState() {
  useAppStore.setState(INITIAL_STORE_STATE, true);
}

function makeDraftProfile(id = "tpl-e11-t04", name = "双向映射模板"): StyleProfile {
  const p = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  p.id = id;
  p.name = name;
  p.category = "custom";
  return p;
}

function makeStructureReport(): DocxBodyStructureReport {
  return {
    totalTopLevelChildren: 6,
    existingSlotChildIndices: [],
    groups: [
      {
        groupId: "g0",
        kind: "cover",
        title: "封面抬头",
        previewText: "文号与审批表",
        range: { startChildIdx: 0, endChildIdxExclusive: 3 },
        childCount: 3,
        anchorBlockId: "odp0",
        containsToc: false,
        hasSectionBreak: true,
        hasPageBreak: false,
        sectionIndex: 1,
      },
      {
        groupId: "g1",
        kind: "heading_section",
        title: "正文主体",
        previewText: "正文内容",
        range: { startChildIdx: 3, endChildIdxExclusive: 6 },
        childCount: 3,
        anchorBlockId: "odp3",
        containsToc: false,
        hasSectionBreak: false,
        hasPageBreak: false,
        sectionIndex: 2,
      },
    ],
    cutBoundaries: [
      { cutIdx: 0, allowed: true, anchorBlockId: "odp0" },
      { cutIdx: 3, allowed: true, anchorBlockId: "odp3" },
      { cutIdx: 6, allowed: true },
    ],
    tocNotices: [],
    fieldsSummary: {
      totalCount: 3,
      placeholderKeys: ["doc_no", "party_a"],
      docpropertyKeys: [],
      corePropertyKeys: [],
      fields: [],
    },
    recommendedRange: { startChildIdx: 3, endChildIdxExclusive: 6 },
    containsToc: false,
    warnings: [],
  };
}

function makeSession(profile: StyleProfile): StudioDraftSessionInfo {
  return {
    sessionId: "sess-e11-t04",
    sourceFilePath: "C:/tmp/contract.docx",
    sourceRenderPath: "C:/tmp/contract.docx",
    sourceDocKey: "studio-src:sess-e11-t04",
    draftDocKey: "studio-draft:sess-e11-t04",
    sourceKind: "docx",
    dotxNormalizedInMemory: false,
    convertedFromLegacy: false,
    profile,
    roleMap: {
      body: "Normal",
      h1: "Heading1",
      h2: "Heading2",
      h3: "Heading3",
      h4: "Heading4",
    },
    slotMeta: {
      kind: "userSelectedRange",
      hasPrefix: true,
      hasSuffix: false,
      slotSectionIndex: 1,
    },
    importedDoc: {
      id: "doc-session",
      title: "范文",
      blocks: [
        {
          id: "b-1",
          type: "paragraph",
          runs: [{ text: "正文段落", bold: false, italic: false }],
        },
      ],
      styleProfileId: profile.id,
      updatedAt: "2026-12-08T00:00:00Z",
    },
    conversionDiagnostics: [],
    anchorMappings: [
      {
        sourceAnchorId: "odp0",
        draftBlockId: "b-1",
        blockType: "paragraph",
        sourceTopLevelIndex: 0,
        isPrefixFixed: true,
      },
      {
        sourceAnchorId: "odp1",
        draftBlockId: "b-1",
        blockType: "table",
        sourceTopLevelIndex: 1,
        isPrefixFixed: true,
      },
      {
        sourceAnchorId: "odp4",
        draftBlockId: "b-1",
        blockType: "paragraph",
        sourceTopLevelIndex: 4,
        isPrefixFixed: false,
      },
    ],
    warnings: [],
  };
}

function makeE11T04View(): FixedZoneTextView {
  return {
    targetKind: "studio_session",
    sessionId: "sess-e11-t04",
    shellHash: "hash-t04-v1",
    canEdit: true,
    paragraphs: [
      {
        part: "prefix",
        zone: "prefix",
        paraIndex: 0,
        text: "文号：{{doc_no}} 甲方：{{party_a}} 签发单位：____",
        inTableCell: false,
        anchorBlockId: "odp0",
        anchorConfidence: "paragraph",
        lockedSpans: [],
        existingTokens: [
          { charStart: 3, charEnd: 13, rawToken: "{{doc_no}}", fieldKey: "doc_no" },
          { charStart: 17, charEnd: 28, rawToken: "{{party_a}}", fieldKey: "party_a" },
        ],
      },
      {
        part: "prefix",
        zone: "prefix",
        paraIndex: 1,
        text: "承办人：____",
        inTableCell: true,
        anchorBlockId: "odp1",
        anchorConfidence: "table_fallback",
        tableId: "prefix#tbl-0",
        rowIndex: 0,
        colIndex: 0,
        lockedSpans: [],
        existingTokens: [],
      },
      {
        part: "prefix",
        zone: "prefix",
        paraIndex: 2,
        text: "复核人：____",
        inTableCell: true,
        anchorBlockId: "odp1",
        anchorConfidence: "table_fallback",
        tableId: "prefix#tbl-0",
        rowIndex: 0,
        colIndex: 1,
        lockedSpans: [],
        existingTokens: [],
      },
      {
        part: "prefix",
        zone: "prefix",
        paraIndex: 3,
        text: "特此通知。",
        inTableCell: false,
        anchorBlockId: "odp2",
        anchorConfidence: "paragraph",
        lockedSpans: [],
        existingTokens: [],
      },
      {
        part: "word/header2.xml",
        zone: "header",
        paraIndex: 0,
        text: "偶数页页眉：{{party_a}} 密级：____",
        inTableCell: false,
        lockedSpans: [],
        existingTokens: [
          { charStart: 6, charEnd: 17, rawToken: "{{party_a}}", fieldKey: "party_a" },
        ],
      },
      {
        part: "word/header4.xml",
        zone: "header",
        paraIndex: 0,
        text: "锁定页眉：____",
        inTableCell: false,
        lockedSpans: [],
        existingTokens: [],
      },
    ],
    candidates: [
      {
        candidateId: "c-prefix-0",
        part: "prefix",
        zone: "prefix",
        paraIndex: 0,
        charStart: 34,
        charEnd: 38,
        occurrenceIndex: 0,
        matchedText: "____",
        patternKind: "underline_blank",
        suggestedKey: "issuer",
        defaultSelected: false,
        canAutoRewrite: true,
      },
      {
        candidateId: "c-tbl-1",
        part: "prefix",
        zone: "prefix",
        paraIndex: 1,
        charStart: 4,
        charEnd: 8,
        occurrenceIndex: 0,
        matchedText: "____",
        patternKind: "underline_blank",
        suggestedKey: "handler",
        defaultSelected: false,
        canAutoRewrite: true,
      },
      {
        candidateId: "c-hdr2-0",
        part: "word/header2.xml",
        zone: "header",
        paraIndex: 0,
        charStart: 21,
        charEnd: 25,
        occurrenceIndex: 0,
        matchedText: "____",
        patternKind: "underline_blank",
        suggestedKey: "sec_level",
        defaultSelected: false,
        canAutoRewrite: true,
      },
    ],
    fields: [
      {
        key: "doc_no",
        label: "文号",
        sourceKind: "placeholder",
        required: false,
        locations: ["prefixBody"],
      },
      {
        key: "party_a",
        label: "甲方",
        sourceKind: "placeholder",
        required: false,
        locations: ["prefixBody", "header"],
      },
    ],
    diagnostics: [],
    hfScopes: [
      {
        sectionIndex: 2,
        part: "word/header2.xml",
        zone: "header",
        headerFooterKind: "even",
        scopeLabel: "第 2 节 偶数页",
        linkToPrevious: false,
        syncSectionIndices: [2],
        locked: false,
        anchorBlockId: "odp4",
      },
      {
        sectionIndex: 3,
        part: "word/header2.xml",
        zone: "header",
        headerFooterKind: "default",
        scopeLabel: "第 3 节 沿用上节（修改将同步第 2–3 节）",
        linkToPrevious: true,
        syncSectionIndices: [2, 3],
        locked: false,
        anchorBlockId: "odp5",
      },
      {
        sectionIndex: 4,
        part: "word/header4.xml",
        zone: "header",
        headerFooterKind: "default",
        scopeLabel: "第 4 节 常规页",
        linkToPrevious: false,
        syncSectionIndices: [4],
        locked: true,
        lockReasons: ["页眉页脚包含浮图/绘图对象"],
      },
    ],
    headerFooterLock: {
      locked: true,
      lockedParts: ["word/header4.xml"],
      reasons: ["页眉页脚包含浮图/绘图对象"],
    },
  };
}

describe("E11-T04: Read-Only Pane A PDF Targeting, 3-State Fields, H&F Scopes & Global Inventory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, "innerWidth", {
      value: 1440,
      writable: true,
      configurable: true,
    });
    resetModalStackForTests();
    resetStoreState();
    testState.isTauri = true;
    const profile = makeDraftProfile();
    tauriMocks.inspectDocxBodyStructure.mockResolvedValue(makeStructureReport());
    tauriMocks.openStudioDraftSession.mockResolvedValue(makeSession(profile));
    tauriMocks.renderStudioDraftPdf.mockImplementation(async (req) => ({
      sessionId: req.sessionId,
      revision: req.revision,
      superseded: false,
      docKey: "studio-draft:sess-e11-t04",
      ok: true,
      pdfPath: "C:/tmp/draft-t04.pdf",
      cached: false,
      durationMs: 8,
      pages: 2,
      isTruthGrade: true,
      scoped: false,
      warnings: [],
    }));
    tauriMocks.inspectFixedZoneTextView.mockResolvedValue(makeE11T04View());
  });

  afterEach(() => {
    cleanup();
    resetModalStackForTests();
    resetStoreState();
  });

  it("verifies CSS & helper-level read-only text selection suppression and margin zoneHint detection", () => {
    const css = fs.readFileSync(
      path.join(process.cwd(), "src/components/pdf/pdf-surface.css"),
      "utf8"
    );
    expect(css).toContain(".onedoc-pdf-surface--no-select");
    expect(css).toContain("user-select: none");
    expect(css).toContain(".onedoc-pdf-surface--no-select .textLayer");
    expect(css).toContain("pointer-events: none");

    pdfViewerMock.viewerOpts.length = 0;
    createViewerSlot(
      document.createElement("div"),
      document.createElement("div"),
      0,
      { current: 0 },
      { current: {} },
      { disableTextSelection: true }
    );
    expect(pdfViewerMock.viewerOpts[0]?.textLayerMode).toBe(0);

    const viewerEl = document.createElement("div");
    const pageEl = document.createElement("div");
    pageEl.className = "page";
    pageEl.setAttribute("data-page-number", "2");
    pageEl.getBoundingClientRect = () =>
      ({ top: 0, height: 1000, bottom: 1000, left: 0, right: 600, width: 600 } as DOMRect);
    const spanEl = document.createElement("span");
    pageEl.appendChild(spanEl);
    viewerEl.appendChild(pageEl);

    const mockSlot = { viewerEl } as unknown as Parameters<typeof resolveClickBlockInSlot>[0];
    const mockLayoutMap = {
      mode: "od" as const,
      totalPages: 2,
      anchors: [
        { blockId: "odp0", page: 1, yRatio: 0.2, interpolated: false },
        { blockId: "odp4", page: 2, yRatio: 0.22, interpolated: false },
      ],
      byBlockId: new Map(),
    };

    vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "selected text in right pane",
    } as Selection);

    // Without ignoreSelection, selection suppresses click; with ignoreSelection (Pane A), click resolves.
    expect(resolveClickBlockInSlot(mockSlot, mockLayoutMap, spanEl, 350)).toBeNull();
    const bodyHit = resolveClickBlockInSlot(mockSlot, mockLayoutMap, spanEl, 350, {
      ignoreSelection: true,
    });
    expect(bodyHit?.blockId).toBe("odp4");
    expect(bodyHit?.zoneHint).toBeUndefined();

    const headerHit = resolveClickBlockInSlot(mockSlot, mockLayoutMap, spanEl, 40, {
      ignoreSelection: true,
    });
    expect(headerHit?.zoneHint).toBe("header");

    const footerHit = resolveClickBlockInSlot(mockSlot, mockLayoutMap, spanEl, 940, {
      ignoreSelection: true,
    });
    expect(footerHit?.zoneHint).toBe("footer");
    vi.restoreAllMocks();
  });

  it("handles Pane A click targeting, table_fallback picker, 3 visual layers, H&F lock/scope, and Global Inventory", async () => {
    useAppStore.setState({ activeFilePath: null, activeFileKind: undefined });
    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word",
      sourceDocxPath: "C:/tmp/contract.docx",
    });

    const { container } = render(<TemplateStudioOverlay />);
    await waitFor(() =>
      expect(tauriMocks.openStudioDraftSession).toHaveBeenCalledTimes(1)
    );
    fireEvent.click(screen.getByRole("tab", { name: "当前片段" }));

    // 1. Pane A disables text selection & supports targeting
    const paneA = await screen.findByTestId("mock-pdf-studio-src:sess-e11-t04");
    expect(paneA.getAttribute("data-disable-text-selection")).toBe("true");

    // 2. Wait for fixed-zone text view & inspect 3 visual layers
    const para0 = await screen.findByTestId("fz-para-prefix-0");
    const taggedSpans = para0.querySelectorAll('[data-fz-visual-layer="tagged"]');
    expect(taggedSpans.length).toBe(2);
    expect(taggedSpans[0].className).toContain("bg-[#2563EB]");

    const candSpans = para0.querySelectorAll('[data-fz-visual-layer="candidate"]');
    expect(candSpans.length).toBe(1);
    expect(candSpans[0].className).toContain("border-dashed");
    expect(candSpans[0].className).toContain("border-[#D97706]");

    const litSpans = para0.querySelectorAll('[data-fz-visual-layer="fixed_literal"]');
    expect(litSpans.length).toBeGreaterThan(0);
    expect(litSpans[0].className).toContain("text-[#0F172A]");

    // 3. Clicking 保留固定 shrinks pending count (待核 3 -> 待核 2)
    expect(screen.getByTestId("template-studio-inspector").textContent).toContain("已标 2 / 待核 3");
    fireEvent.click(screen.getByTestId("fz-cand-keep-btn-c-prefix-0"));
    expect(screen.getByTestId("template-studio-inspector").textContent).toContain("已标 2 / 待核 2");

    // 4. Click Pane A table_fallback highlights whole table & exposes inline cell picker
    fireEvent.click(screen.getByTestId("mock-pane-a-click-table-fallback"));
    const cell1Para = screen.getByTestId("fz-para-prefix-1");
    const cell2Para = screen.getByTestId("fz-para-prefix-2");
    expect(cell1Para.getAttribute("data-table-fallback-highlighted")).toBe("true");
    expect(cell2Para.getAttribute("data-table-fallback-highlighted")).toBe("true");
    const picker = screen.getByTestId("fz-table-fallback-picker");
    expect(picker.textContent).toContain("第 1 行 第 1 列");
    expect(picker.textContent).toContain("第 1 行 第 2 列");
    fireEvent.click(screen.getByTestId("fz-table-cell-pick-prefix-2"));
    expect(screen.getByTestId("fz-para-prefix-2").getAttribute("data-para-targeted")).toBe("true");

    // 5. Click Pane A page 2 header opens Section 2 Even H&F scope; Section 3 shows linkToPrevious; Section 4 shows lock banner
    fireEvent.click(screen.getByTestId("mock-pane-a-click-hf-sec2"));
    expect(screen.getByTestId("fz-hf-scope-banner").textContent).toContain("第 2 节 偶数页");

    fireEvent.click(screen.getByTestId("fz-hf-scope-pill-3-header-default"));
    expect(screen.getByTestId("fz-hf-scope-banner").textContent).toContain(
      "第 3 节 沿用上节（修改将同步第 2–3 节）"
    );

    fireEvent.click(screen.getByTestId("fz-hf-scope-pill-4-header-default"));
    const hfLockBanner = screen.getByTestId("fz-hf-locked-banner");
    expect(hfLockBanner.textContent).toContain("页眉页脚包含浮图/绘图对象");
    expect(hfLockBanner.textContent).toContain("在 Word 中微调固定区");
    expect(screen.queryByTestId("fz-apply-candidates-btn")).toBeNull();
    expect(tauriMocks.applyFixedZoneFieldRewrites).not.toHaveBeenCalled();

    // Reset back to all zones
    fireEvent.click(screen.getByTestId("fz-scope-all-btn"));

    // 6. Global Fields Inventory (全局字段 (N) ›) + jump across occurrences
    fireEvent.click(screen.getByTestId("studio-global-fields-btn"));
    const inv = await screen.findByTestId("studio-global-fields-inventory");
    expect(inv.textContent).toContain("{{party_a}}");
    expect(inv.textContent).toContain("出现在 2 处");
    fireEvent.click(screen.getByTestId("studio-global-field-jump-party_a-1"));
    await waitFor(() =>
      expect(
        screen.getByTestId("fz-para-word/header2.xml-0").getAttribute("data-para-targeted")
      ).toBe("true")
    );

    // 7. Manual selection bar key autocomplete + same-name sync reminder
    fireEvent.click(screen.getByTestId("fz-scope-all-btn"));
    const fixedLiteralNode = Array.from(
      screen.getByTestId("fz-para-prefix-3").querySelectorAll('[data-fz-seg-start]')
    )[0]?.firstChild;
    expect(fixedLiteralNode).toBeTruthy();
    const selRange = document.createRange();
    selRange.setStart(fixedLiteralNode!, 0);
    selRange.setEnd(fixedLiteralNode!, 2);
    const fakeSel = {
      rangeCount: 1,
      isCollapsed: false,
      getRangeAt: () => selRange,
    } as unknown as Selection;
    vi.spyOn(window, "getSelection").mockReturnValue(fakeSel);
    fireEvent.mouseUp(screen.getByTestId("fz-para-prefix-3").querySelector("[data-fz-para-key]")!);
    const keyInput = (await screen.findByTestId("fz-manual-key-input")) as HTMLInputElement;
    expect(keyInput.getAttribute("list")).toBe("fz-existing-keys-datalist");
    fireEvent.click(screen.getByTestId("fz-suggest-key-party_a"));
    const syncNotice = screen.getByTestId("fz-same-name-sync-notice");
    expect(syncNotice.textContent).toMatch(/^出现在 2 处：.*（同名同步）$/);

    // 8. Zero `·` middle-dot separators anywhere in Studio UI chrome
    expect(container.textContent ?? "").not.toContain("·");
  });

  it("resets transient H&F filter, highlight, confirmations, dismissals, and global inventory across template switch", async () => {
    tauriMocks.inspectFixedZoneTextView.mockImplementation(async (req) => ({
      ...makeE11T04View(),
      targetKind: "library_template",
      templateId: req.templateId,
      templateRevision: req.expectedRevision ?? "rev-1",
    }));

    function Harness({ templateId, rev }: { templateId: string; rev: string }) {
      const fieldsState = useStudioFixedZoneFields({
        active: true,
        studioMode: "edit_library",
        templateId,
        expectedRevision: rev,
        hasLibraryOwnership: true,
        isBuiltin: false,
      });
      return <StudioFixedZoneFieldsPanel fieldsState={fieldsState} />;
    }

    const { rerender } = render(<Harness templateId="tpl-a" rev="rev-a1" />);
    await screen.findByTestId("fz-para-prefix-0");

    // Mutate all 5 transient states on tpl-a
    fireEvent.click(screen.getByTestId("fz-para-keep-btn-prefix-3"));
    expect(screen.getByTestId("fz-para-confirmed-fixed-prefix-3")).toBeTruthy();
    fireEvent.click(screen.getByTestId("fz-cand-keep-btn-c-prefix-0"));
    expect(screen.queryByTestId("fz-cand-keep-btn-c-prefix-0")).toBeNull();
    fireEvent.click(screen.getByTestId("studio-global-fields-btn"));
    await screen.findByTestId("studio-global-fields-inventory");
    fireEvent.click(screen.getByTestId("studio-global-field-jump-party_a-1"));
    expect(screen.getByTestId("fz-hf-scope-banner")).toBeTruthy();
    expect(screen.getByTestId("fz-para-word/header2.xml-0").getAttribute("data-para-targeted")).toBe("true");
    expect(screen.queryByTestId("fz-para-prefix-0")).toBeNull();
    fireEvent.click(screen.getByTestId("studio-global-fields-btn"));
    expect(screen.getByTestId("studio-global-fields-inventory")).toBeTruthy();

    // CAS revision bump on the SAME template preserves active transient state
    rerender(<Harness templateId="tpl-a" rev="rev-a2" />);
    await waitFor(() => expect(tauriMocks.inspectFixedZoneTextView).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("studio-global-fields-inventory")).toBeTruthy();
    fireEvent.click(screen.getByTestId("studio-global-fields-btn"));
    expect(screen.getByTestId("fz-hf-scope-banner")).toBeTruthy();
    expect(screen.getByTestId("fz-para-word/header2.xml-0").getAttribute("data-para-targeted")).toBe("true");
    fireEvent.click(screen.getByTestId("studio-global-fields-btn"));

    // Switching templateId resets global inventory, H&F filter, target highlight, dismissals, and confirmations
    rerender(<Harness templateId="tpl-b" rev="rev-b1" />);
    await waitFor(() =>
      expect(tauriMocks.inspectFixedZoneTextView).toHaveBeenLastCalledWith(
        expect.objectContaining({ templateId: "tpl-b" })
      )
    );
    expect(screen.queryByTestId("studio-global-fields-inventory")).toBeNull();
    expect(screen.queryByTestId("fz-hf-scope-banner")).toBeNull();
    expect(await screen.findByTestId("fz-para-prefix-0")).toBeTruthy();
    expect(screen.getByTestId("fz-cand-keep-btn-c-prefix-0")).toBeTruthy();
    expect(screen.getByTestId("fz-para-keep-btn-prefix-3")).toBeTruthy();
    expect(screen.queryByTestId("fz-para-confirmed-fixed-prefix-3")).toBeNull();
    expect(screen.getByTestId("fz-para-word/header2.xml-0").getAttribute("data-para-targeted")).toBe("false");
  });
});
