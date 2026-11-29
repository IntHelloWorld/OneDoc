import fs from "node:fs";
import path from "node:path";
import type { Api, Context, Message, Model } from "@earendil-works/pi-ai";
import type { AgentMessage, StreamFn } from "@earendil-works/pi-agent-core";
import type { RestoredUiMessage, SessionSummary } from "./protocol/index.js";

function safeSessionId(sessionId: string): string {
  return sessionId.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function sessionsDir(workspacePath: string): string {
  return path.join(workspacePath, ".onedoc", "sessions");
}

function sessionFilePath(workspacePath: string, sessionId: string): string {
  return path.join(sessionsDir(workspacePath), `${safeSessionId(sessionId)}.jsonl`);
}

function sessionMetaPath(workspacePath: string, sessionId: string): string {
  return path.join(
    sessionsDir(workspacePath),
    `${safeSessionId(sessionId)}.meta.json`
  );
}

function formatTimestamp(ts: unknown): string {
  if (typeof ts === "number" && Number.isFinite(ts)) {
    return new Date(ts).toISOString();
  }
  if (typeof ts === "string" && ts.trim()) {
    return ts;
  }
  return new Date().toISOString();
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function extractUserText(msg: AgentMessage): string {
  const c = (msg as { content?: unknown }).content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c
      .map((part) => {
        if (!part || typeof part !== "object") return "";
        const p = part as { type?: string; text?: string };
        return p.type === "text" && typeof p.text === "string" ? p.text : "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function extractAssistantParts(msg: AgentMessage): {
  text: string;
  thinking: string;
} {
  const c = (msg as { content?: unknown }).content;
  if (typeof c === "string") {
    return { text: c, thinking: "" };
  }
  if (Array.isArray(c)) {
    const textParts: string[] = [];
    const thinkingParts: string[] = [];
    for (const part of c) {
      if (!part || typeof part !== "object") continue;
      const p = part as {
        type?: string;
        text?: string;
        thinking?: string;
        redacted?: boolean;
      };
      if (p.type === "text" && typeof p.text === "string" && p.text) {
        textParts.push(p.text);
      } else if (
        p.type === "thinking" &&
        !p.redacted &&
        typeof p.thinking === "string" &&
        p.thinking
      ) {
        thinkingParts.push(p.thinking);
      }
    }
    return {
      text: textParts.join("\n"),
      thinking: thinkingParts.join("\n"),
    };
  }
  return { text: "", thinking: "" };
}

export function deriveUiMessages(
  agentMessages: AgentMessage[]
): RestoredUiMessage[] {
  const out: RestoredUiMessage[] = [];
  for (const msg of agentMessages) {
    if (!msg || typeof msg !== "object") continue;
    const role = (msg as { role?: string }).role;
    const timestamp = formatTimestamp((msg as { timestamp?: unknown }).timestamp);

    if (role === "user") {
      const text = extractUserText(msg);
      if (!text) continue;
      out.push({
        id: `restored-${out.length + 1}`,
        role: "user",
        content: text,
        timestamp,
      });
      continue;
    }

    if (role === "assistant") {
      const { text, thinking } = extractAssistantParts(msg);
      if (!text && !thinking) continue;

      // Combine consecutive assistant turns (across skipped tool calls/results) into one bubble
      const prev = out[out.length - 1];
      if (prev && prev.role === "assistant") {
        if (text) {
          prev.content = prev.content ? `${prev.content}\n\n${text}` : text;
        }
        if (thinking) {
          prev.thinking = prev.thinking
            ? `${prev.thinking}\n${thinking}`
            : thinking;
        }
        prev.timestamp = timestamp;
        continue;
      }

      out.push({
        id: `restored-${out.length + 1}`,
        role: "assistant",
        content: text,
        ...(thinking ? { thinking } : {}),
        timestamp,
      });
    }
  }
  return out;
}

export function buildSessionSummary(params: {
  sessionId: string;
  docKey?: string | null;
  agentMessages: AgentMessage[];
  updatedAt?: string;
  existingTitle?: string;
}): SessionSummary | null {
  const nonSystem = params.agentMessages.filter((m) => m.role !== "system");
  const uiMessages = deriveUiMessages(nonSystem);
  if (uiMessages.length === 0 && nonSystem.length === 0) {
    return null;
  }

  const firstUser = uiMessages.find((m) => m.role === "user")?.content ?? "";
  const cleanFirst = collapseWhitespace(firstUser);
  let title: string;
  if (
    cleanFirst.startsWith("[历史会话压缩摘要]") &&
    params.existingTitle &&
    params.existingTitle !== "新对话"
  ) {
    title = params.existingTitle;
  } else if (cleanFirst) {
    title = cleanFirst.slice(0, 40);
  } else if (params.existingTitle) {
    title = params.existingTitle;
  } else {
    title = "新对话";
  }

  const lastUi = uiMessages[uiMessages.length - 1];
  const preview = lastUi
    ? collapseWhitespace(lastUi.content || lastUi.thinking || "").slice(0, 100)
    : "";

  return {
    sessionId: params.sessionId,
    docKey: params.docKey ?? null,
    title,
    updatedAt: params.updatedAt ?? new Date().toISOString(),
    messageCount: uiMessages.length,
    preview,
  };
}

function isErrnoCode(err: unknown, code: string): boolean {
  return (
    Boolean(err) &&
    typeof err === "object" &&
    "code" in (err as object) &&
    (err as NodeJS.ErrnoException).code === code
  );
}

export interface ListSessionsOptions {
  strict?: boolean;
}

function readJsonlMessages(
  filePath: string,
  fsImpl: typeof fs = fs,
  options?: ListSessionsOptions
): AgentMessage[] {
  const raw = fsImpl.readFileSync(filePath, "utf-8");
  const messages: AgentMessage[] = [];
  const lines = raw.split(/\r?\n/);
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const trimmed = lines[lineIdx].trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as AgentMessage;
      if (parsed && typeof parsed === "object" && "role" in parsed) {
        messages.push(parsed);
      }
    } catch (err) {
      if (options?.strict) {
        throw new Error(
          `解析会话消息文件失败 (${filePath}:${lineIdx + 1}): ${
            err instanceof Error ? err.message : String(err)
          }`,
          { cause: err }
        );
      }
      process.stderr.write(
        `[pi-sidecar] ignoring malformed jsonl line ${lineIdx + 1} in ${filePath}: ${
          err instanceof Error ? err.message : String(err)
        }\n`
      );
    }
  }
  return messages;
}

function readSessionMetaFile(
  metaPath: string,
  fsImpl: typeof fs = fs,
  options?: ListSessionsOptions
): SessionSummary | undefined {
  let raw: string;
  try {
    raw = fsImpl.readFileSync(metaPath, "utf-8");
  } catch (err) {
    if (isErrnoCode(err, "ENOENT")) {
      return undefined;
    }
    throw new Error(
      `读取会话元数据文件失败 (${metaPath}): ${
        err instanceof Error ? err.message : String(err)
      }`,
      { cause: err }
    );
  }

  let parsed: Partial<SessionSummary>;
  try {
    parsed = JSON.parse(raw) as Partial<SessionSummary>;
  } catch (err) {
    if (options?.strict) {
      throw new Error(
        `解析会话元数据文件失败 (${metaPath}): ${
          err instanceof Error ? err.message : String(err)
        }`,
        { cause: err }
      );
    }
    process.stderr.write(
      `[pi-sidecar] ignoring malformed session meta ${metaPath}: ${
        err instanceof Error ? err.message : String(err)
      }\n`
    );
    return undefined;
  }

  if (!parsed || typeof parsed.sessionId !== "string") {
    if (options?.strict) {
      throw new Error(`会话元数据文件缺少合法 sessionId (${metaPath})`);
    }
    process.stderr.write(
      `[pi-sidecar] ignoring session meta without valid sessionId: ${metaPath}\n`
    );
    return undefined;
  }

  return {
    sessionId: parsed.sessionId,
    docKey: parsed.docKey ?? null,
    title: typeof parsed.title === "string" ? parsed.title : "新对话",
    updatedAt:
      typeof parsed.updatedAt === "string"
        ? parsed.updatedAt
        : new Date().toISOString(),
    messageCount:
      typeof parsed.messageCount === "number" ? parsed.messageCount : 0,
    preview: typeof parsed.preview === "string" ? parsed.preview : "",
  };
}

function writeFileAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, "w", 0o600);
    fs.writeFileSync(fd, content, "utf-8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error during cleanup
      }
    }
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // ignore temp cleanup error
    }
    throw err;
  }
}

export function appendSessionMessages(
  workspacePath: string | null | undefined,
  sessionId: string,
  messages: AgentMessage[]
): void {
  if (!workspacePath || !sessionId?.trim() || messages.length === 0) return;
  try {
    const file = sessionFilePath(workspacePath, sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lines = messages
      .filter((m) => m.role !== "system")
      .map((m) => JSON.stringify(m))
      .join("\n");
    if (lines) {
      fs.appendFileSync(file, `${lines}\n`, "utf-8");
    }
  } catch (err) {
    process.stderr.write(`[pi-sidecar] session persist failed: ${String(err)}\n`);
  }
}

/**
 * Atomically replaces `<sessionId>.jsonl` with the provided transcript messages
 * (excluding leading system prompts). Used after context compaction so reloading
 * the session never resurrects compacted messages.
 */
export function replaceSessionMessages(
  workspacePath: string | null | undefined,
  sessionId: string,
  messages: AgentMessage[]
): void {
  if (!workspacePath || !sessionId?.trim()) return;
  const file = sessionFilePath(workspacePath, sessionId);
  const lines = messages
    .filter((m) => m.role !== "system")
    .map((m) => JSON.stringify(m))
    .join("\n");
  writeFileAtomic(file, lines ? `${lines}\n` : "");
}

export function saveSessionMeta(
  workspacePath: string | null | undefined,
  meta: SessionSummary
): void {
  if (!workspacePath || !meta.sessionId?.trim()) return;
  try {
    const file = sessionMetaPath(workspacePath, meta.sessionId);
    writeFileAtomic(file, JSON.stringify(meta, null, 2));
  } catch (err) {
    process.stderr.write(
      `[pi-sidecar] session meta persist failed: ${String(err)}\n`
    );
  }
}

export function listSessions(
  workspacePath: string | null | undefined,
  docKey?: string | null,
  fsImpl: typeof fs = fs,
  options?: ListSessionsOptions
): SessionSummary[] {
  if (!workspacePath) return [];
  const dir = sessionsDir(workspacePath);
  const strict = Boolean(options?.strict);

  let dirents: fs.Dirent[];
  try {
    dirents = fsImpl.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (isErrnoCode(err, "ENOENT")) {
      return [];
    }
    throw new Error(
      `读取会话目录失败 (${dir}): ${
        err instanceof Error ? err.message : String(err)
      }`,
      { cause: err }
    );
  }

  const entries = new Map<string, { metaPath?: string; jsonlPath?: string }>();
  for (const dirent of dirents) {
    if (!dirent.isFile()) continue;
    if (dirent.name.endsWith(".meta.json")) {
      const key = dirent.name.slice(0, -".meta.json".length);
      const cur = entries.get(key) ?? {};
      cur.metaPath = path.join(dir, dirent.name);
      entries.set(key, cur);
    } else if (dirent.name.endsWith(".jsonl")) {
      const key = dirent.name.slice(0, -".jsonl".length);
      const cur = entries.get(key) ?? {};
      cur.jsonlPath = path.join(dir, dirent.name);
      entries.set(key, cur);
    }
  }

  const summaries: SessionSummary[] = [];
  for (const [key, files] of entries.entries()) {
    let summary = files.metaPath
      ? readSessionMetaFile(files.metaPath, fsImpl, { strict })
      : undefined;

    if (!summary && files.jsonlPath) {
      let agentMessages: AgentMessage[];
      try {
        agentMessages = readJsonlMessages(files.jsonlPath, fsImpl, { strict });
      } catch (err) {
        if (isErrnoCode(err, "ENOENT")) {
          continue;
        }
        throw new Error(
          `读取会话消息文件失败 (${files.jsonlPath}): ${
            err instanceof Error ? err.message : String(err)
          }`,
          { cause: err }
        );
      }
      if (agentMessages.length === 0) {
        if (strict) {
          let mtimeIso: string;
          try {
            mtimeIso = new Date(
              fsImpl.statSync(files.jsonlPath).mtimeMs
            ).toISOString();
          } catch (statErr) {
            if (isErrnoCode(statErr, "ENOENT")) {
              continue;
            }
            throw new Error(
              `读取会话文件状态失败 (${files.jsonlPath}): ${
                statErr instanceof Error ? statErr.message : String(statErr)
              }`,
              { cause: statErr }
            );
          }
          summary = {
            sessionId: key,
            docKey: null,
            title: "新对话",
            updatedAt: mtimeIso,
            messageCount: 0,
            preview: "",
          };
        } else {
          continue;
        }
      } else {
        const lastMsg = agentMessages[agentMessages.length - 1] as {
          timestamp?: unknown;
        };
        let updatedAt: string;
        if (
          typeof lastMsg?.timestamp === "number" &&
          Number.isFinite(lastMsg.timestamp)
        ) {
          updatedAt = new Date(lastMsg.timestamp).toISOString();
        } else {
          try {
            updatedAt = new Date(
              fsImpl.statSync(files.jsonlPath).mtimeMs
            ).toISOString();
          } catch (statErr) {
            if (isErrnoCode(statErr, "ENOENT")) {
              continue;
            }
            throw new Error(
              `读取会话文件状态失败 (${files.jsonlPath}): ${
                statErr instanceof Error ? statErr.message : String(statErr)
              }`,
              { cause: statErr }
            );
          }
        }
        summary =
          buildSessionSummary({
            sessionId: key,
            docKey: null,
            agentMessages,
            updatedAt,
          }) ?? undefined;
      }
    }

    if (summary) {
      summaries.push(summary);
    }
  }

  const filterKey = typeof docKey === "string" && docKey.trim() ? docKey : null;
  const filtered = filterKey
    ? summaries.filter((s) => s.docKey === filterKey)
    : summaries;

  filtered.sort((a, b) => {
    const ta = Date.parse(a.updatedAt);
    const tb = Date.parse(b.updatedAt);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
      return tb - ta;
    }
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  return filtered;
}

export function loadSession(
  workspacePath: string | null | undefined,
  sessionId: string
): {
  meta?: SessionSummary;
  agentMessages: AgentMessage[];
  uiMessages: RestoredUiMessage[];
} | null {
  if (!workspacePath || !sessionId?.trim()) return null;
  const jsonlPath = sessionFilePath(workspacePath, sessionId);
  const metaPath = sessionMetaPath(workspacePath, sessionId);
  const hasJsonl = fs.existsSync(jsonlPath);
  const hasMeta = fs.existsSync(metaPath);
  if (!hasJsonl && !hasMeta) return null;

  const agentMessages = hasJsonl ? readJsonlMessages(jsonlPath) : [];
  const meta = hasMeta ? readSessionMetaFile(metaPath) : undefined;
  const uiMessages = deriveUiMessages(agentMessages);

  return {
    ...(meta ? { meta } : {}),
    agentMessages,
    uiMessages,
  };
}

export function deleteSession(
  workspacePath: string | null | undefined,
  sessionId: string
): boolean {
  if (!workspacePath || !sessionId?.trim()) return false;
  const jsonlPath = sessionFilePath(workspacePath, sessionId);
  const metaPath = sessionMetaPath(workspacePath, sessionId);
  let deleted = false;
  try {
    if (fs.existsSync(jsonlPath)) {
      fs.unlinkSync(jsonlPath);
      deleted = true;
    }
    if (fs.existsSync(metaPath)) {
      fs.unlinkSync(metaPath);
      deleted = true;
    }
  } catch (err) {
    process.stderr.write(`[pi-sidecar] deleteSession failed: ${String(err)}\n`);
    return false;
  }
  return deleted;
}

export function extractTextFromAgentMessage(msg: AgentMessage): string {
  const c = (msg as { content?: unknown }).content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c
      .map((part) => {
        if (!part || typeof part !== "object") return "";
        const p = part as { type?: string; text?: string; name?: string };
        if (p.type === "text" && p.text) return p.text;
        if (p.type === "toolCall" && p.name) return `[toolCall:${p.name}]`;
        return "";
      })
      .filter(Boolean)
      .join(" ");
  }
  return "";
}

export function estimateTranscriptTokens(messages: AgentMessage[]): number {
  let total = 0;
  for (const m of messages) {
    const txt = extractTextFromAgentMessage(m);
    let cjk = 0;
    for (let i = 0; i < txt.length; i++) {
      if (txt.charCodeAt(i) > 0x2e80) cjk++;
    }
    const ascii = txt.length - cjk;
    total += Math.ceil(cjk / 1.4 + ascii / 3.8) + 12;
  }
  return total;
}

function createCompactionAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason;
  }
  const err = new Error("上下文摘要已中止");
  err.name = "AbortError";
  return err;
}

function awaitWithAbortSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(createCompactionAbortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createCompactionAbortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

export async function compactAgentTranscript(params: {
  messages: AgentMessage[];
  model: Model<Api>;
  streamFn: StreamFn;
  keepRecent?: number;
  signal?: AbortSignal;
}): Promise<{
  compactedMessages: AgentMessage[];
  removedCount: number;
  summary: string;
}> {
  if (params.signal?.aborted) {
    throw createCompactionAbortError(params.signal);
  }
  const keepRecent = params.keepRecent ?? 6;
  const sysMessages = params.messages.filter(
    (m, idx) => idx === 0 && m.role === "system"
  );
  const rest = params.messages.filter(
    (m, idx) => !(idx === 0 && m.role === "system")
  );

  if (rest.length <= keepRecent + 1) {
    return {
      compactedMessages: params.messages,
      removedCount: 0,
      summary: "当前对话较短，暂无需压缩。",
    };
  }

  const older = rest.slice(0, rest.length - keepRecent);
  const recent = rest.slice(rest.length - keepRecent);

  const historyDigest = older
    .map((m) => {
      const txt = extractTextFromAgentMessage(m).slice(0, 600);
      return `[${m.role}]: ${txt}`;
    })
    .join("\n");

  const summaryCtx: Context = {
    systemPrompt:
      "你是文档写作会话摘要压缩器。请将以下多轮对话与工具执行记录浓缩成精炼的中文上下文摘要，务必保留文档目标、已确定的样式规范、关键数据口径和重要结论。",
    messages: [
      {
        role: "user",
        content: `请压缩以下历史记录（不超过 500 字）：\n\n${historyDigest.slice(0, 12000)}`,
        timestamp: Date.now(),
      },
    ],
  };

  let summaryText = "";
  try {
    if (params.signal?.aborted) {
      throw createCompactionAbortError(params.signal);
    }
    const stream = await awaitWithAbortSignal(
      Promise.resolve(
        params.streamFn(
          params.model,
          summaryCtx as unknown as Parameters<StreamFn>[1],
          {
            maxTokens: 650,
            temperature: 0.2,
            ...(params.signal ? { signal: params.signal } : {}),
          }
        )
      ),
      params.signal
    );
    const res = await awaitWithAbortSignal(stream.result(), params.signal);
    if (params.signal?.aborted || res.stopReason === "aborted") {
      throw params.signal
        ? createCompactionAbortError(params.signal)
        : Object.assign(new Error("上下文摘要已中止"), { name: "AbortError" });
    }
    summaryText = res.content
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("")
      .trim();
  } catch (err) {
    if (params.signal?.aborted) {
      throw err;
    }
    process.stderr.write(
      `[pi-sidecar] compact llm failed, falling back: ${String(err)}\n`
    );
  }

  if (params.signal?.aborted) {
    throw createCompactionAbortError(params.signal);
  }

  if (!summaryText) {
    summaryText = `已折叠前 ${older.length} 条历史消息；最近上下文保留 ${recent.length} 条。`;
  }

  const summaryMsg: Message = {
    role: "user",
    content: `[历史会话压缩摘要]\n${summaryText}`,
    timestamp: Date.now(),
  };

  return {
    compactedMessages: [...sysMessages, summaryMsg, ...recent],
    removedCount: older.length,
    summary: summaryText,
  };
}
