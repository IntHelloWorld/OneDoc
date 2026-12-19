// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { odXmlToBlocks } from "../../../lib/odxml";
import { useAppStore } from "../../../store/useAppStore";
import type { DocBlock, TextRun } from "../../../types/document";
import { PagedPreview } from "../PagedPreview";

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../lib/tauri/runtime")>(),
  isTauriRuntime: () => false,
}));

const state = useAppStore.getState;
const initial = state();
const raised = (text: string): TextRun => ({ text, superscript: true });
const paragraph = (runs: TextRun[]): DocBlock => ({ type: "paragraph", id: "p1", runs, indent: false });

function setup(block: DocBlock, kind: "od" | "md" | "txt" = "od") {
  useAppStore.setState({
    activeFileKind: kind,
    activeFileName: "test." + kind,
    document: { ...initial.document, blocks: [block] },
    selectedBlockIds: [],
    pendingDiff: null,
  });
  const { container } = render(<PagedPreview />);
  const card = () => container.querySelector<HTMLElement>('[data-block-id="' + block.id + '"]')!;
  const edit = () => {
    fireEvent.doubleClick(card());
    const ui = within(card());
    const input = ui.getByRole("textbox") as HTMLTextAreaElement;
    const toggle = (start: number, end: number) => {
      input.setSelectionRange(start, end);
      fireEvent.click(ui.getByRole("button", { name: "上标" }));
    };
    const save = () => fireEvent.click(ui.getByText("完成编辑"));
    return { ui, input, toggle, save };
  };
  return { card, edit };
}

afterEach(() => {
  cleanup();
  useAppStore.setState(initial, true);
});

describe("superscript editing on the paper canvas", () => {
  it("raises three groups, previews, saves, undoes, redoes, edits one exponent and removes another", () => {
    const original = paragraph([{ text: "m12 cm3 x4 end" }]);
    const { card, edit } = setup(original);
    const first = edit();
    first.toggle(1, 2);
    first.toggle(2, 3);
    first.toggle(6, 7);
    first.toggle(9, 10);
    expect(first.input.value).toBe("m12 cm3 x4 end");
    expect(first.ui.getByLabelText("段落文字预览").querySelectorAll("sup")).toHaveLength(3);
    expect(state().document.blocks).toEqual([original]);
    first.save();
    const styled = paragraph([
      { text: "m" }, raised("12"), { text: " cm" }, raised("3"),
      { text: " x" }, raised("4"), { text: " end" },
    ]);
    expect(state().document.blocks).toStrictEqual([styled]);
    expect(card().querySelectorAll("sup")).toHaveLength(3);
    act(() => state().undo());
    expect(state().document.blocks).toEqual([original]);
    act(() => state().redo());
    expect(state().document.blocks).toStrictEqual([styled]);
    const next = edit();
    next.toggle(6, 7);
    next.input.setSelectionRange(9, 10);
    fireEvent(next.input, new InputEvent("beforeinput", { bubbles: true }));
    fireEvent.input(next.input, { target: { value: "m12 cm3 x5 end", selectionStart: 10, selectionEnd: 10 } });
    fireEvent.keyDown(next.input, { key: "Enter", ctrlKey: true });
    expect(odXmlToBlocks(state().odDocXml).blocks).toStrictEqual([paragraph([
      { text: "m" }, raised("12"), { text: " cm3 x" }, raised("5"), { text: " end" },
    ])]);
    act(() => state().undo());
    expect(state().document.blocks).toStrictEqual([styled]);
  });

  it("leaves literal markup and adjacent formatting intact across a mixed selection and cancellation", () => {
    const runs = [{ text: "**A**" }, { text: "2", bold: true }, { text: "3", italic: true }, { text: "!" }];
    const { edit } = setup(paragraph(runs));
    const draft = edit();
    draft.toggle(5, 7);
    fireEvent.click(draft.ui.getByText("编辑 Markdown"));
    expect(draft.ui.getByRole("alert").textContent).toContain("Markdown");
    expect(draft.input.value).toBe("**A**23!");
    draft.save();
    expect(state().odDocXml).toContain("**A**<b><sup>2</sup></b><i><sup>3</sup></i>!");
    const canceled = edit();
    canceled.toggle(5, 7);
    fireEvent.keyDown(canceled.input, { key: "Escape" });
    expect(state().odDocXml).toContain("<sup>2</sup>");
    const remove = edit();
    remove.toggle(5, 7);
    remove.save();
    expect(state().document.blocks).toStrictEqual([paragraph(runs)]);
  });

  it("retains the Markdown editor and keeps an appended equation separate from a raised run", () => {
    const { edit } = setup(paragraph([{ text: "m" }, raised("2")]));
    const { ui, input, save } = edit();
    fireEvent.click(ui.getByText("编辑 Markdown"));
    expect(input.value).toBe("m<sup>2</sup>");
    fireEvent.change(input, { target: { value: "m<sup>**3**</sup>" } });
    fireEvent.click(ui.getByText("返回文字编辑"));
    expect(input.value).toBe("m3");
    fireEvent.click(ui.getByText("末尾添加公式"));
    save();
    expect(state().odDocXml).toContain("m<b><sup>3</sup></b><math>x^{2}</math>");
  });

  it("wraps and unwraps the selected Markdown source in a Markdown document", () => {
    const { edit } = setup(paragraph([{ text: "x2" }]), "md");
    const { toggle, input, save } = edit();
    toggle(1, 2);
    expect(input.value).toBe("x<sup>2</sup>");
    toggle(6, 7);
    expect(input.value).toBe("x2");
    toggle(1, 2);
    save();
    expect(state().rawText).toContain("x<sup>2</sup>");
  });

  it("keeps literal sup and Markdown characters in plain text files", () => {
    const text = "See <sup>2</sup> and **literal**";
    const { edit } = setup(paragraph([{ text }]), "txt");
    const { input, ui, save } = edit();
    expect(input.value).toBe(text);
    expect(ui.queryByRole("button", { name: "上标" })).toBeNull();
    input.setSelectionRange(0, 3);
    fireEvent.keyDown(input, { key: "b", ctrlKey: true });
    expect(input.value).toBe(text);
    fireEvent.change(input, { target: { value: text + "!" } });
    save();
    expect(state().rawText.trim()).toBe(text + "!");
    expect(state().document.blocks[0]).toMatchObject({ runs: [{ text: text + "!" }] });
  });

  it("keeps legacy Markdown in plain table text without raising escaped tags", () => {
    const { card } = setup({
      type: "table", id: "t1", headers: ["**name**"], rows: [["*value* <u>unit</u> <sup>2</sup>"]],
    });
    expect(card().querySelector("th")?.textContent).toBe("name");
    expect(card().querySelector("td")?.textContent).toBe("value unit <sup>2</sup>");
    expect(card().querySelector("td sup")).toBeNull();
    expect(card().querySelector<HTMLElement>("td span")?.style.fontStyle).toBe("italic");
  });

  it("keeps escaped tags literal in plain table cells and renders raised text in rich cells", () => {
    const { card } = setup({
      type: "table", id: "t1", headers: ["<sup>2</sup>"], rows: [["3"]], rowRuns: [[[raised("3")]]],
    });
    expect(card().querySelector("th")?.textContent).toBe("<sup>2</sup>");
    expect(card().querySelector("th sup")).toBeNull();
    expect(card().querySelector("td sup")?.textContent).toBe("3");
  });
});
