import { vi } from "vitest";

const RenderingStates = { INITIAL: 0, RUNNING: 1, PAUSED: 2, FINISHED: 3 };

interface MockPageView {
  id: number;
  div: HTMLDivElement;
  renderingState: number;
}

export interface MockViewerInstance {
  container: HTMLDivElement;
  viewer: {
    currentScale: number;
    currentScaleValue: string;
    currentPageNumber: number;
    getPageView: (index: number) => MockPageView;
    update: () => void;
  };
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
}

export interface MockPdfDocument {
  numPages: number;
  pendingPages?: readonly number[];
  loadingTask: { destroy: () => Promise<void> };
  getOutline?: () => Promise<Array<Record<string, unknown>> | null>;
  getDestinations?: () => Promise<
    Map<string, unknown[]> | Record<string, unknown[]> | null
  >;
  getDestination?: (id: string) => Promise<unknown[] | null>;
  getPageIndex?: (ref: unknown) => Promise<number>;
  getPage?: (pageNumber: number) => Promise<{
    view?: number[];
    getViewport?: (params: { scale: number }) => {
      height: number;
      convertToViewportPoint: (x: number, y: number) => [number, number];
    };
  }>;
}

export interface QueuedPdfDocLoad {
  promise: Promise<MockPdfDocument>;
}

export function createDefaultRenderEnginesStatus() {
  return {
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
  };
}

function createPdfViewerMocks() {
  const viewerInstances: MockViewerInstance[] = [];
  const getDocumentCalls: Array<{ url: string }> = [];
  const dispatchedEvents: Array<{
    name: string;
    detail: Record<string, unknown>;
  }> = [];
  const docLoadQueue: QueuedPdfDocLoad[] = [];
  const pendingPagesLoaded: Array<() => void> = [];
  const viewerControl = { holdPagesLoaded: false };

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
        getOutline: vi.fn(async () => []),
        getDestinations: vi.fn(async () => new Map()),
        getPageIndex: vi.fn(async () => 0),
        getPage: vi.fn(async () => ({ view: [0, 0, 595.28, 841.89] })),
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
    getRenderEngines: vi.fn(async () => createDefaultRenderEnginesStatus()),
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
    pendingPagesLoaded,
    viewerControl,
    convertFileSrc,
    globalWorkerOptions,
    getDocument,
    tauriState,
    tauriMocks,
    approxMocks,
  };
}

export const pdfViewerMocks = createPdfViewerMocks();

export function resetPdfViewerMocks(): void {
  vi.clearAllMocks();
  localStorage.removeItem("onedoc.renderEnginePreference.v1");
  pdfViewerMocks.tauriState.isTauri = true;
  pdfViewerMocks.viewerInstances.length = 0;
  pdfViewerMocks.getDocumentCalls.length = 0;
  pdfViewerMocks.dispatchedEvents.length = 0;
  pdfViewerMocks.docLoadQueue.length = 0;
  pdfViewerMocks.pendingPagesLoaded.length = 0;
  pdfViewerMocks.viewerControl.holdPagesLoaded = false;
}

export function createPdfJsViewerModuleMock() {
  class MockEventBus {
    listeners = new Map<string, Set<(evt: Record<string, unknown>) => void>>();

    on(
      name: string,
      fn: (evt: Record<string, unknown>) => void,
      options?: { once?: boolean; signal?: AbortSignal }
    ) {
      if (options?.signal?.aborted) return;
      let set = this.listeners.get(name);
      if (!set) {
        set = new Set();
        this.listeners.set(name, set);
      }
      const listener = options?.once ? (evt: Record<string, unknown>) => {
        set.delete(listener);
        fn(evt);
      } : fn;
      set.add(listener);
      options?.signal?.addEventListener("abort", () => set.delete(listener), { once: true });
    }

    off(name: string, fn: (evt: Record<string, unknown>) => void) {
      this.listeners.get(name)?.delete(fn);
    }

    dispatch(name: string, evt: Record<string, unknown>) {
      pdfViewerMocks.dispatchedEvents.push({ name, detail: evt });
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
    onePageRendered = Promise.resolve();
    #pages: MockPageView[] = [];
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
      pdfViewerMocks.viewerInstances.push({
        container: opts.container,
        viewer: this,
        l10nArg: this.#l10nArg,
        currentScale: this.currentScale,
        currentScaleValue: this.currentScaleValue,
        currentPageNumber: this.currentPageNumber,
        docs: this.#docs,
        eventBus: opts.eventBus,
      });
    }

    getPageView(index: number) {
      return this.#pages[index];
    }

    _getVisiblePages() {
      // Each mock page occupies the same 800 CSS pixels as its canvas.
      const top = this.container.scrollTop;
      const bottom = top + (this.container.clientHeight || 800);
      const views = this.#pages
        .filter(({ id }) => id * 800 > top && (id - 1) * 800 < bottom)
        .map(view => ({ id: view.id, view }));
      return { views };
    }

    update() {
      this.eventBus.dispatch("updateviewarea", { source: this });
    }

    setDocument(doc: MockPdfDocument | null) {
      this.#docs.push(doc);
      this.#pages = [];
      if (!doc) {
        this.viewer.innerHTML = "";
        return;
      }
      const pageCount = Math.max(1, doc.numPages || 1);
      const pageEls: HTMLDivElement[] = [];
      for (let p = 1; p <= pageCount; p += 1) {
        const pageEl = document.createElement("div");
        pageEl.className = "page";
        pageEl.setAttribute("data-page-number", String(p));
        const canvas = document.createElement("canvas");
        canvas.width = 600;
        canvas.height = 800;
        pageEl.appendChild(canvas);
        this.#pages.push({
          id: p,
          div: pageEl,
          renderingState: doc.pendingPages?.includes(p) ? RenderingStates.RUNNING : RenderingStates.FINISHED,
        });
        pageEls.push(pageEl);
      }
      this.viewer.replaceChildren(...pageEls);

      const dispatchReady = () => {
        this.eventBus.dispatch("pagesinit", { source: this });
        this.eventBus.dispatch("pagesloaded", {
          source: this,
          pagesCount: doc.numPages,
        });
      };
      if (pdfViewerMocks.viewerControl.holdPagesLoaded) {
        pdfViewerMocks.pendingPagesLoaded.push(dispatchReady);
      } else {
        queueMicrotask(dispatchReady);
      }
    }
  }

  return {
    EventBus: MockEventBus,
    RenderingStates,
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
}

export function createTauriModuleMock<T extends object>(actual: T) {
  return {
    ...actual,
    isTauriRuntime: pdfViewerMocks.tauriMocks.isTauriRuntime,
    getRenderEngines: pdfViewerMocks.tauriMocks.getRenderEngines,
    renderDocxPdf: pdfViewerMocks.tauriMocks.renderDocxPdf,
    cancelRender: pdfViewerMocks.tauriMocks.cancelRender,
    subscribeRenderProgress: pdfViewerMocks.tauriMocks.subscribeRenderProgress,
    openLocalFile: pdfViewerMocks.tauriMocks.openLocalFile,
    openExternalUrl: pdfViewerMocks.tauriMocks.openExternalUrl,
    readFileBase64: pdfViewerMocks.tauriMocks.readFileBase64,
    compileOdPreviewBase64: pdfViewerMocks.tauriMocks.compileOdPreviewBase64,
  };
}
