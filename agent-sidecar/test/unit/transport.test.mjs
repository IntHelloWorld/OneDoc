import assert from "node:assert/strict";
import test from "node:test";
import { emitEvent } from "../../dist/transport.js";

test("transport.emitEvent writes single newline-delimited JSON line to process.stdout", () => {
  const chunks = [];
  const origWrite = process.stdout.write;
  process.stdout.write = (chunk) => {
    chunks.push(String(chunk));
    return true;
  };
  try {
    emitEvent({ type: "error", error: "test transport line" });
  } finally {
    process.stdout.write = origWrite;
  }

  assert.equal(chunks.length, 1);
  assert.ok(chunks[0].endsWith("\n"));
  assert.deepEqual(JSON.parse(chunks[0].trim()), {
    type: "error",
    error: "test transport line",
  });
});
