import { isRecord, type PiCode } from "./protocol.js";
import { parseJson } from "./transport.js";

const MAX_RESPONSE = 1024 * 1024;

export class ProviderFailure extends Error {
  constructor(readonly code: PiCode, readonly tool = false) {
    super(code);
  }
}

function invalid(): never {
  throw new ProviderFailure("PROVIDER");
}

// The SDK accepts incomplete streams and normalizes some stop reasons. Inspect
// the bounded raw response first. Never hand an error body or echoed key to Pi.
function inspectEvents(raw: string, model: string, key: string): void {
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
    if (reason === "tool_calls" || reason === "function_call" ||
      delta.tool_calls != null || delta.function_call != null) {
      throw new ProviderFailure("PROVIDER", true);
    }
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
      if (reason !== "stop" && reason !== "length") invalid();
      finished = true;
    }
  }
  if (!done) invalid();
  if ([answer, reasoning, combined, piReasoning, piCombined].some(parts => parts.join("").includes(key))) {
    throw new ProviderFailure("ECHO");
  }
}

export async function inspectResponse(
  response: Response,
  url: string,
  model: string,
  key: string,
  signal: AbortSignal,
): Promise<Response> {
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
  inspectEvents(raw, model, key);
  return new Response(raw, { headers: { "content-type": "text/event-stream" } });
}
