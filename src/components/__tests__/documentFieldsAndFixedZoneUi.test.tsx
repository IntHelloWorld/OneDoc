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

const getDocumentMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => `asset://localhost/${p}`,
}));

vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "/assets/pdf.worker.min.mjs",
}));

vi.mock("pdfjs-dist/web/pdf_viewer.css", () => ({}));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: (...args: unknown[]) => getDocumentMock(...args),
}));

vi.mock("pdfjs-dist/web/pdf_viewer.mjs", () => ({
  EventBus: class {
    on() {}
    off() {}
    dispatch() {}
  },
  FindState: { PENDING: 1, NOT_FOUND: 2 },
  GenericL10n: class {},
  PDFFindController: class {},
  PDFLinkService: class {
    setDocument() {}
    setViewer() {}
  },
  PDFViewer: class {
    currentScaleValue = "page-width";
    currentScale = 1;
    setDocument() {}
    cleanup() {}
    update() {}
  },
}));

import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../presets/stylePresets";
import { useAppStore } from "../../store/useAppStore";
import type { DocDocument } from "../../types/document";
import type { DotxTemplateEntry } from "../../types/style";
import { DocumentFieldsForm } from "../canvas/DocumentFieldsForm";
import { FixedZonePreviewBand } from "../canvas/FixedZonePreviewBand";
import { DocumentCanvas } from "../canvas/DocumentCanvas";
import { TemplateStudioOverlay } from "../style-studio/TemplateStudioOverlay";

const INITIAL_STORE_STATE = useAppStore.getState();

function makeGovFixedZoneEntry(): DotxTemplateEntry {
  const govStyle = BUILTIN_STYLE_PRESETS.find((s) => s.category === "gov")!;
  return {
    id: govStyle.id,
    name: "国务院红头模板",
    description: "",
    category: "gov",
    shellHash: "shell-hash-1",
    sourceKind: "external_dotx",
    profile: cloneStyleProfile(govStyle),
    roleMap: {},
    fonts: [],
    warnings: [],
    slotMeta: {
      kind: "bodyTag",
      prefixFlow: "independentPage",
      suffixFlow: "inlineFlow",
      hasPrefix: true,
      hasSuffix: true,
      slotSectionIndex: 0,
    },
    fields: [
      {
        key: "doc_no",
        label: "发文字号",
        sourceKind: "customToken",
        locations: ["prefixBody", "header"],
        required: true,
      },
      {
        key: "signer",
        label: "签发人",
        sourceKind: "customToken",
        locations: ["suffixTable", "textboxChoice"],
        required: false,
      },
    ],
    diagnostics: [],
  };
}

describe("Deliverable C MVP UI: DocumentFieldsForm, FixedZonePreviewBand, DocumentCanvas, StyleStudio linkage", () => {
  beforeEach(() => {
    getDocumentMock.mockReset();
    useAppStore.setState(INITIAL_STORE_STATE, true);
  });

  afterEach(() => {
    cleanup();
  });

  it("DocumentFieldsForm renders labels, badges, required draft hints, orphan keys, and omits when empty", () => {
    const template = makeGovFixedZoneEntry();
    const emptyDoc: DocDocument = {
      id: "d-empty",
      title: "空字段",
      styleProfileId: template.id,
      updatedAt: "2026-12-06T00:00:00Z",
      blocks: [],
    };
    const { container } = render(
      <DocumentFieldsForm
        doc={emptyDoc}
        nativeTemplate={null}
        onChangeField={vi.fn()}
      />
    );
    expect(container.firstChild).toBeNull();

    const { container: mismatchedContainer } = render(
      <DocumentFieldsForm
        doc={{ ...emptyDoc, styleProfileId: "other-style-id" }}
        nativeTemplate={template}
        onChangeField={vi.fn()}
      />
    );
    expect(mismatchedContainer.firstChild).toBeNull();

    const onChangeField = vi.fn();
    render(
      <DocumentFieldsForm
        doc={{
          ...emptyDoc,
          fields: { extra_key: "附加值" },
        }}
        nativeTemplate={template}
        onChangeField={onChangeField}
      />
    );

    expect(screen.getByTestId("document-fields-form")).toBeTruthy();
    expect(screen.getByText("文档字段")).toBeTruthy();
    expect(screen.getByText("发文字号")).toBeTruthy();
    expect(screen.getByText("前置固定区")).toBeTruthy();
    expect(screen.getByText("页眉")).toBeTruthy();
    expect(screen.getByText("后置固定区")).toBeTruthy();
    expect(screen.getByText("文本框")).toBeTruthy();
    expect(screen.getByText("extra_key")).toBeTruthy();
    expect(screen.getByText("草稿未填 1 项必填")).toBeTruthy();

    const input = screen.getByLabelText(/发文字号/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "国发〔2026〕8号" } });
    expect(onChangeField).toHaveBeenCalledWith("doc_no", "国发〔2026〕8号");
  });

  it("distinguishes explicit blanks from removed values, including in read-only views", () => {
    const nativeTemplate = makeGovFixedZoneEntry();
    const onChangeField = vi.fn();
    const base: DocDocument = {
      id: "form", title: "表单", blocks: [], styleProfileId: nativeTemplate.id,
      updatedAt: "2026-12-06T00:00:00Z",
    };
    const form = (fields: Record<string, string>, readOnly = false) => (
      <DocumentFieldsForm doc={{ ...base, fields }} {...{ nativeTemplate, onChangeField, readOnly }} />
    );
    const toggle = () => screen.getByRole("checkbox", { name: "导出时留空" }) as HTMLInputElement;
    const { rerender } = render(form({ signer: "Alex", orphan: "" }));
    expect(toggle().checked).toBe(false);
    fireEvent.click(toggle());
    expect(onChangeField).toHaveBeenLastCalledWith("doc_no", { leaveBlank: true });
    rerender(form({ signer: "Alex", doc_no: "" }));
    expect(toggle().checked).toBe(true);
    expect(screen.getByText("草稿未填 1 项必填")).toBeTruthy();
    fireEvent.click(toggle());
    expect(onChangeField).toHaveBeenLastCalledWith("doc_no", "");
    rerender(form({ signer: "Alex", doc_no: "" }, true));
    expect(toggle().disabled).toBe(true);
    rerender(form({ signer: "Alex", doc_no: "B21" }));
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("FixedZonePreviewBand renders truth page-1 bitmap cleanly with bounded cache and honest approx fallback", async () => {
    const template = makeGovFixedZoneEntry();
    const onOpenDocxPreview = vi.fn();
    const renderPromise = Promise.resolve();
    const pageMock = {
      getViewport: vi.fn(() => ({ width: 200, height: 280 })),
      render: vi.fn(() => ({ promise: renderPromise })),
      cleanup: vi.fn(),
    };
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve({
        numPages: 2,
        getPage: vi.fn(async () => pageMock),
        loadingTask: { destroy: vi.fn(async () => {}) },
      }),
      destroy: vi.fn(async () => {}),
    });

    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue({} as CanvasRenderingContext2D);
    const toDataUrlSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "toDataURL")
      .mockReturnValue("data:image/png;base64,MOCKIMG");

    try {
      const truthState = {
        effectiveMode: "truth" as const,
        truthPdf: {
          cacheKey: "ck-1",
          pdfPath: "C:/tmp/truth-preview.pdf",
          cached: false,
          durationMs: 42,
        },
        truthLoading: false,
        truthUpdating: false,
        truthError: null,
        truthCacheKey: "ck-1",
        degradedReason: null,
      };

      const { rerender } = render(
        <FixedZonePreviewBand
          position="prefix"
          nativeTemplate={template}
          truthState={truthState}
          isDesktopRuntime={true}
          onOpenDocxPreview={onOpenDocxPreview}
        />
      );

      await waitFor(() => {
        const img = screen.getByAltText(
          "Word 原生固定区（前置固定区）第 1 页真值快照"
        ) as HTMLImageElement;
        expect(img.src).toBe("data:image/png;base64,MOCKIMG");
      });
      expect(getDocumentMock).toHaveBeenCalledTimes(1);

      // Re-mount with identical cache key hits in-memory bounded cache without calling getDocument again
      rerender(
        <FixedZonePreviewBand
          key="remount"
          position="prefix"
          nativeTemplate={template}
          truthState={truthState}
          isDesktopRuntime={true}
          onOpenDocxPreview={onOpenDocxPreview}
        />
      );
      expect(getDocumentMock).toHaveBeenCalledTimes(1);
      expect(
        screen.getByAltText("Word 原生固定区（前置固定区）第 1 页真值快照")
      ).toBeTruthy();

      // Approx fallback mode (on the SAME "remount" instance, preserving key) clears stale bitmap and shows honest banner
      rerender(
        <FixedZonePreviewBand
          key="remount"
          position="prefix"
          nativeTemplate={template}
          truthState={{
            ...truthState,
            effectiveMode: "approx",
            truthPdf: null,
            degradedReason: "未检测到本机 Word / LibreOffice",
          }}
          isDesktopRuntime={false}
          onOpenDocxPreview={onOpenDocxPreview}
        />
      );
      expect(
        screen.queryByAltText("Word 原生固定区（前置固定区）第 1 页真值快照")
      ).toBeNull();
      expect(screen.getByTestId("fixed-zone-approx-fallback")).toBeTruthy();
      expect(screen.getByText("近似预览")).toBeTruthy();
      expect(screen.getByText(/未检测到本机 Word/)).toBeTruthy();
      fireEvent.click(screen.getByText("打开真实 DOCX 预览"));
      expect(onOpenDocxPreview).toHaveBeenCalledTimes(1);

      // Switching back to truth mode restores cached Page-1 bitmap cleanly, then a failing uncached render clears it
      rerender(
        <FixedZonePreviewBand
          key="remount"
          position="prefix"
          nativeTemplate={template}
          truthState={truthState}
          isDesktopRuntime={true}
          onOpenDocxPreview={onOpenDocxPreview}
        />
      );
      await waitFor(() => {
        expect(
          screen.getByAltText("Word 原生固定区（前置固定区）第 1 页真值快照")
        ).toBeTruthy();
      });
      expect(getDocumentMock).toHaveBeenCalledTimes(1);

      getDocumentMock.mockReturnValueOnce({
        promise: Promise.reject(new Error("PDF 损坏")),
        destroy: vi.fn(async () => {}),
      });
      rerender(
        <FixedZonePreviewBand
          key="remount"
          position="prefix"
          nativeTemplate={{ ...template, id: "other-template", shellHash: "hash-2" }}
          truthState={{
            ...truthState,
            truthCacheKey: "ck-2",
            truthPdf: {
              cacheKey: "ck-2",
              pdfPath: "C:/tmp/broken.pdf",
              cached: false,
              durationMs: 12,
            },
          }}
          isDesktopRuntime={true}
          onOpenDocxPreview={onOpenDocxPreview}
        />
      );
      await waitFor(() => {
        expect(screen.getByTestId("fixed-zone-approx-fallback")).toBeTruthy();
      });
      expect(
        screen.queryByAltText("Word 原生固定区（前置固定区）第 1 页真值快照")
      ).toBeNull();
      expect(screen.getByText(/PDF 损坏/)).toBeTruthy();

      // inlineFlow prefix shows locked layout summary without fetching Page-1 bitmap
      rerender(
        <FixedZonePreviewBand
          key="remount"
          position="prefix"
          nativeTemplate={{
            ...template,
            slotMeta: {
              kind: "bodyTag",
              prefixFlow: "inlineFlow",
              hasPrefix: true,
              hasSuffix: false,
              slotSectionIndex: 0,
            },
          }}
          truthState={truthState}
          isDesktopRuntime={true}
          onOpenDocxPreview={onOpenDocxPreview}
        />
      );
      expect(screen.getByTestId("fixed-zone-inline-prefix-summary")).toBeTruthy();
      expect(getDocumentMock).toHaveBeenCalledTimes(2);
    } finally {
      getContextSpy.mockRestore();
      toDataUrlSpy.mockRestore();
    }
  });

  it("DocumentCanvas renders boundary divider and fields form, and StyleStudioModal renders fixed-zone linkage notice", () => {
    const template = makeGovFixedZoneEntry();
    useAppStore.setState({
      activeFileKind: "od",
      activeFileName: "demo.od",
      activeFilePath: null,
      viewMode: "preview",
      activeStyleId: template.id,
      templateSnapshot: cloneStyleProfile(template.profile),
      effectiveStyle: cloneStyleProfile(template.profile),
      dotxTemplates: [template],
      activeNativeTemplate: template,
      document: {
        id: "doc-canvas-1",
        title: "通知",
        styleProfileId: template.id,
        fields: { doc_no: "2026-1" },
        updatedAt: "2026-12-06T00:00:00Z",
        blocks: [{ type: "paragraph", id: "p1", runs: [{ text: "正文测试" }] }],
      },
      styleStudioOpen: true,
    });

    render(<DocumentCanvas />);
    expect(screen.getByTestId("document-fields-form")).toBeTruthy();
    expect(screen.getByTestId("fixed-zone-prefix-band")).toBeTruthy();
    expect(screen.getByTestId("onedoc-editable-body-divider")).toBeTruthy();
    expect(screen.getByTestId("fixed-zone-suffix-band")).toBeTruthy();

    render(<TemplateStudioOverlay />);
    expect(
      screen.getByTestId("style-studio-fixed-zone-linkage-notice")
    ).toBeTruthy();
    expect(screen.getByText(/已联动 Word 原生固定区 共享样式/)).toBeTruthy();
  });

  it("switches DocumentCanvas across od -> docx -> pdf -> od without violating Rules of Hooks", () => {
    const template = makeGovFixedZoneEntry();
    act(() => {
      useAppStore.setState({
        activeFileKind: "od",
        activeFileName: "a.od",
        activeFilePath: "E:/demo/a.od",
        viewMode: "preview",
        activeStyleId: template.id,
        templateSnapshot: cloneStyleProfile(template.profile),
        effectiveStyle: cloneStyleProfile(template.profile),
        dotxTemplates: [template],
        activeNativeTemplate: template,
        document: {
          id: "doc-switch-1",
          title: "切换测试",
          styleProfileId: template.id,
          updatedAt: "2026-12-06T00:00:00Z",
          blocks: [{ type: "paragraph", id: "p1", runs: [{ text: "正文" }] }],
        },
      });
    });

    render(<DocumentCanvas />);
    expect(screen.getByRole("status", { name: "文档状态栏" })).toBeTruthy();

    act(() => {
      useAppStore.setState({
        activeFileKind: "docx",
        activeFilePath: "E:/demo/b.doc",
        activeFileName: "b.doc",
      });
    });
    expect(screen.getByText("b.doc")).toBeTruthy();

    act(() => {
      useAppStore.setState({
        activeFileKind: "pdf",
        activeFilePath: "E:/demo/c.pdf",
        activeFileName: "c.pdf",
      });
    });
    expect(screen.getByText("c.pdf")).toBeTruthy();

    act(() => {
      useAppStore.setState({
        activeFileKind: "od",
        activeFilePath: "E:/demo/a.od",
        activeFileName: "a.od",
      });
    });
    expect(screen.getByRole("status", { name: "文档状态栏" })).toBeTruthy();
  });
});
