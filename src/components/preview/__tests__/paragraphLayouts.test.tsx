// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { odXmlToBlocks } from "../../../lib/odxml";
import { useAppStore } from "../../../store/useAppStore";
import type { DocBlock } from "../../../types/document";
import type { ParagraphLayout } from "../../../types/layouts";
import { PagedPreview } from "../PagedPreview";

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../lib/tauri/runtime")>(),
  isTauriRuntime: () => false,
}));

const state = useAppStore.getState;
const initial = state();
const layout: ParagraphLayout = {
  id: "eq", name: "公式行", line: { rule: "exact", value: 420 }, firstLineChars: 0,
  beforeTwips: 0, align: "center", mark: { sizeHalfPt: 19 },
};
const style = { ...initial.effectiveStyle, paragraphLayouts: [layout] };
const paragraph: Extract<DocBlock, { type: "paragraph" }> = {
  type: "paragraph", id: "p1", indent: true, align: "right", runs: [{ text: "甲", bold: true }],
};
const math = { ...paragraph, runs: [{ text: "x^{2}", math: "omml" as const }] };

function setup(block: DocBlock, kind: "od" | "md" | "txt" = "od") {
  useAppStore.setState({
    activeFileKind: kind, activeFileName: "layout." + kind,
    document: { ...initial.document, blocks: [block, { ...paragraph, id: "p2" }] },
    effectiveStyle: style, templateSnapshot: style, selectedBlockIds: [], pendingDiff: null,
  });
  const { container } = render(<PagedPreview />);
  const card = () => container.querySelector<HTMLElement>('[data-block-id="p1"]')!;
  const edit = () => {
    fireEvent.doubleClick(card());
    return within(card());
  };
  const assign = (value: string) => {
    const ui = edit();
    fireEvent.change(ui.getByLabelText("段落版式"), { target: { value } });
    fireEvent.click(ui.getByText("完成编辑"));
  };
  return { card, edit, assign };
}

afterEach(() => {
  cleanup();
  useAppStore.setState(initial, true);
});

describe("explicit paragraph assignments", () => {
  it("assigns, undoes and clears a page break layout without offering a text editor", () => {
    const page = { type: "page_break", id: "p1" } as const;
    const { assign, card, edit } = setup(page);
    const before = state().document.blocks;
    const ui = edit();
    expect(ui.queryByRole("textbox")).toBeNull();
    fireEvent.change(ui.getByLabelText("段落版式"), { target: { value: layout.id } });
    fireEvent.keyDown(ui.getByRole("combobox"), { ctrlKey: true, key: "Enter" });
    const styled = { ...page, layoutRef: layout.id };
    expect(state().document.blocks).toStrictEqual([styled, before[1]]);
    expect(state().odDocXml).toContain('<od-page-break layoutRef="eq" />');
    const marker = within(card()).getByText("分页符 · 公式行");
    expect(marker.parentElement?.style.lineHeight).toBe("21pt");
    expect(marker.parentElement?.style.fontSize).toBe("9.5pt");
    act(() => state().undo());
    expect(state().document.blocks).toStrictEqual(before);
    act(() => state().redo());
    expect(state().document.blocks[0]).toStrictEqual(styled);
    assign("");
    expect(state().document.blocks).toStrictEqual(before);
    expect(state().odDocXml).toContain("<od-page-break />");
  });

  it("requires repair of a missing break layout and blocks an edit after the target changes", () => {
    const page = { type: "page_break", id: "p1", layoutRef: "missing" } as const;
    const { edit, card } = setup(page);
    expect(within(card()).getByRole("alert").textContent).toContain("missing");
    const ui = edit();
    expect((ui.getByText("完成编辑") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(ui.getByLabelText("段落版式"), { target: { value: layout.id } });
    const replacement = { type: "page_break", id: "p1" } as const;
    act(() => useAppStore.setState({ document: { ...state().document, blocks: [replacement] } }));
    expect(ui.getByRole("alert").textContent).toContain("分页符已变更");
    expect(ui.queryByText("完成编辑")).toBeNull();
    fireEvent.click(ui.getByText("取消"));
    expect(state().document.blocks[0]).toBe(replacement);
  });

  it.each(["txt", "md"] as const)("does not edit page break layouts in %s", kind => {
    const ui = setup({ type: "page_break", id: "p1" }, kind).edit();
    expect(ui.queryByLabelText("段落版式")).toBeNull();
    expect(ui.queryByText("完成编辑")).toBeNull();
  });

  it("assigns only the chosen paragraph and restores direct alignment, indentation and runs after reset", () => {
    const { assign, card } = setup(paragraph);
    const before = state().document;
    assign("eq");
    const styled = { ...paragraph, layoutRef: "eq" };
    expect(state().document.blocks).toStrictEqual([styled, before.blocks[1]]);
    expect(odXmlToBlocks(state().odDocXml).blocks[0]).toStrictEqual(styled);
    const preview = card().querySelector("p")!;
    expect(preview.style.textAlign).toBe("center");
    expect(preview.style.lineHeight).toBe("21pt");
    expect(preview.style.fontSize).toBe(style.typography.body.sizePt + "pt");
    act(() => state().undo());
    expect(state().document.blocks).toStrictEqual(before.blocks);
    act(() => state().redo());
    expect(state().document.blocks[0]).toStrictEqual(styled);
    assign("");
    expect(state().document.blocks).toStrictEqual(before.blocks);
    expect(state().odDocXml).not.toContain("layoutRef");
    expect(card().querySelector("p")?.style.textAlign).toBe("right");
  });

  it("gives the blank paragraph a line box sized by its mark and keeps it editable", () => {
    const blank = { ...paragraph, runs: [{ text: "" }] };
    const { assign, card } = setup(blank);
    assign("eq");
    expect(state().document.blocks[0]).toStrictEqual({ ...blank, layoutRef: "eq" });
    expect(card().querySelector("p")?.style.fontSize).toBe("9.5pt");
    expect(state().odDocXml).toContain('layoutRef="eq"></p>');
    assign("");
    expect(state().document.blocks[0]).toStrictEqual(blank);
  });

  it("sets exact leading in the separate equation editor without rewriting the formula", () => {
    const { assign, edit } = setup(math);
    assign("eq");
    expect(state().odDocXml).toContain('layoutRef="eq"><math>x^{2}</math></p>');
    const ui = edit();
    expect((ui.getByLabelText("段落版式") as HTMLSelectElement).value).toBe("eq");
    fireEvent.change(ui.getByLabelText("段落版式"), { target: { value: "" } });
    fireEvent.click(ui.getByText("取消"));
    expect(state().document.blocks[0]).toStrictEqual({ ...math, layoutRef: "eq" });
  });

  it.each([paragraph, math])("retains unresolved references until the author repairs them", block => {
    const { edit, card } = setup({ ...block, layoutRef: "missing" });
    expect(within(card()).getByRole("alert").textContent).toContain("missing");
    const ui = edit();
    expect((ui.getByText("完成编辑") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(ui.getByRole("textbox"), { ctrlKey: true, key: "Enter" });
    expect(state().document.blocks[0]).toMatchObject({ layoutRef: "missing" });
    fireEvent.change(ui.getByLabelText("段落版式"), { target: { value: "" } });
    fireEvent.click(ui.getByText("完成编辑"));
    expect(state().document.blocks[0]).toStrictEqual(block);
  });

  it.each(["txt", "md"] as const)("does not offer paragraph layouts in %s", kind => {
    expect(setup(paragraph, kind).edit().queryByLabelText("段落版式")).toBeNull();
  });
});
