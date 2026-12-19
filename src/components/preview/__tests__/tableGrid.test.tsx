// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { odXmlToBlocks } from "../../../lib/odxml";
import { useAppStore } from "../../../store/useAppStore";
import type { DocBlock } from "../../../types/document";
import { PagedPreview } from "../PagedPreview";

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../lib/tauri/runtime")>(),
  isTauriRuntime: () => false,
}));

const initial = useAppStore.getState();
const table = odXmlToBlocks([
  '<od-doc version="1"><table id="test" data-col-widths="1,2,2,1">',
  '<tr><th rowspan="2" colspan="2"><b>H</b></th><th>Header</th><th>Unit</th></tr>',
  '<tr><td colspan="2"><p><i>abc</i></p><p></p><p>xyz</p></td></tr>',
  '<tr data-grid-before="1" data-grid-after="1"><td></td><td>A<br/>B</td></tr>',
  '</table></od-doc>',
].join("")).blocks[0] as Extract<DocBlock, { type: "table" }>;

function openBlock(block: DocBlock = table, kind: "od" | "md" = "od") {
  act(() => {
    useAppStore.getState().switchDocumentTemplate("academic-thesis");
    useAppStore.setState({
      activeFileKind: kind,
      activeFilePath: null,
      activeFileName: "table." + kind,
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

describe("logical tables in the editable preview", () => {
  it("keeps crossing headers with the body, renders paragraphs and hides offset gaps", () => {
    const card = openBlock();
    const rows = card.querySelectorAll("tbody > tr");
    expect(rows).toHaveLength(3);
    expect(card.querySelectorAll("col")).toHaveLength(4);
    const header = rows[0].querySelector("th")!;
    expect(header.rowSpan).toBe(2);
    expect(header.colSpan).toBe(2);
    expect(rows[0].querySelectorAll("th")).toHaveLength(3);
    expect(rows[1].querySelectorAll("td")).toHaveLength(1);
    expect(rows[1].querySelector("td")?.colSpan).toBe(2);
    expect(Array.from(rows[1].querySelectorAll("p"), (p) => p.textContent))
      .toEqual(["abc", "", "xyz"]);
    expect(rows[1].querySelector("p:nth-child(2) > br")).toBeTruthy();
    expect(rows[2].querySelectorAll('td[aria-hidden="true"]')).toHaveLength(2);
    expect(rows[2].querySelectorAll("p")).toHaveLength(0);
    expect(rows[2].textContent).toBe("A\nB");
  });

  it("edits only origins, retaining local styles, literal markup, offsets, blank paragraphs and undo", () => {
    const card = openBlock();
    fireEvent.doubleClick(card);
    expect(card.querySelectorAll("textarea")).toHaveLength(6);
    const header = screen.getByLabelText("第 1 行第 1 列");
    const cell = screen.getByLabelText("第 2 行第 3 列");
    const blank = screen.getByLabelText("第 3 行第 2 列");
    const softBreak = screen.getByLabelText("第 3 行第 3 列");
    fireEvent.change(header, { target: { value: "Header*" } });
    fireEvent.change(cell, { target: { value: "aBC\n\nxyz" } });
    fireEvent.change(cell, { target: { value: "aBC\n\nxyz!" } });
    fireEvent.change(blank, { target: { value: "**literal**\n\nnew" } });
    fireEvent.change(softBreak, { target: { value: "A\nB\nC" } });
    expect(useAppStore.getState().document.blocks[0]).toBe(table);
    fireEvent.keyDown(cell, { key: "Enter", ctrlKey: true });
    const state = useAppStore.getState();
    expect(card.querySelector("textarea")).toBeNull();
    expect(state.odDocXml).toContain('<th colspan="2" rowspan="2"><b>Header*</b></th>');
    expect(state.odDocXml).toContain('<td colspan="2"><p><i>aBC</i></p><p></p><p>xyz!</p></td>');
    expect(state.odDocXml).toContain('<td><p>**literal**</p><p></p><p>new</p></td><td>A<br/>B<br/>C</td>');
    const reopened = odXmlToBlocks(state.odDocXml).blocks[0];
    expect(reopened).toEqual({ ...state.document.blocks[0], id: "t1" });
    act(() => useAppStore.getState().undo());
    expect(useAppStore.getState().document.blocks[0]).toEqual(table);
    act(() => useAppStore.getState().redo());
    expect(useAppStore.getState().document.blocks[0]).toEqual(state.document.blocks[0]);
  });

  it("discards canceled drafts and refuses to overwrite a newer table", () => {
    const card = openBlock();
    fireEvent.doubleClick(card);
    const field = screen.getByLabelText("第 1 行第 1 列");
    fireEvent.change(field, { target: { value: "temporary" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(useAppStore.getState().document.blocks[0]).toBe(table);
    fireEvent.doubleClick(card);
    expect((screen.getByLabelText("第 1 行第 1 列") as HTMLTextAreaElement).value).toBe("H");
    const latest = { ...table, caption: "Updated elsewhere" };
    act(() => {
      useAppStore.setState({ document: { ...initial.document, blocks: [latest] } });
    });
    expect(screen.getByRole("alert").textContent).toContain("表格已更新");
    expect((screen.getByText("完成编辑") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("取消"));
    expect(useAppStore.getState().document.blocks[0]).toBe(latest);
  });

  it("removes the final paragraph marker without discarding the text", () => {
    const card = openBlock({
      id: "test", type: "table", headers: [], rows: [["first\nsecond","**literal**"]],
      grid: { cells: [{ row: 0, col: 0, paragraphs: true }] },
    });
    fireEvent.doubleClick(card);
    fireEvent.change(screen.getByLabelText("第 1 行第 1 列"), { target: { value: "single" } });
    fireEvent.click(screen.getByText("完成编辑"));
    expect(useAppStore.getState().document.blocks[0]).toEqual({
      type: "table", id: "test", headers: [], rows: [["single","**literal**"]], grid: {},
    });
    const xml = useAppStore.getState().odDocXml;
    expect(xml).toContain('data-grid="true"');
    expect(xml).toContain("<td>single</td><td>**literal**</td>");
    expect(card.textContent).toContain("**literal**");
    fireEvent.doubleClick(card);
    expect(screen.getByLabelText("第 1 行第 2 列")).toBeTruthy();
  });

  it("keeps the existing simple-table rendering and leaves ragged rows unmodified", () => {
    const card = openBlock({
      id: "test", type: "table", headers: ["A", "B"], rows: [["**literal**"], ["C", "D"]],
      rowRuns: [[[{ text: "**literal**" }]], [[{ text: "C" }]]],
    });
    expect(card.querySelectorAll("thead th")).toHaveLength(2);
    expect(card.querySelectorAll("tbody td")).toHaveLength(3);
    expect(card.textContent).toContain("**literal**");
    expect(card.textContent).toContain("CD");
    fireEvent.doubleClick(card);
    expect(card.querySelector("textarea")).toBeNull();
  });

  it("does not enable the grid editor in formats that cannot retain the structure", () => {
    const card = openBlock(table, "md");
    fireEvent.doubleClick(card);
    expect(card.querySelector("textarea")).toBeNull();
  });
});

it.each(["md", "txt", "welcome"] as const)("prevents loss of grid semantics in %s", kind => {
  const blocks: DocBlock[] = [{ type:"table", id:"t1", headers:[], rows:[["A",""]], grid:{ cells:[{row:0,col:0,colSpan:2}] } }];
  useAppStore.setState({ activeFileKind: kind });
  const before = useAppStore.getState();
  expect(before.applyAgentProposal("Cells", blocks)).toContain(".od");
  expect(before.insertTemplateSnippet({id:"table",title:"Table",blocks})).toBe(false);
  const now = useAppStore.getState();
  expect(now.document).toBe(before.document);
  expect(now.pendingDiff).toBe(before.pendingDiff);
  expect(now.undoStack).toBe(before.undoStack);
});
