// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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
import {
  createDefaultRenderEnginesStatus,
  pdfViewerMocks,
  resetPdfViewerMocks,
} from "./helpers/pdfViewerMocks";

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

describe("LiveOdDocxPreview (E01-T05)", () => {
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
    expect(pdfViewerMocks.tauriMocks.renderDocxPdf).not.toHaveBeenCalled();

    // Stop agent -> schedules 1500ms background idle debounce.
    rerender(<LiveOdDocxPreview {...props} isAgentRunning={false} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1400);
    });
    expect(pdfViewerMocks.tauriMocks.renderDocxPdf).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(pdfViewerMocks.tauriMocks.renderDocxPdf).toHaveBeenCalledTimes(1);
    expect(pdfViewerMocks.tauriMocks.renderDocxPdf).toHaveBeenCalledWith(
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
    pdfViewerMocks.tauriMocks.getRenderEngines.mockResolvedValue({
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
      pdfViewerMocks.tauriMocks.getRenderEngines.mockResolvedValue(
        createDefaultRenderEnginesStatus()
      );
    }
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
    pdfViewerMocks.docLoadQueue.push({ promise: failingPromise });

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
    expect(pdfViewerMocks.getDocumentCalls).toHaveLength(1);

    // Clicking "真值" clears stale error and reloads cleanly once after renderDocxPdf resolves.
    fireEvent.click(screen.getByText("真值"));
    await waitFor(() => {
      expect(screen.getByText("Word 16 · 1.2s")).toBeTruthy();
    });
    expect(screen.queryByText(/Corrupt PDF cache/)).toBeNull();
    expect(pdfViewerMocks.getDocumentCalls).toHaveLength(2);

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
    pdfViewerMocks.tauriMocks.renderDocxPdf.mockImplementationOnce(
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
    expect(pdfViewerMocks.getDocumentCalls).toHaveLength(2);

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
      expect(pdfViewerMocks.getDocumentCalls).toHaveLength(3);
    });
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
          {
            id: "h1",
            type: "heading" as const,
            level: 1 as const,
            text: "章节",
            numbered: true,
          },
        ],
      },
      odDocXml: '<document><heading level="1">章节</heading></document>',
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
      expect(pdfViewerMocks.tauriMocks.renderDocxPdf).toHaveBeenCalledTimes(1);
    });
    expect(pdfViewerMocks.tauriMocks.renderDocxPdf).toHaveBeenLastCalledWith(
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
      expect(pdfViewerMocks.tauriMocks.renderDocxPdf).toHaveBeenCalledTimes(2);
    });
    expect(pdfViewerMocks.tauriMocks.renderDocxPdf).toHaveBeenLastCalledWith(
      expect.objectContaining({
        nativeTemplateId: "tpl-corp-preview",
        headingNumberingMode: "suppress",
      })
    );
  });
});
