// @vitest-environment happy-dom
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

vi.mock("@tauri-apps/api/core", async () => {
  const { pdfViewerMocks } = await import("./helpers/pdfViewerMocks");
  return { convertFileSrc: pdfViewerMocks.convertFileSrc };
});

vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "/assets/pdf.worker.min.mjs",
}));

vi.mock("pdfjs-dist/web/pdf_viewer.css", () => ({}));

vi.mock("pdfjs-dist", async () => {
  const { pdfViewerMocks } = await import("./helpers/pdfViewerMocks");
  return {
    GlobalWorkerOptions: pdfViewerMocks.globalWorkerOptions,
    getDocument: pdfViewerMocks.getDocument,
  };
});

vi.mock("pdfjs-dist/web/pdf_viewer.mjs", async () => {
  const { createPdfJsViewerModuleMock } = await import(
    "./helpers/pdfViewerMocks"
  );
  return createPdfJsViewerModuleMock();
});

vi.mock("docx-preview", async () => {
  const { pdfViewerMocks } = await import("./helpers/pdfViewerMocks");
  return { renderAsync: pdfViewerMocks.approxMocks.renderAsync };
});

vi.mock("../../lib/paginator", async () => {
  const { pdfViewerMocks } = await import("./helpers/pdfViewerMocks");
  return {
    waitForDocxResources: pdfViewerMocks.approxMocks.waitForDocxResources,
    paginateDocxContainer: pdfViewerMocks.approxMocks.paginateDocxContainer,
  };
});

vi.mock("../../lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/tauri")>();
  const { createTauriModuleMock } = await import("./helpers/pdfViewerMocks");
  return createTauriModuleMock(actual);
});

vi.mock("../../lib/tauri/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/tauri/runtime")>();
  const { pdfViewerMocks } = await import("./helpers/pdfViewerMocks");
  return {
    ...actual,
    isTauriRuntime: pdfViewerMocks.tauriMocks.isTauriRuntime,
  };
});

import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { useAppStore } from "../../store/useAppStore";
import type { DocDocument } from "../../types/document";
import { LiveOdDocxPreview } from "../canvas/LiveOdDocxPreview";
import { blockBookmarkName, type LayoutMap } from "../../lib/pdf/layoutMap";
import { DocxPreviewPane } from "../docx/DocxPreviewPane";
import { PdfPreviewPane } from "../docx/PdfPreviewPane";
import { PdfJsSurface } from "../pdf/PdfJsSurface";
import { TitleBar } from "../titlebar/TitleBar";
import { pdfViewerMocks, resetPdfViewerMocks } from "./helpers/pdfViewerMocks";

const INITIAL_STORE_STATE = useAppStore.getState();

beforeEach(() => {
  resetPdfViewerMocks();
  useAppStore.setState(
    { ...INITIAL_STORE_STATE, renderEnginePreference: "auto" },
    true
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("PdfJsSurface, PdfPreviewPane & Preview Toolbar Chrome (E01-T05)", () => {
  it("retires a form preview without an eager page loop and restores normal loading for the next file", async () => {
    const old = vi.fn(async () => {});
    pdfViewerMocks.docLoadQueue.push({
      promise: Promise.resolve({ numPages:4, loadingTask:{ destroy:old } }),
    });
    const ready = vi.fn();
    const { rerender } = render(
      <PdfJsSurface pdfPath="form.pdf" resetKey="form" loadPagesOnDemand onFirstVisualReady={ready} />
    );
    await waitFor(() => expect(ready).toHaveBeenCalledOnce());
    expect(pdfViewerMocks.getDocumentCalls[0]).toMatchObject({ disableAutoFetch:true });
    rerender(<PdfJsSurface pdfPath="next.pdf" resetKey="next" onFirstVisualReady={ready} />);
    await waitFor(() => expect(ready).toHaveBeenCalledTimes(2));
    expect(old).toHaveBeenCalledOnce();
    expect(pdfViewerMocks.getDocumentCalls[1]).not.toHaveProperty("disableAutoFetch");
  });

  it("configures offline PDF.js worker, resolves local paths via convertFileSrc, and double-buffers swaps", async () => {
    expect(pdfViewerMocks.globalWorkerOptions.workerSrc).toBe(
      "/assets/pdf.worker.min.mjs"
    );
    expect(pdfViewerMocks.globalWorkerOptions.workerSrc).not.toMatch(
      /^https?:/i
    );

    let resolveSecond!: (doc: {
      numPages: number;
      loadingTask: { destroy: () => Promise<void> };
    }) => void;
    const secondPromise = new Promise<{
      numPages: number;
      loadingTask: { destroy: () => Promise<void> };
    }>((res) => {
      resolveSecond = res;
    });
    const firstDestroy = vi.fn(async () => {});
    pdfViewerMocks.docLoadQueue.push(
      {
        promise: Promise.resolve({
          numPages: 2,
          loadingTask: { destroy: firstDestroy },
        }),
      },
      { promise: secondPromise }
    );

    const onPagesCountChange = vi.fn();
    const onFirstVisualReady = vi.fn();
    const onFindStateChange = vi.fn();

    const { rerender, container } = render(
      <div style={{ position: "relative", height: 600 }}>
        <PdfJsSurface
          pdfPath={"C:\\docs\\first.pdf"}
          resetKey="doc-1"
          searchQuery=""
          onPagesCountChange={onPagesCountChange}
          onFirstVisualReady={onFirstVisualReady}
          onFindStateChange={onFindStateChange}
        />
      </div>
    );

    await waitFor(() => {
      expect(onFirstVisualReady).toHaveBeenCalledTimes(1);
      expect(onPagesCountChange).toHaveBeenLastCalledWith(2);
    });

    expect(pdfViewerMocks.convertFileSrc).toHaveBeenCalledWith(
      "C:\\docs\\first.pdf"
    );
    expect(pdfViewerMocks.getDocumentCalls[0].url).toBe(
      "http://asset.localhost/C%3A%5Cdocs%5Cfirst.pdf"
    );
    expect(pdfViewerMocks.viewerInstances).toHaveLength(2);
    expect(pdfViewerMocks.viewerInstances[0].l10nArg).toBeUndefined();

    // First slot (index 0) holds first.pdf visually active while second.pdf loads on standby slot (index 1).
    const surface = container.querySelector<HTMLDivElement>(
      ".onedoc-pdf-surface"
    );
    expect(surface?.getAttribute("data-active-slot")).toBe("0");
    const slots = container.querySelectorAll<HTMLDivElement>(".onedoc-pdf-slot");
    expect(slots).toHaveLength(2);
    expect(slots[0].getAttribute("aria-hidden")).toBe("false");
    expect(slots[0].style.opacity).toBe("1");
    expect(slots[1].getAttribute("aria-hidden")).toBe("true");
    expect(slots[1].style.opacity).toBe("0");

    rerender(
      <div style={{ position: "relative", height: 600 }}>
        <PdfJsSurface
          pdfPath={"C:\\docs\\second.pdf"}
          resetKey="doc-1"
          searchQuery="关键词"
          onPagesCountChange={onPagesCountChange}
          onFirstVisualReady={onFirstVisualReady}
          onFindStateChange={onFindStateChange}
        />
      </div>
    );

    // While second.pdf is still loading, first.pdf stays visible in active slot 0.
    expect(surface?.getAttribute("data-active-slot")).toBe("0");
    expect(slots[0].style.opacity).toBe("1");
    expect(firstDestroy).not.toHaveBeenCalled();

    await act(async () => {
      resolveSecond({
        numPages: 5,
        loadingTask: { destroy: vi.fn(async () => {}) },
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(onPagesCountChange).toHaveBeenLastCalledWith(5);
    });
    expect(surface?.getAttribute("data-active-slot")).toBe("1");
    expect(slots[1].style.opacity).toBe("1");
    expect(slots[0].style.opacity).toBe("0");

    const findDispatch = pdfViewerMocks.dispatchedEvents.find(
      (e) => e.name === "find" && e.detail.query === "关键词"
    );
    expect(findDispatch).toBeDefined();
  });

  it("PdfPreviewPane renders PdfJsSurface, wires search/actions, and omits parsePdfPages plain text cards", async () => {
    const attachContextFile = vi.fn();
    const importPdfAsEditableOd = vi.fn(async () => true);
    useAppStore.setState({
      rawText: "--- 第 1 页 ---\nMock extracted text",
      attachedFiles: [],
      attachContextFile,
      importPdfAsEditableOd,
    });

    render(<PdfPreviewPane filePath={"C:\\ws\\spec.pdf"} fileName="spec.pdf" />);

    await waitFor(() => {
      expect(screen.getByText("1 / 3")).toBeTruthy();
    });
    expect(screen.queryByText("Mock extracted text")).toBeNull();

    const searchInput = screen.getByPlaceholderText("搜索 PDF 内容...");
    fireEvent.change(searchInput, { target: { value: "字体" } });

    await waitFor(() => {
      expect(
        pdfViewerMocks.dispatchedEvents.some(
          (e) => e.name === "find" && e.detail.query === "字体"
        )
      ).toBe(true);
    });

    // Simulate PDF.js find match count update and verify counter UI + next/prev dispatch.
    act(() => {
      pdfViewerMocks.viewerInstances[0].eventBus.dispatch(
        "updatefindmatchescount",
        {
          matchesCount: { current: 2, total: 5 },
        }
      );
    });
    expect(screen.getByText("2/5")).toBeTruthy();

    fireEvent.click(screen.getByTitle("下一匹配"));
    expect(
      pdfViewerMocks.dispatchedEvents.some(
        (e) =>
          e.name === "find" &&
          e.detail.type === "again" &&
          e.detail.findPrevious === false
      )
    ).toBe(true);

    fireEvent.click(
      screen.getByTitle("将此 PDF 引用为右侧 AI Agent 的参考资料")
    );
    expect(attachContextFile).toHaveBeenCalledWith({
      path: "C:\\ws\\spec.pdf",
      name: "spec.pdf",
      kind: "pdf",
    });

    fireEvent.click(
      screen.getByTitle("将 PDF 提取文本导入为可编辑的 OneDoc 文档")
    );
    expect(importPdfAsEditableOd).toHaveBeenCalledWith({
      filePath: "C:\\ws\\spec.pdf",
      fileName: "spec.pdf",
      rawText: "--- 第 1 页 ---\nMock extracted text",
    });
  });

  it("TitleBar uses concise '编辑' and '页面' labels while preserving ViewMode literals", () => {
    const setViewMode = vi.fn();
    useAppStore.setState({
      activeFilePath: "C:\\ws\\report.od",
      activeFileName: "report.od",
      activeFileKind: "od",
      viewMode: "preview",
      setViewMode,
    });

    render(<TitleBar />);

    expect(screen.getByText("编辑")).toBeTruthy();
    expect(screen.getByText("页面")).toBeTruthy();
    expect(screen.queryByText("语义编辑")).toBeNull();
    expect(screen.queryByText("DOCX 预览")).toBeNull();

    fireEvent.click(screen.getByText("页面"));
    expect(setViewMode).toHaveBeenCalledWith("docx_preview");
  });

  it("PdfPreviewPane renders adaptive search container with bordered match counter and DocxPreviewPane defers duplicate fileName below 1080px", async () => {
    const { container, unmount } = render(
      <PdfPreviewPane filePath="C:\\ws\\report.pdf" fileName="report.pdf" />
    );
    const searchInput = screen.getByPlaceholderText("搜索 PDF 内容...");
    expect(searchInput.parentElement?.className).toContain("w-32");
    expect(searchInput.parentElement?.className).toContain("shrink-0");
    fireEvent.change(searchInput, { target: { value: "OneDoc" } });
    const counter = container.querySelector("span.border-l") as HTMLElement;
    expect(counter).toBeTruthy();
    unmount();

    const docxRender = render(
      <DocxPreviewPane
        filePath="C:\\ws\\external-sample.docx"
        fileName="external-sample.docx"
      />
    );
    await waitFor(() => {
      expect(
        docxRender.container.querySelector('[title="external-sample.docx"]')
      ).toBeTruthy();
    });
    const fileLabel = docxRender.container.querySelector(
      'span[title="external-sample.docx"]'
    ) as HTMLElement;
    expect(fileLabel.className).toContain("@min-[1080px]:inline");
  });

  it("center preview toolbars isolate left overflow, allow engine badge shrinking, and compact labels on narrow widths", async () => {
    const docxRender = render(
      <DocxPreviewPane
        filePath="C:\\ws\\narrow.docx"
        fileName="narrow.docx"
      />
    );
    await waitFor(() => {
      expect(screen.getByText("Word 16 · 1.2s")).toBeTruthy();
    });
    const docxBar = docxRender.container.querySelector(
      ".\\@container"
    ) as HTMLElement;
    expect(docxBar).toBeTruthy();
    const docxLeft = docxBar.firstElementChild as HTMLElement;
    const docxRight = docxBar.lastElementChild as HTMLElement;
    expect(docxLeft.className).toContain("min-w-0");
    expect(docxLeft.className).toContain("flex-1");
    expect(docxLeft.className).toContain("overflow-hidden");
    expect(docxRight.className).toContain("shrink-0");

    const engineText = screen.getByText("Word 16 · 1.2s");
    const engineBtn = engineText.closest("button") as HTMLButtonElement;
    expect(engineText.className).toContain("truncate");
    expect(engineText.className).toContain("min-w-0");
    expect(engineBtn.className).toContain("min-w-0");
    expect(engineBtn.className).not.toContain("shrink-0");
    expect(screen.getByLabelText("制作模板").className).toContain(
      "whitespace-nowrap"
    );
    expect(screen.getByText("制作模板")).toBeTruthy();
    expect(screen.getByLabelText("在 Word 中打开").className).toContain(
      "whitespace-nowrap"
    );
    docxRender.unmount();

    const doc: DocDocument = {
      id: "doc-narrow-od",
      title: "窄屏测试",
      styleProfileId: BUILTIN_STYLE_PRESETS[0].id,
      updatedAt: "2026-12-05T00:00:00Z",
      blocks: [{ id: "p1", type: "paragraph", runs: [{ text: "正文" }] }],
    };
    const liveRender = render(
      <LiveOdDocxPreview
        visible={true}
        doc={doc}
        odDocXml="<document><p id='p1'>正文</p></document>"
        activeStyle={BUILTIN_STYLE_PRESETS[0]}
        odPath="C:\\ws\\narrow.od"
        workspacePath="C:\\ws"
        fileName="narrow.od"
        docContentVersion={1}
        styleVersion={1}
        odAssets={{}}
        isAgentRunning={false}
        corruptError={null}
        onSwitchToSource={vi.fn()}
      />
    );
    await waitFor(() => {
      expect(screen.getByText("Word 16 · 1.2s")).toBeTruthy();
    });
    const liveContainer = liveRender.container.querySelector(
      ".\\@container"
    ) as HTMLElement;
    expect(liveContainer).toBeTruthy();
    const liveRow = liveContainer.firstElementChild as HTMLElement;
    expect((liveRow.firstElementChild as HTMLElement).className).toContain(
      "overflow-hidden"
    );
    expect((liveRow.lastElementChild as HTMLElement).className).toContain(
      "shrink-0"
    );
    liveRender.unmount();

    const pdfRender = render(
      <PdfPreviewPane filePath="C:\\ws\\narrow.pdf" fileName="narrow.pdf" />
    );
    const pdfBar = pdfRender.container.querySelector(
      ".\\@container"
    ) as HTMLElement;
    expect(pdfBar).toBeTruthy();
    expect((pdfBar.firstElementChild as HTMLElement).className).toContain(
      "overflow-hidden"
    );
    expect((pdfBar.lastElementChild as HTMLElement).className).toContain(
      "shrink-0"
    );
    expect(screen.getByText("@引用").className).toContain("@min-[560px]:inline");
    expect(screen.getByText("导入编辑").className).toContain("@min-[860px]:hidden");
  });

  it("keeps zoom controls accessible on narrow panes via PreviewZoomControl popover in DocxPreviewPane and PdfPreviewPane", async () => {
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        top: 40,
        left: 360,
        right: 400,
        bottom: 72,
        width: 40,
        height: 32,
        x: 360,
        y: 40,
        toJSON: () => ({}),
      });

    try {
      const docxRender = render(
        <DocxPreviewPane
          filePath="C:\\ws\\zoom-narrow.docx"
          fileName="zoom-narrow.docx"
        />
      );
      await waitFor(() => {
        expect(screen.getByText("Word 16 · 1.2s")).toBeTruthy();
      });

      // Switch to approx mode where viewport zoom state updates synchronously.
      fireEvent.click(screen.getByText("近似"));
      await waitFor(() => {
        expect(screen.getByText("近似预览")).toBeTruthy();
      });

      const docxZoomBtn = screen.getByRole("button", { name: "缩放控制" });
      expect(docxZoomBtn.className).toContain("@min-[800px]:hidden");

      fireEvent.click(docxZoomBtn);
      const dialog = await screen.findByRole("dialog", { name: "页面缩放设置" });
      expect(dialog).toBeTruthy();
      expect(dialog.getAttribute("data-tauri-drag-region")).toBe("false");

      // Stepper buttons keep popover open and update displayed percentage (fit-to-width against mocked 40px rect clamps to 50%).
      expect(dialog.textContent).toContain("50%");
      fireEvent.click(within(dialog).getByRole("button", { name: "放大" }));
      expect(screen.getByRole("dialog", { name: "页面缩放设置" })).toBeTruthy();
      expect(dialog.textContent).toContain("60%");

      fireEvent.click(within(dialog).getByRole("button", { name: "缩小" }));
      expect(dialog.textContent).toContain("50%");

      // Quick reset sets 100% and closes popover cleanly.
      fireEvent.click(within(dialog).getByRole("button", { name: "重置 100%" }));
      expect(screen.queryByRole("dialog", { name: "页面缩放设置" })).toBeNull();
      expect(docxZoomBtn.textContent).toContain("100%");
      docxRender.unmount();

      // Verify PdfPreviewPane wires compact zoom trigger + fit-width close.
      const pdfRender = render(
        <PdfPreviewPane
          filePath="C:\\ws\\zoom-narrow.pdf"
          fileName="zoom-narrow.pdf"
        />
      );
      const pdfZoomBtn = screen.getByRole("button", { name: "缩放控制" });
      expect(pdfZoomBtn.className).toContain("@min-[760px]:hidden");

      fireEvent.click(pdfZoomBtn);
      const pdfDialog = await screen.findByRole("dialog", {
        name: "页面缩放设置",
      });
      expect(pdfDialog).toBeTruthy();
      fireEvent.click(
        within(pdfDialog).getByRole("button", { name: "适应宽度" })
      );
      expect(screen.queryByRole("dialog", { name: "页面缩放设置" })).toBeNull();
      pdfRender.unmount();
    } finally {
      rectSpy.mockRestore();
    }
  });

  it("extracts LayoutMap across standby swaps, blockIds re-extraction, async cancellation, and cross-doc resets", async () => {
    const b1 = blockBookmarkName("blk-1");
    const b2 = blockBookmarkName("blk-2");
    const b3 = blockBookmarkName("blk-3");

    let resolveThird!: (doc: {
      numPages: number;
      loadingTask: { destroy: () => Promise<void> };
    }) => void;
    const thirdPromise = new Promise<{
      numPages: number;
      loadingTask: { destroy: () => Promise<void> };
    }>((res) => {
      resolveThird = res;
    });

    const p0Ref = { num: 1, gen: 0 };
    const mkDoc = (pages: number, dests: Map<string, unknown[]>) => ({
      numPages: pages,
      loadingTask: { destroy: vi.fn(async () => {}) },
      getOutline: vi.fn(async () => []),
      getDestinations: vi.fn(async () => dests),
      getPageIndex: vi.fn(async () => 0),
      getPage: vi.fn(async () => ({ view: [0, 0, 600, 800] })),
    });

    pdfViewerMocks.docLoadQueue.push(
      {
        promise: Promise.resolve(
          mkDoc(
            2,
            new Map([
              [b1, [p0Ref, { name: "XYZ" }, 0, 720, null]],
              [b2, [p0Ref, { name: "XYZ" }, 0, 400, null]],
            ])
          )
        ),
      },
      {
        promise: Promise.resolve(
          mkDoc(
            3,
            new Map([
              [b1, [p0Ref, { name: "XYZ" }, 0, 700, null]],
              [b3, [p0Ref, { name: "XYZ" }, 0, 200, null]],
            ])
          )
        ),
      },
      { promise: thirdPromise }
    );

    const emitted: Array<LayoutMap | null> = [];
    const onLayoutMapChange = vi.fn((m: LayoutMap | null) => {
      emitted.push(m);
    });

    const { rerender, unmount } = render(
      <div style={{ position: "relative", height: 600 }}>
        <PdfJsSurface
          pdfPath="C:\\docs\\v1.pdf"
          resetKey="doc-a"
          searchQuery=""
          layoutMapBlockIds={["blk-1", "blk-2"]}
          onLayoutMapChange={onLayoutMapChange}
        />
      </div>
    );

    await waitFor(() => {
      const last = emitted[emitted.length - 1];
      expect(last?.mode).toBe("od");
      expect(last?.anchors.map((a) => a.blockId)).toEqual(["blk-1", "blk-2"]);
    });

    // Re-extract with updated blockIds without reloading PDF document
    rerender(
      <div style={{ position: "relative", height: 600 }}>
        <PdfJsSurface
          pdfPath="C:\\docs\\v1.pdf"
          resetKey="doc-a"
          searchQuery=""
          layoutMapBlockIds={["blk-1"]}
          onLayoutMapChange={onLayoutMapChange}
        />
      </div>
    );
    await waitFor(() => {
      const last = emitted[emitted.length - 1];
      expect(last?.anchors.map((a) => a.blockId)).toEqual(["blk-1"]);
    });
    expect(pdfViewerMocks.getDocumentCalls).toHaveLength(1);

    // Standby swap under same resetKey emits updated v2 LayoutMap
    rerender(
      <div style={{ position: "relative", height: 600 }}>
        <PdfJsSurface
          pdfPath="C:\\docs\\v2.pdf"
          resetKey="doc-a"
          searchQuery=""
          layoutMapBlockIds={["blk-1", "blk-3"]}
          onLayoutMapChange={onLayoutMapChange}
        />
      </div>
    );
    await waitFor(() => {
      const last = emitted[emitted.length - 1];
      expect(last?.totalPages).toBe(3);
      expect(last?.byBlockId.get("blk-3")?.yRatio).toBeCloseTo(0.75, 4);
    });

    // Start slow third load, then switch resetKey/clear pdfPath before it finishes -> reset to null and ignore stale resolve
    rerender(
      <div style={{ position: "relative", height: 600 }}>
        <PdfJsSurface
          pdfPath="C:\\docs\\v3-slow.pdf"
          resetKey="doc-a"
          searchQuery=""
          layoutMapBlockIds={["blk-1"]}
          onLayoutMapChange={onLayoutMapChange}
        />
      </div>
    );
    rerender(
      <div style={{ position: "relative", height: 600 }}>
        <PdfJsSurface
          pdfPath={null}
          resetKey="doc-b"
          searchQuery=""
          layoutMapBlockIds={["blk-1"]}
          onLayoutMapChange={onLayoutMapChange}
        />
      </div>
    );
    expect(emitted[emitted.length - 1]).toBeNull();
    const countBeforeStale = emitted.length;

    resolveThird(
      mkDoc(4, new Map([[b1, [p0Ref, { name: "XYZ" }, 0, 600, null]]]))
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(emitted).toHaveLength(countBeforeStale);

    unmount();
  });

  it("converges LayoutMap when layoutMapBlockIds changes mid-standby swap before pagesloaded resolves", async () => {
    const b1 = blockBookmarkName("blk-1");
    const b2 = blockBookmarkName("blk-2");
    const b3 = blockBookmarkName("blk-3");
    const p0Ref = { num: 1, gen: 0 };

    const v1Doc = {
      numPages: 1,
      loadingTask: { destroy: vi.fn(async () => {}) },
      getOutline: vi.fn(async () => []),
      getDestinations: vi.fn(
        async () => new Map([[b1, [p0Ref, { name: "XYZ" }, 0, 720, null]]])
      ),
      getPageIndex: vi.fn(async () => 0),
      getPage: vi.fn(async () => ({ view: [0, 0, 600, 800] })),
    };

    const v2Doc = {
      numPages: 2,
      loadingTask: { destroy: vi.fn(async () => {}) },
      getOutline: vi.fn(async () => []),
      getDestinations: vi.fn(
        async () =>
          new Map([
            [b1, [p0Ref, { name: "XYZ" }, 0, 700, null]],
            [b2, [p0Ref, { name: "XYZ" }, 0, 500, null]],
            [b3, [p0Ref, { name: "XYZ" }, 0, 300, null]],
          ])
      ),
      getPageIndex: vi.fn(async () => 0),
      getPage: vi.fn(async () => ({ view: [0, 0, 600, 800] })),
    };

    pdfViewerMocks.docLoadQueue.push(
      { promise: Promise.resolve(v1Doc) },
      { promise: Promise.resolve(v2Doc) }
    );

    const emitted: Array<LayoutMap | null> = [];
    const onLayoutMapChange = vi.fn((m: LayoutMap | null) => {
      emitted.push(m);
    });

    const { rerender, unmount } = render(
      <div style={{ position: "relative", height: 600 }}>
        <PdfJsSurface
          pdfPath="C:\\docs\\swap-v1.pdf"
          resetKey="doc-swap"
          searchQuery=""
          layoutMapBlockIds={["blk-1"]}
          onLayoutMapChange={onLayoutMapChange}
        />
      </div>
    );

    await waitFor(() => {
      expect(emitted[emitted.length - 1]?.totalPages).toBe(1);
    });

    // Pause pagesloaded during standby swap to swap-v2.pdf
    pdfViewerMocks.viewerControl.holdPagesLoaded = true;
    rerender(
      <div style={{ position: "relative", height: 600 }}>
        <PdfJsSurface
          pdfPath="C:\\docs\\swap-v2.pdf"
          resetKey="doc-swap"
          searchQuery=""
          layoutMapBlockIds={["blk-1", "blk-2"]}
          onLayoutMapChange={onLayoutMapChange}
        />
      </div>
    );

    await waitFor(() => {
      expect(pdfViewerMocks.pendingPagesLoaded).toHaveLength(1);
    });

    // Mutate layoutMapBlockIds BEFORE v2 pagesloaded resolves: useEffect runs against v1Doc and bumps layoutGenRef
    rerender(
      <div style={{ position: "relative", height: 600 }}>
        <PdfJsSurface
          pdfPath="C:\\docs\\swap-v2.pdf"
          resetKey="doc-swap"
          searchQuery=""
          layoutMapBlockIds={["blk-1", "blk-2", "blk-3"]}
          onLayoutMapChange={onLayoutMapChange}
        />
      </div>
    );

    pdfViewerMocks.viewerControl.holdPagesLoaded = false;
    await act(async () => {
      const flush = pdfViewerMocks.pendingPagesLoaded.shift();
      flush?.();
    });

    await waitFor(() => {
      const last = emitted[emitted.length - 1];
      expect(last?.totalPages).toBe(2);
      expect(last?.anchors.map((a) => a.blockId)).toEqual([
        "blk-1",
        "blk-2",
        "blk-3",
      ]);
      expect(last?.byBlockId.get("blk-3")?.interpolated).toBe(false);
    });

    unmount();
  });
});
