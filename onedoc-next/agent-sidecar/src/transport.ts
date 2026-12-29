import { once } from "node:events";
import { parseJson } from "./json.js";
import { parsePiEvent, type PiEvent } from "./protocol.js";

export const MAX_FRAME = 512 * 1024;

function invalid(): never {
  throw new Error("PROTOCOL");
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
