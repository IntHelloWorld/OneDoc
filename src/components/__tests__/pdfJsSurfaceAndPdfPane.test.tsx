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

const mocks = vi.hoisted(() => {
  const viewerInstances: Array<{
    container: HTMLDivElement;
    l10nArg: unknown;
    currentScale: number;
    currentScaleValue: string;
    currentPageNumber: number;
    docs: unknown[];
    eventBus: {
      listeners: Map<string, Set<(evt: Record<string, unknown>) => void>>;
      on: (name: string, fn: (evt: Record<string, unknown>) => void) => void;
      off: (name: string, fn: (evt: Record<string, unknown>) => void) => void;
      dispatch: (name: string, evt: Record<string, unknown>) => void;
    };
  }> = [];

  const getDocumentCalls: Array<{ url: string }> = [];
  const dispatchedEvents: Array<{ name: string; detail: Record<string, unknown> }> = [];
  const docLoadQueue: Array<{
    promise: Promise<{
      numPages: number;
      loadingTask: { destroy: () => Promise<void> };
    }>;
  }> = [];

  const convertFileSrc = vi.fn(
    (p: string) => `http://asset.localhost/${encodeURIComponent(p)}`
  );
  const globalWorkerOptions = { workerSrc: "" };

  const getDocument = vi.fn((opts: { url: string }) => {
    getDocumentCalls.push(opts);
    const queued = docLoadQueue.shift();
    if (queued) {
      return {
        promise: queued.promise,
        destroy: vi.fn(async () => {}),
      };
    }
    return {
      promise: Promise.resolve({
        numPages: 3,
        loadingTask: { destroy: vi.fn(async () => {}) },
      }),
      destroy: vi.fn(async () => {}),
    };
  });

  const tauriState = {
    isTauri: true,
    renderProgressHandler: null as
      | ((ev: Record<string, unknown>) => void)
      | null,
  };

  const tauriMocks = {
    isTauriRuntime: vi.fn(() => tauriState.isTauri),
    getRenderEngines: vi.fn(async () => ({
      available: true,
      activeEngine: {
        kind: "word",
        displayName: "Microsoft Word",
        version: "16.0.1",
        isTruthGrade: true,
        isDefaultDocxHost: true,
      },
      engines: [
        {
          kind: "word",
          displayName: "Microsoft Word",
          version: "16.0.1",
          isTruthGrade: true,
          isDefaultDocxHost: true,
        },
      ],
      truthPreviewSupported: true,
      circuitBroken: false,
    })),
    renderDocxPdf: vi.fn(async (_request: Record<string, unknown>) => ({
      ok: true,
      pdfPath: "C:\\temp\\truth-render.pdf",
      cached: false,
      engine: "word",
      engineVersion: "16.0.1",
      pages: 3,
      durationMs: 1200,
    })),
    cancelRender: vi.fn(async () => ({
      docKey: "doc",
      cancelledQueued: false,
      cancelledActive: false,
    })),
    subscribeRenderProgress: vi.fn(
      async (cb: (ev: Record<string, unknown>) => void) => {
        tauriState.renderProgressHandler = cb;
        return () => {
          if (tauriState.renderProgressHandler === cb) {
            tauriState.renderProgressHandler = null;
          }
        };
      }
    ),
    openLocalFile: vi.fn(async () => {}),
    openExternalUrl: vi.fn(async () => {}),
    readFileBase64: vi.fn(async () => btoa("PK\x03\x04mock-docx")),
    compileOdPreviewBase64: vi.fn(async () => btoa("PK\x03\x04mock-od-docx")),
  };

  const approxMocks = {
    renderAsync: vi.fn(async (_buf: ArrayBuffer, host: HTMLElement) => {
      host.innerHTML =
        '<div class="docx-wrapper"><section class="docx">Approx Page</section></div>';
    }),
    waitForDocxResources: vi.fn(async () => {}),
    paginateDocxContainer: vi.fn(() => ({
      pageCount: 2,
      pageWidthPx: 794,
    })),
  };

  return {
    viewerInstances,
    getDocumentCalls,
    dispatchedEvents,
    docLoadQueue,
    convertFileSrc,
    globalWorkerOptions,
    getDocument,
    tauriState,
    tauriMocks,
    approxMocks,
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: mocks.convertFileSrc,
}));

vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "/assets/pdf.worker.min.mjs",
}));

vi.mock("pdfjs-dist/web/pdf_viewer.css", () => ({}));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: mocks.globalWorkerOptions,
  getDocument: mocks.getDocument,
}));

vi.mock("pdfjs-dist/web/pdf_viewer.mjs", () => {
  class MockEventBus {
    listeners = new Map<string, Set<(evt: Record<string, unknown>) => void>>();

    on(
      name: string,
      fn: (evt: Record<string, unknown>) => void,
      options?: { once?: boolean }
    ) {
      let set = this.listeners.get(name);
      if (!set) {
        set = new Set();
        this.listeners.set(name, set);
      }
      if (options?.once) {
        const wrapper = (evt: Record<string, unknown>) => {
          set?.delete(wrapper);
          fn(evt);
        };
        set.add(wrapper);
      } else {
        set.add(fn);
      }
    }

    off(name: string, fn: (evt: Record<string, unknown>) => void) {
      this.listeners.get(name)?.delete(fn);
    }

    dispatch(name: string, evt: Record<string, unknown>) {
      mocks.dispatchedEvents.push({ name, detail: evt });
      const handlers = [...(this.listeners.get(name) ?? [])];
      for (const h of handlers) {
        h(evt);
      }
    }
  }

  class MockPDFLinkService {
    setViewer() {}
    setDocument() {}
  }

  class MockPDFFindController {
    setDocument() {}
  }

  class MockGenericL10n {
    lang: unknown;
    constructor(lang: unknown) {
      this.lang = lang;
    }
  }

  class MockPDFViewer {
    container: HTMLDivElement;
    viewer: HTMLDivElement;
    eventBus: MockEventBus;
    currentScale = 1;
    currentScaleValue = "page-width";
    currentPageNumber = 1;
    #l10nArg: unknown;
    #docs: unknown[] = [];

    constructor(opts: {
      container: HTMLDivElement;
      viewer: HTMLDivElement;
      eventBus: MockEventBus;
      l10n?: { lang: unknown };
    }) {
      if (getComputedStyle(opts.container).position !== "absolute") {
        throw new Error("The container must be absolutely positioned.");
      }
      this.container = opts.container;
      this.viewer = opts.viewer;
      this.eventBus = opts.eventBus;
      this.#l10nArg = opts.l10n?.lang;
      mocks.viewerInstances.push({
        container: opts.container,
        l10nArg: this.#l10nArg,
        currentScale: this.currentScale,
        currentScaleValue: this.currentScaleValue,
        currentPageNumber: this.currentPageNumber,
        docs: this.#docs,
        eventBus: opts.eventBus,
      });
    }

    setDocument(doc: { numPages: number } | null) {
      this.#docs.push(doc);
      if (!doc) {
        this.viewer.innerHTML = "";
        return;
      }
      const pageEl = document.createElement("div");
      pageEl.className = "page";
      const canvas = document.createElement("canvas");
      canvas.width = 600;
      canvas.height = 800;
      pageEl.appendChild(canvas);
      this.viewer.replaceChildren(pageEl);

      queueMicrotask(() => {
        this.eventBus.dispatch("pagesinit", { source: this });
        this.eventBus.dispatch("pagesloaded", {
          source: this,
          pagesCount: doc.numPages,
        });
      });
    }
  }

  return {
    EventBus: MockEventBus,
    FindState: {
      FOUND: 0,
      NOT_FOUND: 1,
      WRAPPED: 2,
      PENDING: 3,
    },
    GenericL10n: MockGenericL10n,
    PDFFindController: MockPDFFindController,
    PDFLinkService: MockPDFLinkService,
    PDFViewer: MockPDFViewer,
  };
});

vi.mock("docx-preview", () => ({
  renderAsync: mocks.approxMocks.renderAsync,
}));

vi.mock("../../lib/paginator", () => ({
  waitForDocxResources: mocks.approxMocks.waitForDocxResources,
  paginateDocxContainer: mocks.approxMocks.paginateDocxContainer,
}));

vi.mock("../../lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/tauri")>();
  return {
    ...actual,
    isTauriRuntime: mocks.tauriMocks.isTauriRuntime,
    getRenderEngines: mocks.tauriMocks.getRenderEngines,
    renderDocxPdf: mocks.tauriMocks.renderDocxPdf,
    cancelRender: mocks.tauriMocks.cancelRender,
    subscribeRenderProgress: mocks.tauriMocks.subscribeRenderProgress,
    openLocalFile: mocks.tauriMocks.openLocalFile,
    openExternalUrl: mocks.tauriMocks.openExternalUrl,
    readFileBase64: mocks.tauriMocks.readFileBase64,
    compileOdPreviewBase64: mocks.tauriMocks.compileOdPreviewBase64,
  };
});

vi.mock("../../lib/tauri/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/tauri/runtime")>();
  return {
    ...actual,
    isTauriRuntime: mocks.tauriMocks.isTauriRuntime,
  };
});

import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { useAppStore } from "../../store/useAppStore";
import type { DocDocument } from "../../types/document";
import { LiveOdDocxPreview } from "../canvas/LiveOdDocxPreview";
import { DocxPreviewPane } from "../docx/DocxPreviewPane";
import { PdfPreviewPane } from "../docx/PdfPreviewPane";
import { PdfJsSurface } from "../pdf/PdfJsSurface";
import { TitleBar } from "../titlebar/TitleBar";

const INITIAL_STORE_STATE = useAppStore.getState();

function resetMocksAndStore() {
  vi.clearAllMocks();
  localStorage.removeItem("onedoc.renderEnginePreference.v1");
  mocks.tauriState.isTauri = true;
  mocks.viewerInstances.length = 0;
  mocks.getDocumentCalls.length = 0;
  mocks.dispatchedEvents.length = 0;
  mocks.docLoadQueue.length = 0;
  useAppStore.setState(
    { ...INITIAL_STORE_STATE, renderEnginePreference: "auto" },
    true
  );
}

beforeEach(() => {
  resetMocksAndStore();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("PdfJsSurface & Preview Panes (E01-T05)", () => {
  it("configures offline PDF.js worker, resolves local paths via convertFileSrc, and double-buffers swaps", async () => {
    expect(mocks.globalWorkerOptions.workerSrc).toBe("/assets/pdf.worker.min.mjs");
    expect(mocks.globalWorkerOptions.workerSrc).not.toMatch(/^https?:/i);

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
    mocks.docLoadQueue.push(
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

    expect(mocks.convertFileSrc).toHaveBeenCalledWith("C:\\docs\\first.pdf");
    expect(mocks.getDocumentCalls[0].url).toBe(
      "http://asset.localhost/C%3A%5Cdocs%5Cfirst.pdf"
    );
    expect(mocks.viewerInstances).toHaveLength(2);
    expect(mocks.viewerInstances[0].l10nArg).toBeUndefined();

    // First slot (index 0) holds first.pdf visually active while second.pdf loads on standby slot (index 1).
    const surface = container.querySelector<HTMLDivElement>(".onedoc-pdf-surface");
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

    const findDispatch = mocks.dispatchedEvents.find(
      (e) => e.name === "find" && e.detail.query === "关键词"
    );
    expect(findDispatch).toBeDefined();
  });

  it("LiveOdDocxPreview debounces background truth render (1500ms), skips while agent runs, and degrades cleanly when engine missing", async () => {
    vi.useFakeTimers();

    const doc: DocDocument = {
      id: "doc-1",
      title: "测试文档",
      styleProfileId: BUILTIN_STYLE_PRESETS[0].id,
      updatedAt: "2026-12-05T00:00:00Z",
      blocks: [
        { id: "toc_1", type: "toc", title: "目录", maxLevel: 3 },
        {
          id: "p_1",
          type: "paragraph",
          runs: [{ text: "正文内容" }],
        },
      ],
    };

    const props = {
      visible: false,
      doc,
      odDocXml: "<document><p id='p_1'>正文内容</p></document>",
      activeStyle: BUILTIN_STYLE_PRESETS[0],
      odPath: "C:\\ws\\report.od",
      workspacePath: "C:\\ws",
      fileName: "report.od",
      docContentVersion: 1,
      styleVersion: 1,
      odAssets: {},
      isAgentRunning: true,
      corruptError: null,
      onSwitchToSource: vi.fn(),
    };

    const { rerender } = render(<LiveOdDocxPreview {...props} />);

    // Must not start background truth render while agent is actively streaming edits.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    expect(mocks.tauriMocks.renderDocxPdf).not.toHaveBeenCalled();

    // Stop agent -> schedules 1500ms background idle debounce.
    rerender(<LiveOdDocxPreview {...props} isAgentRunning={false} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1400);
    });
    expect(mocks.tauriMocks.renderDocxPdf).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(mocks.tauriMocks.renderDocxPdf).toHaveBeenCalledTimes(1);
    expect(mocks.tauriMocks.renderDocxPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        docKey: "od:C:\\ws\\report.od",
        markup: "final",
        fields: "toc",
      })
    );

    vi.useRealTimers();
    await waitFor(() => {
      expect(screen.getByText("Word 16 · 1.2s")).toBeTruthy();
    });

    // Unavailable engines degrade smoothly to approx fallback ("近似预览").
    cleanup();
    mocks.tauriMocks.getRenderEngines.mockResolvedValue({
      available: false,
      engines: [],
      truthPreviewSupported: false,
      circuitBroken: false,
      fallbackHint: "未检测到本地 Word 或 LibreOffice，已切换近似预览",
    } as never);

    try {
      render(
        <LiveOdDocxPreview {...props} visible={true} isAgentRunning={false} />
      );
      await waitFor(() => {
        expect(screen.getByText("近似预览")).toBeTruthy();
      });
      expect(
        screen.getByText(/未检测到本地 Word 或 LibreOffice，已切换近似预览/)
      ).toBeTruthy();
    } finally {
      mocks.tauriMocks.getRenderEngines.mockResolvedValue({
        available: true,
        activeEngine: {
          kind: "word",
          displayName: "Microsoft Word",
          version: "16.0.1",
          isTruthGrade: true,
          isDefaultDocxHost: true,
        },
        engines: [
          {
            kind: "word",
            displayName: "Microsoft Word",
            version: "16.0.1",
            isTruthGrade: true,
            isDefaultDocxHost: true,
          },
        ],
        truthPreviewSupported: true,
        circuitBroken: false,
      });
    }
  });

  it("DocxPreviewPane defaults to truth render with fields='none' and opens external files via openLocalFile", async () => {
    render(
      <DocxPreviewPane
        filePath={"C:\\ws\\contract.docx"}
        fileName="contract.docx"
      />
    );

    await waitFor(() => {
      expect(mocks.tauriMocks.renderDocxPdf).toHaveBeenCalledWith(
        expect.objectContaining({
          docKey: "docx:C:\\ws\\contract.docx",
          docxPath: "C:\\ws\\contract.docx",
          markup: "final",
          fields: "none",
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByText("Word 16 · 1.2s")).toBeTruthy();
    });

    fireEvent.click(screen.getByText("在 Word 中打开"));
    await waitFor(() => {
      expect(mocks.tauriMocks.openLocalFile).toHaveBeenCalledWith(
        "C:\\ws\\contract.docx"
      );
    });
    expect(mocks.tauriMocks.openExternalUrl).not.toHaveBeenCalled();

    // Switching manually to approximate fallback invokes docx-preview paginator.
    fireEvent.click(screen.getByText("近似"));
    await waitFor(() => {
      expect(screen.getByText("近似预览")).toBeTruthy();
      expect(mocks.approxMocks.renderAsync).toHaveBeenCalledTimes(1);
    });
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
        mocks.dispatchedEvents.some(
          (e) => e.name === "find" && e.detail.query === "字体"
        )
      ).toBe(true);
    });

    // Simulate PDF.js find match count update and verify counter UI + next/prev dispatch.
    act(() => {
      mocks.viewerInstances[0].eventBus.dispatch("updatefindmatchescount", {
        matchesCount: { current: 2, total: 5 },
      });
    });
    expect(screen.getByText("2/5")).toBeTruthy();

    fireEvent.click(screen.getByTitle("下一匹配"));
    expect(
      mocks.dispatchedEvents.some(
        (e) =>
          e.name === "find" &&
          e.detail.type === "again" &&
          e.detail.findPrevious === false
      )
    ).toBe(true);

    fireEvent.click(screen.getByTitle("将此 PDF 引用为右侧 AI Agent 的参考资料"));
    expect(attachContextFile).toHaveBeenCalledWith({
      path: "C:\\ws\\spec.pdf",
      name: "spec.pdf",
      kind: "pdf",
    });

    fireEvent.click(screen.getByTitle("将 PDF 提取文本导入为可编辑的 OneDoc 文档"));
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

  it("LiveOdDocxPreview clears stale truthError on switch back and gates surface reloads via pdfVisualNonce", async () => {
    const doc: DocDocument = {
      id: "doc-err",
      title: "容错测试",
      styleProfileId: BUILTIN_STYLE_PRESETS[0].id,
      updatedAt: "2026-12-05T00:00:00Z",
      blocks: [
        {
          id: "p_1",
          type: "paragraph",
          runs: [{ text: "测试段落" }],
        },
      ],
    };

    const failingPromise = Promise.reject(new Error("Corrupt PDF cache"));
    failingPromise.catch(() => {});
    mocks.docLoadQueue.push({ promise: failingPromise });

    render(
      <LiveOdDocxPreview
        visible={true}
        doc={doc}
        odDocXml="<document><p id='p_1'>测试段落</p></document>"
        activeStyle={BUILTIN_STYLE_PRESETS[0]}
        odPath={"C:\\ws\\retry.od"}
        workspacePath={"C:\\ws"}
        fileName="retry.od"
        docContentVersion={1}
        styleVersion={1}
        odAssets={{}}
        isAgentRunning={false}
        corruptError={null}
        onSwitchToSource={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText("近似预览")).toBeTruthy();
      expect(screen.getByText(/Corrupt PDF cache/)).toBeTruthy();
    });
    expect(mocks.getDocumentCalls).toHaveLength(1);

    // Clicking "真值" clears stale error and reloads cleanly once after renderDocxPdf resolves.
    fireEvent.click(screen.getByText("真值"));
    await waitFor(() => {
      expect(screen.getByText("Word 16 · 1.2s")).toBeTruthy();
    });
    expect(screen.queryByText(/Corrupt PDF cache/)).toBeNull();
    expect(mocks.getDocumentCalls).toHaveLength(2);

    // Triggering Refresh must NOT reload the old PDF before renderDocxPdf resolves.
    let resolveSlowRefresh!: (val: {
      ok: boolean;
      pdfPath: string;
      cached: boolean;
      engine: string;
      engineVersion: string;
      pages: number;
      durationMs: number;
    }) => void;
    mocks.tauriMocks.renderDocxPdf.mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolveSlowRefresh = res as typeof resolveSlowRefresh;
        })
    );

    fireEvent.click(screen.getByTitle("立即重新渲染页面预览"));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.getDocumentCalls).toHaveLength(2);

    await act(async () => {
      resolveSlowRefresh({
        ok: true,
        pdfPath: "C:\\temp\\truth-render.pdf",
        cached: false,
        engine: "word",
        engineVersion: "16.0.1",
        pages: 3,
        durationMs: 900,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(mocks.getDocumentCalls).toHaveLength(3);
    });
  });

  it("DocxPreviewPane falls back to approx on PdfJsSurface error, recovers on toggle, and hides toggle when engines unavailable", async () => {
    const failingPromise = Promise.reject(new Error("Asset protocol blocked"));
    failingPromise.catch(() => {});
    mocks.docLoadQueue.push({ promise: failingPromise });

    render(
      <DocxPreviewPane
        filePath={"C:\\ws\\broken.docx"}
        fileName="broken.docx"
      />
    );

    await waitFor(() => {
      expect(screen.getByText("近似预览")).toBeTruthy();
      expect(screen.getByText(/Asset protocol blocked/)).toBeTruthy();
      expect(mocks.approxMocks.renderAsync).toHaveBeenCalledTimes(1);
    });

    // Engines are available, so user can retry returning to truth mode cleanly.
    fireEvent.click(screen.getByText("真值"));
    await waitFor(() => {
      expect(screen.getByText("Word 16 · 1.2s")).toBeTruthy();
    });
    expect(screen.queryByText(/Asset protocol blocked/)).toBeNull();

    // When no truth engines are available, the truth/approx toggle must be hidden.
    cleanup();
    mocks.tauriMocks.getRenderEngines.mockResolvedValue({
      available: false,
      engines: [],
      truthPreviewSupported: false,
      circuitBroken: false,
      fallbackHint: "未检测到本地 Office 引擎",
    } as never);

    try {
      render(
        <DocxPreviewPane
          filePath={"C:\\ws\\no-engine.docx"}
          fileName="no-engine.docx"
        />
      );
      await waitFor(() => {
        expect(screen.getByText("近似预览")).toBeTruthy();
      });
      expect(screen.queryByText("真值")).toBeNull();
      expect(screen.queryByText("近似")).toBeNull();
    } finally {
      mocks.tauriMocks.getRenderEngines.mockResolvedValue({
        available: true,
        activeEngine: {
          kind: "word",
          displayName: "Microsoft Word",
          version: "16.0.1",
          isTruthGrade: true,
          isDefaultDocxHost: true,
        },
        engines: [
          {
            kind: "word",
            displayName: "Microsoft Word",
            version: "16.0.1",
            isTruthGrade: true,
            isDefaultDocxHost: true,
          },
        ],
        truthPreviewSupported: true,
        circuitBroken: false,
      });
    }
  });

  it("LiveOdDocxPreview forwards activeNativeTemplate + headingNumberingMode and invalidates truth cache on switch", async () => {
    const corpProfile = {
      ...BUILTIN_STYLE_PRESETS[0],
      id: "tpl-corp-preview",
      name: "企业模板",
    };
    const nativeEntry = {
      id: "tpl-corp-preview",
      name: "企业模板",
      description: "Corp dotx",
      category: "custom" as const,
      shellHash: "hash-corp-1",
      sourceKind: "external_dotx" as const,
      profile: corpProfile,
      roleMap: { body: "Normal", h1: "Heading1" },
      fonts: ["仿宋"],
      warnings: [],
      doubleNumbering: {
        hasNativeHeadingNumbering: true,
        affectedRoles: [],
        recommendedChoice: "native" as const,
        summary: "h1 native",
      },
    };
    const baseProps = {
      visible: true,
      doc: {
        id: "doc-dotx-preview",
        title: "Dotx Preview",
        styleProfileId: corpProfile.id,
        updatedAt: "2026-12-05T00:00:00Z",
        blocks: [
          { id: "h1", type: "heading" as const, level: 1 as const, text: "章节", numbered: true },
        ],
      },
      odDocXml: "<document><heading level=\"1\">章节</heading></document>",
      activeStyle: corpProfile,
      activeNativeTemplate: nativeEntry,
      odPath: "C:\\ws\\corp.od",
      workspacePath: "C:\\ws",
      fileName: "corp.od",
      docContentVersion: 1,
      styleVersion: 1,
      odAssets: {},
      isAgentRunning: false,
      corruptError: null,
      onSwitchToSource: vi.fn(),
    };

    const { rerender } = render(<LiveOdDocxPreview {...baseProps} />);
    await waitFor(() => {
      expect(mocks.tauriMocks.renderDocxPdf).toHaveBeenCalledTimes(1);
    });
    expect(mocks.tauriMocks.renderDocxPdf).toHaveBeenLastCalledWith(
      expect.objectContaining({
        nativeTemplateId: "tpl-corp-preview",
        headingNumberingMode: "native",
      })
    );

    const updatedEntry = {
      ...nativeEntry,
      doubleNumbering: {
        ...nativeEntry.doubleNumbering,
        recommendedChoice: "suppress" as const,
      },
    };
    rerender(
      <LiveOdDocxPreview
        {...baseProps}
        activeNativeTemplate={updatedEntry}
        styleVersion={2}
      />
    );
    await waitFor(() => {
      expect(mocks.tauriMocks.renderDocxPdf).toHaveBeenCalledTimes(2);
    });
    expect(mocks.tauriMocks.renderDocxPdf).toHaveBeenLastCalledWith(
      expect.objectContaining({
        nativeTemplateId: "tpl-corp-preview",
        headingNumberingMode: "suppress",
      })
    );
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

  it("allows selecting Word/WPS/LibreOffice engines in DocxPreviewPane & LiveOdDocxPreview and opening in chosen external app", async () => {
    const multiEngineStatus = {
      available: true,
      activeEngine: {
        kind: "word",
        displayName: "Microsoft Word",
        version: "16.0.1",
        isTruthGrade: true,
        isDefaultDocxHost: true,
      },
      engines: [
        {
          kind: "word",
          displayName: "Microsoft Word",
          version: "16.0.1",
          isTruthGrade: true,
          isDefaultDocxHost: true,
        },
        {
          kind: "wps",
          displayName: "WPS Office",
          version: "12.1.0",
          isTruthGrade: true,
          isDefaultDocxHost: false,
        },
      ],
      truthPreviewSupported: true,
      circuitBroken: false,
    };
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        top: 40,
        left: 120,
        right: 260,
        bottom: 72,
        width: 140,
        height: 32,
        x: 120,
        y: 40,
        toJSON: () => ({}),
      });
    mocks.tauriMocks.getRenderEngines.mockResolvedValue(
      multiEngineStatus as never
    );

    try {
      const { unmount } = render(
        <DocxPreviewPane
          filePath={"C:\\ws\\multi.docx"}
          fileName="multi.docx"
        />
      );

      await waitFor(() => {
        expect(screen.getByText("Word 16 · 1.2s")).toBeTruthy();
      });

      // Open external split menu -> LibreOffice is disabled (uninstalled), WPS opens via app="wps".
      fireEvent.click(screen.getByLabelText("选择外部打开方式"));
      const menu = await screen.findByRole("menu", { name: "外部打开方式" });
      expect(menu).toBeTruthy();
      const loItem = screen
        .getByText("LibreOffice")
        .closest("button") as HTMLButtonElement;
      expect(loItem.disabled).toBe(true);

      fireEvent.click(screen.getByText("WPS Office"));
      await waitFor(() => {
        expect(mocks.tauriMocks.openLocalFile).toHaveBeenCalledWith(
          "C:\\ws\\multi.docx",
          "wps"
        );
      });

      // Switch truth rendering engine from auto (Word) to WPS -> persists in store & passes engine="wps".
      mocks.tauriMocks.renderDocxPdf.mockResolvedValueOnce({
        ok: true,
        pdfPath: "C:\\temp\\wps-render.pdf",
        cached: false,
        engine: "wps",
        engineVersion: "12.1.0",
        pages: 3,
        durationMs: 800,
      });

      fireEvent.click(screen.getByText("Word 16 · 1.2s"));
      await screen.findByRole("menu", { name: "选择真值渲染引擎" });
      fireEvent.click(screen.getByText("WPS Office"));

      await waitFor(() => {
        expect(mocks.tauriMocks.renderDocxPdf).toHaveBeenLastCalledWith(
          expect.objectContaining({
            docKey: "docx:C:\\ws\\multi.docx",
            engine: "wps",
          })
        );
      });
      await waitFor(() => {
        expect(screen.getByText("WPS · 0.8s")).toBeTruthy();
      });
      expect(useAppStore.getState().renderEnginePreference).toBe("wps");

      // Switch back to system default -> omits explicit engine field.
      fireEvent.click(screen.getByText("WPS · 0.8s"));
      await screen.findByRole("menu", { name: "选择真值渲染引擎" });
      fireEvent.click(screen.getByText("跟随系统默认"));

      await waitFor(() => {
        const lastCall = mocks.tauriMocks.renderDocxPdf.mock.calls.at(-1)?.[0];
        expect(lastCall).toBeTruthy();
        expect("engine" in (lastCall ?? {})).toBe(false);
      });
      expect(useAppStore.getState().renderEnginePreference).toBe("auto");

      unmount();

      // Verify LiveOdDocxPreview also exposes engine selection and forwards LibreOffice when installed.
      mocks.tauriMocks.getRenderEngines.mockResolvedValue({
        ...multiEngineStatus,
        engines: [
          ...multiEngineStatus.engines,
          {
            kind: "libreOffice",
            displayName: "LibreOffice",
            version: "24.8",
            isTruthGrade: false,
            isDefaultDocxHost: false,
          },
        ],
      } as never);

      const doc: DocDocument = {
        id: "doc-engine-switch",
        title: "引擎切换测试",
        styleProfileId: BUILTIN_STYLE_PRESETS[0].id,
        updatedAt: "2026-12-05T00:00:00Z",
        blocks: [
          { id: "p1", type: "paragraph", runs: [{ text: "正文" }] },
        ],
      };

      render(
        <LiveOdDocxPreview
          visible={true}
          doc={doc}
          odDocXml="<document><p id='p1'>正文</p></document>"
          activeStyle={BUILTIN_STYLE_PRESETS[0]}
          odPath={"C:\\ws\\switch.od"}
          workspacePath={"C:\\ws"}
          fileName="switch.od"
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

      mocks.tauriMocks.renderDocxPdf.mockResolvedValueOnce({
        ok: true,
        pdfPath: "C:\\temp\\lo-render.pdf",
        cached: false,
        engine: "libreOffice",
        engineVersion: "24.8",
        pages: 2,
        durationMs: 1500,
      });

      fireEvent.click(screen.getByText("Word 16 · 1.2s"));
      await screen.findByRole("menu", { name: "选择真值渲染引擎" });
      fireEvent.click(screen.getByText("LibreOffice"));

      await waitFor(() => {
        expect(mocks.tauriMocks.renderDocxPdf).toHaveBeenLastCalledWith(
          expect.objectContaining({
            docKey: "od:C:\\ws\\switch.od",
            engine: "libreOffice",
          })
        );
      });
      await waitFor(() => {
        expect(screen.getByText("LibreOffice · 1.5s")).toBeTruthy();
      });
      expect(useAppStore.getState().renderEnginePreference).toBe("libreOffice");
    } finally {
      rectSpy.mockRestore();
      mocks.tauriMocks.getRenderEngines.mockResolvedValue({
        available: true,
        activeEngine: {
          kind: "word",
          displayName: "Microsoft Word",
          version: "16.0.1",
          isTruthGrade: true,
          isDefaultDocxHost: true,
        },
        engines: [
          {
            kind: "word",
            displayName: "Microsoft Word",
            version: "16.0.1",
            isTruthGrade: true,
            isDefaultDocxHost: true,
          },
        ],
        truthPreviewSupported: true,
        circuitBroken: false,
      });
    }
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
    expect(screen.getByText("提样式").className).toContain("@min-[550px]:inline");
    expect(screen.getByText("提样式").className).toContain("@min-[980px]:hidden");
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
});
