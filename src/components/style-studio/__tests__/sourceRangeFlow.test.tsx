// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../../../store/useAppStore";
import type { OpenStudioDraftSessionRequest, StudioPagination } from "../../../types/studioCompare";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";
import { makeSessionInfo } from "./helpers/studioZoningFixtures";

type Api = typeof import("../../../lib/tauri");
const native = vi.hoisted(() => ({
  pickStudioCompareSourceFile: vi.fn<Api["pickStudioCompareSourceFile"]>(),
  openStudioDraftSession: vi.fn(),
  closeStudioDraftSession: vi.fn(async (_session: string) => true),
  reviewStudioSourceRange: vi.fn<Api["reviewStudioSourceRange"]>(),
  renderStudioPages: vi.fn<Api["renderStudioPages"]>(),
  saveStudioTemplate: vi.fn<Api["saveStudioTemplate"]>(),
}));
vi.mock("../../../lib/tauri", async importOriginal => ({
  ...await importOriginal<Api>(),
  ...native,
  isTauriRuntime: () => true,
  interceptAppWindowClose: async () => () => {},
  cancelRender: async () => {},
  checkInstalledFonts: async () => [],
}));
vi.mock("../../pdf/PdfJsSurface", () => ({ PdfJsSurface: () => null }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({
    destroy: async () => {},
    promise: Promise.resolve({
      numPages: 1,
      getPage: async (pageNumber: number) => ({
        pageNumber, view: [0,0,200,240], rotate: 0, userUnit: 1,
        getViewport: ({ scale }: { scale: number }) => ({ width: 200*scale, height: 240*scale }),
        render: () => ({ promise: Promise.resolve() }),
        cleanup: vi.fn(),
      }),
    }),
  }),
}));
vi.mock("../studioPdfObjects", () => ({
  readPrintedPage: async () => ({
    width: 200, height: 240, glyphs: [{ x: 21, y: 23, width: 9, height: 12, text: "x" }], objects: [],
  }),
}));

const initial = useAppStore.getState();
const source = "C:\\ws\\Study.docx";
const control = (id: string) => screen.getByTestId<HTMLButtonElement>(id);

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({ ...initial, styleStudioOpen: false, dotxTemplates: [], workspacePath: "C:\\ws" });
  useAppStore.getState().openTemplateStudio({ mode: "create_from_word", intent: "from_exemplar" });
  native.pickStudioCompareSourceFile.mockResolvedValue(source);
  native.openStudioDraftSession.mockImplementation(async ({ sourceFilePath }: OpenStudioDraftSessionRequest) => {
    const info = makeSessionInfo();
    delete info.slotMeta;
    return { ...info, sourceFilePath, sessionId: sourceFilePath === source ? "one" : "two" };
  });
  native.reviewStudioSourceRange.mockResolvedValue({
    startChildIdx: 1, endChildIdxExclusive: 2, tables: 0, totalChildren: 3,
  });
  native.renderStudioPages.mockImplementation(async req => {
    const pdf = "%PDF-1";
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pdf));
    const data: StudioPagination = {
      sessionId: req.sessionId, documentId: req.documentId, mode: req.mode, revision: req.revision,
      engine: "word", generation: "print-" + req.revision, fieldRevision: 0,
      inputSha256: "a".repeat(64), environmentSha256: "e".repeat(64), pdfBase64: btoa(pdf),
      pdfSha256: Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join(""),
    };
    if (req.mode === "authoring") data.directContent = {
      baseHash: "b".repeat(64), blocks: [{ type:"paragraph",id:"content",runs:[{ text:"x" }] }],
    };
    if (req.mapPages) data.layout = { pageCount: 1, pages: [{
      pageNumber: 1, cells: [], pictures: [], lines: [{
        x: 20, y: 20, width: 140, height: 18, text: "x", start: 0, end: 1,
        story: 1, rectangle: 1, lineType: 0, owner: {
          blockId: "source:1", childIndex: 1, paragraphStart: 0, paragraphEnd: 1,
          marks: [], zone: "source", unit: { ordinal: 1, kind: "paragraph", pictureCount: 0 },
        },
      }],
    }] };
    return data;
  });
});

afterEach(() => {
  cleanup();
  resetModalStackForTests();
  useAppStore.setState(initial, true);
});

async function select() {
  await screen.findByLabelText("Word 参考范文第 1 页");
  fireEvent.click(control("studio-word-locate"));
  await screen.findByTestId("studio-rail-page");
  const port = screen.getByTestId("studio-word-raster");
  Object.defineProperty(port, "clientHeight", { value: 300 });
  port.getBoundingClientRect = () => new DOMRect(0,0,320,300);
  port.querySelector("canvas")!.getBoundingClientRect = () => new DOMRect(50,20,200,240);
  fireEvent.keyDown(port, { key: "ArrowDown" });
  expect(port.dataset.members).toBe("1");
  expect(port.dataset.editable).toBe("false");
}

describe("Studio source-first entry", () => {
  it("pins a reference without a full conversion, reviews a range, then switches files without saving", async () => {
    const ui = render(<TemplateStudioOverlay />);
    fireEvent.click(control("studio-source-range-pick"));
    await select();
    expect(native.openStudioDraftSession.mock.calls[0][0]).toHaveProperty("sourceFirst", true);
    expect(native.openStudioDraftSession.mock.calls[0][0]).not.toHaveProperty("zoneSelection");
    expect(native.reviewStudioSourceRange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("studio-primary-save-btn")).toBeNull();
    expect(screen.queryByTestId("studio-direct-authoring")).toBeNull();
    expect(screen.queryByTestId("studio-dirty-badge")).toBeNull();
    fireEvent.keyDown(window, { ctrlKey:true, key:"s" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(control("studio-source-range-check"));
    await screen.findByTestId("studio-source-range-review");
    expect(native.reviewStudioSourceRange).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: "one", children: [1], revision: native.renderStudioPages.mock.calls[1][0].revision,
    }));
    fireEvent.click(control("studio-source-range-cancel"));
    native.pickStudioCompareSourceFile.mockResolvedValueOnce("C:\\ws\\Second.docx");
    fireEvent.click(control("studio-source-range-pick"));
    await waitFor(() => expect(native.renderStudioPages).toHaveBeenCalledTimes(3));
    await screen.findByLabelText("Word 参考范文第 1 页");
    expect(native.closeStudioDraftSession).toHaveBeenCalledWith("one");
    expect(screen.queryByTestId("studio-rail-page")).toBeNull();
    expect(control("studio-source-range-check").disabled).toBe(true);
    for (const [req] of native.renderStudioPages.mock.calls) {
      expect(req.mode).toBe("reference");
      expect(req.documentId).toBe(makeSessionInfo().sourceDocKey);
      expect(req.directDraft).toBeUndefined();
      expect(req.draft).toBeUndefined();
    }
    fireEvent.keyDown(window, { metaKey:true, shiftKey:true, key:"s" });
    fireEvent.click(control("studio-source-range-exit"));
    await screen.findByTestId("studio-direct-pick");
    expect(native.closeStudioDraftSession).toHaveBeenCalledWith("two");
    expect(native.saveStudioTemplate).not.toHaveBeenCalled();
    expect(native.renderStudioPages).toHaveBeenCalledTimes(3);
    ui.unmount();
  });

  it("keeps ordinary authoring and reuses its pinned source after a full conversion refusal", async () => {
    native.renderStudioPages.mockRejectedValueOnce(Error("无法保留原稿第 1 项"));
    render(<TemplateStudioOverlay />);
    fireEvent.click(control("studio-direct-pick"));
    await screen.findByText("无法保留原稿第 1 项");
    expect(native.renderStudioPages.mock.calls[0][0].mode).toBe("authoring");
    fireEvent.click(control("studio-source-range-open"));
    await select();
    fireEvent.click(control("studio-source-range-check"));
    await screen.findByTestId("studio-source-range-review");
    fireEvent.click(control("studio-source-range-cancel"));
    fireEvent.click(control("studio-source-range-exit"));
    await screen.findByLabelText("Word 模板第 1 页");
    expect(native.openStudioDraftSession).toHaveBeenCalledOnce();
    expect(native.renderStudioPages.mock.calls.map(([req]) => req.mode)).toEqual([
      "authoring", "reference", "reference", "authoring",
    ]);
    expect(control("studio-primary-save-btn").disabled).toBe(false);
    fireEvent.keyDown(window, { ctrlKey:true, key:"s" });
    await screen.findByRole("dialog", { name:"确认保存范围与目标" });
  });

  it("does not proceed after cancelled file selection, failed intake or an unavailable Word engine", async () => {
    native.pickStudioCompareSourceFile.mockResolvedValueOnce(null);
    native.openStudioDraftSession.mockRejectedValueOnce("文档含活动控件");
    native.renderStudioPages.mockRejectedValueOnce(Error("Word 不可用"));
    render(<TemplateStudioOverlay />);
    fireEvent.click(control("studio-source-range-pick"));
    await waitFor(() => expect(control("studio-source-range-pick").disabled).toBe(false));
    expect(native.openStudioDraftSession).not.toHaveBeenCalled();
    fireEvent.click(control("studio-source-range-pick"));
    await screen.findByText("文档含活动控件");
    expect(native.renderStudioPages).not.toHaveBeenCalled();
    fireEvent.click(control("studio-direct-retry"));
    await screen.findByText("Word 不可用");
    expect(native.renderStudioPages).toHaveBeenCalledOnce();
    expect(native.renderStudioPages.mock.calls[0][0].mode).toBe("reference");
    expect(screen.queryByTestId("studio-source-range-check")).toBeNull();
    fireEvent.keyDown(window, { ctrlKey:true, key:"s" });
    expect(native.reviewStudioSourceRange).not.toHaveBeenCalled();
    expect(native.saveStudioTemplate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
