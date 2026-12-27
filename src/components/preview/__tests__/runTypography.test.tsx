// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { odXmlToBlocks } from "../../../lib/odxml";
import { useAppStore } from "../../../store/useAppStore";
import type { DocBlock, RunTypography, TextRun } from "../../../types/document";
import { renderRuns } from "../InlineRenderers";
import { PagedPreview } from "../PagedPreview";

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../lib/tauri/runtime")>(),
  isTauriRuntime: () => false,
}));

const state = useAppStore.getState;
const initial = state();
const paragraph = (runs: TextRun[]): DocBlock => ({ type: "paragraph", id: "p1", runs });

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
    const click = (name: string) => fireEvent.click(ui.getByRole("button", { name }));
    const open = (start: number, end: number) => {
      input.setSelectionRange(start, end);
      click("字体与间距");
    };
    const field = (label: string) => ui.getByLabelText(label) as HTMLInputElement | HTMLSelectElement;
    const set = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
    return { ui, input, click, open, field, set };
  };
  return { card, edit };
}

afterEach(() => {
  cleanup();
  useAppStore.setState(initial, true);
});

describe("local typography in native OD text", () => {
  it("keeps independent script emphasis through edits, font reset, undo and redo", () => {
    const original = paragraph([{text:"A",bold:false,typography:{ascii:"Arial",boldCs:"on",highlight:"none"}}]);
    const {edit} = setup(original);
    const change = edit();
    change.open(0,1);
    expect(change.field("复杂文字加粗").value).toBe("on");
    change.set("复杂文字加粗","inherit");
    change.set("复杂文字斜体","off");
    change.click("应用到选区");
    change.click("完成编辑");
    const beforeReset = state().document.blocks;
    const reset = edit();
    reset.open(0,1);
    reset.click("清除选区字体设置");
    reset.click("完成编辑");
    const expected = paragraph([{text:"A",bold:false,typography:{boldCs:"inherit",italicCs:"off",highlight:"none"}}]);
    expect(state().document.blocks).toStrictEqual([expected]);
    expect(odXmlToBlocks(state().odDocXml).blocks).toStrictEqual([expected]);
    act(() => state().undo());
    expect(state().document.blocks).toStrictEqual(beforeReset);
    act(() => state().redo());
    expect(state().document.blocks).toStrictEqual([expected]);
  });

  it("keeps a highlight reset independent of clearing the selection's fonts", () => {
    const original = paragraph([{ text:"A" }, { text:"B", typography:{ascii:"Arial",highlight:"none"} }]);
    const {edit} = setup(original);
    const fonts = edit();
    fonts.open(1, 2);
    expect(fonts.field("文字高亮").value).toBe("none");
    fonts.click("清除选区字体设置");
    fonts.click("完成编辑");
    const reset = paragraph([{text:"A"}, {text:"B", typography:{highlight:"none"}}]);
    expect(state().document.blocks).toStrictEqual([reset]);
    const restore = edit();
    restore.open(1, 2);
    restore.set("文字高亮", "");
    restore.click("应用到选区");
    restore.click("完成编辑");
    expect(state().document.blocks).toStrictEqual([paragraph([{text:"AB"}])]);
    act(() => state().undo());
    expect(state().document.blocks).toStrictEqual([reset]);
    expect(odXmlToBlocks(state().odDocXml).blocks).toStrictEqual([reset]);
  });

  it("honors emphasis resets in an emphasized paragraph", () => {
    const runs = [{ text: "Inherit" }, { text: "Reset", bold: false, italic: false }];
    const ui = render(<p style={{ fontWeight: 700, fontStyle: "italic" }}>{renderRuns(runs)}</p>);
    expect(ui.getByText("Inherit").style.fontWeight).toBe("");
    expect(ui.getByText("Reset").style.fontWeight).toBe("400");
    expect(ui.getByText("Reset").style.fontStyle).toBe("normal");
  });

  it("edits a whitespace-only selection, rejects lossy Markdown and supports save, undo, redo and reset", () => {
    const original = paragraph([{ text: "A   B", underline: true }]);
    const { edit, card } = setup(original);
    const first = edit();
    first.open(1, 4);
    first.set("西文字体 (ASCII)", "Arial");
    first.set("扩展西文字体 (hAnsi)", "Times New Roman");
    first.set("东亚字体", "宋体");
    first.set("字体提示", "eastAsia");
    first.set("字号 (磅)", "12.5");
    first.set("字间距 (磅)", "-0.15");
    first.set("对齐文档网格", "false");
    first.click("应用到选区");
    expect(first.input.value).toBe("A   B");
    expect(first.input.selectionStart).toBe(1);
    expect(first.input.selectionEnd).toBe(4);
    const preview = first.ui.getByLabelText("段落文字预览");
    const styledSpace = preview.querySelectorAll("span")[1];
    expect(styledSpace.textContent).toBe("   ");
    expect(styledSpace.style.fontFamily).toContain("Arial");
    expect(styledSpace.style.fontSize).toBe("12.5pt");
    expect(styledSpace.style.letterSpacing).toBe("-0.15pt");
    expect(styledSpace.style.whiteSpace).toBe("pre-wrap");
    first.click("编辑 Markdown");
    expect(first.ui.getByRole("alert").textContent).toContain("Markdown");
    expect(first.ui.queryByText("返回文字编辑")).toBeNull();
    expect(state().document.blocks).toStrictEqual([original]);
    first.click("完成编辑");
    const typography: RunTypography = {
      ascii: "Arial", hAnsi: "Times New Roman", eastAsia: "宋体",
      hint: "eastAsia", sizeHalfPt: 25, spacingTwips: -3, snapToGrid: false,
    };
    const expected = paragraph([
      { text: "A", underline: true }, { text: "   ", underline: true, typography }, { text: "B", underline: true },
    ]);
    expect(state().document.blocks).toStrictEqual([expected]);
    expect(odXmlToBlocks(state().odDocXml).blocks).toStrictEqual([expected]);
    expect(card().querySelectorAll("p span")[1].textContent).toBe("   ");
    act(() => state().undo());
    expect(state().document.blocks).toStrictEqual([original]);
    act(() => state().redo());
    expect(state().document.blocks).toStrictEqual([expected]);
    const reset = edit();
    reset.open(1, 4);
    expect(reset.field("西文字体 (ASCII)").value).toBe("Arial");
    expect(reset.field("对齐文档网格").value).toBe("false");
    expect(reset.field("字间距 (磅)").value).toBe("-0.15");
    reset.click("清除选区字体设置");
    reset.click("完成编辑");
    expect(state().document.blocks).toStrictEqual([original]);
  });

  it("preserves mixed fonts and marks on a heading, including full Unicode scalars and zero spacing", () => {
    const original: DocBlock = {
      type: "heading", id: "s1", level: 1, numbered: false, text: "😀Aé中",
      runs: [
        { text: "😀A", bold: true, typography: { ascii: "Arial", snapToGrid: true } },
        { text: "é中", italic: true, typography: { hAnsi: "Georgia", eastAsia: "黑体" } },
      ],
    };
    const { edit, card } = setup(original);
    const draft = edit();
    draft.open(1, 5);
    expect(draft.field("西文字体 (ASCII)").getAttribute("placeholder")).toBe("保留混合设置");
    draft.set("字间距 (磅)", "0");
    draft.click("应用到选区");
    const preview = draft.ui.getByLabelText("标题文字预览");
    expect(within(preview).getByText("A").style.fontFamily).toContain("Arial");
    expect(within(preview).getByText("é").style.fontFamily).toContain("Georgia");
    expect(within(preview).getByText("中").style.fontFamily).toContain("黑体");
    draft.click("完成编辑");
    expect(state().document.blocks).toStrictEqual([{
      ...original,
      runs: original.runs!.map(run => ({ ...run, typography: { ...run.typography, spacingTwips: 0 } })),
    }]);
    expect(card().textContent).toContain("😀Aé中");
    const reset = edit();
    reset.open(2, 3);
    reset.set("西文字体 (ASCII)", "");
    reset.click("应用到选区");
    reset.click("完成编辑");
    expect(state().document.blocks[0]).toMatchObject({
      runs: [
        { text: "😀", typography: { ascii: "Arial" } },
        { text: "A", bold: true, typography: { snapToGrid: true, spacingTwips: 0 } },
        { text: "é中", typography: { eastAsia: "黑体", hAnsi: "Georgia" } },
      ],
    });
    expect(state().odDocXml).toContain('<span spacing-twips="0" snap-to-grid="true">A</span>');
  });

  it("requires a selection, reports invalid values and leaves cancellation harmless", () => {
    const original = paragraph([{ text: "literal **text**" }]);
    const { edit } = setup(original);
    const draft = edit();
    draft.open(0, 0);
    expect(draft.ui.getByRole("status").textContent).toContain("选中");
    draft.open(0, 7);
    for (const [label, value] of [["东亚字体", " 宋体"], ["字号 (磅)", "10.25"], ["字间距 (磅)", "0.01"]]) {
      draft.set(label, value);
      draft.click("应用到选区");
      expect(draft.ui.getByRole("alert").textContent).toContain(label);
      draft.set(label, "");
    }
    draft.set("东亚字体", "宋体");
    draft.click("应用到选区");
    draft.click("取消");
    expect(state().document.blocks).toStrictEqual([original]);
  });

  it.each(["txt", "md"] as const)("does not expose OD-only settings in %s", kind => {
    const { edit } = setup(paragraph([{ text: "abc" }]), kind);
    expect(edit().ui.queryByText("字体与间距")).toBeNull();
  });

  it.each(["txt", "md", "welcome"] as const)("rejects lossy agent proposals and snippets before changing %s history", kind => {
    const blocks = [paragraph([{ text: "A", typography: { ascii: "Arial" } }])];
    useAppStore.setState({ activeFileKind: kind, document: { ...initial.document, blocks: [] } });
    const before = state();
    expect(state().applyAgentProposal("Format", blocks)).toContain(".od");
    expect(state().insertTemplateSnippet({ id: "x", title: "Format", blocks })).toBe(false);
    expect(state().document).toBe(before.document);
    expect(state().pendingDiff).toBe(before.pendingDiff);
    expect(state().undoStack).toBe(before.undoStack);
  });

  it("accepts typography-only changes through native proposals, including undo and redo", () => {
    const plain = paragraph([{ text: "A" }]);
    const styled = paragraph([{ text: "A", typography: { ascii: "Arial" } }]);
    useAppStore.setState({ activeFileKind: "od", document: { ...initial.document, blocks: [plain] } });
    expect(state().applyAgentProposal("Format", [styled])).toBeNull();
    expect(state().pendingDiff?.entries[0].kind).toBe("modified");
    state().acceptAllDiffs();
    expect(state().document.blocks).toEqual([styled]);
    state().undo();
    expect(state().document.blocks).toEqual([plain]);
    state().redo();
    expect(state().document.blocks).toEqual([styled]);
  });
});

it("highlights across script boundaries on both sides of an equation", () => {
  const runs: TextRun[] = [
    { text: "A中", typography: { ascii: "Arial", eastAsia: "宋体" } },
    { text: "x", math: "omml" },
    { text: "A" }, { text: "中", italic: true },
  ];
  const highlight = { query: "A中", isActiveBlock: true, caseSensitive: true };
  const ui = render(<p>{renderRuns(runs, highlight)}</p>);
  expect(Array.from(ui.container.querySelectorAll("mark"), m => m.textContent)).toEqual(["A中", "A中"]);
  expect(ui.container.querySelector("math")?.getAttribute("aria-label")).toBe("x");
  ui.rerender(<p>{renderRuns(runs, { ...highlight, query: "中A" })}</p>);
  expect(ui.container.querySelector("mark")).toBeNull();
});
