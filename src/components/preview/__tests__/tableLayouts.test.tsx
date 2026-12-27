// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { odXmlToBlocks } from "../../../lib/odxml";
import { useAppStore } from "../../../store/useAppStore";
import type { DocBlock } from "../../../types/document";
import type { TableLayout } from "../../../types/layouts";
import { getModalStackDepth } from "../../common/ModalDialog";
import { PagedPreview } from "../PagedPreview";
import { TableContent } from "../TableContent";

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../lib/tauri/runtime")>(),
  isTauriRuntime: () => false,
}));

const state = useAppStore.getState;
const initial = state();
const layout: TableLayout = {
  id: "compact", name: "紧凑表格", widthTwips: 1800, columnTwips: [600, 800, 400],
  fixed: true, compactAfter: true, repeatHeader: false, autoTextColor: true, inheritAlignment: true,
  margins: { left: 120, top: 80 }, borders: { insideH: { size: 4 }, right: { size: 8 } },
  rowDefaults: { heightTwips: 480, heightRule: "exact", cell: { fill: "#ffeecc", align: "center" } },
  rows: [{ row: 1, style: { heightTwips: 0, cell: { fill: "none" } } }],
  cells: [
    { row: 0, col: 0, style: {
      verticalAlign: "center", margins: { top: 0 }, paragraphFill: "#bbccdd",
      beforeTwips: 0, afterTwips: 20, line: { rule: "exact", value: 560 },
    } },
    { row: 1, col: 0, style: { borders: { bottom: { size: 16 } } } },
    { row: 1, col: 2, style: { fill: "#abcdef", paragraphFill: "#ffffff", align: "right" } },
  ],
};
const layouts = [
  layout, { id: "short", name: "单列", columnTwips: [500] },
  { id: "weighted", name: "按比例", widthTwips: 1200 },
];
const table = odXmlToBlocks([
  '<od-doc><table id="first" data-col-widths="1,2,1">',
  '<tr><th colspan="2" rowspan="2"><p>H</p><p></p></th><th>A</th></tr>',
  '<tr><td></td></tr><tr><td>X</td><td>Y</td><td>Z</td></tr></table></od-doc>',
].join("")).blocks[0] as Extract<DocBlock, { type: "table" }>;

function openTable(ref?: string) {
  const second = { ...table, id: "second", grid: { ...table.grid, ...(ref && { layoutRef: ref }) } };
  useAppStore.setState({
    activeFileKind: "od", activeFileName: "table.od", activeFilePath: null,
    document: { ...initial.document, blocks: [table, second] },
    effectiveStyle: { ...initial.effectiveStyle, tableLayouts: layouts },
    selectedBlockIds: [], pendingDiff: null,
  });
  const { container } = render(<PagedPreview />);
  return container.querySelector<HTMLElement>('[data-block-id="second"]')!;
}

afterEach(() => {
  cleanup();
  useAppStore.setState(initial, true);
});

describe("table layout selection in the editable preview", () => {
  it.each([true, false])("keeps centered table placement independent of inherited cell text (%s)", inheritCellAlignment => {
    const named: TableLayout = {
      id: "mixed", name: "Mixed", inheritCellAlignment, autoTextColor: true,
      cells: [
        { row: 0, col: 0, style: { align: "left" } },
        { row: 1, col: 1, style: { align: "right" } },
      ],
    };
    const style = structuredClone(initial.effectiveStyle);
    style.tableLayouts = [named];
    style.typography.tableHeader.align = "right";
    style.typography.tableCell.align = "center";
    const { container } = render(<TableContent style={style} block={{
      type: "table", id: "mixed", headers: ["A", "B", ""], rows: [["x", "y", "z"]],
      grid: { layoutRef: named.id }, colAligns: ["center"],
    }} />);
    const grid = container.querySelector("table")!;
    expect(grid.style.marginInline).toBe("auto");
    const cells = Array.from(grid.querySelectorAll<HTMLElement>("th,td"));
    expect(cells.map(c => c.style.textAlign)).toEqual([
      "left", inheritCellAlignment ? "start" : "right", inheritCellAlignment ? "start" : "right",
      "center", "right", inheritCellAlignment ? "start" : "center",
    ]);
    expect(cells[2].style.color).toBe("#000000");
    expect(cells[2].querySelector("p > br")).toBeTruthy();
  });

  it("rejects a stale insertion after a new selection and keeps the original document unchanged", () => {
    const blocks = [table, { ...table, id:"second" }];
    useAppStore.setState({
      activeFileKind:"od",activeFileName:"stale.od",activeFilePath:null,
      document:{ ...initial.document,blocks },
      effectiveStyle:{ ...initial.effectiveStyle,tableLayouts:[{...layout,reuse:{columns:3,bodyRows:1}}] },
      selectedBlockIds:[table.id],pendingDiff:null,
    });
    render(<PagedPreview />);
    fireEvent.click(screen.getByTestId("insert-styled-table"));
    fireEvent.change(screen.getByTestId("styled-table-data"), {target:{value:"A\tB\tC\n1\t2\t3"}});
    act(() => useAppStore.setState({selectedBlockIds:["second"]}));
    fireEvent.click(screen.getByTestId("styled-table-confirm"));
    expect(screen.getByRole("alert").textContent).toContain("插入位置");
    expect(state().document.blocks).toBe(blocks);
  });

  it("inserts from detached named formats, validates dimensions before commit and edits the fresh table", () => {
    const before: DocBlock[] = [
      { type:"paragraph", id:"first", runs:[{text:"Before"}] },
      { type:"paragraph", id:"last", runs:[{text:"After"}] },
    ];
    const tableLayouts: TableLayout[] = [
      { ...layout, reuse:{ columns:3,bodyRows:1 } },
      { id:"flex",name:"Flexible",widthTwips:0,reuse:{ columns:2,bodyRows:1,
        runs:[{row:0,col:0,bold:true}] } },
      { id:"internal",name:"Imported",widthTwips:0 },
    ];
    useAppStore.setState({
      activeFileKind:"od", activeFileName:"report.od", activeFilePath:null,
      document:{ ...initial.document, blocks:before },
      effectiveStyle:{ ...initial.effectiveStyle, tableLayouts },
      selectedBlockIds:["first"], pendingDiff:null,
    });
    const previewInput = vi.fn();
    const { container } = render(<div style={{ transform:"scale(0.9)", overflow:"hidden" }}
      onPaste={previewInput} onInput={previewInput} onChange={previewInput} onSubmit={previewInput} onWheel={previewInput}>
      <PagedPreview />
    </div>);
    const trigger = screen.getByTestId("insert-styled-table");
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name:"按版式建表" });
    expect(dialog.parentElement).toBe(document.body);
    expect(getModalStackDepth()).toBe(1);
    const input = screen.getByTestId("styled-table-data");
    expect(document.activeElement).toBe(input);
    fireEvent.paste(input);
    fireEvent.wheel(input);
    fireEvent.input(input, { target:{ value:"A\tB\tC\n1\t2\t3" } });
    expect(within(dialog).getByRole("table", { name:"数据预览" }).textContent).toBe("ABC123");
    fireEvent.keyDown(screen.getByTestId("styled-table-confirm"), { key:"Tab" });
    expect(document.activeElement).toBe(screen.getByTestId("styled-table-layout"));
    fireEvent.keyDown(input, { key:"Escape" });
    expect(getModalStackDepth()).toBe(0);
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    const select = screen.getByTestId<HTMLSelectElement>("styled-table-layout");
    expect(Array.from(select.options, item => item.value)).toEqual(["compact","flex"]);
    fireEvent.change(screen.getByTestId("styled-table-data"), { target:{ value:"A\tB\tC\tD\n1\t2\t3\t4\n5\t6\t7\t8\n" } });
    expect(screen.getByRole("alert").textContent).toContain("3 列");
    expect(screen.getByTestId<HTMLButtonElement>("styled-table-confirm").disabled).toBe(true);
    expect(state().document.blocks).toEqual(before);
    fireEvent.change(select, { target:{ value:"flex" } });
    fireEvent.change(screen.getByTestId("styled-table-caption"), { target:{ value:"New caption" } });
    fireEvent.click(screen.getByTestId("styled-table-confirm"));
    expect(previewInput).not.toHaveBeenCalled();
    expect(getModalStackDepth()).toBe(0);
    const inserted = state().document.blocks[1];
    expect(inserted).toMatchObject({type:"table",headers:["A","B","C","D"],caption:"New caption",
      rows:[["1","2","3","4"],["5","6","7","8"]],grid:{layoutRef:"flex"}});
    expect(state().document.blocks).toEqual([before[0],inserted,before[1]]);
    expect(state().selectedBlockIds).toEqual([inserted.id]);
    expect(state().odDocXml).toContain('data-layout-ref="flex"');
    act(() => state().undo());
    expect(state().document.blocks).toEqual(before);
    act(() => state().redo());
    const card = container.querySelector<HTMLElement>('[data-block-id="'+inserted.id+'"]')!;
    fireEvent.doubleClick(card);
    fireEvent.change(within(card).getByLabelText("第 2 行第 3 列"), { target:{value:"Edited"} });
    fireEvent.click(within(card).getByText("完成编辑"));
    expect(state().document.blocks[1]).toMatchObject({ caption:"New caption", grid:{ layoutRef:"flex" },
      rows:[["1","2","Edited","4"],["5","6","7","8"]] });
    act(() => state().undo());
    expect(state().document.blocks).toEqual([before[0],inserted,before[1]]);
  });

  it("commits a text edit and explicit layout on one grid as one reversible change", () => {
    const card = openTable();
    fireEvent.doubleClick(card);
    const editor = within(card);
    const select = editor.getByLabelText("表格版式") as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(select.querySelector<HTMLOptionElement>('option[value="short"]')?.disabled).toBe(true);
    const field = editor.getByLabelText("第 3 行第 1 列") as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: "Edited" } });
    fireEvent.change(select, { target: { value: "compact" } });
    expect(field.value).toBe("Edited");
    expect(state().document.blocks[1]).not.toHaveProperty("grid.layoutRef");
    fireEvent.click(editor.getByText("完成编辑"));
    const committed = state().document.blocks;
    expect(committed[0]).toEqual(table);
    expect(committed[1]).toMatchObject({
      grid: { ...table.grid, layoutRef: "compact" }, rows: [["", "", ""], ["Edited", "Y", "Z"]],
    });
    expect(state().odDocXml.match(/data-layout-ref=/g)).toHaveLength(1);
    expect(odXmlToBlocks(state().odDocXml).blocks[1]).toEqual({ ...committed[1], id: "t2" });
    act(() => state().undo());
    expect(state().document.blocks[1]).toEqual({ ...table, id: "second" });
    act(() => state().redo());
    expect(state().document.blocks).toEqual(committed);
    fireEvent.doubleClick(card);
    fireEvent.change(editor.getByLabelText("表格版式"), { target: { value: "" } });
    fireEvent.click(editor.getByText("取消"));
    expect(state().document.blocks).toEqual(committed);
  });

  it("shows narrow widths, the merged continuation edge, blank fills and inherited rows", () => {
    const card = openTable("compact");
    const grid = card.querySelector("table")!;
    expect(grid.style.marginInline).not.toBe("auto");
    expect(grid.style.width).toBe("90pt");
    expect(grid.style.marginBottom).toBe("0.05pt");
    expect(Array.from(grid.querySelectorAll("col"), col => col.style.width)).toEqual(["30pt", "40pt", "20pt"]);
    const rows = grid.querySelectorAll("tr");
    expect(rows[0].style.height).toBe("24pt");
    expect(rows[1].style.height).toBe("0pt");
    expect(rows[2].style.height).toBe("24pt");
    const head = rows[0].querySelector("th")!;
    expect(head.rowSpan).toBe(2);
    expect(head.colSpan).toBe(2);
    expect(head.style.borderBottomWidth).toBe("2pt");
    expect(head.style.paddingTop).toBe("0pt");
    expect(head.style.paddingLeft).toBe("6pt");
    expect(head.style.verticalAlign).toBe("middle");
    expect(head.querySelectorAll("p")).toHaveLength(2);
    expect(head.style.backgroundColor).toBe("#ffeecc");
    expect(head.querySelector("p")!.style.backgroundColor).toBe("#bbccdd");
    expect(head.style.color).toBe("#000000");
    head.querySelectorAll("p").forEach(p => {
      expect(p.style.marginTop).toBe("0pt");
      expect(p.style.marginBottom).toBe("1pt");
      expect(p.style.lineHeight).toBe("28pt");
    });
    const blank = rows[1].querySelector("td")!;
    expect(blank.querySelector("p > br")).toBeTruthy();
    expect(blank.style.textAlign).toBe("right");
    expect(blank.style.borderRightWidth).toBe("1pt");
    expect(blank.style.backgroundColor).toBe("#abcdef");
    expect(blank.querySelector("p")!.style.backgroundColor).toBe("#ffffff");
  });

  it.each(["removed", "short"])("keeps an invalid selection repairable (%s) and reuses weights", ref => {
    const card = openTable(ref);
    expect(screen.getByRole("alert").textContent).toContain(ref);
    fireEvent.doubleClick(card);
    const editor = within(card);
    expect((editor.getByText("完成编辑") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(editor.getByLabelText("表格版式"), { key: "Enter", ctrlKey: true });
    expect(state().document.blocks[1]).toMatchObject({ grid: { layoutRef: ref } });
    fireEvent.change(editor.getByLabelText("表格版式"), { target: { value: "weighted" } });
    fireEvent.click(editor.getByText("完成编辑"));
    expect(card.querySelector("table")!.style.width).toBe("60pt");
    expect(card.querySelectorAll("col")[1].style.width).toBe("50.00%");
    fireEvent.doubleClick(card);
    fireEvent.change(editor.getByLabelText("表格版式"), { target: { value: "" } });
    fireEvent.click(editor.getByText("完成编辑"));
    expect(state().odDocXml).not.toContain("data-layout-ref");
    expect(state().document.blocks[1]).toEqual({ ...table, id: "second" });
  });
});
