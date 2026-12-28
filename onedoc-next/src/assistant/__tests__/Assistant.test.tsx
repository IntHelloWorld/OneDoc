// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import report from "../../../resources/report.json";
import water from "../../../resources/water.json";
import { Library } from "../../App";
import { documentSchema, type DocBlock } from "../../model";
import type { Workspace } from "../../desktop";
import { connectionError } from "../ConnectionSettings";
import { ask, messages, prepareReview, scopeFor, type Scope } from "../request";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {} }),
}));

const sample = documentSchema.parse({ ...water, format: "onedoc-next.document", version: 1, template: report });
const paragraph = (id: string, text: string): DocBlock => ({ id, text, type: "paragraph" });
const draft = [paragraph("private", "无关段落"), paragraph("focus", "当日上午采样"), paragraph("tail", "请勿改写")];
const provider = { endpoint: "http://127.0.0.1:39999/v1", model: "example-model", apiKey: "synthetic-credential" };
const bridge = vi.mocked(invoke);
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = (name: string) => fireEvent.click(button(name));
const field = (name: string) => screen.getByLabelText(name) as HTMLTextAreaElement;
const change = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const result = (text: string) => JSON.stringify({ blocks: [{ type: "paragraph", text }] });

function mount(blocks: DocBlock[] = draft) {
  const workspace: Workspace = {
    document: { ...sample, id: "new", name: "本机文件名", blocks }, sample,
    paths: { documents: "documents", templates: "templates", recovery: "recovery" },
    catalog: { entries: [], issues: [] }, documents: { entries: [], issues: [] },
  };
  render(<Library workspace={workspace} />);
  click("AI 助手");
  click("前往设置");
  change("API 基础地址", provider.endpoint + "/");
  change("模型 ID", provider.model);
  change("API 密钥", provider.apiKey);
  click("启用并返回文档");
  change("写作要求", "改得更紧凑");
}

afterEach(() => { cleanup(); bridge.mockReset(); });

it("keeps configuration session local, shows the exact request and reviews only the selected passage", async () => {
  mount();
  click("改写选区");
  expect(button("生成提案").disabled).toBe(true);
  click("选择第 2 个内容块");
  change("参考材料", "四月");
  const payload = document.querySelector("[data-payload]")!.textContent!;
  expect(JSON.parse(payload)).toEqual({
    mode: "revise", instruction: "改得更紧凑", source: "四月",
    passage: [{ type: "paragraph", text: "当日上午采样" }],
  });
  expect(bridge).not.toHaveBeenCalled();
  bridge.mockResolvedValueOnce(result("上午采样"));
  click("生成提案");
  await screen.findByText("替换选区");
  const request = (bridge.mock.calls[0][1] as { request: Record<string, string> }).request;
  expect(request).toEqual({ ...provider, requestId: expect.any(String), system: expect.any(String), user: payload });
  for (const hidden of ["无关段落", "请勿改写", "本机文件名", report.name, water.name, provider.apiKey, "focus"]) {
    expect(request.user + request.system).not.toContain(hidden);
  }
  expect(field("正文 2").value).toBe("当日上午采样");
  expect(document.body.innerText).not.toContain(provider.apiKey);
  click("替换选区");
  expect([1, 2, 3].map(i => field("正文 " + i).value)).toEqual(["无关段落", "上午采样", "请勿改写"]);
  click("撤销");
  expect(field("正文 2").value).toBe("当日上午采样");
  expect(button("撤销").disabled).toBe(true);
  click("重做");
  expect(field("正文 2").value).toBe("上午采样");
  expect(bridge).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(localStorage)).not.toContain(provider.apiKey);
});

it("tracks a batch as a single edit and continues after an explicit range, without extra context", async () => {
  mount([]);
  const blocks = [
    { type: "heading", text: "方法", level: 1 }, { type: "heading", text: "取样", level: 2 },
    { type: "paragraph", text: "摘要" }, { type: "table", caption: "读数", rows: [["pH"], ["7.3"]] },
  ];
  bridge.mockResolvedValueOnce(JSON.stringify({ blocks }));
  click("生成提案");
  await screen.findByText("插入正文");
  expect(screen.getByRole("article").querySelectorAll("[data-block-id]")).toHaveLength(0);
  expect(screen.getByText("7.3")).toBeTruthy();
  click("插入正文");
  expect(screen.getByRole("article").querySelectorAll("[data-block-id]")).toHaveLength(4);
  click("撤销");
  expect(screen.getByRole("article").querySelectorAll("[data-block-id]")).toHaveLength(0);
  click("重做");
  click("选择第 3 个内容块");
  change("写作要求", "续写");
  bridge.mockResolvedValueOnce(result("结果"));
  click("生成提案");
  await screen.findByText("插入正文");
  const request = (bridge.mock.calls[1][1] as { request: { user: string } }).request;
  expect(JSON.parse(request.user)).toEqual({ mode: "continue", instruction: "续写", source: "", passage: [blocks[2]] });
  click("插入正文");
  expect(field("正文 4").value).toBe("结果");
  expect(document.querySelector('article table')).toBeTruthy();
});

it("rejects, invalidates after edit plus undo, and drops a review when selection changes", async () => {
  mount();
  bridge.mockResolvedValue(result("替换"));
  click("改写选区");
  click("选择第 2 个内容块");
  click("生成提案");
  await screen.findByText("替换选区");
  click("放弃");
  expect(button("撤销").disabled).toBe(true);
  click("生成提案");
  await screen.findByText("替换选区");
  click("选择第 3 个内容块");
  expect(screen.getByRole("alert").textContent).toContain("失效");
  expect(screen.queryByText("替换选区")).toBeNull();
  click("选择第 2 个内容块");
  click("生成提案");
  await screen.findByText("替换选区");
  change("正文 2", "新内容");
  click("撤销");
  expect(field("正文 2").value).toBe("当日上午采样");
  expect(screen.queryByText("替换选区")).toBeNull();
  expect(bridge).toHaveBeenCalledTimes(3);
});

it("discards late completions after cancel, edits, disabling or a document switch", async () => {
  mount();
  for (const action of ["cancel", "edit", "document", "disable"]) {
    let resolve!: (reply: string) => void;
    const promise = new Promise<string>(done => { resolve = done; });
    bridge.mockReturnValueOnce(promise).mockResolvedValueOnce(true);
    change("写作要求", "起草");
    click("生成提案");
    await screen.findByText("取消");
    if (action === "cancel") click("取消");
    if (action === "edit") { change("正文 1", "自己编辑"); click("撤销"); }
    if (action === "document") click("新建文档");
    if (action === "disable") { click("模型设置"); click("停用模型"); click("我的文档"); }
    await act(async () => resolve(result("迟到的结果")));
    expect(screen.queryByText("插入正文")).toBeNull();
    expect(screen.queryByText("迟到的结果")).toBeNull();
    const id = (bridge.mock.calls.at(-2)![1] as { request: { requestId: string } }).request.requestId;
    expect(bridge).toHaveBeenLastCalledWith("cancel_model", { requestId: id });
    if (action === "document") expect(field("写作要求").value).toBe("");
  }
  expect(screen.getByText("尚未启用模型")).toBeTruthy();
  expect(button("撤销").disabled).toBe(true);
});

it("keeps the complete pasted source visible and blocks oversize requests without truncation", () => {
  mount();
  const value = "x".repeat(512 * 1024) + "最后一行";
  expect(field("参考材料").hasAttribute("maxlength")).toBe(false);
  expect(field("写作要求").hasAttribute("maxlength")).toBe(false);
  change("参考材料", value);
  expect(field("参考材料").value).toBe(value);
  expect(button("生成提案").disabled).toBe(true);
  expect(screen.getByText(/512 KiB/)).toBeTruthy();
  change("参考材料", value.slice(-121000));
  expect(button("生成提案").disabled).toBe(false);
  expect(document.querySelector("[data-payload]")!.textContent).toContain("最后一行");
  expect(bridge).not.toHaveBeenCalled();
});

it("distinguishes a finished response from a confirmed or indeterminate cancellation", async () => {
  mount();
  for (const ack of [false, "unknown"]) {
    let finish!: (value: string) => void;
    const reply = new Promise<string>(done => { finish = done; });
    bridge.mockReturnValueOnce(reply).mockResolvedValueOnce(ack);
    click("生成提案");
    click("取消");
    await screen.findByText(ack ? /未能确认/ : /请求已经结束/);
    await act(async () => finish(result("迟到内容")));
    expect(button("撤销").disabled).toBe(true);
    expect(screen.queryByText("插入正文")).toBeNull();
  }
});

it("refuses a credential in supplied text, an echoed token and malformed or out-of-scope responses", async () => {
  mount();
  change("参考材料", provider.apiKey);
  click("生成提案");
  expect(screen.getByRole("alert").textContent).toContain("密钥");
  expect(bridge).not.toHaveBeenCalled();
  change("参考材料", "");
  click("改写选区");
  click("选择第 2 个内容块");
  for (const invalid of [result(provider.apiKey), "not json", '{"blocks":[]}', JSON.stringify({
    blocks: [{ type: "heading", level: 2, text: "越界" }],
  })]) {
    bridge.mockResolvedValueOnce(invalid);
    click("生成提案");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("正文未变"));
    expect(document.body.innerText).not.toContain(provider.apiKey);
    expect(field("正文 2").value).toBe("当日上午采样");
    expect(button("撤销").disabled).toBe(true);
  }
});

it("enforces the transport boundary and never displays raw service diagnostics", async () => {
  for (const endpoint of [provider.endpoint, "http://localhost:82", "http://[::1]:99/v1", "https://example.org/api/v1/"]) {
    expect(connectionError(endpoint, "qwen:8b", "")).toBeUndefined();
  }
  for (const endpoint of ["http://example.org", "http://127.1", "http://localhost.example.org",
    "http://127.0.0.1@remote", "https://example.org?auth=secret", "https://example.org/../test",
    "https://foo..example", "https://-service.example/v1", "https://example-.org", "https://host:0", "https://host:65536", "http://localhost/x#key", "file:///path"]) {
    expect(connectionError(endpoint, "qwen:8b", "")).toBeTruthy();
  }
  expect(connectionError(provider.endpoint, "a b", "")).toBeTruthy();
  expect(connectionError(provider.endpoint, "a", "key\nInjected: bad")).toBeTruthy();
  const scope = scopeFor("draft", [], undefined) as Scope;
  const input = messages(scope, "生成内容", "");
  expect(input.user).not.toContain("passage");
  for (const error of ["MODEL_CONNECTION", "MODEL_AUTH", "MODEL_TIMEOUT", provider.apiKey, new Error(provider.apiKey)]) {
    bridge.mockRejectedValueOnce(error);
    await expect(ask("id", provider, input)).rejects.toThrow(/^((?!synthetic-credential).)+$/);
  }
  expect(scopeFor("revise", draft, { first: -1, last: 0 })).toMatch(/选区/);
  const image = sample.blocks.find(b => b.type === "image")!;
  expect(scopeFor("continue", [image])).toMatch(/图片/);
  expect(scopeFor("revise", [image], { first: 0, last: 0 })).toMatch(/图片/);
  expect(() => prepareReview(result("提案"), scope, { ...sample, name: "" })).toThrow();
});
