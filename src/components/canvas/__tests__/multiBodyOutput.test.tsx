// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Window as HappyWindow } from "happy-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGlobalShortcuts } from "../../../hooks/useGlobalShortcuts";
import { multiBodyToXml } from "../../../lib/odxml/multiBody";
import type { MultiBodyFormat, MultiBodyOutputReply, MultiBodyOutputRequest } from "../../../lib/tauri";
import { MULTI_BODY_FORMAT } from "../../../lib/writingPolicy";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import { enqueueRecoveryOp } from "../../../store/services/odRecoveryStorage";
import { useAppStore } from "../../../store/useAppStore";
import type { DocDocument } from "../../../types/document";
import type { MultiBodyPolicy, MultiBodySession } from "../../../types/style";
import { pdfViewerMocks, resetPdfViewerMocks } from "../../__tests__/helpers/pdfViewerMocks";
import { DocumentCanvas } from "../DocumentCanvas";
import { TitleBar } from "../../titlebar/TitleBar";
import { MultiBodyOutput } from "../MultiBodyOutput";

const bridge = vi.hoisted(() => ({
  output: vi.fn(), picker: vi.fn(), ordinary: vi.fn(), refresh: vi.fn(),
  print: vi.fn(), parentPrint: vi.fn(),
}));
vi.mock("../../../lib/tauri", async original => ({
  ...await original<typeof import("../../../lib/tauri")>(),
  isTauriRuntime: () => true, multiBodyOutput: bridge.output, multiBodySession: async () => null,
  pickSaveDocxPath: bridge.picker, pickSavePdfPath: bridge.picker,
  exportDocx: bridge.ordinary, exportPdf: bridge.ordinary, exportDocxRedline: bridge.ordinary,
}));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "/assets/pdf.worker.min.mjs" }));
vi.mock("pdfjs-dist/web/pdf_viewer.css", () => ({}));
vi.mock("pdfjs-dist", async () => {
  const { pdfViewerMocks } = await import("../../__tests__/helpers/pdfViewerMocks");
  return { GlobalWorkerOptions: pdfViewerMocks.globalWorkerOptions, getDocument: pdfViewerMocks.getDocument };
});
vi.mock("pdfjs-dist/web/pdf_viewer.mjs", async () => {
  const { createPdfJsViewerModuleMock } = await import("../../__tests__/helpers/pdfViewerMocks");
  return createPdfJsViewerModuleMock();
});

const state = useAppStore.getState;
const initial = state();
const settings = (window as unknown as HappyWindow).happyDOM.settings;
const allowFrames = settings.enableIframePageLoading;
const style = BUILTIN_STYLE_PRESETS[0];
const hex = (i: number) => String(i).padStart(32, "0");
const id = (i: number) => "b_" + hex(i) + "_" + hex(1);
const policy: MultiBodyPolicy = {
  version: 2, docId: "proposal", editableFieldKeys: [],
  owners: [
    { kind: "writable", id: "r_" + hex(1), lineageKey: "l_" + hex(1) },
    { kind: "fixed", id: "r_" + hex(2), lineageKey: "l_" + hex(2), blockIds: [id(2)] },
    { kind: "writable", id: "r_" + hex(3), lineageKey: "l_" + hex(3) },
  ],
};
const key = {
  sessionId: "session", generation: 3, path: "C:/work/plan.od",
  docId: policy.docId, writingRevision: "snapshot", diskRevision: "disk",
};
const doc: DocDocument = {
  id: policy.docId, title: "Plan", styleProfileId: style.id, updatedAt: "2026-12-26T00:00:00Z",
  blocks: ["Plan", "Prompt", "Plan"].map((text, i) => ({ type: "paragraph", id: id(i + 1), runs: [{ text }] })),
};
const session: MultiBodySession = { key, policy, selection: [], canRedo: false, canUndo: true, dirty: true };
const pdfBase64 = btoa("%PDF-1.7\n%%EOF");
const prepared = (format: MultiBodyFormat): MultiBodyOutputReply => ({
  key, format, renderId: "render-" + format,
  ...(format !== "docx" && { pages: 3 }),
  ...((format === "preview" || format === "print") && { pdfBase64 }),
});
const request = (format: MultiBodyFormat) => ({ key, action: "prepare", format });
const stamp = (format: MultiBodyFormat) => ({ key, format, renderId: "render-" + format });
const target = (format: string) => "C:/work/output." + format;

function resetSession(override: Partial<MultiBodySession> = {}) {
  useAppStore.setState({
    ...initial, activeFileKind: "od", activeFilePath: key.path, document: doc, isDirty: true,
    refreshFileTree: bridge.refresh, autoSaveEnabled: false,
    odDocXml: multiBodyToXml(policy, doc), odDiskRevision: key.diskRevision, templateSnapshot: style,
    effectiveStyle: style, activeStyleId: style.id,
    odManifest: {
      format: MULTI_BODY_FORMAT, schemaVersion: 1, requiredCapabilities: ["multi-body-v1"],
      docId: doc.id, title: doc.title, updatedAt: doc.updatedAt, templateId: style.id,
      templateName: style.name, templateHash: "hash",
    },
    activeNativeTemplate: {
      sourceKind: "multibody_writing", profile: style, id: style.id, name: style.name, shellHash: "shell",
      templateRevision: key.writingRevision, category: "custom", description: "", roleMap: {}, warnings: [], fonts: [],
      multiBody: { ...session, ...override },
    },
  }, true);
}

function OutputWindow() {
  useGlobalShortcuts();
  return <><TitleBar /><DocumentCanvas /><MultiBodyOutput /></>;
}

function pending<T>() {
  let complete!: (value: T) => void;
  const promise = new Promise<T>(resolve => { complete = resolve; });
  return { promise, complete };
}

function queuePages(count = 3, fail?: number, pause?: number) {
  const order: number[] = [];
  const paints: { canvas: HTMLCanvasElement; detached: boolean; usesFontDocument: boolean }[] = [];
  const gate = pending<void>();
  const cancel = vi.fn();
  const cleanup = vi.fn();
  const destroy = vi.fn(async () => {});
  pdfViewerMocks.getDocument.mockImplementationOnce((options: { url: string; ownerDocument?: Document }) => ({
    promise: Promise.resolve({
      numPages: count, loadingTask: { destroy },
      getPage: async (n: number) => ({
        getViewport: ({ scale }: { scale: number }) => ({
          width: 560 * scale, height: 840 * scale,
          convertToViewportPoint: (x: number, y: number): [number, number] => [x * scale, y * scale],
        }),
        cleanup,
        render: ({ canvas }: { canvas: HTMLCanvasElement }) => ({
          cancel,
          promise: Promise.resolve().then(async () => {
            // Record the owner during painting, before adoption changes it.
            paints.push({ canvas, detached: !canvas.isConnected,
              usesFontDocument: canvas.ownerDocument === (options.ownerDocument ?? document) });
            if (pause === n) await gate.promise;
            if (fail === n) throw new Error("Page render failed");
            order.push(n);
          }),
        }),
      }),
    }),
    destroy,
  }));
  return { order, paints, cancel, cleanup, resume: gate.complete, destroy };
}

beforeEach(() => {
  resetPdfViewerMocks();
  vi.resetAllMocks();
  bridge.output.mockImplementation(async (r: MultiBodyOutputRequest) => {
    if (r.action === "prepare") return prepared(r.format);
    const format = r.renderId.slice(7) as MultiBodyFormat;
    return r.action === "publish" ? { ...stamp(format), path: r.target } : stamp(format);
  });
  resetSession();
  settings.enableIframePageLoading = true;
  vi.stubGlobal("print", bridge.parentPrint);
  const append = document.body.appendChild.bind(document.body);
  vi.spyOn(document.body, "appendChild").mockImplementation(<T extends Node,>(node: T) => {
    const result = append(node);
    if (node instanceof HTMLIFrameElement) node.contentWindow!.print = bridge.print;
    return result;
  });
});

afterEach(async () => {
  cleanup();
  settings.enableIframePageLoading = allowFrames;
  useAppStore.setState(initial, true);
  await enqueueRecoveryOp(async () => {});
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("versioned multi-body output", () => {
  it.each(["docx", "pdf"] as const)("publishes exactly the approved %s and never invokes the ordinary exporter", async format => {
    const path = target(format);
    const result = format === "docx" ? await state().exportActiveDocx(path) : await state().exportActivePdf(path);
    if (format === "docx") expect(result).toBe(path);
    else expect(result).toMatchObject({ ok: true, outputPath: path });
    expect(bridge.output.mock.calls.map(c => c[0])).toEqual([
      request(format), { action: "publish", key, target: path, renderId: "render-" + format },
    ]);
    expect(state().toast?.type).toBe("success");
    expect(bridge.refresh).toHaveBeenCalledOnce();
    expect(bridge.ordinary).not.toHaveBeenCalled();
    expect(state().document).toBe(doc);
    expect(state().isDirty).toBe(true);
    expect(state().multiBodyOutput).toBeNull();
  });

  it("keeps pending review and unresolved recovery out of every output path", async () => {
    const modified = structuredClone(doc);
    modified.blocks[0] = { type: "paragraph", id: id(1), runs: [{ text: "Proposed" }] };
    for (const change of [
      { pending: { token: "p", summary: "edit", document: modified, assets: {}, units: [
        { id: "unit", kind: "replace", blockIds: [id(1)], ownerId: policy.owners[0].id },
      ] } },
      { recoveryIssue: "Stale on disk" },
    ]) {
      resetSession(change);
      const view = render(<OutputWindow />);
      for (const name of ["Word 预览", "打印", "导出", "更多导出格式"]) {
        expect(screen.getByRole("button", { name }).hasAttribute("disabled")).toBe(true);
      }
      await act(async () => {
        expect(await state().exportActiveDocx()).toBeNull();
        expect(await state().exportActivePdf()).toBeNull();
        expect(await state().exportActiveRedlineDocx()).toBeNull();
        state().requestMultiBodyOutput("preview");
        state().requestMultiBodyOutput("print");
        state().triggerPrintFallback();
      });
      expect(state().multiBodyOutput).toBeNull();
      expect(state().printRequestedNonce).toBe(initial.printRequestedNonce);
      view.unmount();
    }
    expect(bridge.picker).not.toHaveBeenCalled();
    expect(bridge.output).not.toHaveBeenCalled();
    expect(bridge.ordinary).not.toHaveBeenCalled();
  });

  it("drops a switched picker, a cancelled picker and stale render without holding the recovery FIFO", async () => {
    const picker = pending<string>();
    bridge.picker.mockReturnValueOnce(picker.promise);
    const choosing = state().exportActiveDocx();
    resetSession({ key: { ...key, generation: 4 } });
    picker.complete(target("docx"));
    expect(await choosing).toBeNull();
    bridge.picker.mockResolvedValueOnce(null);
    expect(await state().exportActivePdf()).toBeNull();
    expect(bridge.output).not.toHaveBeenCalled();

    const waiting = pending<MultiBodyOutputReply>();
    bridge.output.mockReturnValueOnce(waiting.promise);
    const old = state().exportActivePdf(target("pdf"));
    await enqueueRecoveryOp(async () => {
      useAppStore.setState(s => ({ editRevision: s.editRevision + 1 }));
    });
    waiting.complete(prepared("pdf"));
    expect(await old).toBeNull();
    expect(bridge.refresh).not.toHaveBeenCalled();
    expect(bridge.output).toHaveBeenCalledOnce();
    expect(state().toast).toBeNull();
  });

  it("only publishes the newest request, even with an unchanged session key", async () => {
    const old = pending<MultiBodyOutputReply>();
    bridge.output.mockReturnValueOnce(old.promise);
    const stale = state().exportActiveDocx(target("docx"));
    expect(await state().exportActivePdf(target("pdf"))).toMatchObject({ ok: true });
    old.complete(prepared("docx"));
    expect(await stale).toBeNull();
    const published = bridge.output.mock.calls.filter(([r]) => r.action === "publish");
    expect(published).toHaveLength(1);
    expect(published[0][0].renderId).toBe("render-pdf");
  });

  it("does not report another target, mismatched render or late acknowledgement as a saved file", async () => {
    for (const ack of [
      { ...stamp("docx"), path: target("pdf") },
      { ...stamp("docx"), path: target("docx"), renderId: "wrong" },
    ]) {
      bridge.output.mockResolvedValueOnce(prepared("docx")).mockResolvedValueOnce(ack);
      expect(await state().exportActiveDocx(target("docx"))).toBeNull();
      expect(state().toast?.type).toBe("error");
    }
    const publication = pending<MultiBodyOutputReply>();
    bridge.output.mockResolvedValueOnce(prepared("docx")).mockReturnValueOnce(publication.promise);
    const old = state().exportActiveDocx(target("docx"));
    await vi.waitFor(() => expect(bridge.output).toHaveBeenCalledTimes(6));
    useAppStore.setState({ activeFileKind: "txt", activeFilePath: "C:/work/new.txt", activeNativeTemplate: null, toast: null });
    publication.complete({ ...stamp("docx"), path: target("docx") });
    expect(await old).toBeNull();
    expect(bridge.refresh).not.toHaveBeenCalled();
    expect(state().toast).toBeNull();
  });

  it("refuses invalid pins, missing assets, redline, incomplete publish and missing engines without print fallback", async () => {
    const original = state().activeNativeTemplate!;
    useAppStore.setState({ activeNativeTemplate: { ...original, templateRevision: "other" } });
    expect(await state().exportActiveDocx(target("docx"))).toBeNull();
    const missing: DocDocument = { ...doc, blocks: [...doc.blocks, {
      type: "image", id: id(3).slice(0, -1) + "2", src: "assets/missing.png",
    }] };
    useAppStore.setState({ activeNativeTemplate: original, document: missing, odDocXml: multiBodyToXml(policy, missing) });
    expect(await state().exportActivePdf(target("pdf"))).toBeNull();
    resetSession();
    expect(await state().exportActiveRedlineDocx(target("docx"))).toBeNull();
    expect(bridge.output).not.toHaveBeenCalled();
    for (const reply of [
      { ...prepared("pdf"), pages: 0 }, { ...prepared("pdf"), key: { ...key, generation: 9 } },
      { ...prepared("pdf"), pdfBase64 }, { ...prepared("pdf"), error: "partial output" }, prepared("docx"),
    ]) {
      bridge.output.mockResolvedValueOnce(reply);
      expect(await state().exportActivePdf(target("pdf"))).toBeNull();
    }
    bridge.output.mockResolvedValueOnce(prepared("pdf")).mockResolvedValueOnce(stamp("pdf"));
    expect(await state().exportActivePdf(target("pdf"))).toBeNull();
    bridge.output.mockRejectedValueOnce(new Error("Word not installed"));
    expect(await state().exportActivePdf(target("pdf"))).toBeNull();
    expect(state().toast).toMatchObject({ type: "error", text: expect.stringContaining("Word not installed") });
    expect(bridge.parentPrint).not.toHaveBeenCalled();
    expect(bridge.ordinary).not.toHaveBeenCalled();
    expect(bridge.refresh).not.toHaveBeenCalled();
  });

  it("reveals the memory-only Word preview after PDF.js paint and native confirmation, then drops it on edit", async () => {
    const ack = pending<MultiBodyOutputReply>();
    bridge.output.mockResolvedValueOnce(prepared("preview")).mockReturnValueOnce(ack.promise);
    const pdf = queuePages();
    render(<OutputWindow />);
    fireEvent.click(screen.getByTestId("multi-body-preview-open"));
    const modal = screen.getByTestId("multi-body-preview");
    await waitFor(() => expect(bridge.output).toHaveBeenCalledTimes(2));
    expect(modal.dataset.ready).toBe("false");
    expect(bridge.output).toHaveBeenLastCalledWith({ action: "confirm", key, renderId: "render-preview" });
    expect(pdfViewerMocks.getDocument).toHaveBeenCalledWith({ data: expect.any(Uint8Array), stopAtErrors: true });
    await act(async () => ack.complete(stamp("preview")));
    expect(modal.dataset.ready).toBe("true");
    expect(modal.dataset.pages).toBe("3");
    act(() => useAppStore.setState(s => ({ docContentVersion: s.docContentVersion + 1 })));
    expect(screen.queryByTestId("multi-body-preview")).toBeNull();
    expect(state().multiBodyOutput).toBeNull();
    expect(pdf.destroy).toHaveBeenCalled();
  });

  it("retries a failed preview but never reveals the wrong page count or an obsolete render", async () => {
    bridge.output.mockRejectedValueOnce(new Error("Engine offline"));
    queuePages(2);
    render(<OutputWindow />);
    fireEvent.click(screen.getByTestId("multi-body-preview-open"));
    expect((await screen.findByRole("alert")).textContent).toContain("Engine offline");
    fireEvent.click(screen.getByText("重新预览"));
    expect((await screen.findByRole("alert")).textContent).toContain("页数");
    queuePages();
    bridge.output.mockResolvedValueOnce(prepared("preview")).mockResolvedValueOnce({ ...stamp("preview"), renderId: "old" });
    fireEvent.click(screen.getByText("重新预览"));
    expect((await screen.findByRole("alert")).textContent).toContain("输出结果");
    expect(screen.getByTestId("multi-body-preview").dataset.ready).toBe("false");
    queuePages();
    fireEvent.click(screen.getByText("重新预览"));
    await waitFor(() => expect(screen.getByTestId("multi-body-preview").dataset.ready).toBe("true"));
    const slot = pdfViewerMocks.viewerInstances.at(-2)!;
    act(() => slot.eventBus.dispatch("pagerendered", { error: new Error("Page unavailable") }));
    expect((await screen.findByRole("alert")).textContent).toContain("Page unavailable");
    expect(screen.getByTestId("multi-body-preview").dataset.ready).toBe("false");
    fireEvent.click(screen.getByLabelText("关闭预览"));
    expect(screen.queryByTestId("multi-body-preview")).toBeNull();
  });

  it("paints in the PDF font document and prints only those finished canvases in the script-free frame", async () => {
    const pages = queuePages();
    const inspect = (canvas: HTMLCanvasElement, i: number) => ({
      number: canvas.dataset.pageNumber, painted: canvas === pages.paints[i].canvas,
      pixels: [canvas.width, canvas.height], size: [canvas.style.width, canvas.style.height],
    });
    const printed: ReturnType<typeof inspect>[] = [];
    let sandbox: string | null = null;
    bridge.print.mockImplementation(() => {
      const frame = screen.getByTestId<HTMLIFrameElement>("multi-body-print-frame");
      sandbox = frame.getAttribute("sandbox");
      printed.push(...Array.from(frame.contentDocument!.querySelectorAll("canvas"), inspect));
    });
    render(<OutputWindow />);
    fireEvent.keyDown(window, { ctrlKey: true, key: "p" });
    await waitFor(() => expect(bridge.print).toHaveBeenCalledOnce());
    expect(pages.order).toEqual([1, 2, 3]);
    expect(sandbox).toBe("allow-same-origin allow-modals");
    expect(pages.paints.every(page => page.usesFontDocument && page.detached)).toBe(true);
    expect(printed).toEqual(["1", "2", "3"].map(number => ({
      number, painted: true, pixels: [1120, 1680], size: ["560pt", "840pt"],
    })));
    expect(bridge.output.mock.calls.map(c => c[0])).toEqual([
      request("print"), { action: "confirm", key, renderId: "render-print" },
    ]);
    expect(screen.queryByTestId("multi-body-print-frame")).toBeNull();
    expect(state().multiBodyOutput).toBeNull();
    expect(state().toast).toBeNull();
    expect(bridge.parentPrint).not.toHaveBeenCalled();
    expect(bridge.picker).not.toHaveBeenCalled();
    expect(bridge.refresh).not.toHaveBeenCalled();
    expect(pages.destroy).toHaveBeenCalledOnce();
  });

  it("never attaches an unfinished print page, even if rendering resolves after cancellation", async () => {
    const pages = queuePages(3, undefined, 2);
    render(<OutputWindow />);
    fireEvent.click(screen.getByTestId("multi-body-print"));
    await waitFor(() => expect(pages.paints).toHaveLength(2));
    const frame = screen.getByTestId<HTMLIFrameElement>("multi-body-print-frame");
    const body = frame.contentDocument!.body;
    expect(body.children).toHaveLength(1);
    expect(body.firstElementChild).toBe(pages.paints[0].canvas);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(pages.cancel).toHaveBeenCalledOnce();
    expect(frame.isConnected).toBe(false);
    await act(async () => pages.resume());
    expect(body.contains(pages.paints[1].canvas)).toBe(false);
    expect(pages.cleanup).toHaveBeenCalledTimes(2);
    expect(pages.destroy).toHaveBeenCalledOnce();
    expect(bridge.output).toHaveBeenCalledOnce();
    expect(bridge.print).not.toHaveBeenCalled();
  });

  it("cancels a deferred print when another file replaces the active document", async () => {
    const pages = queuePages();
    render(<OutputWindow />);
    await act(async () => { fireEvent.click(screen.getByTestId("multi-body-print")); });
    const frame = screen.getByTestId("multi-body-print-frame");
    expect(frame.dataset.printReady).toBe("true");
    act(() => useAppStore.setState({ activeFileKind: "txt", activeFilePath: "C:/work/new.txt", activeNativeTemplate: null }));
    await act(async () => { await new Promise(resolve => window.setTimeout(resolve, 90)); });
    expect(pages.destroy).toHaveBeenCalledOnce();
    expect(frame.isConnected).toBe(false);
    expect(bridge.output).toHaveBeenCalledOnce();
    expect(bridge.print).not.toHaveBeenCalled();
    expect(bridge.parentPrint).not.toHaveBeenCalled();
    expect(state().toast).toBeNull();
  });

  it("checks the screen again after final confirmation and refuses partial canvases", async () => {
    const ack = pending<MultiBodyOutputReply>();
    bridge.output.mockResolvedValueOnce(prepared("print")).mockReturnValueOnce(ack.promise);
    queuePages();
    render(<OutputWindow />);
    fireEvent.click(screen.getByTestId("multi-body-print"));
    await waitFor(() => expect(bridge.output).toHaveBeenCalledTimes(2));
    await act(async () => {
      useAppStore.setState(s => ({ styleVersion: s.styleVersion + 1 }));
      ack.complete(stamp("print"));
    });
    expect(bridge.print).not.toHaveBeenCalled();
    const failed = queuePages(3, 2);
    fireEvent.click(screen.getByTestId("multi-body-print"));
    await waitFor(() => expect(state().toast?.type).toBe("error"));
    expect(failed.order).toEqual([1]);
    expect(failed.paints[1].detached).toBe(true);
    expect(failed.cleanup).toHaveBeenCalledTimes(2);
    expect(failed.destroy).toHaveBeenCalledOnce();
    expect(state().toast!.text).toContain("Page render failed");
    expect(bridge.print).not.toHaveBeenCalled();
    expect(bridge.parentPrint).not.toHaveBeenCalled();
    expect(screen.queryByTestId("multi-body-print-frame")).toBeNull();
  });
});
