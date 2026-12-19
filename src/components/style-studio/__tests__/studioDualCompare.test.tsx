// @vitest-environment happy-dom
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

const pdfSurfaceMocks = vi.hoisted(() => ({
  scrollToBlockCalls: [] as Array<{ resetKey: string; blockId: string }>,
  scrollToPageCalls: [] as Array<{ resetKey: string; page: number }>,
  scrollToPageRatioCalls: [] as Array<{ resetKey: string; page: number; yRatio: number }>,
  layoutMapByKey: new Map<string, unknown>(),
}));

vi.mock("../../pdf/PdfJsSurface", async () => {
  const React = await import("react");
  return {
    PdfJsSurface: forwardRef(function MockPdfJsSurface(
      props: {
        pdfPath: string | null;
        resetKey?: string;
        onLayoutMapChange?: (m: unknown) => void;
        onActiveScrollContainerChange?: (el: HTMLDivElement | null) => void;
      },
      ref: React.ForwardedRef<{
        getScrollContainer: () => HTMLDivElement | null;
        scrollToBlock: (blockId: string) => boolean;
        scrollToPage: (page: number) => boolean;
        scrollToPageRatio: (page: number, yRatio: number) => boolean;
        getViewportPagePosition: () => { page: number; yRatio: number } | null;
        measureAnchors: () => { anchors: []; maxScrollY: number };
      }>
    ) {
      const containerRef = useRef<HTMLDivElement | null>(null);
      const resetKey = props.resetKey ?? "default";

      React.useEffect(() => {
        if (!props.pdfPath) return;
        const lm = pdfSurfaceMocks.layoutMapByKey.get(resetKey);
        if (lm && props.onLayoutMapChange) props.onLayoutMapChange(lm);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [props.pdfPath, resetKey]);

      React.useEffect(() => {
        props.onActiveScrollContainerChange?.(containerRef.current);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);

      useImperativeHandle(ref, () => ({
        getScrollContainer: () => containerRef.current,
        scrollToBlock: (blockId: string) => {
          pdfSurfaceMocks.scrollToBlockCalls.push({ resetKey, blockId });
          return true;
        },
        scrollToPage: (page: number) => {
          pdfSurfaceMocks.scrollToPageCalls.push({ resetKey, page });
          return true;
        },
        scrollToPageRatio: (page: number, yRatio: number) => {
          pdfSurfaceMocks.scrollToPageRatioCalls.push({ resetKey, page, yRatio });
          return true;
        },
        getViewportPagePosition: () => ({ page: 2, yRatio: 0.4 }),
        measureAnchors: () => ({ anchors: [], maxScrollY: 0 }),
      }));

      return (
        <div
          ref={containerRef}
          data-testid={`mock-dual-pdf-${resetKey}`}
          data-pdf-path={props.pdfPath ?? ""}
        />
      );
    }),
  };
});

import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../../presets/stylePresets";
import * as tauriApi from "../../../lib/tauri";
import type { StudioZoneSelection } from "../../../types/style";
import type {
  DocxBodyStructureReport,
  RenderStudioDraftPdfResult,
  StudioDraftSessionInfo,
} from "../../../types/studioCompare";
import { StudioDualComparePane } from "../StudioDualComparePane";
import { useStudioDualCompare, type StudioSourceSnapshot } from "../useStudioDualCompare";

function makeMockSession(
  overrides: Partial<StudioDraftSessionInfo> = {}
): StudioDraftSessionInfo {
  const base = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  return {
    fieldRevision: 0, sessionId: "ss-test-1",
    sourceFilePath: "C:\\docs\\sample.dotx",
    sourceRenderPath: "C:\\tmp\\studio-sessions\\ss-test-1\\normalized-source.docx",
    sourceDocKey: "studio-src:ss-test-1",
    draftDocKey: "studio-draft:ss-test-1",
    sourceKind: "dotx",
    dotxNormalizedInMemory: true,
    convertedFromLegacy: false,
    profile: base,
    roleMap: { body: "Normal", h1: "Heading1" },
    slotMeta: {
      kind: "userSelectedRange",
      prefixFlow: "independentPage",
      hasPrefix: true,
      hasSuffix: false,
      slotSectionIndex: 1,
    },
    importedDoc: {
      id: "doc-imp",
      title: "样文",
      styleProfileId: base.id,
      updatedAt: "",
      blocks: Array.from({ length: 20 }, (_, i) =>
        i === 0
          ? { type: "heading" as const, id: "s1", level: 1 as const, text: "第一章 总则" }
          : { type: "paragraph" as const, id: `p${i}`, runs: [{ text: `正文段落 ${i}` }] }
      ),
    },
    conversionDiagnostics: [
      {
        code: "MERGED_TABLE_CELLS",
        severity: "warning",
        category: "table_merge",
        message: "检测到正文表格含合并单元格，已规范展开",
        blockId: "t1",
        sourceBookmark: "odp2",
      },
      {
        code: "LEGACY_EQUATION_CONVERTED",
        severity: "warning",
        category: "equation_conversion",
        message: "旧版 MathType 公式已转为可编辑的 Word 原生公式。",
      },
      {
        code: "DIRECT_FORMAT_HEADING",
        severity: "info",
        category: "direct_heading",
        message: "部分标题基于直接格式推断识别",
      },
    ],
    anchorMappings: [
      {
        sourceAnchorId: "odp0",
        draftBlockId: "cover",
        blockType: "title",
        sourceTopLevelIndex: 0,
        isPrefixFixed: true,
      },
      {
        sourceAnchorId: "odp1",
        draftBlockId: "s1",
        blockType: "heading",
        label: "第一章 总则",
        sourceTopLevelIndex: 1,
        isPrefixFixed: false,
      },
    ],
    warnings: [],
    ...overrides,
  };
}

const previewDoc = {
  id: "doc-preview", title: "样张", styleProfileId: "test", updatedAt: "",
  blocks: ["s1", "p1", "cover"].map(id => ({
    id, type: "paragraph" as const, runs: [{ text: "仅样张内容" }],
  })),
};

function DualCompareHarness(props: {
  sourcePath: string | null;
  draftSizePt?: number;
  windowWidth?: number;
  renderPref?: "auto" | "word" | "wps" | "libreOffice";
  zoneSelection?: StudioZoneSelection;
  unassigned?: boolean;
  manual?: boolean;
  identity?: string;
  onSourceSnapshot?: (snapshot: StudioSourceSnapshot | null) => void;
  structureReport?: DocxBodyStructureReport | null;
}) {
  const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  profile.typography.body.sizePt = props.draftSizePt ?? 12;

  const compare = useStudioDualCompare({
    sourceFilePath: props.sourcePath,
    previewDoc, variant: "compact", renderBlocked: false,
    manual: props.manual,
    identity: props.identity,
    onSourceSnapshot: props.onSourceSnapshot,
    effectiveDraft: profile,
    renderEnginePreference: props.renderPref ?? "auto",
    windowWidth: props.windowWidth ?? 1440,
    zoneSelection: props.unassigned ? undefined : props.zoneSelection ?? { mode: "styleOnly" },
    structureReport: props.structureReport,
  });

  return (
    <div>
      <button
        type="button"
        data-testid="test-select-included-segment"
        onClick={() =>
          compare.selectSegment({
            id: "g-body",
            label: "第一章 总则",
            excluded: false,
            sourceAnchorId: "odp1",
          })
        }
      >
        select included
      </button>
      <button
        type="button"
        data-testid="test-select-excluded-segment"
        onClick={() =>
          compare.selectSegment({
            id: "g-toc",
            label: "原有目录页",
            excluded: true,
            sourceAnchorId: "odp0",
            startPage: 2,
            endPage: 3,
          })
        }
      >
        select excluded
      </button>
      <button type="button" data-testid="test-refresh" onClick={compare.refresh}>Refresh</button>
      <StudioDualComparePane compare={compare} />
    </div>
  );
}

describe("StudioDualComparePane & useStudioDualCompare", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pdfSurfaceMocks.scrollToBlockCalls.length = 0;
    pdfSurfaceMocks.scrollToPageCalls.length = 0;
    pdfSurfaceMocks.scrollToPageRatioCalls.length = 0;
    pdfSurfaceMocks.layoutMapByKey.clear();
    vi.spyOn(tauriApi, "isTauriRuntime").mockReturnValue(true);
    vi.spyOn(tauriApi, "getRenderEngines").mockResolvedValue({
      available: true,
      engines: [
        {
          kind: "word",
          displayName: "Microsoft Word",
          version: "16.0",
          isTruthGrade: true,
          isDefaultDocxHost: true,
        },
      ],
      activeEngine: {
        kind: "word",
        displayName: "Microsoft Word",
        version: "16.0",
        isTruthGrade: true,
        isDefaultDocxHost: true,
      },
      truthPreviewSupported: true,
      circuitBroken: false,
    });
    vi.spyOn(tauriApi, "closeStudioDraftSession").mockResolvedValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders clean zero-switch A|B, loss diagnostics, explicit refresh after edits, and zero middle-dots", async () => {
    vi.useFakeTimers();
    const cancelSpy = vi.spyOn(tauriApi, "cancelRender");
    const openSpy = vi.spyOn(tauriApi, "openStudioDraftSession").mockResolvedValue(makeMockSession());
    vi.spyOn(tauriApi, "renderDocxPdf").mockResolvedValue({
      ok: true,
      pdfPath: "C:\\cache\\left.pdf",
      cached: true,
      engine: "word",
      pages: 4,
      durationMs: 120,
    });
    const renderDraftSpy = vi.spyOn(tauriApi, "renderStudioDraftPdf").mockResolvedValue({
      fieldRevision: 0, sessionId: "ss-test-1",
      revision: 1,
      docKey: "studio-draft:ss-test-1",
      ok: true,
      cached: false,
      durationMs: 420,
      pdfPath: "C:\\cache\\right-1.pdf",
      engine: "word",
      isTruthGrade: true,
      pages: 4,
      warnings: [],
    });

    const { rerender, unmount } = render(
      <DualCompareHarness sourcePath="C:\\docs\\sample.dotx" draftSizePt={12} />
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(renderDraftSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("studio-dual-engine-word_truth")).toBeTruthy();
    expect(screen.getByTestId("studio-honest-compare-contract")).toBeTruthy();

    // Legacy sync controls and noise badges MUST be absent
    expect(screen.queryByTestId("studio-sync-status-badge")).toBeNull();
    expect(screen.queryByTestId("studio-page-delta-badge")).toBeNull();
    expect(screen.queryByTestId("studio-scoped-preview-select")).toBeNull();
    expect(screen.queryByTestId("studio-slow-doc-banner")).toBeNull();
    expect(screen.queryByText(/正文解绑|手动配页|锚点联动/)).toBeNull();
    expect(screen.getByTestId("studio-dual-compare-pane").textContent).not.toContain("·");

    // Option 1 Clean B Canvas: ONLY PdfJsSurface inside studio-b-pdf-container
    const bPdfContainer = screen.getByTestId("studio-b-pdf-container");
    expect(bPdfContainer.children).toHaveLength(1);
    expect(within(bPdfContainer).queryByTestId("studio-b-excluded-segment-notice")).toBeNull();
    expect(within(bPdfContainer).queryByTestId("studio-align-current-segment-btn")).toBeNull();
    expect(screen.getByTestId("studio-align-current-segment-btn")).toBeTruthy();
    expect(screen.getByTestId("studio-b-page-counter").textContent).toContain("4 页");

    fireEvent.click(screen.getByTestId("studio-diag-toggle-btn"));
    expect(screen.getByTestId("studio-conversion-diag-list").textContent).toContain("合并单元格");
    expect(screen.getByTestId("studio-conversion-diag-list").textContent).toContain("公式转换");

    renderDraftSpy.mockResolvedValueOnce({
      fieldRevision: 0, sessionId: "ss-test-1",
      revision: 2,
      docKey: "studio-draft:ss-test-1",
      ok: true,
      cached: false,
      durationMs: 380,
      pdfPath: "C:\\cache\\right-2.pdf",
      engine: "word",
      isTruthGrade: true,
      pages: 4,
      warnings: [],
    });

    rerender(<DualCompareHarness sourcePath="C:\\docs\\sample.dotx" draftSizePt={13} />);
    rerender(<DualCompareHarness sourcePath="C:\\docs\\sample.dotx" draftSizePt={14} />);
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(renderDraftSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(850);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(renderDraftSpy).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(screen.getByTestId("test-refresh")); });
    expect(renderDraftSpy).toHaveBeenCalledTimes(2);
    expect(renderDraftSpy.mock.calls[1][0].effectiveProfile.typography.body.sizePt).toBe(14);
    expect(renderDraftSpy.mock.calls[1][0].revision).toBe(2);

    unmount();
    expect(tauriApi.closeStudioDraftSession).toHaveBeenCalledWith("ss-test-1");
  });

  it("scrolls A and B independently with zero cross-scroll hijack and supports one-shot alignment + Option 1 static excluded notice", async () => {
    vi.spyOn(tauriApi, "openStudioDraftSession").mockResolvedValue(makeMockSession());
    vi.spyOn(tauriApi, "renderDocxPdf").mockResolvedValue({
      ok: true,
      pdfPath: "C:\\cache\\left.pdf",
      cached: true,
      engine: "word",
      pages: 5,
      durationMs: 80,
    });
    vi.spyOn(tauriApi, "renderStudioDraftPdf").mockResolvedValue({
      fieldRevision: 0, sessionId: "ss-test-1",
      revision: 1,
      docKey: "studio-draft:ss-test-1",
      ok: true,
      cached: false,
      durationMs: 120,
      pdfPath: "C:\\cache\\right.pdf",
      engine: "word",
      isTruthGrade: true,
      pages: 7,
      warnings: [],
    });

    render(<DualCompareHarness sourcePath="C:\\docs\\sample.dotx" />);
    await waitFor(() =>
      expect(screen.getByTestId("mock-dual-pdf-studio-draft:ss-test-1").getAttribute("data-pdf-path")).toBe("C:\\cache\\right.pdf")
    );

    fireEvent.scroll(screen.getByTestId("mock-dual-pdf-studio-src:ss-test-1"));
    fireEvent.scroll(screen.getByTestId("mock-dual-pdf-studio-draft:ss-test-1"));
    expect(pdfSurfaceMocks.scrollToBlockCalls).toHaveLength(0);
    expect(pdfSurfaceMocks.scrollToPageCalls).toHaveLength(0);
    expect(pdfSurfaceMocks.scrollToPageRatioCalls).toHaveLength(0);

    fireEvent.click(screen.getByTestId("test-select-included-segment"));
    expect(pdfSurfaceMocks.scrollToBlockCalls).toEqual([
      { resetKey: "studio-src:ss-test-1", blockId: "odp1" },
      { resetKey: "studio-draft:ss-test-1", blockId: "s1" },
    ]);
    expect(screen.queryByTestId("studio-b-excluded-segment-notice")).toBeNull();

    pdfSurfaceMocks.scrollToBlockCalls.length = 0;
    fireEvent.click(screen.getByTestId("test-select-excluded-segment"));
    expect(pdfSurfaceMocks.scrollToBlockCalls).toEqual([
      { resetKey: "studio-src:ss-test-1", blockId: "odp0" },
    ]);
    const notice = screen.getByTestId("studio-b-excluded-segment-notice");
    expect(notice.textContent).toBe("「原有目录页（原第 2–3 页）」已剔除，不会进入模板");
    expect(within(screen.getByTestId("studio-b-pdf-container")).queryByTestId("studio-b-excluded-segment-notice")).toBeNull();

    fireEvent.click(screen.getByTestId("test-select-included-segment"));
    pdfSurfaceMocks.scrollToBlockCalls.length = 0;
    fireEvent.click(screen.getByTestId("studio-align-current-segment-btn"));
    expect(pdfSurfaceMocks.scrollToBlockCalls).toEqual([
      { resetKey: "studio-src:ss-test-1", blockId: "odp1" },
      { resetKey: "studio-draft:ss-test-1", blockId: "s1" },
    ]);
  });

  it("publishes only the current private source for inspection and A after a same-path reopen", async () => {
    const original = makeMockSession();
    const latest = makeMockSession({
      sessionId: "ss-next",
      sourceRenderPath: "C:/tmp/studio-sessions/ss-next/normalized-source.docx",
    });
    let resolveOld!: (snapshot: StudioDraftSessionInfo) => void;
    const oldOpen = new Promise<StudioDraftSessionInfo>(resolve => { resolveOld = resolve; });
    const open = vi.spyOn(tauriApi, "openStudioDraftSession")
      .mockReturnValueOnce(oldOpen).mockResolvedValueOnce(latest);
    const pdf = vi.spyOn(tauriApi, "renderDocxPdf")
      .mockResolvedValue({ ok: true, cached: false, durationMs: 20, pdfPath: "C:/cache/current.pdf", engine: "word" });
    const publish = vi.fn();
    const props = { sourcePath: original.sourceFilePath, manual: true, unassigned: true, onSourceSnapshot: publish };
    const { rerender } = render(<DualCompareHarness {...props} identity="old" />);
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    rerender(<DualCompareHarness {...props} identity="current" />);
    await waitFor(() => expect(pdf).toHaveBeenCalledTimes(1));
    await act(async () => resolveOld(original));
    expect(tauriApi.closeStudioDraftSession).toHaveBeenCalledWith(original.sessionId);
    expect(publish.mock.calls.filter(([value]) => value)).toEqual([[{
      identity: "current", sessionId: latest.sessionId, sourceFilePath: original.sourceFilePath, sourceRenderPath: latest.sourceRenderPath,
    }]]);
    expect(pdf).toHaveBeenCalledWith(expect.objectContaining({ docxPath: latest.sourceRenderPath }));
    expect(pdf).toHaveBeenCalledTimes(1);
    rerender(<DualCompareHarness {...props} sourcePath={null} />);
    expect(publish).toHaveBeenLastCalledWith(null);
  });

  it("rejects cross-session stale responses and avoids duplicate renders after reopen", async () => {
    vi.useFakeTimers();
    const sessA = makeMockSession({ sessionId: "ss-a", sourceDocKey: "studio-src:ss-a", draftDocKey: "studio-draft:ss-a" });
    const sessB = makeMockSession({ sessionId: "ss-b", sourceDocKey: "studio-src:ss-b", draftDocKey: "studio-draft:ss-b" });

    let resolveStaleDraftA!: (val: RenderStudioDraftPdfResult) => void;
    const stalePromiseA = new Promise<RenderStudioDraftPdfResult>((resolve) => {
      resolveStaleDraftA = resolve;
    });

    vi.spyOn(tauriApi, "openStudioDraftSession").mockResolvedValueOnce(sessA).mockResolvedValueOnce(sessB);
    vi.spyOn(tauriApi, "renderDocxPdf")
      .mockResolvedValueOnce({ ok: true, pdfPath: "C:\\cache\\left-a.pdf", cached: true, engine: "word", pages: 3, durationMs: 50 })
      .mockResolvedValueOnce({ ok: true, pdfPath: "C:\\cache\\left-b.pdf", cached: true, engine: "word", pages: 5, durationMs: 60 });

    const renderDraftSpy = vi
      .spyOn(tauriApi, "renderStudioDraftPdf")
      .mockImplementationOnce(() => stalePromiseA)
      .mockResolvedValueOnce({
        fieldRevision: 0, sessionId: "ss-b",
        revision: 1,
        docKey: "studio-draft:ss-b",
        ok: true,
        cached: false,
        durationMs: 220,
        pdfPath: "C:\\cache\\right-b.pdf",
        engine: "word",
        isTruthGrade: true,
        pages: 5,
        warnings: [],
      });

    const { rerender } = render(<DualCompareHarness sourcePath="C:\\docs\\a.docx" draftSizePt={12} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(renderDraftSpy).toHaveBeenCalledTimes(1);

    rerender(<DualCompareHarness sourcePath="C:\\docs\\b.docx" draftSizePt={14} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(renderDraftSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("mock-dual-pdf-studio-draft:ss-b").getAttribute("data-pdf-path")).toBe("C:\\cache\\right-b.pdf");

    await act(async () => {
      resolveStaleDraftA({
        fieldRevision: 0, sessionId: "ss-a",
        revision: 1,
        docKey: "studio-draft:ss-a",
        ok: true,
        cached: false,
        durationMs: 6000,
        pdfPath: "C:\\cache\\stale-a.pdf",
        engine: "libreoffice",
        isTruthGrade: false,
        pages: 40,
        warnings: [],
      });
      await Promise.resolve();
    });
    expect(screen.getByTestId("mock-dual-pdf-studio-draft:ss-b").getAttribute("data-pdf-path")).toBe("C:\\cache\\right-b.pdf");

    await act(async () => {
      vi.advanceTimersByTime(900);
      await Promise.resolve();
    });
    expect(renderDraftSpy).toHaveBeenCalledTimes(2);
  });

  it("sends the whole selected result once with A’s actual engine even when auto probed Word", async () => {
    const largeSession = makeMockSession();
    largeSession.importedDoc.blocks = Array.from({ length: 120 }, (_, i) => ({
      id: "exemplar-" + i, type: "paragraph", runs: [{ text: "EXEMPLAR ONLY" }],
    }));
    vi.spyOn(tauriApi, "openStudioDraftSession").mockResolvedValue(largeSession);
    vi.spyOn(tauriApi, "renderDocxPdf").mockResolvedValue({
      ok: true, pdfPath: "left-large.pdf", cached: true, engine: "libreOffice", pages: 20, durationMs: 200,
    });
    const draft = vi.spyOn(tauriApi, "renderStudioDraftPdf").mockResolvedValue({
      fieldRevision: 0, sessionId: largeSession.sessionId, revision: 1, docKey: largeSession.draftDocKey,
      ok: true, cached: false, durationMs: 180, pdfPath: "right-full.pdf",
      engine: "libreoffice", isTruthGrade: false, pages: 6, warnings: [],
    });
    render(<DualCompareHarness sourcePath="large.docx" />);
    await waitFor(() =>
      expect(screen.getByTestId("mock-dual-pdf-studio-draft:ss-test-1")
        .getAttribute("data-pdf-path")).toBe("right-full.pdf")
    );
    expect(screen.getByTestId("studio-dual-engine-libreoffice_approx")).toBeTruthy();
    expect(draft).toHaveBeenCalledTimes(1);
    const [req] = draft.mock.calls[0];
    expect(req).toMatchObject({ engine: "libreOffice", doc: previewDoc });
    expect(req).not.toHaveProperty("previewScope");
    expect(JSON.stringify(req)).not.toContain("EXEMPLAR ONLY");
  });

  it("suppresses initial and pending built-in renders while the full template is unassigned", async () => {
    vi.useFakeTimers();
    vi.spyOn(tauriApi, "openStudioDraftSession").mockResolvedValue(makeMockSession());
    vi.spyOn(tauriApi, "renderDocxPdf").mockResolvedValue({
      ok: true, pdfPath: "left.pdf", cached: true, engine: "word", pages: 4, durationMs: 50,
    });
    const renderSpy = vi.spyOn(tauriApi, "renderStudioDraftPdf").mockImplementation(async req => ({
      ...req, fieldRevision: req.expectedFieldRevision, docKey: "draft", ok: true, cached: false, durationMs: 100,
      pdfPath: "right.pdf", engine: "word", isTruthGrade: true, pages: 4, warnings: [],
    }));
    const { rerender } = render(<DualCompareHarness sourcePath="sample.docx" unassigned />);
    const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(900); });
    await flush();
    expect(renderSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("studio-dual-compare-pane").textContent).toContain("尚未划分正文范围");
    rerender(<DualCompareHarness sourcePath="sample.docx" />);
    await flush();
    expect(renderSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("test-refresh"));
    await flush();
    expect(renderSpy).toHaveBeenCalledTimes(1);
    rerender(<DualCompareHarness sourcePath="sample.docx" draftSizePt={15} />);
    rerender(<DualCompareHarness sourcePath="sample.docx" unassigned />);
    fireEvent.click(screen.getByTestId("test-refresh"));
    await flush();
    expect(renderSpy).toHaveBeenCalledTimes(1);
    rerender(<DualCompareHarness sourcePath="sample.docx" />);
    await flush();
    expect(renderSpy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("test-refresh"));
    await flush();
    expect(renderSpy).toHaveBeenCalledTimes(2);
    expect(renderSpy.mock.calls.every(([req]) => req.zoneSelection?.mode === "styleOnly")).toBe(true);
  });

  it("degrades cleanly to A/B toggle below 1280px (and side-by-side at >= 1280px) plus OLE2 error state", async () => {
    vi.spyOn(tauriApi, "openStudioDraftSession").mockResolvedValue(makeMockSession());
    vi.spyOn(tauriApi, "renderDocxPdf").mockResolvedValue({ ok: true, pdfPath: "C:\\cache\\left.pdf", cached: true, engine: "word", pages: 4, durationMs: 50 });
    vi.spyOn(tauriApi, "renderStudioDraftPdf").mockResolvedValue({
      fieldRevision: 0, sessionId: "ss-test-1",
      revision: 1,
      docKey: "studio-draft:ss-test-1",
      ok: true,
      cached: false,
      durationMs: 100,
      pdfPath: "C:\\cache\\right.pdf",
      engine: "word",
      isTruthGrade: true,
      pages: 4,
      warnings: [],
    });

    const { rerender } = render(<DualCompareHarness sourcePath="C:\\docs\\edge.docx" windowWidth={1280} />);
    await waitFor(() => expect(screen.getByTestId("studio-compare-left-source")).toBeTruthy());
    expect(screen.queryByTestId("studio-ab-side-toggle-btn")).toBeNull();

    rerender(<DualCompareHarness sourcePath="C:\\docs\\edge.docx" windowWidth={1279} />);
    const abBtn = screen.getByTestId("studio-ab-side-toggle-btn");
    expect(screen.queryByTestId("studio-compare-left-source")).toBeNull();
    fireEvent.click(abBtn);
    expect(screen.getByTestId("studio-compare-left-source")).toBeTruthy();

    cleanup();
    vi.spyOn(tauriApi, "openStudioDraftSession").mockRejectedValueOnce(
      "检测到旧版二进制 Word 文档 (.doc/.dot)，请在 Word/WPS 中手动将其另存为 .docx"
    );
    render(<DualCompareHarness sourcePath="C:\\docs\\legacy.doc" />);
    await waitFor(() =>
      expect(screen.getByTestId("studio-dual-tier-banner-ole2_needs_docx").textContent).toContain("另存为 .docx")
    );
  });

  it("manual tree navigation scrolls only A and leaves uncertain destinations to the tree", async () => {
    vi.spyOn(tauriApi, "openStudioDraftSession").mockResolvedValue(makeMockSession());
    vi.spyOn(tauriApi, "renderDocxPdf").mockResolvedValue({
      ok: true, pdfPath: "C:/cache/left.pdf", cached: true, engine: "word", pages: 4, durationMs: 2,
    });
    const draft = vi.spyOn(tauriApi, "renderStudioDraftPdf");
    const anchors = [
      { blockId: "odp0", page: 1, yRatio: 0.2, interpolated: true },
      { blockId: "odp1", page: 3, yRatio: 0.4, interpolated: false },
    ];
    pdfSurfaceMocks.layoutMapByKey.set("studio-src:ss-test-1", {
      mode: "external", totalPages: 4, anchors, byBlockId: new Map(anchors.map(a => [a.blockId, a])),
    });
    render(<DualCompareHarness sourcePath="C:/docs/manual.docx" manual unassigned windowWidth={1100} />);
    await waitFor(() => expect(screen.getAllByTestId("mock-dual-pdf-studio-src:ss-test-1")).toHaveLength(2));
    fireEvent.click(screen.getByTestId("studio-ab-side-toggle-btn"));
    expect(screen.getByTestId("studio-compare-left-source").style.display).toBe("none");
    fireEvent.click(screen.getByTestId("test-select-included-segment"));
    await waitFor(() => expect(pdfSurfaceMocks.scrollToBlockCalls).toHaveLength(1));
    expect(screen.getByTestId("studio-compare-left-source").style.display).toBe("");
    fireEvent.click(screen.getByTestId("test-select-excluded-segment"));
    expect(pdfSurfaceMocks.scrollToBlockCalls).toEqual([{ resetKey: "studio-src:ss-test-1", blockId: "odp1" }]);
    expect(pdfSurfaceMocks.scrollToPageCalls).toEqual([]);
    expect(draft).not.toHaveBeenCalled();
  });

  it("uses exact child bookmarks for mid-group one-shot segment alignment", async () => {
    const midSession = makeMockSession({
      anchorMappings: [
        { sourceAnchorId: "odp0", draftBlockId: "cover", blockType: "title", sourceTopLevelIndex: 0, isPrefixFixed: true },
        { sourceAnchorId: "odp1", draftBlockId: "s1", blockType: "paragraph", sourceTopLevelIndex: 1, isPrefixFixed: false },
        { sourceAnchorId: "odp2", draftBlockId: "p1", blockType: "paragraph", sourceTopLevelIndex: 2, isPrefixFixed: false },
      ],
    });
    vi.spyOn(tauriApi, "openStudioDraftSession").mockResolvedValue(midSession);
    vi.spyOn(tauriApi, "renderDocxPdf").mockResolvedValue({ ok: true, pdfPath: "C:\\cache\\left-mid.pdf", cached: true, engine: "word", pages: 4, durationMs: 2 });
    vi.spyOn(tauriApi, "renderStudioDraftPdf").mockResolvedValue({
      fieldRevision: 0, sessionId: "ss-test-1",
      revision: 1,
      docKey: "studio-draft:ss-test-1",
      ok: true,
      cached: false,
      durationMs: 20,
      pdfPath: "C:\\cache\\right-mid.pdf",
      engine: "word",
      isTruthGrade: true,
      pages: 3,
      warnings: [],
    });

    const srcAnchors = [
      { blockId: "odp0", page: 1, yRatio: 0.2, interpolated: false },
      { blockId: "odp1", page: 2, yRatio: 0.1, interpolated: false },
      { blockId: "odp2", page: 3, yRatio: 0.2, interpolated: false },
    ];
    pdfSurfaceMocks.layoutMapByKey.set("studio-src:ss-test-1", {
      mode: "external",
      totalPages: 4,
      anchors: srcAnchors,
      byBlockId: new Map(srcAnchors.map((a) => [a.blockId, a])),
    });
    const draftAnchors = [
      { blockId: "cover", page: 1, yRatio: 0.2, interpolated: false },
      { blockId: "p1", page: 2, yRatio: 0.3, interpolated: false },
    ];
    pdfSurfaceMocks.layoutMapByKey.set("studio-draft:ss-test-1", {
      mode: "od",
      totalPages: 3,
      anchors: draftAnchors,
      byBlockId: new Map(draftAnchors.map((a) => [a.blockId, a])),
    });

    const report: DocxBodyStructureReport = {
      totalTopLevelChildren: 3,
      children: [0, 1, 2].map((childIdx) => ({
        childIdx, kind: "paragraph", previewText: "Body", anchorBlockId: `odp${childIdx}`,
        sectionIndex: 1, containsToc: false, hasSectionBreak: false,
      })),
      existingSlotChildIndices: [],
      groups: [
        {
          groupId: "g-0",
          kind: "content",
          title: "Merged Section",
          previewText: "Body",
          range: { startChildIdx: 0, endChildIdxExclusive: 3 },
          childCount: 3,
          anchorBlockId: "odp0",
          containsToc: false,
          hasSectionBreak: false,
          hasPageBreak: false,
        },
      ],
      cutBoundaries: [
        { cutIdx: 0, allowed: true, anchorBlockId: "odp0" },
        { cutIdx: 1, allowed: true, anchorBlockId: "odp1" },
        { cutIdx: 2, allowed: true, anchorBlockId: "odp2" },
        { cutIdx: 3, allowed: true },
      ],
      tocNotices: [],
      fieldsSummary: { totalCount: 0, placeholderKeys: [], docpropertyKeys: [], corePropertyKeys: [], fields: [] },
      warnings: [],
    };

    render(
      <DualCompareHarness
        sourcePath="C:\\docs\\midcut.docx"
        zoneSelection={{ mode: "userTopLevelRange", startChildIdx: 2, endChildIdxExclusive: 3 }}
        structureReport={report}
      />
    );
    await waitFor(() =>
      expect(screen.getByTestId("mock-dual-pdf-studio-draft:ss-test-1").getAttribute("data-pdf-path")).toBe("C:\\cache\\right-mid.pdf")
    );

    fireEvent.click(screen.getByTestId("studio-align-current-segment-btn"));
    expect(pdfSurfaceMocks.scrollToBlockCalls).toEqual([
      { resetKey: "studio-src:ss-test-1", blockId: "odp2" },
      { resetKey: "studio-draft:ss-test-1", blockId: "p1" },
    ]);
  });
});
