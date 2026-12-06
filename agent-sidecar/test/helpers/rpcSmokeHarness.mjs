import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import {
  appendSessionMessages,
  saveSessionMeta,
} from "../../dist/sessionStore.js";

export const EXPECTED_TOOLS = [
  "od_tree",
  "od_read",
  "od_search",
  "od_edit",
  "od_write",
  "inspect_style_profile",
  "list_workspace_files",
  "read_workspace_file",
  "search_workspace",
  "update_style_profile",
  "lint_document",
  "export_docx",
  "export_pdf",
];

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.resolve(__dirname, "..", "..", "dist", "server.js");

/**
 * Spawns `dist/server.js` against isolated temporary auth & workspace dirs,
 * providing JSONL RPC framing and deterministic event/ACK waiters.
 */
export function createRpcSmokeHarness() {
  const tmpPiDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-pi-auth-"));
  const tmpWsDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-pi-ws-"));

  const child = spawn(process.execPath, [serverEntry], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      PI_CODING_AGENT_DIR: tmpPiDir,
      ANTHROPIC_AUTH_TOKEN: "sk-smoke-env-token",
      ANTHROPIC_API_KEY: "",
      OPENAI_API_KEY: "",
      DEEPSEEK_API_KEY: "",
      GEMINI_API_KEY: "",
    },
  });

  let stderrBuf = "";
  child.stderr.on("data", (d) => {
    stderrBuf += d.toString();
  });

  const rl = readline.createInterface({ input: child.stdout });
  const events = [];
  const waiters = [];

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const ev = JSON.parse(trimmed);
    events.push(ev);
    while (waiters.length > 0) {
      const idx = waiters.findIndex((w) => w.pred(ev));
      if (idx === -1) break;
      const [w] = waiters.splice(idx, 1);
      w.resolve(ev);
    }
  });

  function waitForEvent(pred, label, timeoutMs = 8000) {
    const existing = events.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timeout waiting for ${label}. stderr=${stderrBuf}`));
      }, timeoutMs);
      waiters.push({
        pred,
        resolve: (ev) => {
          clearTimeout(timer);
          resolve(ev);
        },
      });
    });
  }

  function clearEvents() {
    events.length = 0;
  }

  function send(cmd) {
    child.stdin.write(`${JSON.stringify(cmd)}\n`);
  }

  function sendRawLine(rawLine) {
    child.stdin.write(`${rawLine}\n`);
  }

  function sendAndWaitAck(cmd, label) {
    clearEvents();
    send(cmd);
    return waitForEvent(
      (e) => e.type === "command_result" && e.requestId === cmd.requestId,
      label
    );
  }

  function sendAndWaitAckWith(cmd, companionPred, ackLabel, companionLabel) {
    clearEvents();
    send(cmd);
    return Promise.all([
      waitForEvent(
        (e) => e.type === "command_result" && e.requestId === cmd.requestId,
        ackLabel
      ),
      waitForEvent(companionPred, companionLabel),
    ]);
  }

  function closeAndWait() {
    child.stdin.end();
    return new Promise((resolve) => child.on("close", resolve));
  }

  function kill() {
    child.kill();
  }

  function cleanup() {
    rl.close();
    fs.rmSync(tmpPiDir, { recursive: true, force: true });
    fs.rmSync(tmpWsDir, { recursive: true, force: true });
  }

  return {
    tmpPiDir,
    tmpWsDir,
    events,
    waitForEvent,
    clearEvents,
    send,
    sendRawLine,
    sendAndWaitAck,
    sendAndWaitAckWith,
    closeAndWait,
    kill,
    cleanup,
  };
}

export function buildConfigureMatrix(codexFirstModel) {
  const validConfigs = [
    {
      mode: "oauth",
      provider: "openai-codex",
      api: codexFirstModel.api,
      baseUrl: "",
      apiKey: "",
      model: codexFirstModel.id,
    },
    {
      mode: "apikey",
      provider: "anthropic",
      api: "anthropic-messages",
      baseUrl: "",
      apiKey: "",
      model: "claude-sonnet-4-5",
    },
    {
      mode: "builtin",
      provider: "anthropic",
      api: "anthropic-messages",
      baseUrl: "",
      apiKey: "",
      model: "claude-sonnet-4-5",
    },
    {
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "test-key",
      model: "deepseek-chat",
    },
    {
      mode: "custom",
      provider: "custom-endpoint",
      api: "google-generative-ai",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiKey: "test-key",
      model: "gemini-2.5-pro",
    },
  ];

  const invalidConfigs = [
    {
      mode: "oauth",
      provider: "deepseek",
      api: "openai-completions",
      baseUrl: "",
      apiKey: "",
      model: "deepseek-flash",
    },
    {
      mode: "apikey",
      provider: "openai-codex",
      api: "openai-codex-responses",
      baseUrl: "",
      apiKey: "",
      model: codexFirstModel.id,
    },
    {
      mode: "oauth",
      provider: "anthropic",
      api: "anthropic-messages",
      baseUrl: "",
      apiKey: "",
      model: "nonexistent-model-404",
    },
    {
      mode: "bogus-mode",
      provider: "anthropic",
      api: "anthropic-messages",
      baseUrl: "",
      apiKey: "",
      model: "claude-sonnet-4-5",
    },
    {
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "",
      apiKey: "sk-1",
      model: "deepseek-chat",
    },
  ];

  return { validConfigs, invalidConfigs };
}

export function seedSmokeSessions(tmpWsDir) {
  const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const makeUsage = (tokens) => ({
    input: tokens / 2,
    output: tokens / 2,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: tokens,
    cost: zeroCost,
  });

  appendSessionMessages(tmpWsDir, "sess-alpha", [
    {
      role: "user",
      content: [
        { type: "text", text: "请起草年度工作总结报告，包含关键数据与下一阶段规划。" },
      ],
      timestamp: 1700000001000,
    },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "先检查当前样式规范与文档大纲。" },
        {
          type: "toolCall",
          id: "call-1",
          name: "inspect_style_profile",
          arguments: {},
        },
      ],
      api: "openai-completions",
      provider: "custom",
      model: "deepseek-chat",
      usage: makeUsage(20),
      stopReason: "toolUse",
      timestamp: 1700000002000,
    },
    {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "inspect_style_profile",
      content: [{ type: "text", text: '{"activeStyle":{}}' }],
      isError: false,
      timestamp: 1700000003000,
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "已完成年度工作总结报告初稿。" }],
      api: "openai-completions",
      provider: "custom",
      model: "deepseek-chat",
      usage: makeUsage(20),
      stopReason: "stop",
      timestamp: 1700000004000,
    },
  ]);
  saveSessionMeta(tmpWsDir, {
    sessionId: "sess-alpha",
    docKey: "doc-alpha.od",
    title: "请起草年度工作总结报告，包含关键数据与下一阶段规划。",
    updatedAt: "2026-11-26T10:00:00.000Z",
    messageCount: 2,
    preview: "已完成年度工作总结报告初稿。",
  });

  appendSessionMessages(tmpWsDir, "sess-beta", [
    {
      role: "user",
      content: "帮我审阅投标文件技术方案。",
      timestamp: 1700000010000,
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "已审阅投标文件并提出 3 点修改建议。" }],
      api: "openai-completions",
      provider: "custom",
      model: "deepseek-chat",
      usage: makeUsage(20),
      stopReason: "stop",
      timestamp: 1700000011000,
    },
  ]);
  saveSessionMeta(tmpWsDir, {
    sessionId: "sess-beta",
    docKey: "doc-beta.od",
    title: "帮我审阅投标文件技术方案。",
    updatedAt: "2026-11-26T12:00:00.000Z",
    messageCount: 2,
    preview: "已审阅投标文件并提出 3 点修改建议。",
  });

  appendSessionMessages(tmpWsDir, "sess-alpha-2", [
    {
      role: "user",
      content: "继续补充年度报告第三章",
      timestamp: 1700000008000,
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "已补充第三章内容。" }],
      api: "openai-completions",
      provider: "custom",
      model: "deepseek-chat",
      usage: makeUsage(10),
      stopReason: "stop",
      timestamp: 1700000009000,
    },
  ]);
  saveSessionMeta(tmpWsDir, {
    sessionId: "sess-alpha-2",
    docKey: "doc-alpha.od",
    title: "继续补充年度报告第三章",
    updatedAt: "2026-11-26T11:00:00.000Z",
    messageCount: 2,
    preview: "已补充第三章内容。",
  });

  appendSessionMessages(tmpWsDir, "sess-legacy", [
    {
      role: "user",
      content: "旧版历史会话测试",
      timestamp: 1700000000000,
    },
    {
      role: "assistant",
      content: [{ type: "text", text: "旧版回复内容" }],
      api: "openai-completions",
      provider: "custom",
      model: "deepseek-chat",
      usage: makeUsage(10),
      stopReason: "stop",
      timestamp: 1700000000500,
    },
  ]);
}
