// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { odXmlToBlocks } from "../../../lib/odxml";
import type { Heading } from "../../../lib/style/headingLayouts";
import { useAppStore } from "../../../store/useAppStore";
import type { HeadingLayout } from "../../../types/layouts";
import { PagedPreview } from "../PagedPreview";

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../lib/tauri/runtime")>(),
  isTauriRuntime: () => false,
}));

const initial = useAppStore.getState();
const layouts: HeadingLayout[] = [
  { id: "last", name: "章末", level: 1, beforeTwips: 0, afterTwips: 160 },
  { id: "indent", name: "缩进", level: 2, leftTwips: 360, hangingTwips: 340 },
];
const heading: Heading = { type: "heading", id: "h1", level: 1, text: "同名标题" };
const second = { ...heading, id: "h2" };

function setup(target: Heading) {
  useAppStore.setState({
    activeFileKind: "od",
    activeFileName: "heading.od",
    document: { ...initial.document, blocks: [heading, target] },
    effectiveStyle: { ...initial.effectiveStyle, headingLayouts: layouts },
    selectedBlockIds: [],
    pendingDiff: null,
  });
  const { container } = render(<PagedPreview />);
  return () => {
    const card = container.querySelector<HTMLElement>('[data-block-id="h2"]')!;
    fireEvent.doubleClick(card);
    return within(card);
  };
}

afterEach(() => {
  cleanup();
  useAppStore.setState(initial, true);
});

describe("direct heading layout editing", () => {
  it("binds only the chosen heading, survives undo, reorder, insert and reparse", () => {
    const edit = setup(second);
    const card = edit();
    expect(card.queryByRole("option", { name: "缩进" })).toBeNull();
    fireEvent.change(card.getByLabelText("标题版式"), { target: { value: "last" } });
    fireEvent.click(card.getByText("完成编辑"));
    const state = useAppStore.getState;
    expect(state().document.blocks).toEqual([heading, { ...second, layoutRef: "last" }]);
    act(() => state().undo());
    expect(state().document.blocks).toEqual([heading, second]);
    act(() => state().redo());
    const [first, moved] = state().document.blocks;
    act(() => state().updateDocument({
      ...state().document, blocks: [moved, { ...heading, id: "new" }, first],
    }));
    const parsed = odXmlToBlocks(state().odDocXml);
    expect(parsed.blocks.map(b => b.type === "heading" && b.layoutRef)).toEqual(["last", undefined, undefined]);
    const again = edit();
    expect((again.getByLabelText("标题版式") as HTMLSelectElement).value).toBe("last");
    fireEvent.change(again.getByLabelText("标题级别"), { target: { value: "2" } });
    expect((again.getByLabelText("标题版式") as HTMLSelectElement).value).toBe("");
    expect(again.queryByRole("option", { name: "章末" })).toBeNull();
    fireEvent.change(again.getByLabelText("标题版式"), { target: { value: "indent" } });
    fireEvent.click(again.getByText("完成编辑"));
    expect(state().document.blocks[0]).toMatchObject({ level: 2, layoutRef: "indent" });
    const reset = edit();
    fireEvent.change(reset.getByLabelText("标题版式"), { target: { value: "" } });
    fireEvent.click(reset.getByText("完成编辑"));
    expect(state().odDocXml).not.toContain("layoutRef");
  });

  it("offers an explicit way back to inheritance for a missing reference", () => {
    const edit = setup({ ...second, layoutRef: "missing" });
    expect(screen.getByRole("alert").textContent).toContain("missing");
    const card = edit();
    expect((card.getByText("完成编辑") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(card.getByLabelText("标题版式"), { target: { value: "" } });
    fireEvent.click(card.getByText("完成编辑"));
    expect(useAppStore.getState().document.blocks[1]).not.toHaveProperty("layoutRef");
  });

  it("does not offer named layouts when editing plain Markdown", () => {
    const edit = setup(second);
    act(() => useAppStore.setState({ activeFileKind: "md", activeFileName: "heading.md" }));
    expect(edit().queryByLabelText("标题版式")).toBeNull();
  });
});
