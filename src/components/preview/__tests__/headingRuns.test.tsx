// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { odXmlToBlocks } from "../../../lib/odxml";
import type { Heading } from "../../../lib/style/headingLayouts";
import { useAppStore } from "../../../store/useAppStore";
import { BlockContent } from "../BlockContent";
import { PagedPreview } from "../PagedPreview";
import { applyInlineEditToDocument, getInitialImageEditDraft } from "../previewHelpers";

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../lib/tauri/runtime")>(),
  isTauriRuntime: () => false,
}));

const state = useAppStore.getState;
const initial = state();
const heading: Heading = { type: "heading", id: "s1", level: 1, text: "要求 A*18*" };
const styled: Heading = {
  ...heading, runs: [{ text: "要求 " }, { text: "A*18*", italic: true }],
};
const style = {
  ...initial.effectiveStyle,
  numbering: { ...initial.effectiveStyle.numbering, enabled: false },
};

function setup(block: Heading) {
  useAppStore.setState({
    activeFileKind: "od",
    activeFileName: "heading.od",
    document: { ...initial.document, blocks: [block] },
    effectiveStyle: style,
    selectedBlockIds: [],
    pendingDiff: null,
  });
  const { container } = render(<PagedPreview />);
  return () => {
    const element = container.querySelector<HTMLElement>('[data-block-id="s1"]')!;
    fireEvent.doubleClick(element);
    const card = within(element);
    return { card, input: card.getByRole("textbox") as HTMLTextAreaElement };
  };
}

afterEach(() => {
  cleanup();
  useAppStore.setState(initial, true);
});

describe("editable heading text styles", () => {
  it("formats only the selected text and keeps literal punctuation, undo and renames", () => {
    const open = setup(heading);
    const { card, input } = open();
    input.setSelectionRange(3, input.value.length);
    fireEvent.click(card.getByRole("button", { name: "斜体" }));
    expect(input.value).toEqual(heading.text);
    expect(card.getByLabelText("标题文字预览").querySelector("span:last-child")?.getAttribute("style"))
      .toContain("italic");
    fireEvent.click(card.getByText("完成编辑"));
    expect(state().document.blocks).toEqual([styled]);
    act(() => state().undo());
    expect(state().document.blocks).toEqual([heading]);
    act(() => state().redo());
    const again = open();
    fireEvent.change(again.input, { target: { value: "条件 A*18*" } });
    fireEvent.keyDown(again.input, { key: "Enter", ctrlKey: true });
    const parsed = odXmlToBlocks(state().odDocXml);
    expect(parsed.blocks[0]).toMatchObject({
      text: "条件 A*18*", runs: [{ text: "条件 " }, { text: "A*18*", italic: true }],
    });
  });

  it.each([
    { name: "delete the first repeated digit", label: "11", at: 0, end: 0, value: "1", caret: 0,
      expected: [{ text: "1", italic: true }] },
    { name: "insert a repeated space", label: "  ", at: 1, end: 1, value: "   ", caret: 2,
      expected: [{ text: "  " }, { text: " ", italic: true }] },
    { name: "replace the first repeated digit with two digits", label: "11", at: 0, end: 1, value: "111", caret: 2,
      expected: [{ text: "11" }, { text: "1", italic: true }] },
    { name: "replace a selection that shares its prefix", label: "11", at: 0, end: 2, value: "1B", caret: 2,
      expected: undefined },
    { name: "delete the first repeated emoji", label: "🙂🙂", at: 0, end: 0, value: "🙂", caret: 0,
      expected: [{ text: "🙂", italic: true }] },
  ])("$name at the actual textarea selection", ({ label, at, end, value, caret, expected }) => {
    const [first, second] = [...label];
    const { card, input } = setup({
      ...heading, text: label, runs: [{ text: first }, { text: second, italic: true }],
    })();
    input.setSelectionRange(at, end);
    fireEvent(input, new InputEvent("beforeinput", { bubbles: true }));
    fireEvent.input(input, { target: { value, selectionStart: caret, selectionEnd: caret } });
    fireEvent.click(card.getByText("完成编辑"));
    expect(state().document.blocks[0]).toEqual({
      ...heading, text: value, ...(expected && { runs: expected }),
    });
  });

  it("treats typed numbers and leading spaces as literal text when auto-numbering is off", () => {
    const text = "  1. Intro";
    const { card, input } = setup({ ...heading, text })();
    input.setSelectionRange(0, input.value.length);
    fireEvent.keyDown(input, { key: "i", ctrlKey: true });
    fireEvent.click(card.getByText("完成编辑"));
    expect(state().document.blocks[0]).toEqual({
      ...heading, text, runs: [{ text, italic: true }],
    });
  });

  it("retains an explicit prefix outside the rich label before profile normalization", () => {
    const manual = { ...heading, numPrefix: "1. " };
    const changed = applyInlineEditToDocument(
      { ...initial.document, blocks: [manual] },
      manual.id,
      {
        textDraft: "1. " + heading.text,
        imageDraft: getInitialImageEditDraft(manual),
        heading: {
          level: 1, layoutRef: "", preserveText: false,
          runs: [{ text: "1. 要求 " }, { text: "A*18*", italic: true }],
        },
      },
      style.numbering
    );
    expect(changed.blocks[0]).toEqual({ ...styled, numPrefix: "1. " });
  });

  it("removes the last local style without removing the explicit prefix", () => {
    const { card, input } = setup({ ...styled, numPrefix: "甲 · " })();
    input.setSelectionRange(input.value.indexOf("A"), input.value.length);
    fireEvent.keyDown(input, { key: "i", ctrlKey: true });
    fireEvent.click(card.getByText("完成编辑"));
    // Automatic numbering is off, so legacy prefixes are normalized into literal text.
    expect(state().document.blocks[0]).toEqual({ ...heading, text: "甲 · " + heading.text });
  });

  it("renders a single search match across styles with plain numbering and TOC text", () => {
    const common = {
      style: { ...style, numbering: { ...style.numbering, enabled: true } },
      odAssets: {},
      allHeadings: [styled],
      onJumpToHeading: vi.fn(),
      headingDisplayMap: new Map([["s1", { prefix: "1 ", text: heading.text }]]),
    };
    const { container, rerender } = render(
      <BlockContent {...common} block={styled}
        highlight={{ query: "求 A", isActiveBlock: true, caseSensitive: true }} />
    );
    expect(container.textContent).toBe("1 要求 A*18*");
    expect(container.querySelector("mark")?.textContent).toBe("求 A");
    expect(container.querySelector("mark span:last-child")?.getAttribute("style")).toContain("italic");
    rerender(<BlockContent {...common} block={{ id: "toc", type: "toc" }} />);
    expect(container.querySelector("button")?.textContent).toContain("1 要求 A*18*");
    expect(container.querySelector('button [style*="italic"]')).toBeNull();
  });
});
