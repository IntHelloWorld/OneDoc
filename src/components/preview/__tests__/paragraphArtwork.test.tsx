// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { odXmlToBlocks } from "../../../lib/odxml";
import { useAppStore } from "../../../store/useAppStore";
import type { ParagraphArtwork } from "../../../types/artwork";
import type { DocBlock } from "../../../types/document";
import { PagedPreview } from "../PagedPreview";

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../lib/tauri/runtime")>(),
  isTauriRuntime: () => false,
}));

type Paragraph = Extract<DocBlock, { type: "paragraph" }>;
const initial = useAppStore.getState();
const empty: Paragraph = { id: "art", type: "paragraph", runs: [{ text: "" }] };
const wrap: ParagraphArtwork = {
  kind: "wrap",
  shapes: [{ xEmu: -12, yEmu: 31, widthEmu: 1250, heightEmu: 123, zIndex: 7 }],
};
const inline: ParagraphArtwork = {
  kind: "inline", widthEmu: 1, heightEmu: 20116799,
  display: {
    width: 160, height: 90, unitsPerInch: 96,
    commands: [{ op: "rectangle", rect: [2, 3, 60, 40] }],
  },
};

// Standalone placeable metafile with a single rectangle.
function drawing(units = 96): File {
  const place = [0xcdd7, 0x9ac6, 0, 0, 0, 160, 90, units, 0, 0];
  const body = [
    5, 0, 0x020b, 0, 0, 5, 0, 0x020c, 90, 160,
    7, 0, 0x041b, 40, 60, 3, 2, 3, 0, 0,
  ];
  const header = [1, 9, 0x0300, body.length + 9, 0, 0, 7, 0, 0];
  const words = [...place, place.reduce((a, b) => a ^ b), ...header, ...body];
  const bytes = new ArrayBuffer(words.length * 2);
  const view = new DataView(bytes);
  words.forEach((word, i) => view.setUint16(i * 2, word, true));
  return new File([bytes], "standalone.WMF");
}

function editor(block: Paragraph = empty, kind: "od" | "md" | "txt" = "od", others: Paragraph[] = []) {
  act(() => {
    useAppStore.getState().switchDocumentTemplate("academic-thesis");
    useAppStore.setState({
      activeFileKind: kind,
      activeFilePath: null,
      activeFileName: "drawing." + kind,
      document: { ...initial.document, blocks: [block, ...others] },
      pendingDiff: null,
      selectedBlockIds: [],
      findReplaceOpen: false,
      odAssets: {},
    });
  });
  const { container } = render(<PagedPreview />);
  const card = container.querySelector<HTMLElement>('[data-block-id="art"]')!;
  fireEvent.doubleClick(card);
  return card;
}

const picker = () => screen.queryByLabelText("选择静态绘图文件") as HTMLInputElement | null;
const width = () => screen.getByLabelText("绘图宽度（磅）") as HTMLInputElement;
const height = () => screen.getByLabelText("绘图高度（磅）") as HTMLInputElement;
const save = () => screen.getByText("完成编辑") as HTMLButtonElement;
const paragraph = () => useAppStore.getState().document.blocks[0];

async function select(file: File) {
  await act(async () => { fireEvent.change(picker()!, { target: { files: [file] } }); });
}

afterEach(() => {
  cleanup();
  useAppStore.setState(initial, true);
});

describe("static artwork in paragraph editing", () => {
  it("converts the selected file to commands, edits point dimensions, and round-trips without assets", async () => {
    const card = editor();
    expect(picker()?.accept).toBe(".wmf");
    await select(drawing());
    expect(width().value).toBe("120");
    expect(height().value).toBe("67.5");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText("插入公式")).toBeNull();
    for (const value of ["", "0", "1584.1"]) {
      fireEvent.change(width(), { target: { value } });
      expect(save().disabled).toBe(true);
      expect(screen.getByRole("alert").textContent).toContain("1584");
      fireEvent.keyDown(width(), { key: "Enter", ctrlKey: true });
      expect(paragraph()).toBe(empty);
    }
    fireEvent.change(width(), { target: { value: "50.25" } });
    fireEvent.change(height(), { target: { value: "70" } });
    fireEvent.keyDown(width(), { key: "Enter", ctrlKey: true });
    const artwork = { ...inline, widthEmu: 638175, heightEmu: 889000 };
    expect(paragraph()).toEqual({ ...empty, artwork });
    expect(screen.getByRole("img", { name: "静态绘图 · 50.25 × 70 磅" })).toBeTruthy();
    expect(card.querySelector("object,embed,img,iframe,canvas")).toBeNull();
    const { odDocXml, odAssets } = useAppStore.getState();
    expect(odDocXml).not.toMatch(/standalone|base64|\.wmf/i);
    expect(odAssets).toEqual({});
    expect(odXmlToBlocks(odDocXml).blocks[0]).toMatchObject({ artwork });
    act(() => useAppStore.getState().undo());
    expect(paragraph()).not.toHaveProperty("artwork");
    act(() => useAppStore.getState().redo());
    expect(paragraph()).toMatchObject({ artwork });
  });

  it("round-trips precise EMUs, replaces the display, then removes it before adding text", async () => {
    const card = editor({ ...empty, artwork: inline });
    fireEvent.click(save());
    expect(paragraph()).toMatchObject({ artwork: inline });
    fireEvent.doubleClick(card);
    await select(drawing(144));
    expect(width().value).toBe("80");
    expect(height().value).toBe("45");
    fireEvent.click(save());
    expect(paragraph()).toMatchObject({
      artwork: { widthEmu: 1016000, heightEmu: 571500, display: { unitsPerInch: 144 } },
    });
    fireEvent.doubleClick(card);
    fireEvent.click(screen.getByText("移除绘图"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "new text" } });
    fireEvent.click(save());
    expect(paragraph()).toEqual({ ...empty, runs: [{ text: "new text" }] });
    expect(useAppStore.getState().odDocXml).not.toContain("artwork=");
  });

  it("checks size and extension before reading, rejects disguised files, and keeps the original", async () => {
    const original = { ...empty, artwork: inline };
    editor(original);
    for (const file of [
      new File(["PK"], "drawing.docx"),
      new File([new ArrayBuffer(256 * 1024 + 1)], "large.wmf"),
      new File([], "empty.wmf"),
    ]) {
      const read = vi.spyOn(file, "arrayBuffer");
      await select(file);
      expect(read).not.toHaveBeenCalled();
      expect(screen.getByRole("alert").textContent).toContain("无法导入绘图");
      expect(save().disabled).toBe(true);
    }
    await select(new File(["PK\u0003\u0004", new ArrayBuffer(80)], "package.wmf"));
    expect(screen.getByRole("alert").textContent).toContain("WMF");
    fireEvent.click(screen.getByText("关闭提示"));
    await select(drawing());
    fireEvent.keyDown(height(), { key: "Escape" });
    expect(paragraph()).toBe(original);
  });

  it("keeps the draft open if adding another drawing would exceed the document limit", async () => {
    const others = Array.from({ length: 8 }, (_, i) => ({ ...empty, id: "other" + i, artwork: inline }));
    editor(empty, "od", others);
    await select(drawing());
    fireEvent.click(save());
    expect(useAppStore.getState().toast?.text).toContain("数量超限");
    expect(width().value).toBe("120");
    expect(paragraph()).toBe(empty);
  });

  it("locks editing during a read and ignores its result after cancellation", async () => {
    const card = editor();
    const file = drawing();
    const bytes = await file.arrayBuffer();
    let finish!: (result: ArrayBuffer) => void;
    vi.spyOn(file, "arrayBuffer").mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await select(file);
    expect(save().disabled).toBe(true);
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByText("取消"));
    fireEvent.doubleClick(card);
    await act(async () => finish(bytes));
    expect(screen.queryByLabelText("绘图宽度（磅）")).toBeNull();
    expect(paragraph()).toBe(empty);
  });

  it("prevents a pending edit from overwriting a newer version of the same paragraph", async () => {
    editor();
    await select(drawing());
    const updated = { ...empty, runs: [{ text: "newer content" }] };
    act(() => {
      useAppStore.setState({ document: { ...initial.document, blocks: [updated] } });
    });
    expect(screen.getByRole("alert").textContent).toContain("段落已更新");
    expect(save().disabled).toBe(true);
    fireEvent.keyDown(width(), { key: "Enter", ctrlKey: true });
    expect(paragraph()).toBe(updated);
  });

  it("keeps transparent shapes through text and math edits until explicitly removed", () => {
    const card = editor({ ...empty, artwork: wrap });
    expect(picker()).toBeNull();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "text" } });
    fireEvent.click(save());
    expect(paragraph()).toMatchObject({ artwork: wrap, runs: [{ text: "text" }] });
    expect(card.textContent).toContain("上下绕排");
    fireEvent.doubleClick(card);
    fireEvent.click(screen.getByText("插入公式"));
    fireEvent.click(save());
    expect(paragraph()).toMatchObject({ artwork: wrap });
    expect(odXmlToBlocks(useAppStore.getState().odDocXml).blocks[0]).toMatchObject({ artwork: wrap });
    fireEvent.doubleClick(card);
    fireEvent.click(screen.getByText("移除绕排"));
    fireEvent.click(save());
    expect(paragraph()).not.toHaveProperty("artwork");
  });

  it.each(["md", "txt"] as const)("never offers the picker in %s", kind => {
    editor(empty, kind);
    expect(picker()).toBeNull();
  });

  it("requires a truly empty paragraph, including spaces", () => {
    editor({ ...empty, runs: [{ text: " " }] });
    expect(picker()).toBeNull();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "" } });
    expect(picker()).toBeTruthy();
  });
});
