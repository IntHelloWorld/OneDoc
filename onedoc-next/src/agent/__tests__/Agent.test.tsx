// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { parsePiCommand, type PiCommand } from "../../../agent-sidecar/src/protocol";
import report from "../../../resources/report.json";
import water from "../../../resources/water.json";
import { Library } from "../../App";
import { documentSchema, type DocBlock } from "../../model";
import type { Workspace } from "../../desktop";
import { PiSession, type Prompt } from "../session";

const instanceId = "b".repeat(32);
const profile = { baseUrl: "https://service.example/v1", model: "deepseek-v4.1-flash" };
const listeners = new Map<string, (payload: unknown) => void>();
const commands: PiCommand[] = [];
const emit = (event: object) => listeners.get("next-pi-event")!(event);
type Run = Extract<PiCommand, { type: "prompt" }>;
const ids = ({ instanceId, revision, runId }: Run) => ({ instanceId, revision, runId });
const prompt = () => commands.filter((c): c is Run => c.type === "prompt").at(-1)!;
const outcome = (run: Run, turns = 1, answer = "找到结果") =>
  emit({ ...ids(run), type: "agent_end", turns, answer, hadToolError: false, stopReason: "stop",
    inputTokens: 100, outputTokens: 20 });
const turn = (run: Run, n: number) => emit({ ...ids(run), type: "turn_end", turn: n });
const tool = (run: Run, callId: string = crypto.randomUUID(), extra = {}) =>
  emit({ ...ids(run), type: "tool_request", callId, name: "read_blocks", argumentsJson: "{}", ...extra });
let transform: (ack: object) => object;

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {} }),
}));

beforeEach(() => {
  transform = ack => ack;
  vi.mocked(listen).mockImplementation(async (event, handler) => {
    listeners.set(event, payload => handler({ event, id: 0, payload }));
    return () => { listeners.delete(event); };
  });
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "pi_start") return { ...profile, instanceId };
    if (name === "pi_profile") return profile;
    if (name === "pi_stop") return;
    if (name !== "pi_send") throw new Error("Unexpected IPC");
    const command = parsePiCommand(JSON.parse((args as { command: string }).command));
    commands.push(command);
    const { requestId, revision } = command;
    const common = { instanceId, revision };
    const message = { type: "ack", command: command.type, requestId, ...common };
    if (command.type === "configure") return emit(message);
    const run = { ...common, runId: command.runId };
    emit(transform({ ...message, ...run,
      ...(command.type === "tool_result" ? { callId: command.callId, name: command.name } : {}) }));
    if (command.type === "check") emit({ ...run, type: "agent_end", stopReason: "stop", hadToolError: false });
    if (command.type === "abort") emit({ ...run, type: "agent_end", stopReason: "aborted", turns: 0, hadToolError: false });
  });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  commands.length = 0;
  listeners.clear();
  vi.resetAllMocks();
});

const sample = documentSchema.parse({ ...water, format: "onedoc-next.document", version: 1, template: report });
const block = (id: string, text: string): DocBlock => ({ type: "paragraph", id, text });
const image = sample.blocks.find(b => b.type === "image")!;
const draft = [
  block("secret-1", "选区外文字"), block("secret-2", "付款次数"),
  { ...image, caption: "禁止披露" }, block("secret-4", "通过 40 次"),
];

function mount() {
  const workspace: Workspace = {
    document: { ...sample, id: "new", name: "本机文件名", blocks: draft }, sample,
    paths: { documents: "documents", templates: "templates", recovery: "recovery" },
    catalog: { entries: [], issues: [] }, documents: { entries: [], issues: [] },
  };
  render(<Library workspace={workspace} />);
}

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = (name: string) => fireEvent.click(button(name));
const ask = (value: string) => fireEvent.change(screen.getByLabelText("向 Agent 提问"), { target: { value } });

async function connect() {
  mount();
  click("Agent");
  expect(screen.getByText("连接 Pi Agent")).toBeTruthy();
  expect(commands).toHaveLength(0);
  click("前往设置");
  click("读取本机配置");
  await screen.findByText(profile.baseUrl);
  click("测试连接");
  await screen.findByText("测试通过");
  click("我的文档");
  await screen.findByLabelText("向 Agent 提问");
}

it("requests exactly the selected projection, shows disclosures, and leaves content and history alone", async () => {
  await connect();
  expect(screen.getByText(profile.baseUrl)).toBeTruthy();
  ask("找出付款次数");
  expect(button("发送提问").disabled).toBe(true);
  click("选择第 2 个内容块");
  click("选择第 4 个内容块");
  expect(screen.getByText("第 2 至 4 块 · 可读 2 块")).toBeTruthy();
  expect(document.querySelector(".pi-panel")?.textContent).not.toContain("禁止披露");
  click("发送提问");
  const run = prompt();
  expect(run).toEqual({ ...ids(run), type: "prompt", requestId: expect.any(String),
    instruction: "找出付款次数", material: "", scope: "selection" });
  await act(async () => tool(run));
  const result = commands.at(-1)!;
  if (result.type !== "tool_result") throw new Error("missing result");
  expect(JSON.parse(result.resultJson).blocks).toEqual([
    { handle: "b1", ref: "b1@1", type: "paragraph", text: "付款次数" },
    { handle: "b2", ref: "b2@1", type: "paragraph", text: "通过 40 次" },
  ]);
  expect(JSON.stringify(commands)).not.toMatch(/secret|本机文件名|禁止披露|选区外文字|template/);
  await act(async () => turn(run, 1));
  expect(button("停止")).toBeTruthy();
  expect(screen.queryByText("找到结果")).toBeNull();
  await act(async () => { turn(run, 2); outcome(run, 2); });
  await screen.findByText("找到结果");
  expect(screen.getByText("第 2、4 块")).toBeTruthy();
  expect(screen.getByText("输入 100 · 输出 20 tokens")).toBeTruthy();
  expect(button("撤销").disabled).toBe(true);
  expect(document.querySelector(".file-state")?.textContent).toBe("新文档");
  click("新提问");
  expect((screen.getByLabelText("向 Agent 提问") as HTMLTextAreaElement).value).toBe("");
  ask("新的问题");
  click("当前文档");
  click("发送提问");
  expect(prompt().runId).not.toBe(run.runId);
  expect(JSON.stringify(prompt())).not.toMatch(/找到结果|找出付款次数/);
  await act(async () => {
    tool(run);
    tool({ ...prompt(), instanceId: "e".repeat(32) });
    turn(prompt(), 1);
    outcome(prompt(), 1, "第二次回答");
  });
  expect(commands.filter(c => c.type === "tool_result")).toHaveLength(1);
  expect(screen.getByText("第二次回答")).toBeTruthy();
  click("设置");
  click("断开连接");
  await screen.findByText("未连接");
  click("我的文档");
  expect(screen.queryByText("第二次回答")).toBeNull();
  expect(screen.getByText("连接 Pi Agent")).toBeTruthy();
});

it.each(["selection", "edit", "assistant", "scope", "screen", "close", "stop"])(
  "disposes activity and suppresses late tool work on %s", async kind => {
    await connect();
    click("选择第 2 个内容块");
    ask("这是测试");
    click("发送提问");
    const run = prompt();
    if (kind === "selection") click("选择第 4 个内容块");
    if (kind === "edit") fireEvent.change(document.querySelector("article textarea")!, { target: { value: "个人编辑" } });
    if (kind === "assistant") click("AI 助手");
    if (kind === "scope") click("当前文档");
    if (kind === "screen") click("设置");
    if (kind === "close") click("收起 Agent");
    if (kind === "stop") click("停止");
    await waitFor(() => expect(commands.at(-1)?.type).toBe("abort"));
    await act(async () => { tool(run); outcome(run); });
    expect(commands.some(c => c.type === "tool_result")).toBe(false);
    expect(screen.queryByText("找到结果")).toBeNull();
    if (kind === "edit") expect((document.querySelector("article textarea") as HTMLTextAreaElement).value).toBe("个人编辑");
    if (kind === "assistant") expect(screen.getByText("尚未启用模型")).toBeTruthy();
  },
);

it("refuses empty or oversized instructions and requires explicit document opt-in", async () => {
  await connect();
  click("当前文档");
  for (const text of [" ", "写".repeat(2731)]) {
    ask(text);
    expect(button("发送提问").disabled).toBe(true);
  }
  ask("总结");
  click("仅选区");
  expect(button("发送提问").disabled).toBe(true);
  click("当前文档");
  expect(button("发送提问").disabled).toBe(false);
  expect(commands).toHaveLength(2);
});

async function client() {
  const session = new PiSession(vi.fn());
  const controller = new AbortController();
  await session.start(profile, controller.signal);
  const callbacks: Prompt = {
    input: { scope: "document", instruction: "read", material: "" }, active: () => true,
    execute: vi.fn(() => ({ resultJson: '{"blocks":[]}', isError: false })), turn: vi.fn(),
  };
  return { session, callbacks, controller };
}

it("cancels while the host is executing and after a valid terminal before delivery", async () => {
  const { session, callbacks, controller } = await client();
  let release!: () => void;
  callbacks.execute = () => new Promise(resolve => {
    release = () => resolve({ isError: false, resultJson: '{"private":true}' });
  });
  const pending = session.prompt(callbacks, controller.signal);
  tool(prompt());
  await Promise.resolve();
  controller.abort();
  await expect(pending).rejects.toBe("STALE");
  release();
  await Promise.resolve();
  expect(commands.some(c => c.type === "tool_result")).toBe(false);
  const retry = new AbortController();
  const second = session.prompt(callbacks, retry.signal);
  turn(prompt(), 1);
  outcome(prompt());
  retry.abort();
  await expect(second).rejects.toBe("STALE");
  await session.close();
});

it.each(["missing ACK", "missing delivery"])("retires an uncertain launch on %s and displays the reason", async failure => {
  await connect();
  click("当前文档");
  ask("不应被缓存的提问");
  vi.useFakeTimers();
  vi.mocked(invoke).mockImplementationOnce(async (name, args) => {
    expect(name).toBe("pi_send");
    const frame = parsePiCommand(JSON.parse((args as { command: string }).command));
    if (frame.type !== "prompt") throw new Error("expected prompt");
    commands.push(frame);
    if (failure === "missing delivery") {
      emit({ ...ids(frame), type: "ack", command: "prompt", requestId: frame.requestId });
      return new Promise(() => {});
    }
  });
  click("发送提问");
  const old = listeners.get("next-pi-event")!;
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(listeners.size).toBe(0);
  expect(invoke).toHaveBeenLastCalledWith("pi_stop", { instanceId });
  expect(screen.getByRole("alert").textContent).toContain("超时");
  expect(document.body.textContent).not.toContain("不应被缓存的提问");
  old({ ...ids(prompt()), type: "tool_request", callId: crypto.randomUUID(), name: "read_blocks", argumentsJson: "{}" });
  expect(commands.some(command => command.type === "tool_result")).toBe(false);
});

it.each(["native", "bridge"])("drains a terminal crossing cancellation at the %s and keeps the next run usable", async where => {
  const { session, callbacks, controller } = await client();
  const pending = session.prompt(callbacks, controller.signal);
  const run = prompt();
  const finished = () => { turn(run, 1); outcome(run); };
  let canceled = false;
  vi.mocked(invoke).mockImplementationOnce(async (name, args) => {
    expect(name).toBe("pi_send");
    const command = parsePiCommand(JSON.parse((args as { command: string }).command));
    expect(command.type).toBe("abort");
    canceled = true;
    if (where === "native") {
      queueMicrotask(finished);
      throw "STALE";
    }
    finished();
    emit({ type: "error", instanceId, requestId: command.requestId, code: "STALE" });
  });
  controller.abort();
  await expect(pending).rejects.toBe("STALE");
  expect(canceled).toBe(true);
  expect(session.issue).toBeUndefined();
  const retry = session.prompt(callbacks, new AbortController().signal);
  turn(prompt(), 1);
  outcome(prompt(), 1, "second");
  expect((await retry).answer).toBe("second");
  await session.close();
});

it.each(["duplicate", "bad ack", "pending", "missing turn", "failed tool", "unknown"])(
  "never accepts a terminal reply after %s", async kind => {
    const { session, callbacks, controller } = await client();
    if (kind === "bad ack") transform = ack => "callId" in ack ? { ...ack, callId: crypto.randomUUID() } : ack;
    if (kind === "failed tool") callbacks.execute = () => ({ resultJson: '{"error":"SCOPE"}', isError: true });
    const pending = expect(session.prompt(callbacks, controller.signal)).rejects.toBe("PROTOCOL");
    const run = prompt();
    const callId = crypto.randomUUID();
    if (kind !== "missing turn") tool(run, callId, kind === "unknown" ? { name: "read_file" } : {});
    if (kind !== "pending") {
      await Promise.resolve();
      await Promise.resolve();
      if (kind === "duplicate") tool(run, callId);
      if (kind !== "missing turn") { turn(run, 1); turn(run, 2); }
    }
    outcome(run, 2);
    await pending;
    if (kind === "duplicate") expect(callbacks.execute).toHaveBeenCalledTimes(1);
    await session.close();
  },
);
