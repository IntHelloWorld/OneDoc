// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import report from "../../../resources/report.json";
import water from "../../../resources/water.json";
import { Library } from "../../App";
import { documentSchema } from "../../model";
import type { Workspace } from "../../desktop";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {} }),
}));

const sample = documentSchema.parse({ ...water, format: "onedoc-next.document", version: 1, template: report });
const workspace: Workspace = {
  document: { ...sample, id: "draft", name: "草稿", blocks: [] }, sample,
  paths: { documents: "d", templates: "t", recovery: "r" },
  catalog: { entries: [], issues: [] }, documents: { entries: [], issues: [] },
};
const bridge = vi.mocked(invoke);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const field = (name: string) => screen.getByLabelText(name) as HTMLTextAreaElement;
const change = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const block = (i: number) => screen.getByRole("article").querySelectorAll<HTMLElement>("[data-block-id]")[i];
const outline = () => screen.getByRole("navigation", { name: "文档大纲" });

afterEach(() => { cleanup(); bridge.mockReset(); });

it("pastes, corrects a level, updates numbering after a move and navigates the outline", () => {
  render(<Library workspace={workspace} />);
  click("粘贴");
  click("Markdown");
  change("待粘贴内容", "# 监测\n## 取样点\n# 结论\n![图示](https://example.invalid/a.jpg)");
  expect(screen.getByText(/Markdown 标记/)).toBeTruthy();
  click("插入正文");
  expect(field("正文 4").value).toBe("![图示](https://example.invalid/a.jpg)");
  expect(document.querySelector("article img")).toBeNull();
  expect(outline().textContent).toContain("1.1取样点");
  change("第 2 块类型", "h1");
  expect(outline().textContent).toContain("2取样点");
  fireEvent.click(within(block(1)).getByRole("button", { name: "上移" }));
  expect(outline().textContent).toContain("1取样点2监测3结论");
  click("撤销");
  expect(outline().textContent).toContain("2取样点");
  click("重做");
  click("2 监测");
  expect(document.activeElement).toBe(field("一级标题 2"));
  click("选择第 2 个内容块");
  click("选择第 4 个内容块");
  expect(document.querySelectorAll('[data-selected="true"]')).toHaveLength(3);
  click("已选第 2 至 4 块");
  expect(document.querySelectorAll('[data-selected="true"]')).toHaveLength(0);
  expect(bridge).not.toHaveBeenCalled();
});

it("keeps an IME composition intact, supports a split, inline list and grid edits, and restores deletions", () => {
  render(<Library workspace={workspace} />);
  click("开始写作");
  change("正文 1", "A测B");
  const input = field("正文 1");
  input.setSelectionRange(1, 2);
  fireEvent.keyDown(input, { key: "Enter", keyCode: 229, isComposing: true });
  expect(screen.queryByLabelText("正文 2")).toBeNull();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(field("正文 1").value).toBe("A");
  expect(field("正文 2").value).toBe("B");
  click("无序列表");
  change("列表项 1", "上游下游");
  field("列表项 1").setSelectionRange(2, 2);
  fireEvent.keyDown(field("列表项 1"), { key: "Enter" });
  expect(field("列表项 2").value).toBe("下游");
  click("改为有序列表");
  click("表格");
  change("表题", "监测读数");
  change("第 1 行第 1 列", "断面");
  click("加行");
  click("加列");
  change("第 4 行第 3 列", "pH");
  fireEvent.focus(field("第 4 行第 3 列"));
  click("删第 4 行");
  expect(screen.queryByLabelText("第 4 行第 3 列")).toBeNull();
  click("撤销");
  expect(field("第 4 行第 3 列").value).toBe("pH");
  fireEvent.click(within(block(3)).getByRole("button", { name: "移除内容块" }));
  expect(screen.queryByLabelText("表题")).toBeNull();
  click("撤销");
  expect(field("表题").value).toBe("监测读数");
});

it("warns before discarding and supports save and history keys from the Word view, even offline", async () => {
  bridge.mockImplementation(async (cmd, args) => {
    if (cmd === "render_word") throw "[WORD_UNAVAILABLE] 未安装";
    if (cmd !== "save_document") throw new Error("unexpected command " + cmd);
    const doc = JSON.parse((args as { documentJson: string }).documentJson);
    return { name: doc.name, id: doc.id, revision: "5".repeat(64) };
  });
  render(<Library workspace={workspace} />);
  click("开始写作");
  change("正文 1", "本地内容");
  click("新建文档");
  click("取消");
  expect(field("正文 1").value).toBe("本地内容");
  click("Word 预览");
  await screen.findByText("Word 不可用");
  change("文档名称", "试验记录");
  fireEvent.keyDown(field("文档名称"), { key: "s", ctrlKey: true });
  await screen.findByText("已保存");
  expect(bridge.mock.calls.map(x => x[0])).toEqual(["render_word", "save_document"]);
  fireEvent.keyDown(field("文档名称"), { key: "z", ctrlKey: true });
  expect(field("文档名称").value).toBe("草稿");
  fireEvent.keyDown(field("文档名称"), { key: "y", ctrlKey: true });
  expect(field("文档名称").value).toBe("试验记录");
  click("编辑正文");
  change("正文 1", "其他内容");
  click("新建文档");
  click("放弃修改");
  await waitFor(() => expect(screen.getByRole("article").getAttribute("data-document")).toBe("empty"));
  expect(screen.getByRole("button", { name: "试验记录" })).toBeTruthy();
});
