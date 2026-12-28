// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import report from "../../resources/report.json";
import brief from "../../resources/brief.json";
import water from "../../resources/water.json";
import { Library } from "../App";
import { copyProblem, copyWord, exportDocx, renderWord, type Workspace } from "../desktop";
import { documentSchema, templateSchema } from "../model";
import { useWordPreview } from "../WordPreview";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {} }),
}));
const destroy = vi.hoisted(() => vi.fn(async () => undefined));
const paint = vi.hoisted(() => vi.fn(async (): Promise<void> => {}));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({
    destroy,
    promise: Promise.resolve({
      numPages: 2,
      getPage: async () => ({
        getViewport: () => ({ width: 200, height: 400 }),
        render: () => ({ promise: paint(), cancel: vi.fn() }),
      }),
    }),
  }),
}));

const sample = documentSchema.parse({
  ...water, format: "onedoc-next.document", version: 1, template: report,
});
const workspace: Workspace = {
  catalog: { entries: [], issues: [] }, documents: { entries: [], issues: [] },
  document: { ...sample, id: "draft", name: "新文档", blocks: [] },
  sample,
  paths: { documents: "d", templates: "t", recovery: "r" },
};
const print = { pdf: btoa("%PDF-1.7"), docx: btoa("PK\x03\x04"), missingFonts: [] };
const bridge = vi.mocked(invoke);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const choose = (value: string) => fireEvent.change(screen.getByRole("combobox", { name: "选择样式模板" }), { target: { value } });

beforeEach(() => { bridge.mockReset(); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("sends a single validated snapshot and rejects malformed print replies", async () => {
  bridge.mockResolvedValueOnce(print);
  expect(await renderWord(sample)).toEqual(print);
  expect(bridge).toHaveBeenCalledWith("render_word", { documentJson: JSON.stringify(sample) });
  for (const invalid of [
    null, { ...print, pdf: "not a PDF" }, { ...print, docx: print.pdf },
    { ...print, missingFonts: [null] }, { ...print, another: 3 },
  ]) {
    bridge.mockResolvedValueOnce(invalid);
    await expect(renderWord(sample)).rejects.toThrow("不完整");
  }
});

it("renders report, brief and report without changing the body or the independent draft", async () => {
  const before = structuredClone(sample);
  bridge.mockResolvedValue(print);
  render(<Library workspace={workspace} />);
  click("查看示例");
  expect(screen.getByText("2.1.1", { selector: ".block-label" })).toBeTruthy();
  click("Word 预览");
  await screen.findByLabelText("Word 预览第 1 页");
  click("下一页");
  await screen.findByLabelText("Word 预览第 2 页");
  click("原始大小");
  expect(screen.getByLabelText("Word 预览第 2 页").parentElement?.dataset.zoom).toBe("actual");
  click("适合宽度");
  click("整页");
  expect(screen.getByRole("button", { name: "适合宽度" })).toBeTruthy();
  choose("brief");
  expect(screen.getByText("排版已过期")).toBeTruthy();
  expect(screen.getByText("上次预览 · 研究报告")).toBeTruthy();
  expect(bridge).toHaveBeenCalledTimes(1);
  click("刷新预览");
  await screen.findByLabelText("Word 预览第 1 页");
  click("正文结构");
  expect(screen.getByText("二、", { selector: ".block-label" })).toBeTruthy();
  click("Word 预览");
  expect(bridge).toHaveBeenCalledTimes(2);
  choose("report");
  click("刷新预览");
  await screen.findByText("预览已更新");
  const calls = bridge.mock.calls.map(([name, args]) => {
    expect(name).toBe("render_word");
    return JSON.parse((args as { documentJson: string }).documentJson);
  });
  expect(calls.map(c => c.template)).toEqual([report, brief, report]);
  for (const call of calls) expect(call.blocks).toEqual(before.blocks);
  expect(sample).toEqual(before);
  click("新文档");
  expect(screen.getByRole("combobox", { name: "选择样式模板" }).getAttribute("aria-label")).toBe("选择样式模板");
  expect(screen.getByRole("article").querySelectorAll("[data-block-id]")).toHaveLength(0);
  expect(destroy).toHaveBeenCalled();
});

it("discards late successes and failures including an A to B to A transition", async () => {
  const other = { ...sample, template: templateSchema.parse(brief) };
  let resolveFirst!: (value: unknown) => void;
  let rejectSecond!: (error: Error) => void;
  const one = new Promise(resolve => { resolveFirst = resolve; });
  const two = new Promise((_resolve, reject) => { rejectSecond = reject; });
  bridge.mockReturnValueOnce(one).mockReturnValueOnce(two).mockResolvedValueOnce(print);
  const hook = renderHook(source => useWordPreview(source), { initialProps: sample });
  act(() => { void hook.result.current.refresh(); });
  hook.rerender(other);
  expect(hook.result.current.phase).toBe("empty");
  act(() => { void hook.result.current.refresh(); });
  hook.rerender(sample);
  await act(() => hook.result.current.refresh());
  const pending = hook.result.current.candidate;
  expect(hook.result.current.phase).toBe("rendering");
  act(() => hook.result.current.complete(pending!));
  const ready = hook.result.current.snapshot;
  await act(async () => {
    resolveFirst({ ...print, missingFonts: ["旧结果"] });
    rejectSecond(new Error("已取消的请求"));
  });
  expect(hook.result.current.phase).toBe("ready");
  expect(hook.result.current.snapshot).toBe(ready);
  expect(hook.result.current.snapshot?.print.missingFonts).toEqual([]);
  hook.rerender({ ...sample, id: "other" });
  expect(hook.result.current.snapshot).toBeUndefined();
});

it("identifies missing fonts and previous prints after failure and unavailability", async () => {
  bridge.mockResolvedValueOnce({ ...print, missingFonts: ["缺失的字体"] })
    .mockRejectedValueOnce("[WORD_UNAVAILABLE] 请安装 Word。")
    .mockRejectedValueOnce(new Error("转换失败"));
  render(<Library workspace={workspace} />);
  click("查看示例");
  click("Word 预览");
  await screen.findByLabelText("Word 预览第 1 页");
  expect(screen.getByRole("alert").textContent).toContain("缺失的字体");
  choose("brief");
  click("刷新预览");
  await screen.findByText("Word 不可用");
  expect(screen.getByText("请安装 Word。")).toBeTruthy();
  click("刷新预览");
  await screen.findByText("转换失败");
  expect(screen.getByText("上次预览 · 研究报告")).toBeTruthy();
  expect(screen.getByLabelText("Word 预览第 1 页")).toBeTruthy();
});

it("reports a PDF paint failure without losing the document", async () => {
  bridge.mockResolvedValueOnce(print);
  paint.mockRejectedValueOnce(new Error("无法绘制此页"));
  render(<Library workspace={workspace} />);
  click("查看示例");
  click("Word 预览");
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("无法绘制此页"));
  expect(screen.getByText("刷新失败")).toBeTruthy();
  expect(screen.queryByText("预览已更新")).toBeNull();
  click("正文结构");
  expect(screen.getByText("水质监测简报", { selector: "h1" })).toBeTruthy();
});

it("preserves the last good template and page until replacements paint", async () => {
  bridge.mockResolvedValue(print);
  render(<Library workspace={workspace} />);
  click("查看示例");
  click("Word 预览");
  const first = await screen.findByLabelText("Word 预览第 1 页");
  let rejectPage!: (reason: Error) => void;
  paint.mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectPage = reject; }));
  click("下一页");
  await waitFor(() => expect(paint).toHaveBeenCalledTimes(2));
  expect(screen.getByText("第 1 页 / 共 2 页")).toBeTruthy();
  await act(async () => rejectPage(new Error("页码无效")));
  expect(screen.getByRole("alert").textContent).toContain("仍在显示第 1 页");
  expect(screen.getByLabelText("Word 预览第 1 页")).toBe(first);
  click("下一页");
  const second = await screen.findByLabelText("Word 预览第 2 页");
  expect(screen.queryByRole("alert")).toBeNull();
  choose("brief");
  paint.mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectPage = reject; }));
  click("刷新预览");
  await waitFor(() => expect(paint).toHaveBeenCalledTimes(4));
  expect(screen.getByText("Word 正在排版")).toBeTruthy();
  expect(screen.getByText("上次预览 · 研究报告")).toBeTruthy();
  await act(async () => rejectPage(new Error("绘制简报出错")));
  expect(screen.getByText("刷新失败")).toBeTruthy();
  expect(screen.getByText("上次预览 · 研究报告")).toBeTruthy();
  expect(screen.getByLabelText("Word 预览第 2 页")).toBe(second);
  expect(screen.queryByText("上次预览 · 工作简报")).toBeNull();
  click("刷新预览");
  await screen.findByText("预览已更新");
  expect(screen.queryByLabelText("Word 预览第 2 页")).toBeNull();
});

function writingBody() {
  const blocks: typeof sample.blocks = [
    { type: "heading", id: "earlier", level: 1, text: "监测概况" },
    { type: "heading", id: "second", level: 1, text: "结果对比" },
    { type: "paragraph", id: "p", text: "比较记录" },
    { type: "table", id: "tbl", caption: "采样", rows: [["指标", "读数"], ["pH", "7.3"]] },
    sample.blocks.find(block => block.type === "image")!,
  ];
  return { ...workspace, document: { ...workspace.document, blocks } };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;

it("exports only a current painted revision, with independent cancellation, failure and retry", async () => {
  let painted!: () => void;
  paint.mockImplementationOnce(() => new Promise<void>(resolve => { painted = resolve; }));
  bridge.mockResolvedValueOnce(print)
    .mockResolvedValueOnce({ status: "cancelled" })
    .mockRejectedValueOnce("文件已被其他程序修改")
    .mockResolvedValueOnce({ status: "saved", path: "D:\\文稿\\检验.docx" });
  render(<Library workspace={writingBody()} />);
  click("预览并导出");
  await waitFor(() => expect(paint).toHaveBeenCalled());
  expect(button("导出 DOCX").disabled).toBe(true);
  expect(button("带格式复制").disabled).toBe(true);
  await act(async () => painted());
  expect(button("导出 DOCX").disabled).toBe(false);
  click("导出 DOCX");
  await screen.findByText("已取消导出。");
  click("导出 DOCX");
  await screen.findByText("文件已被其他程序修改");
  click("导出 DOCX");
  await screen.findByText("已导出至 D:\\文稿\\检验.docx");
  expect(bridge.mock.calls.map(([cmd]) => cmd)).toEqual(["render_word", "export_docx", "export_docx", "export_docx"]);
  const printed = bridge.mock.calls[0][1];
  for (const [, args] of bridge.mock.calls.slice(1)) expect(args).toEqual({ ...printed, previewDocx: print.docx });
  choose("brief");
  expect(button("导出 DOCX").disabled).toBe(true);
  expect(button("带格式复制").disabled).toBe(true);
  expect(screen.queryByText(/已导出至/)).toBeNull();
  bridge.mockRejectedValueOnce("排版失败");
  click("刷新预览");
  await screen.findByText("排版失败");
  expect(button("导出 DOCX").disabled).toBe(true);
  click("编辑正文");
  expect((screen.getByLabelText("正文 3") as HTMLTextAreaElement).value).toBe("比较记录");
});

it("prevents refresh and both delivery actions after undoing the last content in the preview", async () => {
  bridge.mockResolvedValue(print);
  render(<Library workspace={workspace} />);
  click("粘贴");
  fireEvent.change(screen.getByLabelText("待粘贴内容"), { target: { value: "水质观测" } });
  click("插入正文");
  click("预览并导出");
  await screen.findByText("预览已更新");
  fireEvent.keyDown(document, { key: "z", ctrlKey: true });
  expect(screen.getByRole("alert").textContent).toContain("正文为空");
  for (const label of ["刷新预览", "导出 DOCX", "带格式复制"]) {
    expect(button(label).disabled).toBe(true);
  }
  expect(bridge).toHaveBeenCalledTimes(1);
  click("编辑正文");
  expect(screen.getByText("空白文档")).toBeTruthy();
});

it("reviews the inclusive block range and original numbers before requesting native Word copy", async () => {
  bridge.mockResolvedValueOnce(print).mockResolvedValueOnce({ blocks: 3 });
  render(<Library workspace={writingBody()} />);
  click("选择第 4 个内容块");
  click("选择第 2 个内容块");
  click("预览并复制");
  await screen.findByText("预览已更新");
  const review = button(/^带格式复制/);
  fireEvent.click(review);
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toContain("保留源格式");
  expect(dialog.textContent).toContain("第 2 至 4 块");
  expect(dialog.textContent).toContain("2 结果对比");
  expect(dialog.textContent).toContain("表 1");
  expect(dialog.querySelectorAll("li")).toHaveLength(3);
  click("取消");
  expect(bridge).toHaveBeenCalledTimes(1);
  fireEvent.click(review);
  click("复制到剪贴板");
  await screen.findByText(/已复制 3 个内容块/);
  expect(bridge.mock.calls[1]).toEqual(["copy_word", {
    ...bridge.mock.calls[0][1], previewDocx: print.docx, first: 1, last: 3,
  }]);
  expect(bridge).toHaveBeenCalledTimes(2);
});

it("explains how to select blocks or deliver an image without a partial copy", async () => {
  bridge.mockResolvedValueOnce(print);
  render(<Library workspace={writingBody()} />);
  click("Word 预览");
  await screen.findByText("预览已更新");
  click("带格式复制");
  expect(screen.getByRole("alert").textContent).toContain("块号");
  click("返回正文选择");
  click("选择第 3 个内容块");
  click("选择第 5 个内容块");
  click("预览并复制");
  await waitFor(() => expect(button(/^带格式复制/).disabled).toBe(false));
  fireEvent.click(button(/^带格式复制/));
  expect(screen.getByRole("alert").textContent).toContain("导出 DOCX");
  expect(screen.queryByText("复制到剪贴板")).toBeNull();
  expect(bridge).toHaveBeenCalledTimes(1);
});

it("guards delivery payloads and rejects ambiguous success or partial clipboard receipts", async () => {
  const source = writingBody().document;
  for (const range of [
    { first: -1, last: 1 }, { first: 2, last: 1 }, { first: 2.5, last: 3 }, { first: 1, last: 8 }, { first: 1, last: 4 },
  ]) {
    expect(copyProblem(source, range)).toBeTruthy();
    await expect(copyWord(source, print, range)).rejects.toThrow();
  }
  await expect(exportDocx({ ...source, blocks: [] }, print)).rejects.toThrow();
  await expect(exportDocx(source, { ...print, docx: print.pdf })).rejects.toThrow();
  expect(bridge).not.toHaveBeenCalled();
  for (const reply of [
    null, { status: "cancelled", path: "D:\\file.docx" }, { status: "saved", path: "relative.docx" },
    { status: "saved", path: "D:\\file.docm" }, { status: "saved", path: "D:\\file.docx", another: true },
  ]) {
    bridge.mockResolvedValueOnce(reply);
    await expect(exportDocx(source, print)).rejects.toThrow("导出结果");
  }
  bridge.mockResolvedValueOnce({ blocks: 1 });
  await expect(copyWord(source, print, { first: 1, last: 3 })).rejects.toThrow("整个选区");
});
