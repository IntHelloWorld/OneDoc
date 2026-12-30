import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { parsePiEvent } from "../../dist/protocol.js";
import { parseToolArgs, TOOL_DEFINITIONS } from "../../dist/tools.js";

const ref = "b4@1";
const cell = { row: 3, column: 2, oldValue: "40", newValue: "43" };
const cells = [cell, { row: 3, column: 4, oldValue: "80%", newValue: "86%" }];
const set = { ref, op: "set_cells", cells };
const insertRow = { ref, op: "insert_row", row: 2, values: ["001", "", "42", ""] };
const insertColumn = { ref, op: "insert_column", column: 1, values: ["Header", "007"] };
const deleteRow = { ref, op: "delete_row", row: 2 };
const deleteColumn = { ref, op: "delete_column", column: 1 };

function event(name, args) {
  return {
    type: "tool_request", instanceId: "aa".repeat(16), revision: 3,
    runId: randomUUID(), callId: randomUUID(), name,
    argumentsJson: typeof args === "string" ? args : JSON.stringify(args),
  };
}

function verify(args, name = "edit_table") {
  const frame = event(name, args);
  assert.deepEqual(parseToolArgs(name, frame.argumentsJson), args);
  assert.deepEqual(parsePiEvent(frame), frame);
}

function reject(args, name = "edit_table") {
  const frame = event(name, args);
  assert.throws(() => parseToolArgs(name, frame.argumentsJson), /^Error: PROTOCOL$/);
  assert.throws(() => parsePiEvent(frame), /^Error: PROTOCOL$/);
}

test("table operations discriminate exact keys and reject aliases, precision loss and invented shapes", () => {
  const { parameters } = TOOL_DEFINITIONS.find(tool => tool.name === "edit_table");
  const { op, cells } = parameters.properties;
  assert.deepEqual(parameters.required, ["ref", "op"]);
  assert.equal(cells.items.additionalProperties, false);
  assert.deepEqual(cells.items.required, ["row", "column", "oldValue", "newValue"]);
  const operations = [set, insertRow, deleteRow, insertColumn, deleteColumn];
  assert.deepEqual(op.enum, operations.map(a => a.op));
  for (const args of operations) {
    verify(args);
    for (const name of Object.keys(args)) reject({ ...args, [name]: undefined });
    for (const key of Object.keys(parameters.properties)) {
      if (!(key in args)) reject({ ...args, [key]: key === "values" ? ["a", "b"] : 2 });
    }
    reject({ ...args, extra: false });
    reject({ ...args, ref: "b4" });
    reject({ ...args, scope: "edit_document" });
    reject({ ...args, op: "constructor" });
    reject({ ...args, op: "delete" });
  }
  reject(JSON.stringify(set).replace('"row":3', '"row":3,"\\u0072ow":3'));
  reject(JSON.stringify(set).replace('"row":3', '"row":2.999999999999999999'));
  reject(JSON.stringify(set).replace('"column":4', '"column":4.0'));
});

test("set_cells preserves literal old strings, leading zeros, blank values and editable header cells", () => {
  verify({ ...set, cells: [
    { row: 1, column: 1, oldValue: "", newValue: "001" },
    { row: 1000, column: 63, oldValue: " 001 ", newValue: "" },
    { row: 1000, column: 1, oldValue: "001", newValue: "1" },
  ] });
  for (const cells of [[], null, {}, [null], [1], [cell, cell], [cell, { ...cell, oldValue: "43" }]]) {
    reject({ ...set, cells });
  }
  for (const patch of [
    { row: 0 }, { row: 1001 }, { row: "3" }, { row: false }, { column: 0 }, { column: 64 },
    { column: "2" }, { column: null }, { oldValue: 40 }, { oldValue: undefined }, { oldValue: null },
    { oldValue: "\ud800" }, { newValue: undefined }, { newValue: true }, { newValue: { value: "43" } },
    { newValue: "<script>" }, { newValue: "\n" }, { newValue: "\0" }, { newValue: "\ufffe" },
    { oldText: "40" }, { style: "number" }, { ref }, { formula: "SUM(A1:A2)" },
  ]) reject({ ...set, cells: [{ ...cell, ...patch }] });
});

test("one-based structural edits protect the header and enforce dimension limits before host checks", () => {
  for (const row of [2, 1000]) {
    verify({ ...insertRow, row, values: [""] });
    verify({ ...insertRow, row, values: Array(63).fill("000") });
    verify({ ...deleteRow, row });
  }
  for (const column of [1, 63]) {
    verify({ ...insertColumn, column, values: ["", ""] });
    verify({ ...insertColumn, column, values: Array(1000).fill("") });
    verify({ ...deleteColumn, column });
  }
  for (const row of [-1, 0, 1, 2.5, "2", true, 1001]) {
    reject({ ...insertRow, row });
    reject({ ...deleteRow, row });
  }
  for (const column of [-1, 0, 1.5, "1", true, 64]) {
    reject({ ...insertColumn, column });
    reject({ ...deleteColumn, column });
  }
  reject({ ...insertRow, values: Array(64).fill("v") });
  reject({ ...insertColumn, values: ["header"] });
  reject({ ...insertColumn, values: Array(1001).fill("v") });
  for (const values of ["text", null, [], [1, 2], ["a", null], ["a", "![asset](uri)"]]) {
    reject({ ...insertRow, values });
    reject({ ...insertColumn, values });
  }
});

test("delete_blocks uses ordered unique revision-bound references, independent of handle assignment order", () => {
  const name = "delete_blocks";
  const many = Array.from({ length: 80 }, (_, i) => "b" + (i + 1) + "@1");
  verify({ refs: [ref] }, name);
  verify({ refs: ["b73@2", "b1@1", "b98@1"] }, name);
  verify({ refs: many }, name);
  for (const refs of [
    [], [...many, "b81@1"], [ref, ref], [ref, "b4@2"], [ref, null], ["b1"], ["b01@1"],
    ["b1@18"], [""], [1], [{ ref }], ["persistent-id"], null, undefined, ref,
  ]) reject({ refs }, name);
  reject({ refs: [ref], scope: "document" }, name);
  reject({ refs: [ref], count: 1 }, name);
});
