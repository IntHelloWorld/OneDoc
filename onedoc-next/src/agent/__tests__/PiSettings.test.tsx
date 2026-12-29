// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { PiSettings, usePiConnection } from "../PiSettings";
import { PiSession, readProfile } from "../session";
import { parsePiCommand, type PiCommand } from "../../../agent-sidecar/src/protocol";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

const profile = { baseUrl: "https://test.example/v1", model: "deepseek-v4.1-flash" };
const first = "a".repeat(32);
const second = "b".repeat(32);
const bridge = vi.mocked(invoke);
const listeners = new Map<string, (payload: unknown) => void>();
const commands: PiCommand[] = [];
const emit = (payload: unknown) => listeners.get("next-pi-event")!(payload);
const exit = (instanceId: string) => listeners.get("next-pi-exit")!({ instanceId, code: "EXIT" });
const ack = ({ type, ...command }: PiCommand, extra = {}) =>
  emit({ ...command, type: "ack", command: type, ...extra });
function end(command: PiCommand, extra = {}) {
  if (command.type === "configure") throw new Error("expected a run");
  const { instanceId, revision, runId } = command;
  emit({ type: "agent_end", instanceId, revision, runId, stopReason: "stop", hadToolError: false, ...extra });
}

let instance: string;
let respond: (command: PiCommand) => void;
let start: () => Promise<unknown>;

beforeEach(() => {
  instance = first;
  respond = command => ack(command);
  start = async () => ({ ...profile, instanceId: instance });
  vi.mocked(listen).mockImplementation(async (event, handler) => {
    listeners.set(event, payload => handler({ event, id: 0, payload }));
    return () => { listeners.delete(event); };
  });
  bridge.mockImplementation(async (name, args) => {
    switch (name) {
      case "pi_profile": return profile;
      case "pi_start": return start();
      case "pi_stop": return;
      case "pi_send": {
        const { command, instanceId } = args as { command: string; instanceId: string };
        const parsed = parsePiCommand(JSON.parse(command));
        expect(parsed.instanceId).toBe(instanceId);
        commands.push(parsed);
        respond(parsed);
        return;
      }
      default: throw new Error("Unexpected IPC");
    }
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  commands.length = 0;
  listeners.clear();
  vi.resetAllMocks();
});

function Panel() {
  const connection = usePiConnection();
  return <PiSettings connection={connection} />;
}

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
async function mount() {
  const app = render(<Panel />);
  expect(bridge).not.toHaveBeenCalled();
  click("读取本机配置");
  await screen.findByText(profile.baseUrl);
  expect(screen.getByText(profile.model)).toBeTruthy();
  expect(bridge.mock.calls).toEqual([["pi_profile", {}]]);
  expect(listeners.size).toBe(0);
  return app;
}

it("waits for matching acceptance and termination, handles an exit, then reconnects without reusing identity", async () => {
  await mount();
  click("测试连接");
  await waitFor(() => expect(commands).toHaveLength(2));
  const [configure, check] = commands;
  expect(configure.type).toBe("configure");
  expect(check.type).toBe("check");
  expect(check.revision).toBe(configure.revision);
  expect(check.requestId).not.toBe(configure.requestId);
  expect(JSON.stringify(commands)).not.toContain("test.example");
  await act(async () => {
    end(check, { runId: crypto.randomUUID() });
    end(check, { instanceId: second });
    exit(second);
  });
  expect(screen.getByText("正在测试")).toBeTruthy();
  await act(async () => end(check));
  expect(screen.getByText("测试通过")).toBeTruthy();
  await act(async () => exit(first));
  expect(screen.getByRole("alert").textContent).toContain("已退出");
  expect(listeners.size).toBe(0);
  instance = second;
  respond = command => {
    ack(command);
    if (command.type === "check") {
      end(check, { stopReason: "error" });
      end(command);
    }
  };
  click("测试连接");
  await screen.findByText("测试通过");
  click("断开连接");
  await screen.findByText("未连接");
  expect(bridge).toHaveBeenLastCalledWith("pi_stop", { instanceId: second });
  expect(listeners.size).toBe(0);
});

it("cancels during startup before any send and reaps the late child", async () => {
  let release!: () => void;
  start = () => new Promise(resolve => { release = () => resolve({ ...profile, instanceId: first }); });
  await mount();
  click("测试连接");
  await waitFor(() => expect(bridge).toHaveBeenCalledWith("pi_start", {}));
  click("取消测试");
  await screen.findByText("已取消");
  expect(listeners.size).toBe(0);
  expect(bridge).not.toHaveBeenCalledWith("pi_stop", expect.anything());
  await act(async () => release());
  expect(screen.getByText("已取消")).toBeTruthy();
  expect(commands).toEqual([]);
  expect(bridge).toHaveBeenLastCalledWith("pi_stop", { instanceId: first });
});

it("does not send a check while configure is pending, even after cancel", async () => {
  respond = () => {};
  await mount();
  click("测试连接");
  await waitFor(() => expect(commands).toHaveLength(1));
  click("取消测试");
  await screen.findByText("已取消");
  expect(commands).toHaveLength(1);
  expect(listeners.size).toBe(0);
});

it.each([false, true])("aborts through Pi on cancellation (leaving settings = %s) and ignores a racing success", async leave => {
  respond = command => {
    ack(command);
    if (command.type === "abort") end(command);
  };
  const app = await mount();
  click("测试连接");
  await waitFor(() => expect(commands).toHaveLength(2));
  if (leave) app.unmount();
  else click("取消测试");
  await waitFor(() => expect(listeners.size).toBe(0));
  expect(commands.map(c => c.type)).toEqual(["configure", "check", "abort"]);
  expect(commands[2]).toMatchObject({ ...commands[1], requestId: expect.any(String), type: "abort" });
  expect(commands[2].requestId).not.toBe(commands[1].requestId);
  if (!leave) expect(screen.getByText("已取消")).toBeTruthy();
});

it.each(["revision", "run", "command", "early end", "tool error", "malformed", "exit", "length", "denied"])(
  "fails closed on %s and never renders upstream data", async kind => {
    respond = command => {
      if (command.type === "configure") return ack(command);
      switch (kind) {
        case "revision": return ack(command, { revision: command.revision + 1 });
        case "run": return ack(command, { runId: crypto.randomUUID() });
        case "command": return ack(command, { command: "abort" });
        case "early end": return end(command);
        case "exit": return exit(first);
        case "denied": return emit({ type: "error", instanceId: first, requestId: command.requestId, code: "DENIED" });
        case "malformed": return ack(command, { detail: "forbidden diagnostic" });
        case "tool error": ack(command); return end(command, { hadToolError: true });
        case "length": ack(command); return end(command, { stopReason: "length" });
      }
    };
    await mount();
    click("测试连接");
    await screen.findByRole("alert");
    expect(screen.queryByText("测试通过")).toBeNull();
    expect(document.body.textContent).not.toContain("forbidden diagnostic");
    expect(listeners.size).toBe(0);
  },
);

it("rejects a changed destination and early child death without sending configuration", async () => {
  const signal = new AbortController().signal;
  for (const death of [false, true]) {
    const client = new PiSession(vi.fn());
    start = async () => {
      if (death) exit(first);
      return { ...profile, instanceId: first, baseUrl: "https://other.example/v1" };
    };
    await expect(client.start(profile, signal)).rejects.toBe(death ? "EXIT" : "PROFILE");
    await client.close();
  }
  expect(commands).toEqual([]);
});

it("times out a stalled launch, fences retries and retires a late instance", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  start = () => new Promise(resolve => { release = () => resolve({ ...profile, instanceId: first }); });
  const signal = new AbortController().signal;
  const firstSession = new PiSession(vi.fn());
  const timedOut = expect(firstSession.start(profile, signal)).rejects.toBe("TIMEOUT");
  await vi.advanceTimersByTimeAsync(10_000);
  await timedOut;
  await firstSession.close();
  const retry = new PiSession(vi.fn());
  await expect(retry.start(profile, signal)).rejects.toBe("BUSY");
  await retry.close();
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(bridge).toHaveBeenLastCalledWith("pi_stop", { instanceId: first });
  expect(commands).toHaveLength(0);
  expect(listeners.size).toBe(0);
});

it("frees a listener that settles after startup was canceled", async () => {
  const ticket = new AbortController();
  let release!: () => void;
  const off = vi.fn();
  vi.mocked(listen).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(off); }));
  const session = new PiSession(vi.fn());
  const pending = expect(session.start(profile, ticket.signal)).rejects.toBe("EXIT");
  ticket.abort();
  await pending;
  await session.close();
  release();
  await waitFor(() => expect(off).toHaveBeenCalledTimes(1));
  expect(bridge).not.toHaveBeenCalled();
});

it("bounds unknown acknowledgements and missing terminal events", async () => {
  vi.useFakeTimers();
  for (const acknowledged of [false, true]) {
    const signal = new AbortController().signal;
    const client = new PiSession(vi.fn());
    await client.start(profile, signal);
    respond = command => ack(command, acknowledged ? {} : { requestId: crypto.randomUUID() });
    const failed = expect(client.check(signal)).rejects.toBe("TIMEOUT");
    await vi.advanceTimersByTimeAsync(acknowledged ? 50_000 : 10_000);
    await failed;
    await client.close();
    respond = command => ack(command);
  }
});

it("rejects malformed profiles, untrusted diagnostics and missing credentials before starting Node", async () => {
  for (const value of [
    { ...profile, baseUrl: "https://secret@test.example/v1" },
    { ...profile, apiKey: "forbidden diagnostic" },
    { ...profile, model: "other" },
  ]) {
    bridge.mockResolvedValueOnce(value);
    await expect(readProfile()).rejects.toBe("PROFILE");
  }
  render(<Panel />);
  bridge.mockRejectedValueOnce("forbidden diagnostic").mockRejectedValueOnce("NO_KEY");
  click("读取本机配置");
  await screen.findByRole("alert");
  expect(document.body.textContent).not.toContain("forbidden diagnostic");
  click("读取本机配置");
  await screen.findByText(/OPENAI_API_KEY/);
  expect(bridge.mock.calls.every(([name]) => name === "pi_profile")).toBe(true);
});
