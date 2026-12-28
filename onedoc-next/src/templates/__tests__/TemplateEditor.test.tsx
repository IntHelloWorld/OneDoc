// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import report from "../../../resources/report.json";
import brief from "../../../resources/brief.json";
import water from "../../../resources/water.json";
import { Library } from "../../App";
import { listTemplates, saveTemplate, type Workspace } from "../../desktop";
import { documentSchema, templateSchema, type Template } from "../../model";
import { describeSection, progress, roles, templateErrors, validateName } from "../style";
import { useTemplateEditor } from "../useTemplateEditor";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const desktop = vi.hoisted(() => ({
  onCloseRequested: vi.fn(async (_handler: (event: { preventDefault: () => void }) => void) => () => {}),
  destroy: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => desktop }));

const sample = documentSchema.parse({
  ...water, format: "onedoc-next.document", version: 1, template: report,
});
const workspace: Workspace = {
  document: { ...sample, id: "draft", name: "未命名文档", blocks: [] },
  sample, catalog: { entries: [], issues: [] }, documents: { entries: [], issues: [] },
  paths: { documents: "d", templates: "t", recovery: "r" },
};
const id = "tpl_" + "e".repeat(32);
const revision = "2".repeat(64);
const custom = { ...templateSchema.parse(brief), id, name: "项目简报" };
const bridge = vi.mocked(invoke);
const button = (name: string) => screen.getByRole("button", { name });
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) => fireEvent.click(button(name));
const expand = (name: string) => fireEvent.click(screen.getByRole("button", { name: new RegExp("^" + name) }));

beforeEach(() => { bridge.mockReset(); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("validates a custom library and verifies the returned snapshot instead of accepting unrelated success", async () => {
  for (const invalid of [
    { entries: [null], issues: [] },
    { entries: [{ template: report, revision }], issues: [] },
    { entries: [{ template: custom, revision }, { template: custom, revision }], issues: [] },
    { entries: [], issues: [false] },
  ]) {
    bridge.mockResolvedValueOnce(invalid);
    await expect(listTemplates()).rejects.toThrow("模板列表");
  }
  bridge.mockResolvedValueOnce({ template: { ...custom, name: "其他" }, revision });
  await expect(saveTemplate(custom, revision)).rejects.toThrow("不一致");
  expect(bridge).toHaveBeenLastCalledWith("save_template", { templateJson: JSON.stringify(custom), expectedRevision: revision });
  expect(validateName(" PLAN", [custom])).not.toBe("");
  expect(validateName("plan", [{ ...custom, name: "Plan" }])).toContain("同名");
  expect(validateName(custom.name, [custom], id)).toBe("");
});

it("reports role errors and counts only applicable groups including zero", () => {
  const template = templateSchema.parse(report);
  expect(progress(template.review)).toEqual({ confirmed: 0, total: 8, pending: 8 });
  for (const role of roles) {
    expect(describeSection(template, role)).not.toBe("");
    template.review[role] = "unused";
  }
  expect(progress(template.review)).toEqual({ confirmed: 0, total: 0, pending: 0 });
  template.groups.heading3.indentPt = Number.NaN;
  template.groups.body.font.sizePt = 10.3;
  template.groups.table.cell.cjk = " ";
  template.page.leftMm = 90;
  template.page.rightMm = 90;
  expect([...templateErrors(template).keys()]).toEqual(["heading3", "body", "table", "page"]);
});

it("updates individual roles and invalidates only the affected confirmation", async () => {
  bridge.mockRejectedValue("[WORD_UNAVAILABLE] 未安装");
  render(<Library workspace={workspace} />);
  click("样式模板");
  await screen.findByText("Word 不可用");
  expect(screen.getByText("已确认 0 / 8")).toBeTruthy();
  expand("一级标题");
  click("确认本组");
  expect(screen.getByText("已确认 1 / 8")).toBeTruthy();
  change("字号（磅）", "18");
  expect(screen.getByText("已确认 0 / 8")).toBeTruthy();
  click("恢复默认");
  expect((screen.getByLabelText("字号（磅）") as HTMLInputElement).value).toBe("16");
  click("确认本组");
  expand("表格");
  const header = within(screen.getByRole("group", { name: "表头" }));
  fireEvent.change(header.getByLabelText("西文字体"), { target: { value: "Georgia" } });
  click("确认本组");
  expand("图题");
  click("标为未使用");
  expect(screen.getByText("已确认 2 / 7")).toBeTruthy();
  expand("页面设置");
  change("左边距（毫米）", "95");
  change("右边距（毫米）", "95");
  expect(screen.getByRole("alert").textContent).toContain("50 毫米");
  expect(button("保存副本").hasAttribute("disabled")).toBe(true);
  expect(button("刷新预览").hasAttribute("disabled")).toBe(true);
  change("右边距（毫米）", "25");
  click("刷新预览");
  await screen.findByText("Word 不可用");
  const last = bridge.mock.calls.at(-1)!;
  const preview = JSON.parse((last[1] as { documentJson: string }).documentJson);
  const expected = structuredClone(report);
  expected.groups.table.header.latin = "Georgia";
  expect(preview.template.groups).toEqual(expected.groups);
  expect(preview.blocks).toEqual(water.blocks);
  expect(preview.template.review.figureCaption).toBe("unused");
  expect(preview.template.review.tableCaption).toBe("pending");
  expect(workspace.document.template).toEqual(report);
  expect(workspace.document.blocks).toEqual([]);
});

it("guards unsaved edits, rejects duplicate names, and keeps a changed library copy out of existing drafts", async () => {
  const initial = { ...workspace, catalog: { entries: [{ template: custom, revision }], issues: [] } };
  const saved: Template[] = [];
  bridge.mockImplementation(async (cmd, args) => {
    if (cmd === "render_word") throw "Word 输出失败";
    if (cmd !== "save_template") throw new Error("unexpected command " + cmd);
    const data = args as { templateJson: string; expectedRevision?: string };
    const input = JSON.parse(data.templateJson);
    saved.push(input);
    return { template: input, revision };
  });
  render(<Library workspace={initial} />);
  fireEvent.change(screen.getByRole("combobox", { name: "选择样式模板" }), { target: { value: custom.id } });
  click("样式模板");
  await screen.findByText("刷新失败");
  click("项目简报");
  expand("正文");
  change("首行缩进（字符）", "3");
  click("研究报告");
  expect(screen.getByRole("dialog", { name: "放弃模板修改？" })).toBeTruthy();
  click("取消");
  const preventDefault = vi.fn();
  act(() => desktop.onCloseRequested.mock.calls[0][0]({ preventDefault }));
  expect(preventDefault).toHaveBeenCalledOnce();
  click("取消");
  expect(desktop.destroy).not.toHaveBeenCalled();
  click("另存为");
  change("模板名称", custom.name);
  click("保存模板");
  expect(screen.getByRole("alert").textContent).toContain("同名");
  expect(saved).toEqual([]);
  click("取消");
  click("保存更改");
  click("保存模板");
  await screen.findByText("已更新");
  expect(saved[0].groups.body.firstLineChars).toBe(3);
  expect(bridge).toHaveBeenLastCalledWith("save_template", { templateJson: JSON.stringify(saved[0]), expectedRevision: revision });
  click("我的文档");
  expect((screen.getByRole("combobox", { name: "选择样式模板" }) as HTMLSelectElement).value).toBe("");
  expect(screen.getByText("项目简报（文档版本）")).toBeTruthy();
  expect(custom.groups.body.firstLineChars).toBe(0);
  click("样式模板");
  click("保存更改");
  change("模板名称", "重命名");
  act(() => desktop.onCloseRequested.mock.calls[0][0]({ preventDefault }));
  expect(preventDefault).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("dialog", { name: "有未保存的修改" })).toBeTruthy();
});

it("creates a copy with pending settings and preserves work across conflicts and reload failures", async () => {
  const hook = renderHook(() => useTemplateEditor(workspace));
  const state = () => hook.result.current;
  act(() => state().review("table", "unused"));
  act(() => state().beginSave("create"));
  bridge.mockImplementationOnce(async (_, args) => ({
    template: JSON.parse((args as { templateJson: string }).templateJson), revision,
  }));
  await act(() => state().save());
  expect(state().custom).toBe(true);
  expect(state().dirty).toBe(false);
  expect(state().draft.id).toMatch(/^tpl_[0-9a-f]{32}$/);
  expect(state().counts).toEqual({ confirmed: 0, total: 7, pending: 7 });
  expect(bridge.mock.calls[0][1]).not.toHaveProperty("expectedRevision");
  expect(JSON.stringify(bridge.mock.calls[0][1])).not.toContain(water.name);
  expect(state().draft).not.toHaveProperty("blocks");
  act(() => state().review("title", "confirmed"));
  act(() => state().beginSave("update"));
  bridge.mockRejectedValueOnce("磁盘版本已变化");
  await act(() => state().save());
  expect(state().naming?.error).toContain("磁盘版本");
  expect(state().dirty).toBe(true);
  act(() => state().setNaming(undefined));
  act(() => state().reload());
  bridge.mockRejectedValueOnce("访问被拒绝");
  const modal = render(state().dialog!);
  fireEvent.click(modal.getByText("放弃修改"));
  await waitFor(() => expect(state().problem).toBe("访问被拒绝"));
  expect(state().draft.review.title).toBe("confirmed");
});

it("locks editing while a deferred library reload can replace the current settings", async () => {
  let finish!: (entries: Workspace["catalog"]) => void;
  const loading = new Promise<Workspace["catalog"]>(resolve => { finish = resolve; });
  bridge.mockRejectedValueOnce("模拟离线").mockReturnValueOnce(loading);
  render(<Library workspace={workspace} />);
  click("样式模板");
  await screen.findByText("刷新失败");
  expand("一级标题");
  click("重新读取模板库");
  const fields = screen.getByLabelText("字号（磅）").closest(".section-list");
  expect(fields?.hasAttribute("disabled")).toBe(true);
  expect(button("确认本组").closest("fieldset[disabled]")).toBe(fields);
  await act(async () => finish({ entries: [{ template: custom, revision }], issues: [] }));
  expect(button("项目简报")).toBeTruthy();
  expect(fields?.hasAttribute("disabled")).toBe(false);
});
