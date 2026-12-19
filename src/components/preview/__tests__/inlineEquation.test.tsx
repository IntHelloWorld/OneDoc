// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocBlock, TextRun } from "../../../types/document";
import { odXmlToBlocks } from "../../../lib/odxml";
import { useAppStore } from "../../../store/useAppStore";
import { PagedPreview } from "../PagedPreview";

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../lib/tauri/runtime")>(),
  isTauriRuntime: () => false,
}));

const initial = useAppStore.getState();
const math = (text: string): TextRun => ({ text, math: "omml" });

function openBlock(block: DocBlock, kind: "od" | "md" = "od") {
  act(() => {
    useAppStore.getState().switchDocumentTemplate("academic-thesis");
    useAppStore.setState({
      activeFileKind: kind,
      activeFilePath: null,
      activeFileName: "equation." + kind,
      document: { ...initial.document, blocks: [block] },
      pendingDiff: null,
      selectedBlockIds: [],
      findReplaceOpen: false,
    });
  });
  const { container } = render(<PagedPreview />);
  const card = container.querySelector<HTMLElement>('[data-block-id="test"]')!;
  expect(card).toBeTruthy();
  return card;
}

afterEach(() => {
  cleanup();
  useAppStore.setState(initial, true);
});

describe("inline equation editing in the paged preview", () => {
  it("renders native MathML, edits one variable, keeps styles and spaces, and preserves both formulas via ODXML", () => {
    const source = "x=\\sqrt{b^{2}−4ac}";
    const runs = [
      { text: "  **literal**  " },
      { text: "标记", bold: true },
      math(source),
      math("\\frac{n_{i}^{2}}{\\root{3}{y}}"),
      { text: "    (2.1)" },
    ];
    const card = openBlock({ id: "test", type: "paragraph", runs });
    expect(card.querySelectorAll("math")).toHaveLength(2);
    for (const tag of ["msqrt", "msup", "mfrac", "msubsup", "mroot"]) {
      expect(card.querySelector(tag)).toBeTruthy();
    }
    fireEvent.doubleClick(card);
    const formula = screen.getByLabelText("公式 1") as HTMLTextAreaElement;
    expect(formula.value).toBe(source);
    fireEvent.change(formula, { target: { value: "x^" } });
    expect(screen.getByRole("alert").textContent).toContain("公式");
    expect((screen.getByText("完成编辑") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(formula, { key: "Enter", ctrlKey: true });
    expect(useAppStore.getState().document.blocks[0]).toMatchObject({ runs });
    const changed = source.replace("x", "y");
    fireEvent.change(formula, { target: { value: changed } });
    fireEvent.keyDown(formula, { key: "Enter", ctrlKey: true });
    expect(card.querySelector("math")?.getAttribute("aria-label")).toBe(changed);
    const expected = runs.map((run, i) => i === 2 ? math(changed) : run);
    const state = useAppStore.getState();
    expect(state.document.blocks[0]).toMatchObject({ runs: expected });
    expect(odXmlToBlocks(state.odDocXml).blocks[0]).toMatchObject({ runs: expected });
    act(() => useAppStore.getState().undo());
    expect(useAppStore.getState().document.blocks[0]).toMatchObject({ runs });
    act(() => useAppStore.getState().redo());
    expect(useAppStore.getState().document.blocks[0]).toMatchObject({ runs: expected });
  });

  it("keeps malformed source in the editor without overwriting the last good equation", () => {
    const runs = [math("x+1")];
    openBlock({ id: "test", type: "paragraph", runs });
    const invalid = '<od-doc version="1">\n<p><math>x^{</math></p>\n</od-doc>';
    act(() => {
      expect(useAppStore.getState().updateOdDocXml(invalid)).toBe(false);
    });
    const state = useAppStore.getState();
    expect(state.odDocXml).toBe(invalid);
    expect(state.odCorruptError).toContain("第 2 行");
    expect(state.document.blocks[0]).toMatchObject({ runs });
    act(() => {
      expect(useAppStore.getState().updateOdDocXml(invalid.replace("x^{", "x^{2}"))).toBe(true);
    });
    expect(useAppStore.getState().odCorruptError).toBeNull();
    expect(useAppStore.getState().document.blocks[0]).toMatchObject({ runs: [math("x^{2}")] });
  });

  it("appends to styled paragraphs without reparsing literal Markdown or changing text styles", () => {
    const runs = [{ text: "**plain**" }, { text: "after ", underline: true }];
    const card = openBlock({ id: "test", type: "paragraph", runs });
    fireEvent.doubleClick(card);
    fireEvent.click(screen.getByText("末尾添加公式"));
    fireEvent.click(screen.getByText("完成编辑"));
    expect(useAppStore.getState().document.blocks[0]).toMatchObject({ runs: [...runs, math("x^{2}")] });
  });

  it("cancels drafts, then edits just the list item holding a formula", () => {
    const items = [[{ text: "ordinary" }], [math("a<b&c"), { text: " after" }]];
    const card = openBlock({ id: "test", type: "list", ordered: true, items });
    expect(card.querySelector("math")?.textContent).toBe("a<b&c");
    fireEvent.doubleClick(card);
    const field = screen.getByLabelText("公式 1");
    fireEvent.change(field, { target: { value: "new" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(useAppStore.getState().document.blocks[0]).toMatchObject({ items });
    fireEvent.doubleClick(card);
    fireEvent.change(screen.getByLabelText("公式 1"), { target: { value: "k_{1}" } });
    fireEvent.click(screen.getByText("完成编辑"));
    const expected = [items[0], [math("k_{1}"), items[1][1]]];
    expect(odXmlToBlocks(useAppStore.getState().odDocXml).blocks[0]).toMatchObject({ items: expected });
  });

  it("converts only the selection into a formula, supports removal and shields formulas during replacement", () => {
    const card = openBlock({ id: "test", type: "paragraph", runs: [{ text: "x x^{2} x" }] });
    expect(card.querySelector("math")).toBeNull();
    fireEvent.doubleClick(card);
    const draft = card.querySelector("textarea")!;
    draft.setSelectionRange(2, 7);
    fireEvent.click(screen.getByText("插入公式"));
    expect((screen.getByLabelText("公式 1") as HTMLTextAreaElement).value).toBe("x^{2}");
    fireEvent.click(screen.getByText("完成编辑"));
    act(() => {
      expect(useAppStore.getState().replaceAllInDocument("x", "z")).toBe(2);
    });
    expect(useAppStore.getState().odDocXml).toContain("z <math>x^{2}</math> z");
    fireEvent.doubleClick(card);
    fireEvent.click(screen.getByLabelText("删除公式 1"));
    fireEvent.click(screen.getByText("完成编辑"));
    expect(useAppStore.getState().document.blocks[0]).toMatchObject({ runs: [{ text: "z  z" }] });
  });

  it("keeps the existing editor for formats that cannot store equations", () => {
    const card = openBlock({ id: "test", type: "paragraph", runs: [{ text: "x" }] }, "md");
    fireEvent.doubleClick(card);
    expect(card.querySelector("textarea")).toBeTruthy();
    expect(screen.queryByText("插入公式")).toBeNull();
  });
});
