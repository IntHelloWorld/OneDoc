import { expect, it } from "vitest";
import report from "../../../resources/report.json";
import water from "../../../resources/water.json";
import type { ToolName } from "../../../agent-sidecar/src/tools";
import { documentSchema, type DocBlock } from "../../model";
import { ToolHost, type Activity } from "../host";
import { project, type Range } from "../projection";

const sample = documentSchema.parse({ ...water, format: "onedoc-next.document", version: 1, template: report });
const image = { ...sample.blocks.find(b => b.type === "image")!, caption: "private caption" };
const grid = (rows = [
  ["Module", "Passed", "Executed", "Rate"],
  ["Control", "40", "50", "80%"],
  ["Payment", "40", "50", "80%"],
]) => ({ type: "table" as const, id: "secret-grid", caption: "执行结果", rows });
const note = (text: string) => ({ type: "paragraph" as const, id: "p-" + text.replace(/[^A-Za-z0-9_-]/g, "-"), text });
const heading = (text: string) => ({ type: "heading" as const, id: "h-" + text, text, level: 1 as const });
const set = (ref = "b1@1", row = 3, column = 2, oldValue = "40", newValue = "43") => ({
  ref, op: "set_cells", cells: [{ row, column, oldValue, newValue }],
});
const update = { ...set(), cells: [...set().cells, ...set("b1@1", 3, 4, "80%", "86%").cells] };
const window3 = { rowStart: 3, rowCount: 1 };

function setup(blocks: DocBlock[] = [grid()], selected?: Range) {
  const doc = documentSchema.parse({ ...sample, blocks });
  const projection = project(doc, selected ? "edit_selection" : "edit_document", selected);
  if (typeof projection === "string") throw new Error(projection);
  const events: Activity[] = [];
  const host = new ToolHost(projection, e => events.push(e), { doc, selected });
  const call = (name: ToolName, args: unknown = {}, finish = true) => {
    const { isError, resultJson } = host.execute(crypto.randomUUID(), name, JSON.stringify(args));
    expect(isError).toBe(Object.hasOwn(JSON.parse(resultJson), "error"));
    if (finish) host.turnEnd();
    return JSON.parse(resultJson);
  };
  const fail = (name: ToolName, args: unknown, code?: string) => {
    expect(call(name, args)).toEqual({ error: code ?? expect.any(String) });
    expect(host.failed).toBe(true);
    expect(() => host.finish()).toThrow("FAILED");
    expect(call("read_blocks")).toEqual({ error: "FAILED" });
  };
  return { call, host, fail, events, doc };
}

it("stages one observed row and a separate conclusion without changing a matching control row or an image", () => {
  const blocks = [note("40"), grid(), image, note("Payment 40/50 80%"), note("post")];
  const { doc, host, call, events } = setup(blocks, { first: 1, last: 3 });
  expect(call("read_blocks", window3).blocks[0]).toMatchObject({ rowStart: 3, rows: [grid().rows[2]] });
  call("read_blocks", { start: "b2" });
  expect(call("edit_table", update, false)).toEqual({
    ref: "b1@2", op: "set_cells", cells: [{ row: 3, column: 2 }, { row: 3, column: 4 }],
  });
  expect(call("edit_text", {
    ref: "b2@1", field: "text", oldText: "40/50 80%", newText: "43/50 86%",
  })).toEqual({ ref: "b2@2", value: "Payment 43/50 86%" });
  expect(events.map(e => e.locations)).toEqual([[2], [4], [2], [4]]);
  expect(JSON.stringify(events)).not.toMatch(/secret|private|base64|post/);
  expect(call("read_blocks", window3).blocks[0]).toMatchObject({
    ref: "b1@2", rows: [["Payment", "43", "50", "86%"]],
  });
  const review = host.finish()!;
  expect(review.changes).toMatchObject([
    { kind: "edit", table: [
      { kind: "cell", row: 3, column: 2, oldValue: "40", newValue: "43" },
      { kind: "cell", row: 3, column: 4, oldValue: "80%", newValue: "86%" },
    ] },
    { kind: "edit", after: { index: 3 } },
  ]);
  expect(doc.blocks).toEqual(blocks);
  expect(review.permits(doc)).toBe(true);
  expect(review.permits({ ...doc, blocks: blocks.slice(1) })).toBe(false);
  expect(review.after).toEqual({ ...doc, blocks: [
    blocks[0], grid([...grid().rows.slice(0, 2), ["Payment", "43", "50", "86%"]]),
    image, { ...blocks[3], text: "Payment 43/50 86%" }, blocks[4],
  ] });
  expect(43 / 50).toBe(0.86);
});

it.each([
  set("b1@1", 2), set("b1@1", 4), set("b1@1", 3, 5), set("b1@2"), set("b1@1", 3, 2, "040"),
  { ...set(), cells: [...update.cells, ...set().cells] },
  { ...set(), cells: [...set().cells, { row: 3, column: 4, oldValue: "80", newValue: "86%" }] },
  { ...set(), cells: [...set().cells, ...set("b1@1", 2).cells] },
  { ref: "b1@1", op: "delete_column", column: 1 }, { ref: "b1@1", op: "delete_row", row: 3 },
  { ref: "b1@1", op: "insert_column", column: 5, values: ["a", "b", "c"] },
])("rejects a bad or unobserved table target atomically %#", op => {
  const { call, doc, fail } = setup();
  call("read_blocks", window3);
  fail("edit_table", op);
  expect(doc.blocks).toEqual([grid()]);
});

it("refuses stale and guessed revisions, including a same-turn read, after a successful scalar edit", () => {
  for (const ref of ["b1@1", "b1@2"]) {
    const { call, fail } = setup();
    call("read_blocks");
    expect(call("edit_table", update, false).ref).toBe("b1@2");
    call("read_blocks", {}, false);
    fail("edit_table", set(ref, 2), "SCOPE");
  }
  const { call, fail } = setup();
  call("read_blocks", window3);
  call("edit_table", update);
  fail("edit_table", set("b1@2", 2), "SCOPE");
});

it("preserves exact empty and padded strings without authorizing extra rows", () => {
  const { host, call } = setup([grid([["A", "B"], ["0040", ""]])]);
  call("read_blocks", { rowStart: 2, rowCount: 1 });
  expect(call("edit_table", set("b1@1", 2, 1, "0040", "")).ref).toBe("b1@2");
  expect(call("edit_table", set("b1@2", 2, 2, "", " 007 ")).ref).toBe("b1@3");
  const block = call("read_blocks").blocks[0];
  expect(block.rows).toEqual([["A", "B"], ["", " 007 "]]);
  expect(host.finish()!.changes).toMatchObject([{ table: [{ oldValue: "0040", newValue: "" },
    { oldValue: "", newValue: " 007 " }] }]);
});

it("requires a fresh read after structure changes even if this batch already included a read", () => {
  for (const next of ["edit_table", "delete_blocks"] as const) {
    const { call, fail } = setup();
    call("read_blocks");
    call("read_blocks", window3, false);
    const change = { ref: "b1@1", op: "delete_column", column: 4 };
    expect(call("edit_table", change).ref).toBe("b1@2");
    fail(next, next === "delete_blocks" ? { refs: ["b1@2"] } : set("b1@2"), "SCOPE");
  }
});

it("tracks the original coordinates through both axes, identical rows and a subsequent scalar change", () => {
  const { call, host } = setup([grid([["A", "B"], ["X", "40"], ["X", "40"], ["Y", "05"]])]);
  const apply = (v: number, op: object) => {
    call("read_blocks");
    expect(call("edit_table", { ref: "b1@" + v, ...op }).ref).toBe("b1@" + (v + 1));
  };
  apply(1, { op: "delete_row", row: 2 });
  apply(2, { op: "insert_row", row: 4, values: ["", "08"] });
  apply(3, { op: "insert_column", column: 1, values: ["New", "a", "b", "c"] });
  apply(4, { op: "delete_column", column: 2 });
  apply(5, set("b1@5", 2));
  expect(call("read_blocks").blocks[0].rows).toEqual([["New", "B"], ["a", "43"], ["b", "05"], ["c", "08"]]);
  expect(host.finish()!.changes).toMatchObject([{ table: [
    { kind: "delete_row", index: 2, values: ["X", "40"] },
    { kind: "delete_column", index: 1, values: ["A", "X", "X", "Y"] },
    { kind: "insert_column", index: 1, values: ["New", "a", "b", "c"] },
    { kind: "cell", oldRow: 3, oldColumn: 2, row: 2, column: 2, newValue: "43" },
    { kind: "insert_row", index: 4, values: ["c", "08"] },
  ] }]);
});

it.each([
  { op: "insert_row", row: 2, values: ["00", ""] },
  { op: "insert_row", row: 4, values: ["01", ""] },
  { op: "insert_column", column: 1, values: ["00", "01", "02"] },
  { op: "insert_column", column: 3, values: ["00", "01", "02"] },
  { op: "delete_row", row: 2 }, { op: "delete_row", row: 3 },
  { op: "delete_column", column: 1 }, { op: "delete_column", column: 2 },
])("honors one-based first and last legal insertion and deletion positions %#", op => {
  const { call, host } = setup([grid([["A", "B"], ["a", "b"], ["x", "y"]])]);
  call("read_blocks");
  expect(call("edit_table", { ...op, ref: "b1@1" })).toMatchObject({ ref: "b1@2", op: op.op });
  const index = "row" in op ? op.row : op.column;
  expect(host.finish()!.changes).toMatchObject([{ table: [{ kind: op.op, index }] }]);
});

it.each([
  { op: "insert_row", row: 1, values: ["v"] },
  { op: "insert_row", row: 4, values: ["v"] },
  { op: "insert_row", row: 2, values: ["x", "y"] },
  { op: "insert_column", column: 1, values: ["x", "y", "z"] },
  { op: "insert_column", column: 3, values: ["x", "y"] },
  { op: "delete_row", row: 1 }, { op: "delete_row", row: 2 }, { op: "delete_column", column: 1 },
])("rejects changes to protected or nonexistent positions %#", op => {
  const { call, fail } = setup([grid([["A"], ["B"]])]);
  call("read_blocks");
  fail("edit_table", { ...op, ref: "b1@1" });
});

it("enforces row and column limits on the complete candidate", () => {
  const tall = ["A"];
  const wide = Array.from({ length: 62 }, () => "");
  for (const axis of ["row", "column"]) {
    const rows = axis === "row" ? Array.from({ length: 999 }, () => tall) : [wide, wide];
    const next = axis === "row" ? { op: "insert_row", row: 2, values: ["B"] }
      : { op: "insert_column", column: 1, values: ["B", ""] };
    const { call, fail } = setup([grid(rows)]);
    call("read_blocks");
    expect(call("edit_table", { ...next, ref: "b1@1" }).ref).toBe("b1@2");
    const full = call("read_blocks").blocks[0];
    expect(axis === "row" ? full.totalRows : full.rows[0].length).toBe(axis === "row" ? 1000 : 63);
    fail("edit_table", { ...next, ref: "b1@2" });
  }
});

it("only credits actually returned rows and invalidates cursors on mutation", () => {
  const rows = [["Module"], ...Array.from({ length: 20 }, () => ["x".repeat(900)])];
  for (const target of ["cell", "delete", "cursor", "full"]) {
    const { call, host, fail } = setup([grid(rows)]);
    const page = call("read_blocks");
    expect(page.blocks[0].rows.length).toBeLessThan(21);
    if (target === "cell") fail("edit_table", set("b1@1", 21, 1, rows[20][0], ""), "SCOPE");
    if (target === "delete") fail("delete_blocks", { refs: ["b1@1"] }, "SCOPE");
    if (target === "cursor") {
      call("edit_table", set("b1@1", 2, 1, rows[1][0], "x"));
      fail("read_blocks", { cursor: page.nextCursor }, "CURSOR");
    }
    if (target === "full") {
      call("read_blocks", { cursor: page.nextCursor });
      expect(call("delete_blocks", { refs: ["b1@1"] })).toEqual({ removed: ["b1"] });
      expect(host.finish()!.after.blocks).toEqual([]);
    }
  }
});

it("removes both selection boundaries, keeps local positions and recomputes the remaining headings", () => {
  const blocks = [note("pre"), heading("old"), note("detail"), image, note("end"), heading("next")];
  const { call, host, doc, events } = setup(blocks, { first: 1, last: 4 });
  call("read_blocks");
  expect(call("delete_blocks", { refs: ["b1@1", "b2@1"] })).toEqual({ removed: ["b1", "b2"] });
  expect(call("delete_blocks", { refs: ["b3@1"] })).toEqual({ removed: ["b3"] });
  expect(events.slice(1).map(e => e.locations)).toEqual([[2, 3], [3]]);
  expect(call("read_blocks")).toEqual({ blocks: [] });
  const review = host.finish()!;
  expect(review.before).toEqual(doc);
  expect(review.after.blocks).toEqual([blocks[0], image, blocks[5]]);
  expect(review.changes).toMatchObject([
    { kind: "delete", at: 1, before: { index: 1, label: "1" } },
    { kind: "delete", at: 1, before: { index: 2 } },
    { kind: "delete", at: 2, before: { index: 4 } },
    { kind: "renumber", before: { label: "2" }, after: { label: "1" } },
  ]);
  expect(review.permits(doc)).toBe(true);
  expect(review.permits({ ...doc, blocks: [blocks[0], ...blocks] })).toBe(false);
  expect(Object.isFrozen(review.after.blocks)).toBe(true);
});

it.each([
  ["b2@1", "b3@1"], ["b2@1", "b1@2"], ["b1@2", "b3@1"], ["b3@1", "b3@1"], ["b4@1"], ["b1@1"],
])("invalid deletion after a scalar change poisons the entire run %#", (...refs) => {
  const blocks = [note("first"), note("second"), image, note("third")];
  const { call, fail, doc } = setup(blocks);
  call("read_blocks");
  expect(call("edit_text", { ref: "b1@1", field: "text", oldText: "first", newText: "edited" }).ref)
    .toBe("b1@2");
  fail("delete_blocks", { refs });
  expect(doc.blocks).toEqual(blocks);
});

it("rejects search-only, same-turn and undisclosed scope targets", () => {
  for (const how of ["search", "same", "scope", "partial"]) {
    const { call, fail } = setup([grid(), note("note"), note("secret")], { first: 0, last: 1 });
    if (how === "search") call("search", { query: "note" });
    if (how === "same") call("read_blocks", {}, false);
    if (how === "scope") call("read_blocks");
    if (how === "partial") call("read_blocks", { start: "b1", count: 1 });
    fail("delete_blocks", { refs: [how === "scope" ? "b3@1" : "b2@1"] }, "SCOPE");
  }
});

it("retires deleted handles, keeps insertions inside a replaced range and suppresses a final no-op", () => {
  const blocks = [note("pre"), note("old"), note("post")];
  const insertion = { after: "end", blocks: [{ type: "paragraph", text: "new" }] };
  for (const how of ["gone", "replaced", "restored"]) {
    const { call, fail, host, doc } = setup(blocks, { first: 1, last: 1 });
    call("read_blocks");
    if (how !== "restored") call("delete_blocks", { refs: ["b1@1"] });
    expect(call("insert_blocks", insertion)).toEqual({ inserted: [{ handle: "b2", ref: "b2@1" }] });
    if (how === "gone") fail("read_blocks", { start: "b1" }, "SCOPE");
    if (how === "replaced") {
      const review = host.finish()!;
      expect(review.after.blocks).toMatchObject([blocks[0], { text: "new" }, blocks[2]]);
      expect(review.changes.map(c => c.kind)).toEqual(["delete", "insert"]);
      expect(review.permits(doc)).toBe(true);
    }
    if (how === "restored") {
      call("read_blocks");
      call("delete_blocks", { refs: ["b2@1"] });
      expect(host.finish()).toBeUndefined();
    }
  }
});

it("requires re-observation for a shifted row and ignores temporary structural changes", () => {
  const { call, host } = setup();
  call("read_blocks");
  expect(call("edit_table", {
    op: "insert_row", ref: "b1@1", row: 2, values: ["New", "00", "50", "0%"],
  }).ref).toBe("b1@2");
  call("read_blocks");
  expect(call("edit_table", { op: "delete_row", row: 2, ref: "b1@2" }).ref).toBe("b1@3");
  expect(host.finish()).toBeUndefined();
});
