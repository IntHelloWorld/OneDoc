// @vitest-environment happy-dom
import {
  forwardRef,
  useImperativeHandle,
  useRef,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const pdfSurfaceMocks = vi.hoisted(() => ({
  scrollCalls: [] as Array<{
    resetKey: string;
    page: number;
    yRatio: number;
  }>,
  mockViewportByKey: new Map<string, { page: number; yRatio: number }>(),
  layoutMapByKey: new Map<string, unknown>(),
}));

vi.mock("../../pdf/PdfJsSurface", async () => {
  const React = await import("react");
  return {
    PdfJsSurface: forwardRef(function MockPdfJsSurface(
      props: {
        pdfPath: string | null;
        resetKey?: string;
        onPagesCountChange?: (n: number) => void;
        onLayoutMapChange?: (m: unknown) => void;
        onActiveScrollContainerChange?: (el: HTMLDivElement | null) => void;
      },
      ref: React.ForwardedRef<{
        getScrollContainer: () => HTMLDivElement | null;
        scrollToBlock: () => boolean;
        scrollToPage: () => boolean;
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
        if (lm && props.onLayoutMapChange) {
          props.onLayoutMapChange(lm);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [props.pdfPath, resetKey]);

      React.useEffect(() => {
        if (props.onActiveScrollContainerChange) {
          props.onActiveScrollContainerChange(containerRef.current);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);

      useImperativeHandle(ref, () => ({
        getScrollContainer: () => containerRef.current,
        scrollToBlock: () => true,
        scrollToPage: () => true,
        scrollToPageRatio: (page: number, yRatio: number) => {
          pdfSurfaceMocks.scrollCalls.push({ resetKey, page, yRatio });
          return true;
        },
        getViewportPagePosition: () =>
          pdfSurfaceMocks.mockViewportByKey.get(resetKey) ?? {
            page: 2,
            yRatio: 0.4,
          },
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

import {
  BUILTIN_STYLE_PRESETS,
  cloneStyleProfile,
} from "../../../presets/stylePresets";
import * as tauriApi from "../../../lib/tauri";
import type { StudioZoneSelection } from "../../../types/style";
import type {
  DocxBodyStructureReport,
  RenderStudioDraftPdfResult,
  StudioDraftSessionInfo,
} from "../../../types/studioCompare";
import { StudioDualComparePane } from "../StudioDualComparePane";
import { useStudioDualCompare } from "../useStudioDualCompare";

function makeMockSession(
  overrides: Partial<StudioDraftSessionInfo> = {}
): StudioDraftSessionInfo {
  const base = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  return {
    sessionId: "ss-test-1",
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
      { code: "MERGED_TABLE_CELLS", severity: "warning", category: "table_merge", message: "检测到正文表格含合并单元格，已规范展开", blockId: "t1", sourceBookmark: "odp2" },
      { code: "DIRECT_FORMAT_HEADING", severity: "info", category: "direct_heading", message: "部分标题基于直接格式推断识别" },
    ],
    anchorMappings: [
      { sourceAnchorId: "odp0", draftBlockId: "cover", blockType: "title", sourceTopLevelIndex: 0, isPrefixFixed: true },
      { sourceAnchorId: "odp1", draftBlockId: "s1", blockType: "heading", label: "第一章 总则", sourceTopLevelIndex: 1, isPrefixFixed: false },
    ],
    warnings: [],
    ...overrides,
  };
}

function DualCompareHarness(props: {
  sourcePath: string | null;
  draftSizePt?: number;
  windowWidth?: number;
  renderPref?: "auto" | "word" | "wps" | "libreOffice";
  zoneSelection?: StudioZoneSelection;
  structureReport?: DocxBodyStructureReport | null;
}) {
  const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  profile.typography.body.sizePt = props.draftSizePt ?? 12;

  const compare = useStudioDualCompare({
    sourceFilePath: props.sourcePath,
    effectiveDraft: profile,
    renderEnginePreference: props.renderPref ?? "auto",
    windowWidth: props.windowWidth ?? 1440,
    zoneSelection: props.zoneSelection,
    structureReport: props.structureReport,
  });

  return <StudioDualComparePane compare={compare} />;
}

describe("StudioDualComparePane & useStudioDualCompare", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pdfSurfaceMocks.scrollCalls.length = 0;
    pdfSurfaceMocks.mockViewportByKey.clear();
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

  it("renders equal-page 1:1 lock, honest contract, loss diagnostics, and Coalesce-Only 800ms edits without cancelRender", async () => {
    vi.useFakeTimers();
    const cancelSpy = vi.spyOn(tauriApi, "cancelRender");
    const openSpy = vi
      .spyOn(tauriApi, "openStudioDraftSession")
      .mockResolvedValue(makeMockSession());
    vi.spyOn(tauriApi, "renderDocxPdf").mockResolvedValue({
      ok: true,
      pdfPath: "C:\\cache\\left.pdf",
      cached: true,
      engine: "word",
      pages: 4,
      durationMs: 120,
    });
    const renderDraftSpy = vi
      .spyOn(tauriApi, "renderStudioDraftPdf")
      .mockResolvedValue({
        sessionId: "ss-test-1",
        revision: 1,
        docKey: "studio-draft:ss-test-1",
        ok: true,
        cached: false,
        durationMs: 420,
        scoped: false,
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
    expect(screen.getByTestId("studio-honest-compare-contract")).toBeTruthy();
    expect(screen.getByTestId("studio-sync-status-badge").textContent).toContain(
      "1:1 同页锁定"
    );
    expect(screen.queryByTestId("studio-page-delta-badge")).toBeNull();
    expect(screen.getByTestId("studio-dual-engine-word_truth")).toBeTruthy();

    // Expand conversion-loss diagnostic checklist.
    fireEvent.click(screen.getByTestId("studio-diag-toggle-btn"));
    expect(screen.getByTestId("studio-conversion-diag-list").textContent).toContain(
      "合并单元格"
    );

    // Rapid draft edits must coalesce over 800ms and NEVER call cancelRender.
    renderDraftSpy.mockResolvedValueOnce({
      sessionId: "ss-test-1",
      revision: 2,
      docKey: "studio-draft:ss-test-1",
      ok: true,
      cached: false,
      durationMs: 380,
      scoped: false,
      pdfPath: "C:\\cache\\right-2.pdf",
      engine: "word",
      isTruthGrade: true,
      pages: 4,
      warnings: [],
    });

    rerender(
      <DualCompareHarness sourcePath="C:\\docs\\sample.dotx" draftSizePt={13} />
    );
    rerender(
      <DualCompareHarness sourcePath="C:\\docs\\sample.dotx" draftSizePt={14} />
    );

    expect(cancelSpy).not.toHaveBeenCalled();
    expect(renderDraftSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(850);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(cancelSpy).not.toHaveBeenCalled();
    expect(renderDraftSpy).toHaveBeenCalledTimes(2);
    expect(renderDraftSpy.mock.calls[1][0].revision).toBe(2);

    unmount();
    expect(tauriApi.closeStudioDraftSession).toHaveBeenCalledWith("ss-test-1");
  });

  it("handles unequal pages: delta badge, unbound default, manual pair & LayoutMap anchor sync marked approximate", async () => {
    const session = makeMockSession();
    pdfSurfaceMocks.layoutMapByKey.set("studio-src:ss-test-1", {
      mode: "external",
      totalPages: 5,
      anchors: [{ blockId: "odp1", page: 2, yRatio: 0.25, interpolated: false }],
      byBlockId: new Map([
        ["odp1", { blockId: "odp1", page: 2, yRatio: 0.25, interpolated: false }],
      ]),
    });
    pdfSurfaceMocks.layoutMapByKey.set("studio-draft:ss-test-1", {
      mode: "od",
      totalPages: 7,
      anchors: [{ blockId: "s1", page: 3, yRatio: 0.55, interpolated: false }],
      byBlockId: new Map([
        ["s1", { blockId: "s1", page: 3, yRatio: 0.55, interpolated: false }],
      ]),
    });

    vi.spyOn(tauriApi, "openStudioDraftSession").mockResolvedValue(session);
    vi.spyOn(tauriApi, "renderDocxPdf").mockResolvedValue({
      ok: true,
      pdfPath: "C:\\cache\\left.pdf",
      cached: true,
      engine: "word",
      pages: 5,
      durationMs: 100,
    });
    vi.spyOn(tauriApi, "renderStudioDraftPdf").mockResolvedValue({
      sessionId: "ss-test-1",
      revision: 1,
      docKey: "studio-draft:ss-test-1",
      ok: true,
      cached: false,
      durationMs: 600,
      scoped: false,
      pdfPath: "C:\\cache\\right.pdf",
      engine: "word",
      isTruthGrade: true,
      pages: 7,
      warnings: [],
    });

    render(<DualCompareHarness sourcePath="C:\\docs\\sample.dotx" />);

    await waitFor(() =>
      expect(screen.getByTestId("studio-page-delta-badge").textContent).toContain(
        "+2 页"
      )
    );

    // Body defaults to unbound -> scrolling body page 2 does not force scroll right pane.
    pdfSurfaceMocks.mockViewportByKey.set("studio-src:ss-test-1", {
      page: 2,
      yRatio: 0.25,
    });
    fireEvent.scroll(screen.getByTestId("mock-dual-pdf-studio-src:ss-test-1"));
    expect(pdfSurfaceMocks.scrollCalls).toHaveLength(0);

    // Prefix fixed page 1 locks 1:1 without approximate mark.
    pdfSurfaceMocks.mockViewportByKey.set("studio-src:ss-test-1", {
      page: 1,
      yRatio: 0.5,
    });
    fireEvent.scroll(screen.getByTestId("mock-dual-pdf-studio-src:ss-test-1"));
    expect(pdfSurfaceMocks.scrollCalls[0]).toEqual({
      resetKey: "studio-draft:ss-test-1",
      page: 1,
      yRatio: 0.5,
    });
    expect(screen.queryByTestId("studio-sync-approximate-badge")).toBeNull();

    // Switch body sync to anchor_sync -> jumps via LayoutMap odp1 -> s1 and shows approximate badge.
    fireEvent.click(screen.getByTestId("studio-sync-mode-anchor_sync"));
    pdfSurfaceMocks.mockViewportByKey.set("studio-src:ss-test-1", {
      page: 2,
      yRatio: 0.3,
    });
    fireEvent.scroll(screen.getByTestId("mock-dual-pdf-studio-src:ss-test-1"));
    expect(pdfSurfaceMocks.scrollCalls[1]).toEqual({
      resetKey: "studio-draft:ss-test-1",
      page: 3,
      yRatio: 0.6,
    });
    expect(
      screen.getByTestId("studio-sync-approximate-badge").textContent
    ).toContain("近似联动");
    // Switch body sync back to unbound -> stale approximate badge must clear immediately.
    fireEvent.click(screen.getByTestId("studio-sync-mode-unbound"));
    expect(screen.queryByTestId("studio-sync-approximate-badge")).toBeNull();
  });

  it("rejects cross-session stale responses and avoids spurious 800ms render after reopen/close", async () => {
    vi.useFakeTimers();

    const sessA = makeMockSession({
      sessionId: "ss-a",
      sourceDocKey: "studio-src:ss-a",
      draftDocKey: "studio-draft:ss-a",
    });
    const sessB = makeMockSession({
      sessionId: "ss-b",
      sourceDocKey: "studio-src:ss-b",
      draftDocKey: "studio-draft:ss-b",
    });

    let resolveStaleDraftA!: (val: RenderStudioDraftPdfResult) => void;
    const stalePromiseA = new Promise<RenderStudioDraftPdfResult>(
      (resolve) => {
        resolveStaleDraftA = resolve;
      }
    );

    vi.spyOn(tauriApi, "openStudioDraftSession")
      .mockResolvedValueOnce(sessA)
      .mockResolvedValueOnce(sessB);
    vi.spyOn(tauriApi, "renderDocxPdf")
      .mockResolvedValueOnce({
        ok: true,
        pdfPath: "C:\\cache\\left-a.pdf",
        cached: true,
        engine: "word",
        pages: 3,
        durationMs: 50,
      })
      .mockResolvedValueOnce({
        ok: true,
        pdfPath: "C:\\cache\\left-b.pdf",
        cached: true,
        engine: "word",
        pages: 5,
        durationMs: 60,
      });

    const renderDraftSpy = vi
      .spyOn(tauriApi, "renderStudioDraftPdf")
      .mockImplementationOnce(() => stalePromiseA)
      .mockResolvedValueOnce({
        sessionId: "ss-b",
        revision: 1,
        docKey: "studio-draft:ss-b",
        ok: true,
        cached: false,
        durationMs: 220,
        scoped: false,
        pdfPath: "C:\\cache\\right-b.pdf",
        engine: "word",
        isTruthGrade: true,
        pages: 5,
        warnings: [],
      });

    const { rerender } = render(
      <DualCompareHarness sourcePath="C:\\docs\\a.docx" draftSizePt={12} />
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(renderDraftSpy).toHaveBeenCalledTimes(1);

    // Switch to session B while session A draft render is still in flight; also tweak draftSizePt.
    rerender(
      <DualCompareHarness sourcePath="C:\\docs\\b.docx" draftSizePt={14} />
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(renderDraftSpy).toHaveBeenCalledTimes(2);
    expect(
      screen.getByTestId("mock-dual-pdf-studio-draft:ss-b").getAttribute("data-pdf-path")
    ).toBe("C:\\cache\\right-b.pdf");

    // Late resolution from session A (including slow duration that would trigger slowDocMode)
    // must be discarded completely and not overwrite session B's PDF, pages, or manual mode.
    await act(async () => {
      resolveStaleDraftA({
        sessionId: "ss-a",
        revision: 1,
        docKey: "studio-draft:ss-a",
        ok: true,
        cached: false,
        durationMs: 6000,
        scoped: false,
        pdfPath: "C:\\cache\\stale-a.pdf",
        engine: "libreoffice",
        isTruthGrade: false,
        pages: 40,
        warnings: [],
      });
      await Promise.resolve();
    });

    expect(
      screen.getByTestId("mock-dual-pdf-studio-draft:ss-b").getAttribute("data-pdf-path")
    ).toBe("C:\\cache\\right-b.pdf");
    expect(screen.queryByTestId("studio-slow-doc-banner")).toBeNull();
    expect(screen.getByTestId("studio-sync-status-badge").textContent).toContain(
      "1:1 同页锁定"
    );

    // Advancing 900ms after opening session B must NOT trigger a spurious extra render from stale draftSignatureRef.
    await act(async () => {
      vi.advanceTimersByTime(900);
      await Promise.resolve();
    });
    expect(renderDraftSpy).toHaveBeenCalledTimes(2);
  });

  it("dispatches only a single render on scoped preview toggle & refreshFullTruth when !manualOnlyMode and ignores cancelled results / non-OLE2 errors", async () => {
    vi.useFakeTimers();

    vi.spyOn(tauriApi, "openStudioDraftSession").mockResolvedValue(
      makeMockSession()
    );
    vi.spyOn(tauriApi, "renderDocxPdf").mockResolvedValue({
      ok: true,
      pdfPath: "C:\\cache\\left-fast.pdf",
      cached: true,
      engine: "word",
      pages: 4,
      durationMs: 90,
    });
    const renderDraftSpy = vi
      .spyOn(tauriApi, "renderStudioDraftPdf")
      .mockResolvedValueOnce({
        sessionId: "ss-test-1",
        revision: 1,
        docKey: "studio-draft:ss-test-1",
        ok: true,
        cached: false,
        durationMs: 260,
        scoped: false,
        pdfPath: "C:\\cache\\right-1.pdf",
        engine: "word",
        isTruthGrade: true,
        pages: 4,
        warnings: [],
      })
      .mockResolvedValueOnce({
        sessionId: "ss-test-1",
        revision: 2,
        docKey: "studio-draft:ss-test-1",
        ok: true,
        cached: false,
        durationMs: 180,
        scoped: true,
        scopeLabel: "局部快速预览（第 1-16 块 · 第一章 总则）",
        pdfPath: "C:\\cache\\right-scoped.pdf",
        engine: "word",
        isTruthGrade: true,
        pages: 2,
        warnings: [],
      })
      .mockResolvedValueOnce({
        sessionId: "ss-test-1",
        revision: 3,
        docKey: "studio-draft:ss-test-1",
        ok: false,
        cached: false,
        durationMs: 40,
        scoped: false,
        cancelled: true,
        warnings: [],
      })
      .mockResolvedValueOnce({
        sessionId: "ss-test-1",
        revision: 4,
        docKey: "studio-draft:ss-test-1",
        ok: true,
        cached: false,
        durationMs: 210,
        scoped: false,
        pdfPath: "C:\\cache\\right-4.pdf",
        engine: "word",
        isTruthGrade: true,
        pages: 4,
        warnings: [],
      });

    render(<DualCompareHarness sourcePath="C:\\docs\\fast.docx" />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(renderDraftSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("studio-slow-doc-banner")).toBeNull();

    // Toggling scoped preview when !manualOnlyMode dispatches once and does NOT double-fire after 800ms.
    fireEvent.change(screen.getByTestId("studio-scoped-preview-select"), {
      target: { value: "0" },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(renderDraftSpy).toHaveBeenCalledTimes(2);

    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(renderDraftSpy).toHaveBeenCalledTimes(2);

    // Triggering refreshFullTruth that gets cancelled leaves previous rightPdfPath intact.
    fireEvent.click(screen.getByTestId("studio-refresh-full-truth-btn"));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(renderDraftSpy).toHaveBeenCalledTimes(3);
    expect(
      screen
        .getByTestId("mock-dual-pdf-studio-draft:ss-test-1")
        .getAttribute("data-pdf-path")
    ).toBe("C:\\cache\\right-scoped.pdf");

    // Non-OLE2 macro rejection error must show generic open error banner, never ole2_needs_docx.
    cleanup();
    vi.useRealTimers();
    vi.spyOn(tauriApi, "openStudioDraftSession").mockRejectedValueOnce(
      "安全拦截：禁止在 Template Studio 中对比含宏文档 (.docm)，请另存为无宏 .docx / .dotx"
    );
    render(<DualCompareHarness sourcePath="C:\\docs\\macro.docm" />);
    await waitFor(() =>
      expect(screen.getByTestId("studio-dual-open-error-banner").textContent).toContain(
        ".docm"
      )
    );
    expect(
      screen.queryByTestId("studio-dual-tier-banner-ole2_needs_docx")
    ).toBeNull();
  });

  it("auto-downgrades slow docs to manual refresh and hides page-delta in scoped preview, plus A/B & OLE2 tiers", async () => {
    vi.spyOn(tauriApi, "openStudioDraftSession").mockResolvedValue(
      makeMockSession()
    );
    vi.spyOn(tauriApi, "renderDocxPdf").mockResolvedValue({
      ok: true,
      pdfPath: "C:\\cache\\left.pdf",
      cached: false,
      engine: "libreOffice",
      pages: 6,
      durationMs: 4200,
    });
    const draftSpy = vi
      .spyOn(tauriApi, "renderStudioDraftPdf")
      .mockResolvedValueOnce({
        sessionId: "ss-test-1",
        revision: 1,
        docKey: "studio-draft:ss-test-1",
        ok: true,
        cached: false,
        durationMs: 4200,
        scoped: false,
        pdfPath: "C:\\cache\\right-slow.pdf",
        engine: "libreoffice",
        isTruthGrade: false,
        pages: 9,
        warnings: [],
      })
      .mockResolvedValueOnce({
        sessionId: "ss-test-1",
        revision: 2,
        docKey: "studio-draft:ss-test-1",
        ok: true,
        cached: false,
        durationMs: 300,
        scoped: true,
        scopeLabel: "局部快速预览（第 1-16 块 · 第一章 总则）",
        pdfPath: "C:\\cache\\right-scoped.pdf",
        engine: "libreoffice",
        isTruthGrade: false,
        pages: 2,
        warnings: [],
      });

    render(
      <DualCompareHarness sourcePath="C:\\docs\\long.docx" windowWidth={1280} />
    );

    await waitFor(() =>
      expect(screen.getByTestId("studio-slow-doc-banner")).toBeTruthy()
    );
    expect(screen.getByTestId("studio-page-delta-badge")).toBeTruthy();
    expect(
      screen.getByTestId("studio-dual-tier-banner-libreoffice_approx")
    ).toBeTruthy();

    // 1280px defaults to compact single-canvas A/B toggle.
    const abBtn = screen.getByTestId("studio-ab-side-toggle-btn");
    expect(screen.queryByTestId("studio-compare-left-source")).toBeNull();
    fireEvent.click(abBtn);
    expect(screen.getByTestId("studio-compare-left-source")).toBeTruthy();

    // Enable scoped quick preview -> page-delta badge MUST disappear.
    fireEvent.change(screen.getByTestId("studio-scoped-preview-select"), {
      target: { value: "0" },
    });
    await waitFor(() => expect(draftSpy).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("studio-scoped-preview-badge")).toBeTruthy();
    expect(screen.queryByTestId("studio-page-delta-badge")).toBeNull();

    // OLE2 .doc missing-engine explicit error state.
    cleanup();
    vi.spyOn(tauriApi, "openStudioDraftSession").mockRejectedValueOnce(
      "检测到旧版二进制 Word 文档 (.doc/.dot)，请在 Word/WPS 中手动将其另存为 .docx"
    );
    render(<DualCompareHarness sourcePath="C:\\docs\\legacy.doc" />);
    await waitFor(() =>
      expect(
        screen.getByTestId("studio-dual-tier-banner-ole2_needs_docx")
          .textContent
      ).toContain("另存为 .docx")
    );
  });

  it("mid-group cut boundary anchorBlockId updates effectiveAnchorMappings and drives handlePaneScroll cleanly", async () => {
    const midSession = makeMockSession({
      anchorMappings: [
        { sourceAnchorId: "odp0", draftBlockId: "cover", blockType: "title", sourceTopLevelIndex: 0, isPrefixFixed: true },
        { sourceAnchorId: "odp1", draftBlockId: "s1", blockType: "paragraph", sourceTopLevelIndex: 1, isPrefixFixed: false },
        { sourceAnchorId: "odp2", draftBlockId: "p1", blockType: "paragraph", sourceTopLevelIndex: 2, isPrefixFixed: false },
      ],
    });
    vi.spyOn(tauriApi, "openStudioDraftSession").mockResolvedValue(midSession);
    vi.spyOn(tauriApi, "renderDocxPdf").mockResolvedValue({ ok: true, pdfPath: "C:\\cache\\left-mid.pdf", cached: true, engine: "word", pages: 4, durationMs: 2 });
    vi.spyOn(tauriApi, "renderStudioDraftPdf").mockResolvedValue({ sessionId: "ss-test-1", revision: 1, docKey: "studio-draft:ss-test-1", ok: true, cached: false, durationMs: 20, scoped: false, pdfPath: "C:\\cache\\right-mid.pdf", engine: "word", isTruthGrade: true, pages: 3, warnings: [] });

    const srcAnchors = [
      { blockId: "odp0", page: 1, yRatio: 0.2, interpolated: false },
      { blockId: "odp1", page: 2, yRatio: 0.1, interpolated: false },
      { blockId: "odp2", page: 3, yRatio: 0.2, interpolated: false },
    ];
    pdfSurfaceMocks.layoutMapByKey.set("studio-src:ss-test-1", { mode: "external", totalPages: 4, anchors: srcAnchors, byBlockId: new Map(srcAnchors.map((a) => [a.blockId, a])) });
    const draftAnchors = [
      { blockId: "cover", page: 1, yRatio: 0.2, interpolated: false },
      { blockId: "p1", page: 2, yRatio: 0.3, interpolated: false },
    ];
    pdfSurfaceMocks.layoutMapByKey.set("studio-draft:ss-test-1", { mode: "od", totalPages: 3, anchors: draftAnchors, byBlockId: new Map(draftAnchors.map((a) => [a.blockId, a])) });

    const report: DocxBodyStructureReport = {
      totalTopLevelChildren: 3,
      existingSlotChildIndices: [],
      groups: [{ groupId: "g-0", kind: "content", title: "Merged Section", previewText: "Body", range: { startChildIdx: 0, endChildIdxExclusive: 3 }, childCount: 3, anchorBlockId: "odp0", containsToc: false, hasSectionBreak: false, hasPageBreak: false }],
      cutBoundaries: [{ cutIdx: 0, allowed: true, anchorBlockId: "odp0" }, { cutIdx: 1, allowed: true, anchorBlockId: "odp1" }, { cutIdx: 2, allowed: true, anchorBlockId: "odp2" }, { cutIdx: 3, allowed: true }],
      tocNotices: [],
      fieldsSummary: { totalCount: 0, placeholderKeys: [], docpropertyKeys: [], corePropertyKeys: [], fields: [] },
      warnings: [],
    };

    render(<DualCompareHarness sourcePath="C:\\docs\\midcut.docx" zoneSelection={{ mode: "userTopLevelRange", startChildIdx: 2, endChildIdxExclusive: 3 }} structureReport={report} />);
    await waitFor(() => expect(screen.getByTestId("mock-dual-pdf-studio-draft:ss-test-1").getAttribute("data-pdf-path")).toBe("C:\\cache\\right-mid.pdf"));

    // Page 2 holds odp1 (moved into fixed prefix by mid-group cut startChildIdx=2 -> cutBoundaries[2].anchorBlockId="odp2")
    pdfSurfaceMocks.mockViewportByKey.set("studio-src:ss-test-1", { page: 2, yRatio: 0.55 });
    fireEvent.scroll(screen.getByTestId("mock-dual-pdf-studio-src:ss-test-1"));
    expect(pdfSurfaceMocks.scrollCalls.at(-1)).toEqual({ resetKey: "studio-draft:ss-test-1", page: 2, yRatio: 0.55 });
  });
});
