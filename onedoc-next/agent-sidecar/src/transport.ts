import { once } from "node:events";
import { isRecord, parsePiEvent, type PiEvent } from "./protocol.js";

export const MAX_FRAME = 512 * 1024;

function invalid(): never {
  throw new Error("PROTOCOL");
}

// Count unquoted member separators before parsing. A duplicate (including an
// escaped alias) collapses in JSON.parse and makes the decoded count smaller.
export function parseJson(text: string): unknown {
  let depth = 0;
  let quoted = false;
  let members = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted && ch === "\\") i++;
    else if (ch === '"') quoted = !quoted;
    else if (!quoted) {
      if (ch === ":") members++;
      if ((ch === "{" || ch === "[") && ++depth > 64) invalid();
      if (ch === "}" || ch === "]") depth--;
    }
  }
  let value: unknown;
  try {
    value = JSON.parse(text, (_key, part: unknown) => {
      if (isRecord(part)) members -= Object.keys(part).length;
      if (typeof part === "number" && !Number.isFinite(part)) invalid();
      return part;
    });
  } catch {
    return invalid();
  }
  if (members !== 0) invalid();
  return value;
}

export function emitEvent(event: PiEvent): void {
  const frame = JSON.stringify(parsePiEvent(event));
  if (Buffer.byteLength(frame) > MAX_FRAME) invalid();
  process.stdout.write(frame + "\n");
}

// readline would first accumulate an unbounded line. Decode only a complete
// frame and reject invalid UTF-8 rather than replacing bytes in an identifier.
export async function receive(
  input: AsyncIterable<Uint8Array>,
  dispatch: (command: unknown) => void,
): Promise<void> {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const buffer = new Uint8Array(MAX_FRAME);
  let size = 0;
  for await (const chunk of input) {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end === -1 ? chunk.length : end);
      if (size + part.length > MAX_FRAME) invalid();
      buffer.set(part, size);
      size += part.length;
      if (end === -1) break;
      const frame = decoder.decode(buffer.subarray(0, size));
      size = 0;
      start = end + 1;
      dispatch(parseJson(frame));
      if (process.stdout.writableNeedDrain) await once(process.stdout, "drain");
    }
  }
  if (size !== 0) invalid();
}
