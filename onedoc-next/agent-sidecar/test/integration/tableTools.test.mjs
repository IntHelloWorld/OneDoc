import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { toolsForScope } from "../../dist/tools.js";
import { answer, call, calls, delta, done, failed, open, prompt, reply, success } from "./scriptedProvider.mjs";

const ref = "b4@1";
const cells = [
  { row: 3, column: 2, oldValue: "40", newValue: "43" },
  { row: 3, column: 4, oldValue: "80%", newValue: "86%" },
];
const set = { ref, op: "set_cells", cells };
const receipt = { ref: "b4@2", op: "set_cells", cells: cells.map(({ row, column }) => ({ row, column })) };
const summary = { type: "paragraph", text: "Payment passed 40 of 50 (80%).", handle: "b5", ref: "b5@1" };
const edit = { ref: summary.ref, field: "text", oldText: "40 of 50 (80%)", newText: "43 of 50 (86%)" };
const updated = { ref: "b5@2", value: "Payment passed 43 of 50 (86%)." };
const read = call("read_blocks", { start: "b4", count: 2 }, "inspect");
const update = call("edit_table", set, "change");
const revise = call("edit_text", edit, "revise");
const remove = call("delete_blocks", { refs: [ref, summary.ref] }, "remove");
const rows = [
  ["Module", "Passed", "Executed", "Rate"],
  ["Control", "40", "50", "80%"],
  ["Payment", "40", "50", "80%"],
];
function table(rows, revision) {
  return {
    type: "table", handle: "b4", ref: "b4@" + revision, caption: "Results",
    rowStart: 1, rows, totalRows: rows.length,
  };
}
const observed = { blocks: [table(rows, 1), summary] };

test("Pi updates two payment cells in one edit_table and revises the separate conclusion after a read", async t => {
  const json = update.function.arguments;
  const split = json.indexOf("86%");
  const partial = { index: 0, ...call("edit_table", json.slice(0, split), update.id) };
  const batch = delta({ tool_calls: [partial] }) + delta({ tool_calls: [
    { index: 0, function: { arguments: json.slice(split) } }, { index: 1, ...revise },
  ] }, "tool_calls") + done;
  const host = open(t, calls(read), batch, answer(), answer("Fresh"));
  const run = host.ack(prompt({ scope: "edit_selection", instruction: "Update payment and the conclusion." }));
  const replies = [observed, receipt, updated];
  for (const [i, native] of [read, update, revise].entries()) {
    const event = await host.tool();
    assert.equal(event.name, native.function.name);
    assert.equal(event.argumentsJson, native.function.arguments);
    assert.equal(host.sent.length, i === 0 ? 1 : 2);
    if (i === 1) {
      host.reject(reply({ ...event, name: "delete_blocks" }, receipt), "STALE");
      host.reject(reply({ ...event, callId: randomUUID() }, receipt), "STALE");
    }
    host.ack(reply(event, replies[i]));
    host.reject(reply(event, replies[i]), "STALE");
  }
  await host.end(run, 3, success);
  const expected = toolsForScope("edit_selection").map(({ name, description, parameters }) => ({
    type: "function", function: { name, description, parameters },
  }));
  assert.equal(expected.length, 7);
  for (const sent of host.sent) assert.deepEqual(JSON.parse(sent.body).tools, expected);
  const { messages } = JSON.parse(host.sent[2].body);
  assert.match(messages[0].content, /ONE set_cells/);
  assert.match(messages[0].content, /read the table again with read_blocks/);
  assert.deepEqual(messages[4].tool_calls, [update, revise]);
  assert.deepEqual(messages.filter(m => m.role === "tool").map(m => JSON.parse(m.content)), replies);
  assert.deepEqual(host.events.filter(e => e.type === "tool_request").map(e => e.name),
    ["read_blocks", "edit_table", "edit_text"]);
  const fresh = host.ack(prompt({ scope: "selection" }));
  await host.end(fresh, 1, { ...success, answer: "Fresh" });
  assert.doesNotMatch(host.sent.at(-1).body, /Payment|86%|edit_table|delete_blocks/);
});

test("structural insertions and deletions preserve strings, shapes and reread revisions on both axes", async t => {
  const extra = ["Trial", "003", "004", ""];
  const trial = [...rows, extra];
  const expanded = rows.map((row, i) => [["ID", "", "002"][i], ...row]);
  const operations = [
    [{ op: "insert_row", row: 4, values: extra }, rows],
    [{ op: "delete_row", row: 4 }, trial],
    [{ op: "insert_column", column: 1, values: ["ID", "", "002"] }, rows],
    [{ op: "delete_column", column: 1 }, expanded],
  ];
  for (const start of [0, 2]) {
    const exchanges = [];
    for (let i = 0; i < 2; i++) {
      const [args, source] = operations[start + i];
      const { values: _values, ...where } = args;
      exchanges.push(
        [call("read_blocks", { start: "b4", count: 1 }, "read-" + i), { blocks: [table(source, i + 1)] }],
        [call("edit_table", { ref: "b4@" + (i + 1), ...args }, "edit-" + i), { ref: "b4@" + (i + 2), ...where }],
      );
    }
    const host = open(t, ...exchanges.map(([native]) => calls(native)), answer());
    const run = host.ack(prompt({ scope: "edit_document" }));
    for (const [native, result] of exchanges) {
      const event = await host.tool();
      assert.equal(event.argumentsJson, native.function.arguments);
      host.ack(reply(event, result));
    }
    await host.end(run, 5, success);
    const { messages } = JSON.parse(host.sent.at(-1).body);
    assert.deepEqual(messages.filter(m => m.role === "tool").map(m => JSON.parse(m.content)),
      exchanges.map(([, result]) => result));
  }
});

test("delete_blocks discloses removed handles only after observing the complete range", async t => {
  const host = open(t, calls(read), calls(remove), answer());
  const run = host.ack(prompt({ scope: "edit_selection" }));
  host.ack(reply(await host.tool(), observed));
  const deletion = await host.tool();
  assert.equal(deletion.name, "delete_blocks");
  assert.equal(deletion.argumentsJson, remove.function.arguments);
  host.ack(reply(deletion, { removed: ["b4", "b5"] }));
  await host.end(run, 3, success);
  const last = JSON.parse(host.sent.at(-1).body).messages.at(-1);
  assert.deepEqual(last, { role: "tool", tool_call_id: "remove", content: '{"removed":["b4","b5"]}' });
});

test("a stale second write or a late invalid removal terminates the run with no partial answer", async t => {
  const stale = call("edit_table", { ref, op: "delete_row", row: 2 }, "obsolete");
  const deletion = call("delete_blocks", { refs: ["b4@2", "b5@1"] }, "gap");
  for (const [steps, bad, count] of [
    [[calls(update, stale)], stale, 2],
    [[calls(update), calls(deletion)], deletion, 3],
  ]) {
    const host = open(t, calls(read), ...steps, answer());
    const run = host.ack(prompt({ scope: "edit_document" }));
    host.ack(reply(await host.tool(), observed));
    host.ack(reply(await host.tool(), receipt));
    const next = await host.tool();
    assert.equal(next.argumentsJson, bad.function.arguments);
    host.ack(reply(next, { error: "SCOPE" }, true));
    await host.end(run, count, failed());
    assert.equal(host.sent.length, count);
    assert.doesNotMatch(JSON.stringify(host.events), /Answer|SCOPE/);
  }
});

test("ungranted names, duplicate targets and malformed tables fail before Pi can run even a valid sibling", async t => {
  const first = cells[0];
  const malformed = [
    call("edit_table", { ...set, cells: [...cells, first] }),
    call("edit_table", { ...set, cells: [{ ...first, oldValue: 40 }] }),
    call("edit_table", { ...set, cells: [{ ...first, newValue: true }] }),
    call("edit_table", { ...set, cells: [{ ...first, column: "2" }] }),
    call("edit_table", { ...set, row: 2 }), call("edit_table", { ref, op: "delete_row", row: 1 }),
    call("edit_table", update.function.arguments.replace('"row":3', '"row":3,"r\\u006fw":3')),
    call("delete_blocks", { refs: [ref, ref] }), call("delete_blocks", { refs: [ref], scope: "document" }),
  ];
  for (const scope of ["selection", "document", "edit_document"]) {
    for (const native of scope === "edit_document" ? malformed : [update, remove]) {
      const host = open(t, calls(read, native), answer());
      const run = host.ack(prompt({ scope }));
      await host.end(run, 1, failed());
      assert.equal(host.sent.length, 1);
      assert.ok(!host.events.some(event => event.type === "tool_request"));
    }
  }
});

test("result allowlists bind each coordinate, operation, successor revision and ordered deletion handle", async t => {
  const insert = call("edit_table", { ref, op: "insert_row", row: 2, values: rows[1] });
  const column = call("edit_table", { ref, op: "delete_column", column: 2 });
  for (const [native, result] of [
    [update, { ...receipt, ref }], [update, { ...receipt, ref: "b5@2" }], [update, { ...receipt, ref: "b4@3" }],
    [update, { ...receipt, cells: [...receipt.cells].reverse() }],
    [update, { ...receipt, cells: receipt.cells.slice(0, 1) }], [update, { ...receipt, cells }],
    [update, { ...receipt, cells: [null, receipt.cells[1]] }], [update, { ...receipt, op: "insert_row" }],
    [update, { ...receipt, extra: "private" }],
    [insert, { ref: "b4@2", op: "insert_row", row: 3 }],
    [insert, { ref: "b4@2", op: "insert_row", row: 2, values: ["private"] }],
    [column, { ref: "b4@2", op: "delete_column", column: "2" }],
    [column, { ref: "b4@2", op: "insert_column", column: 2 }],
    [remove, { removed: ["b5", "b4"] }], [remove, { removed: ["b4", "b4"] }],
    [remove, { removed: ["b4"] }], [remove, { removed: [ref, "b5@1"] }],
    [remove, { removed: ["b4", "b5"], id: "private" }],
  ]) {
    const host = open(t, calls(native), answer());
    const run = host.ack(prompt({ scope: "edit_document" }));
    host.ack(reply(await host.tool(), result));
    await host.end(run, 1, failed("PROTOCOL"));
    assert.equal(host.sent.length, 1);
    assert.doesNotMatch(JSON.stringify(host.events), /private/);
  }
});
