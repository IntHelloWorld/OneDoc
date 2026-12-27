// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ParagraphLayout } from "../../../types/layouts";
import { HeadingLayoutsEditor } from "../HeadingLayoutsEditor";
import { ParagraphLayoutsEditor } from "../ParagraphLayoutsEditor";

afterEach(cleanup);

function button(name: string) {
  return screen.getByRole("button", { name }) as HTMLButtonElement;
}
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

const layout: ParagraphLayout = { id: "tight", name: "窄行", beforeTwips: 0 };

it("edits hundredths of a line without replacing paired twips or conflating zero with omission", () => {
  const onChange = vi.fn();
  const initial = { ...layout, beforeLines: 50, afterTwips: 312, afterLines: 100 };
  render(<ParagraphLayoutsEditor layouts={[initial]} headings={[]} blocks={[]} onChange={onChange} />);
  fireEvent.click(button("编辑段落版式 窄行"));
  change("段前（百分之一行）", "0");
  change("段后（百分之一行）", "31681");
  expect(button("保存段落版式").disabled).toBe(true);
  change("段后（百分之一行）", "");
  fireEvent.click(button("保存段落版式"));
  expect(onChange.mock.calls[0][0]).toStrictEqual([{ ...layout, afterTwips: 312, beforeLines: 0 }]);
});

it("edits blank mark settings and explicit leading without leaking intermediate values", () => {
  const onChange = vi.fn();
  render(<ParagraphLayoutsEditor layouts={[]} headings={[]} blocks={[]} onChange={onChange} />);
  fireEvent.click(button("新建段落版式"));
  change("段落版式名称", "公式行");
  change("行距规则", "exact");
  change("行距值（缇）", "320");
  change("段前（缇）", "0");
  change("右缩进（缇）", "-18");
  change("段落与网格对齐", "off");
  change("标记字号（半磅）", "21");
  change("中文字体", "宋体");
  change("左对齐制表位（缇）", "7200,7200");
  expect(button("保存段落版式").disabled).toBe(true);
  change("左对齐制表位（缇）", "7176");
  change("首行（缇）", "0");
  change("悬挂（百分之一字符）", "200");
  expect(button("保存段落版式").disabled).toBe(true);
  change("悬挂（百分之一字符）", "");
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(button("保存段落版式"));
  expect(onChange.mock.calls[0][0]).toStrictEqual([{
    id: expect.any(String), name: "公式行", line: { rule: "exact", value: 320 },
    beforeTwips: 0, rightTwips: -18, snapToGrid: false, firstLineTwips: 0,
    mark: { sizeHalfPt: 21, eastAsia: "宋体" }, tabStopsTwips: [7176],
  }]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each(["on", "off", ""])("edits a mark weight %s independently of its font settings", value => {
  const onChange = vi.fn();
  const initial = { ...layout, mark: { sizeHalfPt: 23 } };
  render(<ParagraphLayoutsEditor layouts={[initial]} headings={[]} blocks={[]} onChange={onChange} />);
  fireEvent.click(button("编辑段落版式 窄行"));
  change("段落标记加粗", "on");
  change("段落标记加粗", value);
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(button("保存段落版式"));
  expect(onChange.mock.calls[0][0]).toStrictEqual([value ? { ...initial, endMarkBold: value === "on" } : initial]);
});

it("protects a paragraph layout used only on a page break", () => {
  const onChange = vi.fn();
  render(<ParagraphLayoutsEditor layouts={[layout]} headings={[]} onChange={onChange}
    blocks={[{ type: "page_break", id: "pb", layoutRef: layout.id }]} />);
  expect(button("删除段落版式 窄行").disabled).toBe(true);
  fireEvent.click(button("批量编辑段落版式"));
  change("段落版式 JSON 数组", JSON.stringify([{ ...layout, id: "other" }]));
  expect(button("保存全部段落版式").disabled).toBe(true);
  expect(screen.getByRole("status").textContent).toContain("正在使用");
  expect(onChange).not.toHaveBeenCalled();
});

it("uses the paragraph rules as a base for a heading without requiring duplicate metric overrides", () => {
  const onChange = vi.fn();
  render(<HeadingLayoutsEditor level={2} paragraphs={[layout]} layouts={[]} blocks={[]} onChange={onChange} />);
  fireEvent.click(button("新建版式"));
  change("版式名称", "附录");
  change("基础段落版式", layout.id);
  fireEvent.click(button("确认版式"));
  expect(onChange).toHaveBeenCalledWith([{
    id: expect.any(String), name: "附录", level: 2, paragraphLayoutRef: layout.id,
  }]);
});

it("protects a layout used only by a picture host against deletion or bulk replacement", () => {
  const onChange = vi.fn();
  render(<ParagraphLayoutsEditor layouts={[layout]} onChange={onChange} headings={[]}
    blocks={[{
      type: "image", id: "img", src: "assets/a.png",
      layout: { widthEmu: 900000, heightEmu: 600000, paragraphLayoutRef: layout.id },
    }]} />);
  expect(button("删除段落版式 窄行").disabled).toBe(true);
  fireEvent.click(button("批量编辑段落版式"));
  change("段落版式 JSON 数组", JSON.stringify([{ ...layout, id: "changed" }]));
  expect(button("保存全部段落版式").disabled).toBe(true);
  expect(onChange).not.toHaveBeenCalled();
});

it("checks the collection before replacing it and protects both kinds of references", () => {
  const onChange = vi.fn();
  const other = { ...layout, name: "正文行", id: "other" };
  render(<ParagraphLayoutsEditor layouts={[layout, other]} onChange={onChange}
    headings={[{ id: "base", name: "节标题", level: 2, paragraphLayoutRef: layout.id }]}
    blocks={[{ type: "paragraph", id: "p", runs: [], layoutRef: other.id }]} />);
  expect(button("删除段落版式 窄行").disabled).toBe(true);
  expect(button("删除段落版式 正文行").disabled).toBe(true);
  fireEvent.click(button("批量编辑段落版式"));
  for (const bad of ["{", "null", JSON.stringify([layout]), JSON.stringify([other]),
    JSON.stringify([layout, { ...other, bad: true }])]) {
    change("段落版式 JSON 数组", bad);
    expect(button("保存全部段落版式").disabled).toBe(true);
  }
  const changed = [layout, { ...other, afterTwips: 200 }];
  change("段落版式 JSON 数组", JSON.stringify(changed));
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(button("保存全部段落版式"));
  expect(onChange).toHaveBeenCalledWith(changed);
});
