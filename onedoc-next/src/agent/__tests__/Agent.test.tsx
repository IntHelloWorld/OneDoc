// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { parsePiCommand, type PiCommand } from "../../../agent-sidecar/src/protocol";
import report from "../../../resources/report.json";
import water from "../../../resources/water.json";
import { Library } from "../../App";
import { useWriter } from "../../writer/useWriter";
import { useAgent } from "../useAgent";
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

function fixture(blocks: DocBlock[] = draft): Workspace {
  return {
    document: { ...sample, id: "new", name: "本机文件名", blocks }, sample,
    paths: { documents: "documents", templates: "templates", recovery: "recovery" },
    catalog: { entries: [], issues: [] }, documents: { entries: [], issues: [] },
  };
}

function mount(blocks?: DocBlock[]) {
  render(<Library workspace={fixture(blocks)} />);
}

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = (name: string) => fireEvent.click(button(name));
const ask = (value: string) => fireEvent.change(screen.getByLabelText("向 Agent 提问"), { target: { value } });

async function connect(blocks?: DocBlock[]) {
  mount(blocks);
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

const field = (n: number) => screen.getByLabelText("正文 " + n) as HTMLTextAreaElement;
const write = (mode = "文末新增") => {
  click(mode);
  fireEvent.change(screen.getByLabelText("写作指令"), { target: { value: "复核本次结果" } });
  click("生成提案");
  return prompt();
};
const add = { after: "end", blocks: [{ type: "paragraph", text: "本次新增" }] };
async function request(run: Run, name: string, input: unknown) {
  await act(async () => tool(run, crypto.randomUUID(), { name, argumentsJson: JSON.stringify(input) }));
  const result = commands.at(-1)!;
  if (result.type !== "tool_result") throw new Error("missing host reply");
  return result;
}
async function complete(run: Run, start = 1) {
  await act(async () => { turn(run, start); turn(run, start + 1); outcome(run, start + 1, "复核完毕"); });
  await screen.findByText("全部应用");
}

it("reviews disjoint edits together, leaves the image intact and isolates typing on either side", async () => {
  await connect();
  fireEvent.change(field(2), { target: { value: "付款次数未定" } });
  click("选择第 2 个内容块");
  click("选择第 4 个内容块");
  const run = write("修改正文");
  expect(run.scope).toBe("edit_selection");
  const picture = document.querySelector("article img")!.getAttribute("src");
  await request(run, "read_blocks", {});
  await act(async () => turn(run, 1));
  await request(run, "edit_text", { ref: "b1@1", field: "text", oldText: "未定", newText: "已定" });
  await request(run, "edit_text", { ref: "b2@1", field: "text", oldText: "40", newText: "43" });
  expect(document.querySelector(".pi-activity pre")).toBeNull();
  await complete(run, 2);
  expect(field(2).value).toBe("付款次数未定");
  expect(field(4).value).toBe("通过 40 次");
  const review = document.querySelector(".pi-review")!;
  expect(review.querySelectorAll("[data-change=edit]")).toHaveLength(2);
  expect(review.textContent).toContain("1 个内容块未变");
  expect(review.textContent).not.toContain("禁止披露");
  expect(review.textContent).toContain("付款次数已定");
  expect(review.textContent).toContain("通过 43 次");
  const accept = button("全部应用");
  act(() => { accept.click(); accept.click(); });
  expect(await screen.findByText("已应用全部更改。可一次撤销。")).toBeTruthy();
  expect(field(2).value).toBe("付款次数已定");
  expect(field(4).value).toBe("通过 43 次");
  expect(document.querySelector("article img")!.getAttribute("src")).toBe(picture);
  fireEvent.change(field(2), { target: { value: "手动修改" } });
  click("撤销");
  expect(field(2).value).toBe("付款次数已定");
  click("撤销");
  expect(field(2).value).toBe("付款次数未定");
  expect(field(4).value).toBe("通过 40 次");
  click("撤销");
  expect(field(2).value).toBe("付款次数");
  expect(button("撤销").disabled).toBe(true);
});

it("keeps pending work out of save and allows rejection while the original is being saved", async () => {
  await connect();
  const run = write();
  expect(run.scope).toBe("append");
  await request(run, "insert_blocks", add);
  await complete(run);
  let finish!: (reply: unknown) => void;
  const pending = new Promise(resolve => { finish = resolve; });
  let candidate!: { name: string; id: string; blocks: DocBlock[] };
  vi.mocked(invoke).mockImplementationOnce(async (method, args) => {
    expect(method).toBe("save_document");
    candidate = JSON.parse((args as { documentJson: string }).documentJson);
    return pending;
  });
  click("保存");
  expect(candidate.blocks).toEqual(draft);
  expect(button("全部应用").disabled).toBe(true);
  click("全部放弃");
  await act(async () => finish({ name: candidate.name, id: candidate.id, revision: "a".repeat(64) }));
  expect(document.querySelector(".file-state")?.textContent).toBe("已保存");
  expect(document.querySelectorAll("article [data-block-id]")).toHaveLength(4);
  expect(button("撤销").disabled).toBe(true);
  expect(document.body.textContent).not.toContain("本次新增");
});

it.each(["edit", "selection", "document", "template", "provider", "close", "exit"])(
  "invalidates review after %s without publishing anything", async kind => {
    await connect();
    const run = write();
    await request(run, "insert_blocks", add);
    await complete(run);
    if (kind === "edit") {
      fireEvent.change(field(2), { target: { value: "临时编辑" } });
      click("撤销");
    }
    if (kind === "selection") click("选择第 2 个内容块");
    if (kind === "document") click("新建文档");
    if (kind === "template") fireEvent.change(screen.getByLabelText("选择样式模板"), { target: { value: "brief" } });
    if (kind === "provider") {
      click("设置");
      click("断开连接");
      await screen.findByText("未连接");
      click("我的文档");
    }
    if (kind === "close") { click("收起 Agent"); click("Agent"); }
    if (kind === "exit") await act(async () => listeners.get("next-pi-exit")!({ instanceId, code: "EXIT" }));
    expect(screen.queryByText("全部应用")).toBeNull();
    expect(document.body.textContent).not.toContain("本次新增");
    expect(document.querySelectorAll("article [data-block-id]")).toHaveLength(4);
  },
);

it.each(["error", "abort", "no tools", "echo"])("never offers partial work or unchecked output after %s", async kind => {
  await connect();
  const run = write();
  if (kind !== "no tools") await request(run, "insert_blocks", add);
  if (kind === "echo") {
    await act(async () => turn(run, 1));
    await request(run, "read_blocks", {});
    await act(async () => turn(run, 2));
    await request(run, "edit_text", { ref: "b1@1", field: "text", oldText: "本次", newText: "敏感" });
    expect(document.body.textContent).not.toContain("敏感新增");
  }
  if (kind === "abort") {
    click("停止");
    await waitFor(() => expect(commands.at(-1)?.type).toBe("abort"));
  } else if (kind === "no tools") {
    await act(async () => { turn(run, 1); outcome(run, 1, "我已经写了三段"); });
    await screen.findByText("未产生更改，正文保持不变");
  } else {
    await act(async () => {
      const finalTurn = kind === "echo" ? 3 : 1;
      turn(run, finalTurn);
      emit({ ...ids(run), type: "agent_end", turns: finalTurn, stopReason: "error", hadToolError: true,
        code: kind === "echo" ? "ECHO" : "PROVIDER" });
    });
    expect(screen.getByRole("alert").textContent).toContain(kind === "echo" ? "敏感信息" : "未完成");
  }
  expect(document.body.textContent).not.toContain("敏感新增");
  expect(screen.queryByText("全部应用")).toBeNull();
  expect(button("撤销").disabled).toBe(true);
});

it.each(["select", "clear", "scope", "toggle", "edit", "undo", "template", "reject"])(
  "does not race a same-batch %s against acceptance", async kind => {
    const { session } = await client();
    const workspace = fixture();
    const { result } = renderHook(() => {
      const writer = useWriter(workspace);
      return { writer, agent: useAgent(writer, session, true) };
    });
    act(() => { result.current.agent.toggle(); result.current.writer.select("secret-2"); });
    act(() => { result.current.agent.setScope("edit_selection"); result.current.agent.setInstruction("修改"); });
    let pending!: Promise<void>;
    act(() => { pending = result.current.agent.run(); });
    const run = prompt();
    await request(run, "read_blocks", {});
    await act(async () => turn(run, 1));
    await request(run, "edit_text", { ref: "b1@1", field: "text", oldText: "次数", newText: "记录" });
    await act(async () => { turn(run, 2); turn(run, 3); outcome(run, 3); await pending; });
    const { agent, writer } = result.current;
    expect(agent.job?.state).toBe("review");
    act(() => {
      if (kind === "select") writer.select("secret-4");
      if (kind === "clear") writer.clearSelection();
      if (kind === "scope") agent.setScope("append");
      if (kind === "toggle") agent.toggle();
      if (kind === "edit" || kind === "undo") writer.edit(block("secret-2", "手动改写"));
      if (kind === "undo") writer.undo();
      if (kind === "template") writer.applyTemplate({ ...writer.doc.template, name: "新模板" });
      if (kind === "reject") agent.reset();
      agent.accept();
    });
    expect(result.current.writer.doc.blocks[1]).toEqual(block("secret-2", kind === "edit" ? "手动改写" : "付款次数"));
    if (kind === "select") expect(result.current.writer.selected).toEqual({ first: 1, last: 3 });
    expect(result.current.agent.job?.state).not.toBe("applied");
    await session.close();
  },
);

const payment: DocBlock = {
  type: "table", id: "secret-table", caption: "模块执行结果",
  rows: [["Module", "Passed", "Executed", "Rate"], ["Control", "40", "50", "80%"], ["Payment", "40", "50", "80%"]],
};
const rowValues = (row: number) => Array.from(document.querySelectorAll<HTMLTextAreaElement>(
  "article .editable-block[data-type=table] tr:nth-child(" + row + ") textarea",
), input => input.value);

it("shows two exact payment cell edits, rejects, retries and commits them with the conclusion once", async () => {
  await connect([draft[0], payment, draft[2], block("after", "通过 40/50，比例 80%")]);
  const unchanged = ["Payment", "40", "50", "80%"];
  const expected = ["Payment", "43", "50", "86%"];
  for (const approve of [false, true]) {
    if (!approve) {
      click("选择第 2 个内容块");
      click("选择第 4 个内容块");
    }
    const run = write("修改正文");
    await request(run, "read_blocks", {});
    await act(async () => turn(run, 1));
    await request(run, "edit_table", { ref: "b1@1", op: "set_cells", cells: [
      { row: 3, column: 2, oldValue: "40", newValue: "43" },
      { row: 3, column: 4, oldValue: "80%", newValue: "86%" },
    ] });
    await request(run, "edit_text", {
      ref: "b2@1", field: "text", oldText: "40/50，比例 80%", newText: "43/50，比例 86%",
    });
    await complete(run, 2);
    const panel = document.querySelector(".pi-review")!;
    const cells = Array.from(panel.querySelectorAll<HTMLElement>("[data-diff=cell]"), el => [
      el.dataset.row, el.dataset.column, el.querySelector("del")?.textContent, el.querySelector("ins")?.textContent,
    ]);
    expect(cells).toEqual([["3", "2", "40", "43"], ["3", "4", "80%", "86%"]]);
    expect(panel.textContent).toContain("Payment · Passed");
    expect(panel.textContent).toContain("Payment · Rate");
    expect(panel.textContent).not.toContain("禁止披露");
    expect(panel.textContent).toContain("通过 43/50，比例 86%");
    expect(field(4).value).toBe("通过 40/50，比例 80%");
    expect(rowValues(3)).toEqual(unchanged);
    expect(button("撤销").disabled).toBe(true);
    click(approve ? "全部应用" : "全部放弃");
    if (!approve) expect(rowValues(3)).toEqual(unchanged);
  }
  await screen.findByText("已应用全部更改。可一次撤销。");
  expect(rowValues(2)).toEqual(["Control", "40", "50", "80%"]);
  expect(rowValues(3)).toEqual(expected);
  expect(field(4).value).toBe("通过 43/50，比例 86%");
  click("撤销");
  expect(rowValues(3)).toEqual(unchanged);
  expect(field(4).value).toBe("通过 40/50，比例 80%");
  expect(button("撤销").disabled).toBe(true);
  click("重做");
  expect(rowValues(3)).toEqual(expected);
  expect(field(4).value).toBe("通过 43/50，比例 86%");
  expect(button("重做").disabled).toBe(true);
});

it("shows entire removed content, remaining neighbors and affected table structure, including empty cells", async () => {
  await connect([draft[0], payment, draft[1], draft[2], draft[3]]);
  click("选择第 2 个内容块");
  click("选择第 3 个内容块");
  const run = write("修改正文");
  await request(run, "read_blocks", {});
  await act(async () => turn(run, 1));
  await request(run, "edit_table", { ref: "b1@1", op: "insert_column", column: 1, values: ["ID", "01", ""] });
  await request(run, "delete_blocks", { refs: ["b2@1"] });
  await complete(run, 2);
  const panel = document.querySelector(".pi-review")!;
  expect(panel.querySelector("[data-change=delete] .pi-removal")!.textContent).toContain("付款次数");
  const neighbors = panel.querySelector(".pi-neighbors")!.textContent;
  expect(neighbors).toContain("第 2 块 · 表格");
  expect(neighbors).toContain("第 3 块 · 图片");
  expect(panel.textContent).not.toContain("禁止披露");
  expect(Array.from(panel.querySelectorAll(".pi-axis ins"), el => el.textContent)).toEqual(["ID", "01", "空值"]);
  expect(panel.querySelector("[data-diff=insert_column]")!.textContent).toContain("新增第 1 列");
  expect(field(3).value).toBe("付款次数");
  click("全部应用");
  await screen.findByText("已应用全部更改。可一次撤销。");
  expect(rowValues(3)).toEqual(["", "Payment", "40", "50", "80%"]);
  expect(document.querySelectorAll("article .editable-block")).toHaveLength(4);
  expect(document.querySelector("article .editable-block[data-type=image]")).toBeTruthy();
  click("撤销");
  expect(field(3).value).toBe("付款次数");
  expect(rowValues(3)).toEqual(["Payment", "40", "50", "80%"]);
});

it("distinguishes whitespace-only cells and invisible trailing changes in review", async () => {
  await connect([{ type: "table", id: "cells", caption: "空格", rows: [["A", "B"], [" ", "40"]] }]);
  click("选择第 1 个内容块");
  const run = write("修改正文");
  await request(run, "read_blocks", {});
  await act(async () => turn(run, 1));
  await request(run, "edit_table", { ref: "b1@1", op: "set_cells", cells: [
    { row: 2, column: 1, oldValue: " ", newValue: "\u3000" },
    { row: 2, column: 2, oldValue: "40", newValue: "40 " },
  ] });
  await complete(run, 2);
  const cells = document.querySelectorAll(".pi-review [data-diff=cell]");
  expect(cells[0].querySelector("del code")!.textContent).toContain("U+0020");
  expect(cells[0].querySelector("ins code")!.textContent).toContain("U+3000");
  expect(cells[1].querySelector("del")!.textContent).toBe("40");
  expect(cells[1].querySelector("ins code")!.textContent).toContain("40⟦U+0020⟧");
  click("全部应用");
  await screen.findByText("已应用全部更改。可一次撤销。");
  expect(rowValues(2)).toEqual(["\u3000", "40 "]);
});

it("limits local deletion context by whole code points and never discloses the neighbors to Pi", async () => {
  const prefix = "𠮷".repeat(24);
  await connect([block("prefix", prefix + "外".repeat(20000)), draft[1], draft[2]]);
  click("选择第 2 个内容块");
  const run = write("修改正文");
  await request(run, "read_blocks", {});
  await act(async () => turn(run, 1));
  await request(run, "delete_blocks", { refs: ["b1@1"] });
  await complete(run, 2);
  const neighbors = document.querySelector(".pi-neighbors")!.textContent;
  expect(neighbors).toContain(prefix + "…");
  expect(neighbors).not.toMatch(/外|禁止披露/);
  expect(JSON.stringify(commands)).not.toMatch(/𠮷|禁止披露/);
});
