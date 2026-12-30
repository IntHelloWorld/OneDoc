import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePiEvent } from "../../dist/protocol.js";

const entry = fileURLToPath(new URL("../../dist/server.js", import.meta.url));
const instanceId = "0f".repeat(16);
const config = { type: "configure", instanceId, requestId: randomUUID(), revision: 1 };
const testProfile = {
  ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  ONEDOC_NEXT_PI_INSTANCE: instanceId,
  ONEDOC_NEXT_PI_BASE_URL: "https://fixture.invalid/v1",
  ONEDOC_NEXT_PI_MODEL: "deepseek-v4.1-flash",
};
const dummy = { ...testProfile, OPENAI_API_KEY: "synthetic-local-test" };

function exchange(input, env = testProfile, exit = 0) {
  const result = spawnSync(process.execPath, ["--no-global-search-paths", entry], {
    input, cwd: dirname(entry), env, windowsHide: true,
    encoding: "utf8", timeout: 15_000, maxBuffer: 512 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, exit);
  assert.equal(result.stderr, "");
  if (result.stdout === "") return [];
  assert.ok(result.stdout.endsWith("\n"));
  assert.doesNotMatch(result.stdout, /synthetic|fixture|private/);
  return result.stdout.slice(0, -1).split("\n").map(frame => parsePiEvent(JSON.parse(frame)));
}

const serialize = (...commands) => commands.map(command => JSON.stringify(command) + "\n").join("");
const reject = (command, code) => ({ type: "error", instanceId, requestId: command.requestId, code });
assert.deepEqual(exchange(""), []);
assert.deepEqual(exchange(serialize(config)), [reject(config, "NO_KEY")]);

// Never issue an authorized check or prompt to a real transport, even with a dummy key.
const stale = { ...config, type: "check", requestId: randomUUID(), runId: randomUUID(), revision: 2 };
const extra = { ...config, requestId: randomUUID(), apiKey: "private" };
const unbound = { ...config, requestId: randomUUID(), instanceId: "dd".repeat(16) };
const lateAbort = { ...stale, type: "abort", requestId: randomUUID(), revision: 1 };
const next = { ...config, requestId: randomUUID(), revision: 3 };
const ack = ({ type, ...rest }) => ({ ...rest, type: "ack", command: type });
assert.deepEqual(exchange(serialize(config, stale, extra, unbound, lateAbort, config, next), dummy), [
  ack(config), reject(stale, "STALE"), reject(extra, "PROTOCOL"), reject(unbound, "STALE"),
  reject(lateAbort, "STALE"), reject(config, "STALE"), ack(next),
]);
const prompt = {
  ...stale, type: "prompt", requestId: randomUUID(), scope: "selection", instruction: "private", material: "",
};
const bad = { ...prompt, requestId: randomUUID(), scope: "outside" };
const writable = { ...prompt, requestId: randomUUID(), scope: "edit_document" };
const forged = { ...prompt, requestId: randomUUID(), write: true };
const receipt = {
  ...lateAbort, type: "tool_result", callId: randomUUID(), name: "search", requestId: randomUUID(),
  resultJson: '{"matches":[]}', isError: false,
};
const table = { ...receipt, requestId: randomUUID(), name: "edit_table",
  resultJson: '{"ref":"b1@2","op":"delete_row","row":2}' };
const removal = { ...receipt, requestId: randomUUID(), name: "delete_blocks", resultJson: '{"removed":["b1"]}' };
assert.deepEqual(exchange(serialize(config, prompt, bad, writable, forged, receipt, table, removal), dummy), [
  ack(config), reject(prompt, "STALE"), reject(bad, "PROTOCOL"), reject(writable, "STALE"),
  reject(forged, "PROTOCOL"), reject(receipt, "STALE"), reject(table, "STALE"), reject(removal, "STALE"),
]);
for (const frame of ["{}\n", '{"private":0,"private":1}\n', "{", "x".repeat(512 * 1024 + 1)]) {
  assert.deepEqual(exchange(frame, dummy, 1), []);
}
// A missing dependency must never execute code from another installation.
const folder = mkdtempSync(join(tmpdir(), "Next Pi boundary "));
try {
  const dist = join(folder, "agent-sidecar", "dist");
  const outside = join(folder, "node_modules", "probe");
  mkdirSync(dist, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(dist, "package.json"), JSON.stringify({ type: "module" }));
  copyFileSync(entry, join(dist, "server.js"));
  writeFileSync(join(dist, "transport.js"), 'import "probe";');
  writeFileSync(join(outside, "index.js"), 'require("node:fs").writeFileSync("escaped", "yes");');
  const result = spawnSync(process.execPath, ["--no-global-search-paths", "server.js"], {
    cwd: dist, input: "", env: dummy, encoding: "utf8", windowsHide: true, timeout: 10_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "");
  assert.equal(existsSync(join(dist, "escaped")), false);
} finally {
  rmSync(folder, { recursive: true });
}
console.log("Next Pi RPC smoke passed");
