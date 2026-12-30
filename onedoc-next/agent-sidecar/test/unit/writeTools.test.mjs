import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { parsePiCommand, parsePiEvent } from "../../dist/protocol.js";
import { parseJson, parseToolObject } from "../../dist/json.js";
import { canWrite, isPiScope, parseToolArgs, TOOL_DEFINITIONS, toolsForScope } from "../../dist/tools.js";

const ids = { runId: randomUUID(), instanceId: "0c".repeat(16), revision: 7 };
const prompt = { ...ids, type: "prompt", requestId: randomUUID(), instruction: "Draft", material: "" };
const call = { ...ids, type: "tool_request", callId: randomUUID() };
const paragraph = { type: "paragraph", text: "Draft" };
const title = { type: "title", text: "Report" };
const heading = { type: "heading", text: "Findings", level: 1 };
const table = { type: "table", caption: "Measurements", rows: [["Field"], [""]] };
const list = { type: "list", ordered: true, items: ["Item"] };
const edit = { ref: "b1@1", field: "text", oldText: "40", newText: "43" };
const insert = (blocks, after = "end") => ({ after, blocks });

function verify(name, args) {
  const event = { ...call, name, argumentsJson: JSON.stringify(args) };
  assert.deepEqual(parseToolArgs(name, event.argumentsJson), args);
  assert.deepEqual(parsePiEvent(event), event);
}

function reject(name, args) {
  const event = { ...call, name, argumentsJson: typeof args === "string" ? args : JSON.stringify(args) };
  assert.throws(() => parseToolArgs(name, event.argumentsJson), /^Error: PROTOCOL$/);
  assert.throws(() => parsePiEvent(event), /^Error: PROTOCOL$/);
}

test("the prompt binds permissions to a closed scope and the ordered tool list", () => {
  const names = ["get_outline", "read_blocks", "search", "insert_blocks", "edit_text", "edit_table", "delete_blocks"];
  assert.deepEqual(TOOL_DEFINITIONS.map(tool => tool.name), names);
  for (const scope of ["document", "selection", "append", "edit_selection", "edit_document"]) {
    const command = { ...prompt, scope };
    assert.deepEqual(parsePiCommand(command), command);
    assert.equal(isPiScope(scope), true);
    const write = scope.startsWith("edit_") || scope === "append";
    assert.equal(canWrite(scope), write);
    assert.deepEqual(toolsForScope(scope).map(tool => tool.name), write ? names : names.slice(0, 3));
    assert.throws(() => parsePiCommand({ ...command, write: true }), /PROTOCOL/);
  }
  for (const scope of [null, undefined, ["append"], 0, "", "Append", "append ", "all", "edit"]) {
    assert.equal(isPiScope(scope), false);
    assert.equal(canWrite(scope), false);
    assert.throws(() => toolsForScope(scope), /PROTOCOL/);
    assert.throws(() => parsePiCommand({ ...prompt, scope }), /PROTOCOL/);
  }
});

test("insertions match authored semantic roles and dimensional limits without generated labels", () => {
  for (const after of ["start", "end", "b1", "b11280"]) verify("insert_blocks", insert([paragraph], after));
  verify("insert_blocks", insert([title, heading, paragraph, list, table]));
  verify("insert_blocks", insert(Array(80).fill(paragraph)));
  verify("insert_blocks", insert([{ ...list, ordered: false, items: Array(1000).fill("ok") }]));
  verify("insert_blocks", insert([{ ...table, rows: Array(1000).fill(["0"]) }]));
  verify("insert_blocks", insert([{ ...table, rows: [Array(63).fill("x"), Array(63).fill("y")] }]));
  verify("insert_blocks", insert([{ ...heading, level: 3 }, { ...table, caption: "" }]));
  verify("read_blocks", { start: "b11280" });
  for (const after of ["", 1, "b0", "b11281", "b01", "b1@1", "before", null]) {
    reject("insert_blocks", insert([paragraph], after));
  }
  for (const invalid of [
    {}, { blocks: [paragraph] }, { after: "end" }, { ...insert([paragraph]), scope: "document" },
    insert([]), insert(Array(81).fill(paragraph)), insert([paragraph, title]), insert([title, title]),
    insert([null]), insert(["paragraph"]), insert([{ type: "image", caption: "photo" }]),
    insert([{ ...paragraph, id: "b1" }]), insert([{ ...paragraph, text: 1 }]), insert([{ ...heading, style: {} }]),
    insert([{ ...heading, text: "２. 测量" }]), insert([{ ...heading, text: "Chapter 1" }]),
    ...[0, 4, 1.5, true, "1", null].map(level => insert([{ ...heading, level }])),
    ...["", " ", "\0", "\u200b", "\uffff", "\ud800", "## Header", "<a>", "![asset](uri)"]
      .map(text => insert([{ ...paragraph, text }])),
    ...[[], [""], ["① first"], ["* first"], [1], Array(1001).fill("x")].map(items => insert([{ ...list, items }])),
    insert([{ ...list, ordered: 1 }]), insert([{ ...table, caption: undefined }]),
    insert([{ ...table, caption: "表 １" }]), insert([{ ...table, caption: "Fig. 1" }]),
    ...[[["x"]], [["x"], [2]], [["x"], ["x", "y"]], [[], []], [["<x>"], ["y"]],
      [Array(64).fill("x"), Array(64).fill("y")], Array(1001).fill(["x"])].map(rows => insert([{ ...table, rows }])),
    '{"after":"end","blocks":[{"type":"paragraph","text":"a","\\u0074ext":"b"}]}',
  ]) reject("insert_blocks", invalid);
});

test("rounding fractions or exponents cannot change a coordinate, count or heading level", () => {
  const item = JSON.stringify({ ...edit, field: "item", item: 2 });
  const batch = JSON.stringify(insert([heading]));
  reject("edit_text", item.replace('"item":2', '"item":1.999999999999999999'));
  reject("insert_blocks", batch.replace('"level":1', '"level":1.00000000000000001'));
  for (const n of ["2.0", "2e0", "2E0", "2e-0", "-0", "9007199254740992"]) {
    reject("read_blocks", '{"count":' + n + "}");
    assert.throws(() => parseToolObject('{"n":' + n + "}"), /PROTOCOL/);
  }
  const values = { text: "1.999999999999999999, 2e0, 3E-4, -2", ordered: false, flag: true, n: 0 };
  assert.deepEqual(parseToolObject(JSON.stringify(values)), values);
  assert.deepEqual(parseJson('{"outside":2.5E-1}'), { outside: 0.25 });
});

test("edit_text only takes exact revisions and explicit replacements in a single field", () => {
  for (const patch of [
    {}, { field: "caption", newText: "" }, { field: "item", item: 1 }, { field: "item", item: 1000 },
    { ref: "b11280@17" }, { newText: "0" }, { oldText: " ", newText: "" },
  ]) verify("edit_text", { ...edit, ...patch });
  for (const patch of [
    ...["b1", "b0@1", "b1@0", "b01@1", "b1@01", "b11281@1", "b1@18", "B1@1", null].map(ref => ({ ref })),
    ...[0, 1.5, 1001, "1", null, undefined].map(item => ({ field: "item", item })),
    { item: 1 }, { field: "cell" }, { field: "caption", item: 1 }, { field: "items" }, { field: undefined },
    { oldText: "" }, { oldText: undefined }, { oldText: true }, { newText: undefined }, { newText: 43 },
    { newText: null }, { newText: "<img>" }, { newText: "\udc00" }, { newText: "\u2028" },
    { type: "heading" }, { level: 2 }, { newText: [], oldText: 2 }, { all: true }, { index: 1 },
  ]) reject("edit_text", { ...edit, ...patch });
});
