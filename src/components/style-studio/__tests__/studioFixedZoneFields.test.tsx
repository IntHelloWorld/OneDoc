// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { forwardRef, useImperativeHandle, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

const testState = vi.hoisted(() => ({
  isTauri: true,
}));

vi.mock("../../pdf/PdfJsSurface", async () => {
  const React = await import("react");
  return {
    PdfJsSurface: forwardRef(function MockPdfJsSurface(
      props: {
        pdfPath: string | null;
        resetKey?: string;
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
        />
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
  listDotxTemplates: vi.fn(async () => [] as DotxTemplateEntry[]),
  exportDotxEditCopy: vi.fn(),
  openLocalFile: vi.fn(async () => {}),
  checkInstalledFonts: vi.fn(async () => []),
  compileOdPreviewBase64: vi.fn(async () => ({ pdfBase64: "", warnings: [] })),
  renderDocxPdf: vi.fn(async () => ({
    ok: true,
    engine: "word",
    pdfPath: "/tmp/truth.pdf",
    cached: true,
    durationMs: 5,
    pages: 1,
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
    inspectStudioSourceFormat: vi.fn((await import("./helpers/studioChildren")).inspectSourceFixture),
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
import type {
  DotxTemplateEntry,
  FixedZoneTextView,
  StyleProfile,
  TemplateLeakAuditReport,
} from "../../../types/style";
import type {
  DocxBodyStructureReport,
  StudioDraftSessionInfo,
} from "../../../types/studioCompare";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { FixedZoneTextSelector } from "../FixedZoneTextSelector";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";
import { chooseLegacyStudio } from "./helpers/legacyStudio";

const INITIAL_STORE_STATE = useAppStore.getState();

function resetStoreState() {
  useAppStore.setState(INITIAL_STORE_STATE, true);
}

function assertNoBannedUiTokens(html: string) {
  expect(html).not.toMatch(/bg-zinc-900|bg-zinc-950|bg-black|accent-zinc-900/);
  expect(html).not.toMatch(/indigo|violet|purple/i);
  expect(html).not.toMatch(/lucide-sparkles/i);
}

function makeDraftProfile(id = "custom-tpl-1", name = "定制公文母版"): StyleProfile {
  const p = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  p.id = id;
  p.name = name;
  p.category = "custom";
  return p;
}

function makeSessionView(override?: Partial<FixedZoneTextView>): FixedZoneTextView {
  return {
    targetKind: "studio_session",
    sessionId: "sess-fields-ui",
    fieldRevision: 0, shellHash: "hash-v1",
    canEdit: true,
    paragraphs: [
      {
        part: "prefix",
        zone: "prefix",
        paraIndex: 0,
        text: "甲方：____ 乙方：____",
        inTableCell: false,
        lockedSpans: [],
        existingTokens: [],
      },
      {
        part: "word/header1.xml",
        zone: "header",
        paraIndex: 1,
        text: "文号：[文号]",
        inTableCell: false,
        altContentScopeId: "alt-0",
        altBranch: "choice",
        altPairingStatus: "paired",
        pairedParaIndex: 2,
        lockedSpans: [],
        existingTokens: [],
      },
      {
        part: "word/header1.xml",
        zone: "header",
        paraIndex: 2,
        text: "文号：[文号]",
        inTableCell: false,
        altContentScopeId: "alt-0",
        altBranch: "fallback",
        altPairingStatus: "paired",
        pairedParaIndex: 1,
        lockedSpans: [],
        existingTokens: [],
      },
    ],
    fields: [],
    diagnostics: [],
    ...override,
  };
}

function makeFakeSessionInfo(profile: StyleProfile): StudioDraftSessionInfo {
  return {
    fieldRevision: 0, sessionId: "sess-fields-ui",
    sourceFilePath: "C:/tmp/source.docx",
    sourceRenderPath: "C:/tmp/source.docx",
    sourceDocKey: "studio-src:sess-fields-ui",
    draftDocKey: "studio-draft:sess-fields-ui",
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
      kind: "bodyTag",
      hasPrefix: true,
      hasSuffix: false,
      slotSectionIndex: 0,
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
      updatedAt: "2026-12-07T00:00:00Z",
    },
    conversionDiagnostics: [],
    anchorMappings: [],
    warnings: [],
  };
}

function makeFakeStructure(): DocxBodyStructureReport {
  return {
    totalTopLevelChildren: 3,
    children: Array.from({ length: 3 }, (_, childIdx) => ({
      childIdx, kind: "paragraph" as const, previewText: "Text " + childIdx,
      anchorBlockId: "odp" + childIdx, sectionIndex: 1, containsToc: false, hasSectionBreak: false,
    })),
    existingSlotChildIndices: [1],
    groups: [{
      groupId: "g1", kind: "section", title: "Example", previewText: "Text 0",
      range: { startChildIdx: 0, endChildIdxExclusive: 3 }, childCount: 3,
      sectionIndex: 1, hasSectionBreak: false, containsToc: false, hasPageBreak: false,
    }],
    cutBoundaries: [0, 1, 2, 3].map(cutIdx => ({ cutIdx, allowed: true })),
    tocNotices: [],
    fieldsSummary: {
      totalCount: 0,
      placeholderKeys: [],
      docpropertyKeys: [],
      corePropertyKeys: [],
      fields: [],
    },
    warnings: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  testState.isTauri = true;
  Object.defineProperty(window, "innerWidth", {
    value: 1440,
    writable: true,
    configurable: true,
  });
  resetModalStackForTests();
  resetStoreState();
});

afterEach(() => {
  cleanup();
  resetModalStackForTests();
});

async function selectSecondBlank() {
  const para = await screen.findByTestId("fz-para-prefix-0");
  const span = para.querySelector('[data-fz-seg-start="0"]')!;
  const range = document.createRange();
  range.setStart(span.firstChild!, 11);
  range.setEnd(span.firstChild!, 15);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent.mouseUp(span);
  fireEvent.change(await screen.findByTestId("fz-manual-key-input"), { target: { value: "party_b" } });
  fireEvent.click(screen.getByTestId("fz-manual-apply-btn"));
}

describe("Studio Fixed-Zone Fields UI & Workflows (E09-T04)", () => {
  it("marks only the selected occurrence in a manual session, refreshes explicitly and audits that session", async () => {
    const prof = makeDraftProfile("draft-from-word", "范文提取模板");
    tauriMocks.inspectDocxBodyStructure.mockResolvedValue(makeFakeStructure());
    tauriMocks.openStudioDraftSession.mockResolvedValue(makeFakeSessionInfo(prof));
    tauriMocks.renderStudioDraftPdf.mockImplementation(async (req) => ({
      fieldRevision: req.expectedFieldRevision, sessionId: req.sessionId,
      revision: req.revision,
      superseded: false,
      docKey: "studio-draft:sess-fields-ui",
      ok: true,
      pdfPath: "C:/tmp/draft-v1.pdf",
      cached: false,
      durationMs: 12,
      pages: 1,
      isTruthGrade: true,
      engine: "word",
      warnings: [],
    }));

    const initialView = makeSessionView();
    const rewrittenView = makeSessionView({
      fieldRevision: 1, sourceParagraphs: initialView.paragraphs, shellHash: "hash-v2",
      paragraphs: [
        {
          part: "prefix",
          zone: "prefix",
          paraIndex: 0,
          text: "甲方：____ 乙方：{{party_b}}",
          inTableCell: false,
          lockedSpans: [],
          existingTokens: [
            {
              charStart: 11,
              charEnd: 22,
              rawToken: "{{party_b}}",
              fieldKey: "party_b",
            },
          ],
        },
      ],
      fields: [
        {
          key: "party_b",
          label: "party_b",
          sourceKind: "placeholder",
          locations: ["prefixBody"],
          required: true,
        },
      ],
    });
    tauriMocks.inspectFixedZoneTextView.mockResolvedValue(initialView);
    let finishRewrite!: () => void;
    const waiting = new Promise<void>(resolve => { finishRewrite = resolve; });
    tauriMocks.applyFixedZoneFieldRewrites.mockImplementationOnce(() => waiting.then(() => ({
      targetKind: "studio_session",
      sessionId: "sess-fields-ui",
      rewrittenCount: 1,
      appliedItems: [
        {
          part: "prefix",
          paraIndex: 0,
          fieldKey: "party_b",
          replacedText: "____",
          pairedAltBranchSynced: false,
        },
      ],
      shellHash: "hash-v2",
      fields: rewrittenView.fields,
      diagnostics: [],
      view: rewrittenView,
    })));
    tauriMocks.auditDotxTemplateLeak.mockResolvedValue({
      fixedZoneTexts: [
        { part: "prefix", zone: "prefix", text: "甲方：____ 乙方：{{party_b}}" },
      ],
      embeddedImages: [],
      outlineHeadings: [],
      customProperties: [],
      sanitizationNotices: [],
      headerFooterLock: { locked: false, lockedParts: [], reasons: [] },
    } satisfies TemplateLeakAuditReport);

    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word",
      sourceDocxPath: "C:/tmp/source.docx",
    });

    render(<TemplateStudioOverlay />);
    chooseLegacyStudio();
    await waitFor(() =>
      expect(tauriMocks.openStudioDraftSession).toHaveBeenCalledTimes(1)
    );
    expect(tauriMocks.renderStudioDraftPdf).not.toHaveBeenCalled();
    expect(tauriMocks.inspectFixedZoneTextView).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "当前片段" }));
    fireEvent.change(await screen.findByLabelText("正文插槽起点边界"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("正文插槽终点边界"), { target: { value: "2" } });
    fireEvent.click(await screen.findByTestId("studio-tree-child-0"));
    fireEvent.click(screen.getByRole("tab", { name: "填写项" }));
    await waitFor(() =>
      expect(tauriMocks.inspectFixedZoneTextView).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: "sess-fields-ui" })
      )
    );

    expect(screen.queryByTestId("fz-apply-candidates-btn")).toBeNull();
    await selectSecondBlank();
    expect(screen.getByTestId("template-studio-overlay").getAttribute("aria-busy")).toBe("true");
    expect(fireEvent.keyDown(window, { key: "3" })).toBe(true);
    await act(async () => finishRewrite());
    expect(await screen.findByTestId("fz-field-pill-party_b")).toBeTruthy();
    expect(tauriMocks.applyFixedZoneFieldRewrites).toHaveBeenCalledTimes(1);

    await waitFor(() =>
      expect(tauriMocks.applyFixedZoneFieldRewrites).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "sess-fields-ui", expectedFieldRevision: 0, labels: [],
          ops: [
            expect.objectContaining({
              part: "prefix",
              paraIndex: 0,
              occurrenceIndex: 1,
              expectedSelectedText: "____",
              fieldKey: "party_b",
            }),
          ],
        })
      )
    );
    expect(tauriMocks.listDotxTemplates).not.toHaveBeenCalled();

    expect(tauriMocks.renderStudioDraftPdf).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("studio-refresh-preview"));
    await waitFor(() => expect(tauriMocks.renderStudioDraftPdf).toHaveBeenCalledTimes(1));

    const first = tauriMocks.renderStudioDraftPdf.mock.calls[0][0];
    expect(first.expectedFieldRevision).toBe(1);
    expect(first.doc.blocks.map((b: { type: string }) => b.type)).toEqual(["paragraph"]);
    expect(first.doc.blocks[0].runs).toEqual([{ text: "" }]);
    const pane = screen.getByTestId("studio-compare-right-draft");
    const pdf = await within(pane).findByTestId("mock-pdf-studio-draft:sess-fields-ui");
    fireEvent.click(screen.getByTestId("studio-tab-global"));
    fireEvent.change(screen.getByTestId("studio-quick-body-size"), { target: { value: "15" } });
    fireEvent.click(screen.getByTestId("studio-quick-body-bold"));
    fireEvent.click(screen.getByTestId("studio-tab-segment"));
    fireEvent.click(screen.getByTestId("studio-tab-global"));
    expect(within(pane).getByText("待更新")).toBeTruthy();
    expect(tauriMocks.renderStudioDraftPdf).toHaveBeenCalledTimes(1);
    tauriMocks.renderStudioDraftPdf.mockRejectedValueOnce(new Error("Word 临时不可用"));
    fireEvent.click(screen.getByTestId("studio-refresh-specimen"));
    expect(await within(pane).findByText(/Word 临时不可用/)).toBeTruthy();
    expect(within(pane).getByText("仍显示上次的新建效果")).toBeTruthy();
    expect(pdf.getAttribute("data-pdf-path")).toBe("C:/tmp/draft-v1.pdf");
    expect(pdf.isConnected).toBe(true);
    fireEvent.click(within(pane).getByRole("button", { name: "重试预览" }));
    await waitFor(() => expect(within(pane).queryByText("待更新")).toBeNull());
    expect(tauriMocks.renderStudioDraftPdf).toHaveBeenCalledTimes(3);
    const sample = tauriMocks.renderStudioDraftPdf.mock.calls[1][0];
    const retry = tauriMocks.renderStudioDraftPdf.mock.calls[2][0];
    expect(retry.revision).toBeGreaterThan(sample.revision);
    expect(retry.doc).toEqual(sample.doc);
    expect(retry.zoneSelection).toEqual(first.zoneSelection);
    expect(retry.sessionId).toBe(first.sessionId);
    expect(retry.effectiveProfile.typography.body.sizePt).toBe(15);
    expect(retry.doc.blocks).toContainEqual(expect.objectContaining({ type: "heading" }));
    expect(tauriMocks.applyFixedZoneFieldRewrites).toHaveBeenCalledTimes(1);
    expect(tauriMocks.renderDocxPdf).toHaveBeenCalledTimes(1);
    expect(within(pane).queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("studio-preview-specimen").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByTestId("studio-tab-fields"));
    await screen.findByTestId("studio-fixed-zone-fields-panel");
    // Open Leak Audit modal via More menu -> must forward sessionId to inspect rewritten shell
    fireEvent.click(screen.getByTestId("studio-more-actions-btn"));
    fireEvent.click(screen.getByTestId("studio-more-leak-audit"));
    await waitFor(() =>
      expect(tauriMocks.auditDotxTemplateLeak).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: "sess-fields-ui", expectedFieldRevision: 1 })
      )
    );

    assertNoBannedUiTokens(
      screen.getByTestId("studio-fixed-zone-fields-panel").innerHTML
    );
  });

  it("supports structured text drag selection disambiguation and rejects cross-locked / cross-para selections", async () => {
    const onApplySelection = vi.fn(async () => true);
    render(
      <FixedZoneTextSelector
        paragraphs={[
          {
            part: "prefix",
            zone: "prefix",
            paraIndex: 0,
            text: "甲方：____ 乙方：____[超链接]",
            inTableCell: false,
            lockedSpans: [
              {
                charStart: 15,
                charEnd: 20,
                kind: "hyperlink",
                label: "超链接",
                text: "[超链接]",
              },
            ],
            existingTokens: [],
          },
          {
            part: "prefix",
            zone: "prefix",
            paraIndex: 1,
            text: "第二段文本",
            inTableCell: false,
            lockedSpans: [],
            existingTokens: [],
          },
        ]}
        canEdit={true}
        applying={false}
        view={makeSessionView()} fieldPlan={{ ops: [], labels: [] }} onApplyFieldPlan={onApplySelection}
      />
    );

    const para0El = screen.getByTestId("fz-para-prefix-0");
    const editableSpan = para0El.querySelector(
      '[data-fz-seg-start="0"]'
    ) as HTMLElement;
    const textNode = editableSpan.firstChild!;

    // Select second "____" at indices 11..15
    const range = document.createRange();
    range.setStart(textNode, 11);
    range.setEnd(textNode, 15);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    fireEvent.mouseUp(editableSpan);
    const bar = await screen.findByTestId("fz-manual-selection-bar");
    expect(bar.textContent).toContain("第 2 处");

    fireEvent.change(screen.getByTestId("fz-manual-key-input"), {
      target: { value: "party_b" },
    });
    fireEvent.click(screen.getByTestId("fz-manual-apply-btn"));

    await waitFor(() =>
      expect(onApplySelection).toHaveBeenCalledWith({ labels: [], ops: [
        {
          part: "prefix",
          paraIndex: 0,
          charStart: 11,
          charEnd: 15,
          occurrenceIndex: 1,
          expectedSelectedText: "____",
          fieldKey: "party_b",
        },
      ] })
    );

    // Cross-paragraph drag must show warning and never submit
    const para1Span = screen
      .getByTestId("fz-para-prefix-1")
      .querySelector('[data-fz-seg-start="0"]')!;
    const crossRange = document.createRange();
    crossRange.setStart(textNode, 0);
    crossRange.setEnd(para1Span.firstChild!, 2);
    sel.removeAllRanges();
    sel.addRange(crossRange);
    fireEvent.mouseUp(para1Span);

    const warn = await screen.findByTestId("fz-selection-warning");
    expect(warn.textContent).toContain("不支持跨段落划词");
    expect(onApplySelection).toHaveBeenCalledTimes(1);
  });

  it("recovers from [ALT_CONTENT_UNPAIRED] with Word escape hatch and stages library edits without writing or refreshing disk", async () => {
    const prof = makeDraftProfile("tpl-lib-owned", "正式通知模板");
    const entry: DotxTemplateEntry = {
      id: "tpl-lib-owned",
      name: "正式通知模板",
      description: "",
      category: "custom",
      shellHash: "hash-lib-1",
      templateRevision: "rev-lib-1",
      sourceKind: "external_dotx",
      profile: prof,
      roleMap: {
        body: "Normal",
        h1: "Heading1",
        h2: "Heading2",
        h3: "Heading3",
        h4: "Heading4",
      },
      fonts: [],
      warnings: [],
    };
    tauriMocks.listDotxTemplates.mockResolvedValue([entry]);
    tauriMocks.openStudioDraftSession.mockResolvedValue({
      templateId: entry.id, templateRevision: entry.templateRevision, shellHash: entry.shellHash,
      draftDocKey: "studio-draft:sess-fields-ui", fieldRevision: 0, sessionId: "sess-fields-ui",
    });
    tauriMocks.exportDotxEditCopy.mockResolvedValue({
      editCopyPath: "C:/tmp/edit-copy.docx",
      baseShellHash: "hash-lib-1",
      baseRevision: "rev-lib-1",
      hasUnresolvedLocks: false,
    });
    tauriMocks.inspectFixedZoneTextView.mockResolvedValue(
      makeSessionView({
        targetKind: "studio_session",
        templateId: "tpl-lib-owned",
        templateRevision: "rev-lib-1",
      })
    );
    tauriMocks.applyFixedZoneFieldRewrites
      .mockRejectedValueOnce(
        new Error(
          "[ALT_CONTENT_UNPAIRED] AlternateContent 缺少 Fallback 分支，请使用「在 Word 中微调固定区」"
        )
      )
      .mockResolvedValueOnce({
        targetKind: "studio_session",
        templateId: "tpl-lib-owned",
        rewrittenCount: 1,
        appliedItems: [],
        shellHash: "hash-lib-2",
        templateRevision: "rev-lib-1",
        fields: [],
        diagnostics: [],
        view: makeSessionView({
          fieldRevision: 1, targetKind: "studio_session",
          templateId: "tpl-lib-owned",
          templateRevision: "rev-lib-1",
        }),
      });

    useAppStore.setState({
      dotxTemplates: [entry],
    });
    useAppStore.getState().openTemplateStudio({
      mode: "edit_library",
      templateId: "tpl-lib-owned",
    });

    render(<TemplateStudioOverlay />);
    fireEvent.click(screen.getByRole("tab", { name: "填写项" }));

    await selectSecondBlank();

    const banner = await screen.findByTestId("fz-alt-unpaired-banner");
    expect(banner.textContent).toContain("在 Word 中微调固定区");

    fireEvent.click(screen.getByTestId("fz-manual-apply-btn"));
    await waitFor(() =>
      expect(tauriMocks.applyFixedZoneFieldRewrites).toHaveBeenCalledTimes(2)
    );
    expect(tauriMocks.openStudioDraftSession).toHaveBeenCalledWith({
      templateId: entry.id, expectedRevision: entry.templateRevision, expectedShellHash: entry.shellHash,
    });
    const sent = tauriMocks.applyFixedZoneFieldRewrites.mock.calls.at(-1)![0];
    expect(sent).toMatchObject({ sessionId: "sess-fields-ui", expectedFieldRevision: 0 });
    expect(sent).not.toHaveProperty("templateId");
    expect(tauriMocks.listDotxTemplates).not.toHaveBeenCalled();
    expect(useAppStore.getState().dotxTemplates[0]).toEqual(entry);
  });

  it("enforces U3 Option A read-only guidance in tune_active_doc without library ownership and keeps PDF Canvas decoupled", async () => {
    const embeddedProf = makeDraftProfile("unowned-embedded-tpl", "他人来函模板");
    tauriMocks.inspectFixedZoneTextView.mockResolvedValue({
      targetKind: "od_readonly",
      templateId: "unowned-embedded-tpl",
      canEdit: false,
      readOnlyReason:
        "当前文档缺少本地模板库所有权（模板不在当前模板库中）；按规范不生成无主分叉副本，请切换到归属母版或使用「在 Word 中微调固定区」",
      paragraphs: [
        {
          part: "prefix",
          zone: "prefix",
          paraIndex: 0,
          text: "密级：____",
          inTableCell: false,
          lockedSpans: [],
          existingTokens: [],
        },
      ],
      fields: [],
      diagnostics: [],
    });

    useAppStore.setState({
      dotxTemplates: [],
      activeFilePath: "C:/tmp/unowned.od",
      activeFileKind: "od",
      activeStyleId: "unowned-embedded-tpl",
      document: {
        id: "doc-u3",
        title: "无主来函",
        blocks: [],
        styleProfileId: "unowned-embedded-tpl",
        updatedAt: "2026-12-07T00:00:00Z",
      },
      activeNativeTemplate: {
        id: "unowned-embedded-tpl",
        name: "他人来函模板",
        description: "",
        category: "custom",
        shellHash: "hash-unowned",
        sourceKind: "od_embedded_snapshot",
        profile: embeddedProf,
        roleMap: {
          body: "Normal",
          h1: "Heading1",
          h2: "Heading2",
          h3: "Heading3",
          h4: "Heading4",
        },
        fonts: [],
        warnings: [],
      },
    });
    useAppStore.getState().openTemplateStudio({ mode: "tune_active_doc" });

    render(<TemplateStudioOverlay />);
    fireEvent.click(screen.getByRole("tab", { name: "填写项" }));

    const roCard = await screen.findByTestId("fz-readonly-guidance");
    expect(roCard.textContent).toContain("不生成无主分叉副本");
    expect(roCard.textContent).toContain("在 Word 中微调固定区");
    expect(screen.queryByTestId("fz-apply-candidates-btn")).toBeNull();
    expect(tauriMocks.applyFixedZoneFieldRewrites).not.toHaveBeenCalled();

    // Verify PDF Canvas surfaces keep zero fixed-zone OOXML rewrite hooks
    const rootDir = process.cwd();
    for (const rel of [
      "src/components/pdf/PdfJsSurface.tsx",
      "src/components/style-studio/StudioDualComparePane.tsx",
      "src/components/style-studio/TemplateStudioPreviewPane.tsx",
    ]) {
      const code = fs.readFileSync(path.join(rootDir, rel), "utf8");
      expect(code).not.toMatch(
        /applyFixedZoneFieldRewrites|inspectFixedZoneTextView|FixedZoneTextSelector/
      );
    }
  });
});
