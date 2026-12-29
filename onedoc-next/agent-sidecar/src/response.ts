import { isRecord, type PiCode } from "./protocol.js";
import { MAX_TOOL_BYTES, parseJson } from "./json.js";
import { isToolName, parseToolArgs, type ToolName } from "./tools.js";

const MAX_RESPONSE = 1024 * 1024;

export class ProviderFailure extends Error {
  constructor(readonly code: PiCode, readonly tool = false) {
    super(code);
  }
}

function invalid(): never {
  throw new ProviderFailure("PROVIDER");
}

export type RawCall = { id: string; name: ToolName; argumentsJson: string; args: unknown };
export type Usage = { inputTokens?: number; outputTokens?: number };
type Fragment = { id?: string; name?: ToolName; parts: string[]; bytes: number };

function invalidCall(code: PiCode = "PROVIDER"): never {
  throw new ProviderFailure(code, true);
}

// Pi's streaming JSON reader can repair malformed input. Collect the provider's
// original argument bytes by native index before that reader runs.
class ToolFragments {
  readonly calls: Fragment[] = [];

  append(value: unknown) {
    if (!Array.isArray(value) || !value.length) invalidCall();
    for (const item of value) {
      if (!isRecord(item) || !isRecord(item.function) ||
        Object.keys(item).some(k => !["index", "id", "type", "function"].includes(k)) ||
        Object.keys(item.function).some(k => k !== "name" && k !== "arguments")) invalidCall();
      const { index, id, type } = item;
      const { name, arguments: text } = item.function;
      if (typeof index !== "number" || !Number.isInteger(index) || index < 0 ||
        index > this.calls.length || (type != null && type !== "function")) invalidCall();
      if (index >= 16) invalidCall("LIMIT");
      const part = this.calls[index] ??= { parts: [], bytes: 0 };
      if (id != null) {
        if (typeof id !== "string" || !/^[A-Za-z0-9_.:-]{1,256}$/.test(id) ||
          (part.id && part.id !== id)) invalidCall();
        part.id = id;
      }
      if (name != null) {
        if (!isToolName(name) || (part.name && part.name !== name)) invalidCall();
        part.name = name;
      }
      if ("arguments" in item.function) {
        if (typeof text !== "string") invalidCall();
        part.bytes += Buffer.byteLength(text);
        if (part.bytes > MAX_TOOL_BYTES) invalidCall("LIMIT");
        part.parts.push(text);
      }
    }
  }

  complete(key: string): RawCall[] {
    return this.calls.map(({ id, name, parts }) => {
      if (!id || !name) invalidCall();
      const argumentsJson = parts.join("");
      if (id.includes(key) || argumentsJson.includes(key)) invalidCall("ECHO");
      let args: unknown;
      try {
        args = parseToolArgs(name, argumentsJson);
      } catch {
        return invalidCall();
      }
      if (containsKey(args, key)) invalidCall("ECHO");
      return { id, name, argumentsJson, args };
    });
  }
}

export function containsKey(value: unknown, key: string): boolean {
  if (typeof value === "string") return value.includes(key);
  if (!value || typeof value !== "object") return false;
  return Object.values(value).some(part => containsKey(part, key));
}

function usageCounts(value: unknown): Usage {
  if (!isRecord(value)) invalid();
  const usage: Usage = {};
  for (const [source, target] of [["prompt_tokens", "inputTokens"], ["completion_tokens", "outputTokens"]] as const) {
    if (!(source in value)) continue;
    const n = value[source];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 2_147_483_647) invalid();
    usage[target] = n;
  }
  return usage;
}

// The SDK accepts incomplete streams and normalizes some stop reasons. Inspect
// the bounded raw response first. Never hand an error body or echoed key to Pi.
function inspectEvents(raw: string, model: string, key: string, allowTools: boolean) {
  const fragments = new ToolFragments();
  let usage: Usage = {};
  if (raw.includes(key)) throw new ProviderFailure("ECHO");
  const events = raw.replaceAll("\r\n", "\n").split("\n\n");
  if (events.pop() !== "") invalid();
  let responseId: string | undefined;
  let finished = false;
  let done = false;
  let usageOnly = false;
  const answer: string[] = [];
  const reasoning: string[] = [];
  const combined: string[] = [];
  const piReasoning: string[] = [];
  const piCombined: string[] = [];
  for (const event of events) {
    const lines = event.split("\n").filter(line => line !== "" && !line.startsWith(":"));
    if (lines.length === 0) continue;
    if (done || !lines.every(line => line.startsWith("data:"))) invalid();
    const data = lines.map(line => line.slice(5).trimStart()).join("\n");
    if (data === "[DONE]") {
      if (!finished) invalid();
      done = true;
      continue;
    }
    let message: unknown;
    try {
      message = parseJson(data);
    } catch {
      invalid();
    }
    if (!isRecord(message) || !Array.isArray(message.choices) || "error" in message) invalid();
    if ("model" in message && message.model !== model) invalid();
    if ("id" in message) {
      if (typeof message.id !== "string" || !message.id) invalid();
      responseId ??= message.id;
      if (message.id !== responseId) invalid();
    }
    if (message.usage != null) usage = usageCounts(message.usage);
    if (message.choices.length === 0) {
      if (!finished || usageOnly || !isRecord(message.usage)) invalid();
      usageOnly = true;
      continue;
    }
    const [choice] = message.choices;
    if (finished || message.choices.length !== 1 || !isRecord(choice) ||
      choice.index !== 0 || !isRecord(choice.delta)) invalid();
    const delta = choice.delta;
    const reason = choice.finish_reason;
    if (reason === "function_call" || delta.function_call != null) invalidCall();
    if (!allowTools && (reason === "tool_calls" || delta.tool_calls != null)) invalidCall();
    if (delta.tool_calls != null) fragments.append(delta.tool_calls);
    if ("message" in choice || ("role" in delta && delta.role !== "assistant")) invalid();
    if (delta.refusal != null || delta.reasoning_details != null) invalid();
    // Pi consumes the first non-empty reasoning alias per delta. Inspect that
    // projection as well as the raw fields so another alias cannot mask an echo.
    let selected = false;
    for (const field of ["reasoning_content", "reasoning", "reasoning_text", "content"]) {
      const part = delta[field];
      if (part == null) continue;
      if (typeof part !== "string") invalid();
      (field === "content" ? answer : reasoning).push(part);
      combined.push(part);
      if (field === "content") piCombined.push(part);
      else if (part && !selected) {
        selected = true;
        piReasoning.push(part);
        piCombined.push(part);
      }
    }
    if (reason != null) {
      if ((reason === "tool_calls") !== (fragments.calls.length > 0)) invalidCall();
      if (reason !== "stop" && reason !== "length" && reason !== "tool_calls") invalid();
      finished = true;
    }
  }
  if (!done) invalid();
  if ([answer, reasoning, combined, piReasoning, piCombined].some(parts => parts.join("").includes(key))) {
    throw new ProviderFailure("ECHO");
  }
  return { calls: fragments.complete(key), usage };
}

export async function inspectResponse(
  response: Response,
  url: string,
  model: string,
  key: string,
  signal: AbortSignal,
  allowTools: boolean,
) {
  function headerFailure(): PiCode | undefined {
    if (response.redirected || (response.url && response.url !== url) ||
      (response.status >= 300 && response.status < 400)) return "PROFILE";
    if (response.status === 401 || response.status === 403) return "DENIED";
    if (response.status !== 200) return "PROVIDER";
    if (Number(response.headers.get("content-length")) > MAX_RESPONSE) return "LIMIT";
  }
  const failure = headerFailure();
  if (failure) {
    await response.body?.cancel();
    throw new ProviderFailure(failure);
  }
  if (!response.body) invalid();
  const buffer = new Uint8Array(MAX_RESPONSE);
  let size = 0;
  await response.body.pipeTo(new WritableStream<Uint8Array>({
    write(value) {
      if (size + value.byteLength > MAX_RESPONSE) throw new ProviderFailure("LIMIT");
      buffer.set(value, size);
      size += value.byteLength;
    },
  }), { signal });
  let raw: string;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size));
  } catch {
    return invalid();
  }
  const { calls, usage } = inspectEvents(raw, model, key, allowTools);
  const stream = new Response(raw, { headers: { "content-type": "text/event-stream" } });
  return { stream, calls, usage };
}
