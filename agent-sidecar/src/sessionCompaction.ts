import type { Api, Context, Message, Model } from "@earendil-works/pi-ai";
import type { AgentMessage, StreamFn } from "@earendil-works/pi-agent-core";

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

function hasMultiBodyContext(message: AgentMessage): boolean {
  if (message.role === "system") {
    return extractTextFromAgentMessage(message).startsWith("[multi-body-v1]");
  }
  // Session reload reconstructs the leading system message. Before the next
  // prompt, the persisted discovery results still identify the writing mode.
  return message.role === "toolResult" &&
    (message.toolName === "od_tree" || message.toolName === "od_read") &&
    /"multiBody"\s*:\s*true\b/.test(extractTextFromAgentMessage(message));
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

  const multiBody = params.messages.some(hasMultiBodyContext);
  const direct = params.messages.some(message =>
    (message.role === "system" && extractTextFromAgentMessage(message).startsWith("[direct-writing-v1]")) ||
    (message.role === "toolResult" && message.toolName === "od_tree" &&
      /"(?:protectedWriting|writing)"\s*:\s*\{/.test(extractTextFromAgentMessage(message))));
  const historyDigest = older
    .map((m) => {
      if ((multiBody || direct) && m.role === "toolResult") return "[toolResult]: 已省略历史工具结果";
      const txt = extractTextFromAgentMessage(m).slice(0, 600);
      return `[${m.role}]: ${txt}`;
    })
    .join("\n");

  const summaryCtx: Context = {
    systemPrompt: direct
      ? "只保留用户目标和结论，勿转录源码、标识、路径或版本。继续写作前从 od_tree 重新获取 writing.revision 和允许的操作。"
      : multiBody
      ? "你是文档写作会话摘要压缩器。请用中文保留多正文写作目标、用户要求和结论，不要转录源码、路径、区块 ID 或版本。继续前先调用 od_tree。仅填值时可直接使用 fields 和 docRevision，写正文前按目标行局部 od_read。始终使用最新的 expectedRevision。"
      : "你是文档写作会话摘要压缩器。请将以下多轮对话与工具执行记录浓缩成精炼的中文上下文摘要，务必保留文档目标、已确定的样式规范、关键数据口径和重要结论。",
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
