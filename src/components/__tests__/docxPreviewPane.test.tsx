// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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
import { DocxPreviewPane } from "../docx/DocxPreviewPane";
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

describe("DocxPreviewPane & Render Engine Selection (E01-T05)", () => {
  it("DocxPreviewPane defaults to truth render with fields='none' and opens external files via openLocalFile", async () => {
    render(
      <DocxPreviewPane
        filePath={"C:\\ws\\contract.docx"}
        fileName="contract.docx"
      />
    );

    await waitFor(() => {
      expect(pdfViewerMocks.tauriMocks.renderDocxPdf).toHaveBeenCalledWith(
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
      expect(pdfViewerMocks.tauriMocks.openLocalFile).toHaveBeenCalledWith(
        "C:\\ws\\contract.docx"
      );
    });
    expect(pdfViewerMocks.tauriMocks.openExternalUrl).not.toHaveBeenCalled();

    // Switching manually to approximate fallback invokes docx-preview paginator.
    fireEvent.click(screen.getByText("近似"));
    await waitFor(() => {
      expect(screen.getByText("近似预览")).toBeTruthy();
      expect(pdfViewerMocks.approxMocks.renderAsync).toHaveBeenCalledTimes(1);
    });
  });

  it("DocxPreviewPane falls back to approx on PdfJsSurface error, recovers on toggle, and hides toggle when engines unavailable", async () => {
    const failingPromise = Promise.reject(new Error("Asset protocol blocked"));
    failingPromise.catch(() => {});
    pdfViewerMocks.docLoadQueue.push({ promise: failingPromise });

    render(
      <DocxPreviewPane
        filePath={"C:\\ws\\broken.docx"}
        fileName="broken.docx"
      />
    );

    await waitFor(() => {
      expect(screen.getByText("近似预览")).toBeTruthy();
      expect(screen.getByText(/Asset protocol blocked/)).toBeTruthy();
      expect(pdfViewerMocks.approxMocks.renderAsync).toHaveBeenCalledTimes(1);
    });

    // Engines are available, so user can retry returning to truth mode cleanly.
    fireEvent.click(screen.getByText("真值"));
    await waitFor(() => {
      expect(screen.getByText("Word 16 · 1.2s")).toBeTruthy();
    });
    expect(screen.queryByText(/Asset protocol blocked/)).toBeNull();

    // When no truth engines are available, the truth/approx toggle must be hidden.
    cleanup();
    pdfViewerMocks.tauriMocks.getRenderEngines.mockResolvedValue({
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
      pdfViewerMocks.tauriMocks.getRenderEngines.mockResolvedValue(
        createDefaultRenderEnginesStatus()
      );
    }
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
    pdfViewerMocks.tauriMocks.getRenderEngines.mockResolvedValue(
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
        expect(pdfViewerMocks.tauriMocks.openLocalFile).toHaveBeenCalledWith(
          "C:\\ws\\multi.docx",
          "wps"
        );
      });

      // Switch truth rendering engine from auto (Word) to WPS -> persists in store & passes engine="wps".
      pdfViewerMocks.tauriMocks.renderDocxPdf.mockResolvedValueOnce({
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
        expect(pdfViewerMocks.tauriMocks.renderDocxPdf).toHaveBeenLastCalledWith(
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
        const lastCall =
          pdfViewerMocks.tauriMocks.renderDocxPdf.mock.calls.at(-1)?.[0];
        expect(lastCall).toBeTruthy();
        expect("engine" in (lastCall ?? {})).toBe(false);
      });
      expect(useAppStore.getState().renderEnginePreference).toBe("auto");

      unmount();

      // Verify LiveOdDocxPreview also exposes engine selection and forwards LibreOffice when installed.
      pdfViewerMocks.tauriMocks.getRenderEngines.mockResolvedValue({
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
        blocks: [{ id: "p1", type: "paragraph", runs: [{ text: "正文" }] }],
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

      pdfViewerMocks.tauriMocks.renderDocxPdf.mockResolvedValueOnce({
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
        expect(pdfViewerMocks.tauriMocks.renderDocxPdf).toHaveBeenLastCalledWith(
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
      pdfViewerMocks.tauriMocks.getRenderEngines.mockResolvedValue(
        createDefaultRenderEnginesStatus()
      );
    }
  });

  it("shows clear Chinese guidance for OLE2 .doc in degraded approx preview while rendering ZIP-disguised .doc", async () => {
    pdfViewerMocks.tauriMocks.getRenderEngines.mockResolvedValue({
      available: false,
      engines: [],
      truthPreviewSupported: false,
      circuitBroken: false,
      fallbackHint: "未检测到 Microsoft Word、WPS Office 或 LibreOffice，已使用近似预览",
    } as never);

    try {
      // 1. Real OLE2 .doc (D0 CF 11 E0) -> shows clear Chinese guidance instead of cryptic ZIP error.
      pdfViewerMocks.tauriMocks.readFileBase64.mockResolvedValueOnce(
        btoa("\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1legacy-doc")
      );

      render(
        <DocxPreviewPane
          filePath={"C:\\ws\\legacy.doc"}
          fileName="legacy.doc"
        />
      );

      await waitFor(() => {
        expect(
          screen.getByText(/检测到旧版二进制 Word 文档 \(\.doc\)/)
        ).toBeTruthy();
        expect(
          screen.getByText(/请安装 Microsoft Word、WPS Office 或 LibreOffice/)
        ).toBeTruthy();
      });
      expect(pdfViewerMocks.approxMocks.renderAsync).not.toHaveBeenCalled();

      // 2. ZIP-disguised .doc (50 4B 03 04) -> renders cleanly through approx preview.
      cleanup();
      pdfViewerMocks.tauriMocks.readFileBase64.mockResolvedValueOnce(
        btoa("PK\x03\x04disguised-docx-bytes")
      );

      render(
        <DocxPreviewPane
          filePath={"C:\\ws\\fake_zip.doc"}
          fileName="fake_zip.doc"
        />
      );

      await waitFor(() => {
        expect(pdfViewerMocks.approxMocks.renderAsync).toHaveBeenCalledTimes(1);
      });
    } finally {
      pdfViewerMocks.tauriMocks.getRenderEngines.mockResolvedValue(
        createDefaultRenderEnginesStatus()
      );
    }
  });
});
