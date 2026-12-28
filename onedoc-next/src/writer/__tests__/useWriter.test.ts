// @vitest-environment happy-dom
import { useLayoutEffect } from "react";
import { useWriterShortcuts } from "../WritingDesk";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import report from "../../../resources/report.json";
import brief from "../../../resources/brief.json";
import water from "../../../resources/water.json";
import { listDocuments, openDocument, readImage, saveDocument, type Workspace } from "../../desktop";
import { documentSchema, templateSchema, type Document } from "../../model";
import { useWriter } from "../useWriter";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {} }),
}));

const sample = documentSchema.parse({
  ...water, format: "onedoc-next.document", version: 1, template: report,
});
const workspace: Workspace = {
  document: { ...sample, id: "draft", name: "未命名文档", blocks: [] },
  sample, catalog: { entries: [], issues: [] }, documents: { entries: [], issues: [] },
  paths: { documents: "d", templates: "t", recovery: "r" },
};
const bridge = vi.mocked(invoke);
const id = "doc_" + "7".repeat(32);
const revision = "8".repeat(64);
const doc = { ...sample, id };
const start = () => renderHook(() => useWriter(workspace)).result;

beforeEach(() => { bridge.mockReset(); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("can undo a reviewed edit as soon as the saved revision appears", async () => {
  let finish!: (value: unknown) => void;
  bridge.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const { result } = renderHook(() => {
    const writer = useWriter(workspace);
    useWriterShortcuts(writer, true);
    useLayoutEffect(() => {
      if (writer.revision && !writer.busy) {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true }));
      }
    }, [writer.revision, writer.busy]);
    return writer;
  });
  act(() => { result.current.applyReviewed(0, 0, [{ id: "new", type: "paragraph", text: "已审阅" }]); });
  act(() => { void result.current.save(); });
  expect(result.current.busy).toBe(true);
  const { id, name } = result.current.doc;
  await act(async () => finish({ id, name, revision }));
  expect(result.current.revision).toBe(revision);
  expect(result.current.doc.blocks).toEqual([]);
  expect(result.current.dirty).toBe(true);
});

it("requires checked revisions, a matching ID and a complete document at IPC boundaries", async () => {
  bridge.mockResolvedValueOnce({ entries: [{ id, name: doc.name, revision }], issues: ["损坏的文件"] });
  expect((await listDocuments()).issues).toEqual(["损坏的文件"]);
  bridge.mockResolvedValueOnce({ entries: [null], issues: [] });
  await expect(listDocuments()).rejects.toThrow("文档列表");
  bridge.mockResolvedValueOnce({ document: sample, revision });
  await expect(openDocument(id)).rejects.toThrow("标识");
  bridge.mockResolvedValueOnce({ document: doc, revision });
  expect((await openDocument(id)).document).toEqual(doc);
  bridge.mockResolvedValueOnce({ id, name: "其他", revision });
  await expect(saveDocument(doc)).rejects.toThrow("不匹配");
  bridge.mockResolvedValueOnce({ id, name: doc.name, revision });
  await saveDocument(doc, revision);
  expect(bridge).toHaveBeenLastCalledWith("save_document", { documentJson: JSON.stringify(doc), expectedRevision: revision });
});

it("guards the live draft during a delayed open, edits by role and splits CRLF by visible offsets", async () => {
  let finish!: (value: unknown) => void;
  bridge.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const w = start();
  act(() => w.current.open(id));
  expect(w.current.busy).toBe(true);
  act(() => { w.current.insert("list"); w.current.rename("ignored"); });
  expect(w.current.doc.blocks).toHaveLength(0);
  expect(w.current.dirty).toBe(false);
  await act(async () => finish({ document: {
    ...doc, blocks: [{ type: "heading", level: 2, id: "x", text: "A\r\nBC" }],
  }, revision }));
  expect(w.current.doc.id).toBe(id);
  act(() => w.current.split("x", 2, 3));
  expect(w.current.doc.blocks).toMatchObject([{ type: "heading", text: "A\n" }, { type: "paragraph", text: "C" }]);
  act(w.current.undo);
  expect(w.current.doc.blocks).toMatchObject([{ text: "A\r\nBC" }]);
  expect(w.current.dirty).toBe(false);
});

it("keeps a saved revision across failure, prevents an invalid edit, and restores the saved point in a single undo", async () => {
  const w = start();
  act(() => w.current.insert("paragraph"));
  act(() => w.current.rename("记录"));
  const original = w.current.doc;
  bridge.mockResolvedValueOnce({ id: original.id, name: original.name, revision });
  await act(() => w.current.save());
  expect(w.current.dirty).toBe(false);
  expect(bridge.mock.calls[0][1]).not.toHaveProperty("expectedRevision");
  act(() => w.current.rename("记录二"));
  bridge.mockRejectedValueOnce("文件被其他应用占用");
  await act(() => w.current.save());
  expect(w.current.doc.name).toBe("记录二");
  expect(w.current.problem).toContain("占用");
  expect(w.current.revision).toBe(revision);
  expect(w.current.dirty).toBe(true);
  act(w.current.undo);
  expect(w.current.doc).toBe(original);
  expect(w.current.dirty).toBe(false);
  act(() => w.current.pasteBlocks([{ type: "paragraph", id: "bad", text: "x\0y" }]));
  expect(w.current.doc).toBe(original);
  expect(w.current.problem).toContain("控制字符");
});

it("saves a new ID and preserves the media, body and previous library entry across a restyle", async () => {
  const w = start();
  bridge.mockResolvedValueOnce({ document: doc, revision });
  await act(async () => w.current.open(id));
  const original = w.current.doc;
  act(() => w.current.applyTemplate(templateSchema.parse(brief)));
  expect(w.current.doc.blocks).toBe(original.blocks);
  expect(w.current.labels.get("overview")).toBe("一、");
  act(w.current.undo);
  expect(w.current.doc).toBe(original);
  act(w.current.redo);
  bridge.mockImplementationOnce(async (_, args) => {
    const saved: Document = JSON.parse((args as { documentJson: string }).documentJson);
    return { id: saved.id, name: saved.name, revision };
  });
  await act(() => w.current.save("简报副本"));
  expect(w.current.doc.id).not.toBe(id);
  expect(w.current.doc.blocks).toEqual(sample.blocks);
  expect(w.current.doc.template).toEqual(brief);
  expect(w.current.history.past).toHaveLength(0);
  expect(w.current.dirty).toBe(false);
});

it("checks local files natively before admission, without saving paths or losing a draft on refusal", async () => {
  const w = start();
  const png = sample.blocks.find(b => b.type === "image")!;
  const bytes = Uint8Array.from(atob(png.data), c => c.charCodeAt(0));
  const file = new File([bytes], "synthetic.png", { type: "image/png" });
  await expect(readImage(new File(["<svg/>"], "s.svg", { type: "image/svg+xml" }))).rejects.toThrow("PNG");
  expect(bridge).not.toHaveBeenCalled();
  bridge.mockRejectedValueOnce("图片格式无效");
  await act(() => w.current.image(file));
  expect(w.current.problem).toContain("图片格式");
  expect(w.current.doc.blocks).toHaveLength(0);
  bridge.mockResolvedValueOnce({ width: 1024, height: 320 });
  await act(() => w.current.image(file));
  expect(w.current.doc.blocks[0]).toMatchObject({ data: png.data, mime: png.mime, caption: "" });
  expect(bridge).toHaveBeenLastCalledWith("validate_image", { data: png.data, mime: png.mime });
  expect(JSON.stringify(w.current.doc)).not.toContain("synthetic.png");
  act(w.current.undo);
  expect(w.current.doc.blocks).toHaveLength(0);
});
