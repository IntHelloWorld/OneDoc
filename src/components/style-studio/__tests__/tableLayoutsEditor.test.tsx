// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { TableLayout } from "../../../types/layouts";
import { TableLayoutsEditor } from "../TableLayoutsEditor";

afterEach(cleanup);

function button(name: string) {
  return screen.getByRole("button", { name }) as HTMLButtonElement;
}

function change(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
}

const example: TableLayout = {
  id: "small", name: "小表", widthTwips: 0, columnTwips: [288, 1440],
};

it("keeps the zero-width Word setting across tabs and clears it on visible or inherited edges", () => {
  const onChange = vi.fn();
  const layout: TableLayout = {
    ...example,
    borders: {
      insideH: { size: 0, suppression: "none", color: "auto" },
      insideV: { size: 0 }, left: { size: 0, suppression: "none" },
      right: { size: 0, suppression: "none" },
    },
    rowDefaults: { cell: { borders: { top: { size: 0, color: "#123456" } } } },
  };
  render(<TableLayoutsEditor blocks={[]} layouts={[layout]} onChange={onChange} />);
  fireEvent.click(button("编辑表格版式 小表"));
  const mode = (edge: string) => screen.getByLabelText("无边框处理 · " + edge) as HTMLSelectElement;
  expect(mode("内部横线").value).toBe("none");
  expect(mode("内部竖线").value).toBe("nil");
  change("内部横线宽", "6");
  expect(screen.queryByLabelText("无边框处理 · 内部横线")).toBeNull();
  change("无边框处理 · 内部竖线", "none");
  change("左线宽", "");
  change("无边框处理 · 右线", "nil");
  fireEvent.click(button("默认行和单元格"));
  expect(mode("上线").value).toBe("nil");
  change("无边框处理 · 上线", "none");
  fireEvent.click(button("尺寸和边框"));
  expect(mode("内部竖线").value).toBe("none");
  fireEvent.click(button("编辑 JSON"));
  fireEvent.click(button("载入到表单"));
  fireEvent.click(button("保存表格版式"));
  expect(onChange.mock.calls[0][0]).toStrictEqual([{
    ...example,
    borders: { insideH: { size: 6, color: "auto" }, insideV: { size: 0, suppression: "none" }, right: { size: 0 } },
    rowDefaults: { cell: { borders: { top: { size: 0, suppression: "none", color: "#123456" } } } },
  }]);
  expect(layout.borders?.insideH).toEqual({ size: 0, suppression: "none", color: "auto" });
});

it("authors an absolute grid in one change, preserving explicit zeros, false and sparse rules", () => {
  const onChange = vi.fn();
  render(<TableLayoutsEditor blocks={[]} layouts={[]} onChange={onChange} />);
  fireEvent.click(button("新建表格版式"));
  expect(button("保存表格版式").disabled).toBe(true);
  change("表格版式名称", "明细");
  change("首选总宽", "0");
  change("固定列宽", "on");
  change("跨页重复表头", "off");
  change("最小表后间距", "on");
  change("左内边距", "0");
  change("各列宽度 · 用逗号隔开", "288, 0");
  expect(button("保存表格版式").disabled).toBe(true);
  change("各列宽度 · 用逗号隔开", "288， 1320");
  change("内部横线宽", "4");
  change("内部横线颜色", "auto");
  fireEvent.click(button("默认行和单元格"));
  change("行高", "340");
  change("行高规则", "exact");
  change("段落底色", "#FFFFFF");
  fireEvent.click(button("指定行 (0)"));
  change("行号", "3");
  fireEvent.click(button("添加规则"));
  expect(button("保存表格版式").disabled).toBe(true);
  change("单元格底色", "#EEEEDD");
  change("行号", "1");
  fireEvent.click(button("添加规则"));
  change("上线宽", "0");
  fireEvent.click(button("指定单元格 (0)"));
  change("列号", "2");
  fireEvent.click(button("添加规则"));
  change("垂直对齐", "center");
  change("单元格结束标记加粗", "off");
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(button("保存表格版式"));
  expect(onChange).toHaveBeenCalledWith([{
    name: "明细", id: expect.any(String), widthTwips: 0, columnTwips: [288, 1320],
    fixed: true, repeatHeader: false, compactAfter: true,
    margins: { left: 0 }, borders: { insideH: { size: 4, color: "auto" } },
    rowDefaults: { heightTwips: 340, heightRule: "exact", cell: { paragraphFill: "#FFFFFF" } },
    rows: [{ row: 0, style: { cell: { borders: { top: { size: 0 } } } } },
      { row: 2, style: { cell: { fill: "#EEEEDD" } } }],
    cells: [{ row: 0, col: 1, style: { verticalAlign: "center", endMarkBold: false } }],
  }]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("edits the cell end script switches without dropping its size or highlight reset", () => {
  const onChange = vi.fn();
  const mark = { sizeHalfPt: 28, highlight: "none" as const };
  const initial = { ...example, rowDefaults: { cell: { mark } } };
  render(<TableLayoutsEditor layouts={[initial]} blocks={[]} onChange={onChange} />);
  fireEvent.click(button("编辑表格版式 小表"));
  fireEvent.click(button("默认行和单元格"));
  change("单元格结束标记斜体", "off");
  change("结束标记复杂文字加粗", "inherit");
  change("结束标记复杂文字斜体", "on");
  fireEvent.click(button("保存表格版式"));
  expect(onChange).toHaveBeenCalledWith([{
    ...initial, rowDefaults: { cell: {
      endMarkItalic: false, mark: { ...mark, boldCs: "inherit", italicCs: "on" },
    } },
  }]);
  expect(mark).toEqual({ sizeHalfPt: 28, highlight: "none" });
});

it("protects active references, checks imports and cancels the private form without changing the profile", () => {
  const onChange = vi.fn();
  render(<TableLayoutsEditor layouts={[example]} onChange={onChange}
    blocks={[{ type: "table", id: "b1", headers: ["a", "b"], rows: [], grid: { layoutRef: "small" } }]} />);
  expect(button("删除表格版式 小表").disabled).toBe(true);
  fireEvent.click(button("编辑表格版式 小表"));
  change("各列宽度 · 用逗号隔开", "288");
  expect(button("保存表格版式").disabled).toBe(true);
  fireEvent.click(button("编辑 JSON"));
  const input = within(screen.getByRole("dialog")).getByRole("textbox");
  for (const invalid of ["{", '{"table": {}}', JSON.stringify({ ...example, id: "renamed" }),
    JSON.stringify({ ...example, rows: [{ row: 0, style: {} }] })]) {
    fireEvent.change(input, { target: { value: invalid } });
    expect(button("载入到表单").disabled).toBe(true);
  }
  fireEvent.change(input, { target: { value: JSON.stringify({ ...example, fixed: true }) } });
  fireEvent.click(button("载入到表单"));
  expect(button("保存表格版式").disabled).toBe(false);
  fireEvent.click(button("取消"));
  expect(onChange).not.toHaveBeenCalled();
  expect(example.columnTwips).toEqual([288, 1440]);
});

it("clears the last setting and removes unused layouts without leaving empty nested records", () => {
  const onChange = vi.fn();
  const layout = { ...example, rowDefaults: { cell: { margins: { right: 4 } } } };
  render(<TableLayoutsEditor blocks={[]} layouts={[layout]} onChange={onChange} />);
  fireEvent.click(button("编辑表格版式 小表"));
  fireEvent.click(button("默认行和单元格"));
  change("右内边距", "");
  fireEvent.click(button("保存表格版式"));
  expect(onChange.mock.calls[0][0]).toStrictEqual([example]);
  fireEvent.click(button("删除表格版式 小表"));
  expect(onChange).toHaveBeenLastCalledWith([]);
});
