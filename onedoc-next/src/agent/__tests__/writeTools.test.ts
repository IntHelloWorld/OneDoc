import { expect, it, vi } from "vitest";
import report from "../../../resources/report.json";
import water from "../../../resources/water.json";
import { toolsForScope, type ToolName } from "../../../agent-sidecar/src/tools";
import { documentSchema, type DocBlock, type Document } from "../../model";
import { ToolHost } from "../host";
import { project, type Range, type Scope } from "../projection";

const sample = documentSchema.parse({ ...water, format: "onedoc-next.document", version: 1, template: report });
const image = { ...sample.blocks.find(b => b.type === "image")!, caption: "private" };
const paragraph = (text: string) => ({ type: "paragraph" as const, text });
const heading = (text: string) => ({ type: "heading" as const, level: 1 as const, text });
const table = { type: "table" as const, rows: [["Module", "Passed"], ["Control", "40"]], caption: "统计" };
const list = { type: "list" as const, items: ["沿用", "复核"], ordered: true };
const blocks = [
  { ...paragraph("private text"), id: "pre" }, { ...paragraph("标题与结论"), id: "a" }, image,
  { ...paragraph("结论待复核"), id: "b" }, { ...heading("其他"), id: "post" },
];
const selection = { first: 1, last: 3 };
const doc = (content: DocBlock[] = blocks) => ({ ...sample, blocks: content });

function run(source: Document = doc(), scope: Scope = "edit_selection", selected: Range = selection) {
  const view = project(source, scope, selected);
  if (typeof view === "string") throw new Error(view);
  const report = vi.fn();
  const host = new ToolHost(view, report, { doc: source, selected });
  const call = (name: ToolName, args: unknown = {}) => {
    const { isError, resultJson } = host.execute(crypto.randomUUID(), name, JSON.stringify(args));
    host.turnEnd();
    const result = JSON.parse(resultJson);
    expect(isError).toBe(Boolean(result.error));
    return result;
  };
  return { call, host, report };
}
const append = { after: "end", blocks: [paragraph("建议")] };
const edit = { ref: "b1@1", field: "text", oldText: "结论", newText: "摘要" };

it("binds a new generation to its own blocks and assigns each ID only once", () => {
  const source = doc([]);
  const { host, call } = run(source, "append");
  expect(toolsForScope("append").map(t => t.name)).toEqual([
    "get_outline", "read_blocks", "search", "insert_blocks", "edit_text", "edit_table", "delete_blocks",
  ]);
  expect(call("read_blocks")).toEqual({ blocks: [] });
  const values = [{ type: "title", text: "报告" }, heading("进度"), paragraph("结论"), list, table];
  const { inserted } = call("insert_blocks", { after: "end", blocks: values });
  expect(inserted).toEqual(values.map((_, i) => ({ handle: "b" + (i + 1), ref: "b" + (i + 1) + "@1" })));
  expect(call("read_blocks").blocks).toHaveLength(5);
  expect(call("edit_text", { ...edit, ref: "b3@1" })).toEqual({ ref: "b3@2", value: "摘要" });
  expect(call("edit_text", { ...edit, ref: "b4@1", field: "item", item: 1, oldText: "沿用", newText: "留存" }).ref)
    .toBe("b4@2");
  expect(call("edit_text", { ...edit, ref: "b4@2", field: "item", item: 2, oldText: "复核", newText: "完成" }).ref)
    .toBe("b4@3");
  expect(call("edit_text", { field: "caption", oldText: "统计", newText: "通过数", ref: "b5@1" }).value).toBe("通过数");
  expect(call("read_blocks", { start: "b4" }).blocks[0]).toMatchObject({ ref: "b4@3", items: ["留存", "完成"] });
  const review = host.finish()!;
  expect(source.blocks).toEqual([]);
  expect(review.changes.map(c => c.kind)).toEqual(values.map(() => "insert"));
  const additions = review.changes.filter(c => c.kind === "insert");
  expect(additions[1].after.label).toBe("1");
  expect(additions[4].after.label).toBe("表 1");
  expect(review.permits(source)).toBe(true);
  expect(Object.isFrozen(review.after.blocks)).toBe(true);
  expect(review.after.blocks.map(b => b.id)).toEqual(additions.map(c => c.after.block.id));
  expect(new Set(review.after.blocks.map(b => b.id)).size).toBe(5);
  expect(() => host.finish()).toThrow();
});

it("never exposes an existing draft in append mode, even after inserting and reading", () => {
  const source = doc();
  const { call, report, host } = run(source, "append");
  expect(call("get_outline")).toEqual({ outline: [] });
  expect(call("search", { query: "private" })).toEqual({ matches: [] });
  expect(call("insert_blocks", append).inserted[0].handle).toBe("b1");
  expect(call("read_blocks").blocks).toEqual([{ handle: "b1", ref: "b1@1", ...paragraph("建议") }]);
  expect(JSON.stringify(report.mock.calls)).not.toMatch(/private|结论|post|image|font/);
  expect(host.finish()!.after.blocks.slice(0, -1)).toEqual(source.blocks);
  for (const after of ["start", "b1", "b2"]) {
    const { call } = run(source, "append");
    call("insert_blocks", append);
    expect(call("insert_blocks", { ...append, after }).error).toBe("SCOPE");
  }
});

it("edits across an excluded image, recomputes numbered gaps and preserves all untouched values", () => {
  const source = structuredClone(doc());
  const { call, host, report } = run(source);
  call("read_blocks");
  expect(call("edit_text", edit).ref).toBe("b1@2");
  expect(call("edit_text", { ...edit, ref: "b2@1", newText: "$&" }).value).toBe("$&待复核");
  expect(call("insert_blocks", { after: "b1", blocks: [heading("小结")] }).inserted[0].handle).toBe("b3");
  expect(call("insert_blocks", { after: "start", blocks: [paragraph("起点")] }).inserted[0].handle).toBe("b4");
  expect(call("insert_blocks", append).inserted[0].handle).toBe("b5");
  expect(call("read_blocks").blocks.map((b: { handle: string }) => b.handle)).toEqual(["b4", "b1", "b3", "b2", "b5"]);
  expect(report.mock.calls.at(-1)![0].locations).toEqual([2, 3, 4, 6, 7]);
  const review = host.finish()!;
  expect(review.permits(source)).toBe(true);
  expect(review.changes.at(-1)).toMatchObject({ kind: "renumber", before: { label: "1" }, after: { label: "2" } });
  expect(review.after.blocks[4]).toEqual(image);
  expect(review.after.blocks[2]).toEqual({ ...paragraph("标题与摘要"), id: "a" });
  expect(review.after.blocks[5]).toEqual({ ...paragraph("$&待复核"), id: "b" });
  expect(review.after.blocks[0]).toEqual(blocks[0]);
  expect(review.after.blocks[7]).toEqual(blocks[4]);
  expect(review.after.template).toEqual(source.template);
  expect(source).toEqual(doc());
  source.blocks[0].id = "new";
  expect(review.permits(source)).toBe(false);
});

it("requires a read for the precise revision and field and retires outstanding cursors after mutation", () => {
  for (const name of ["get_outline", "search", "insert_blocks"] as const) {
    const { call } = run();
    call(name, name === "search" ? { query: "结论" } : name === "insert_blocks" ? append : {});
    expect(call("edit_text", edit).error).toBe("SCOPE");
  }
  const { call } = run();
  const { nextCursor } = call("read_blocks", { count: 1 });
  expect(nextCursor).toBeDefined();
  expect(call("edit_text", edit).ref).toBe("b1@2");
  expect(call("read_blocks", { cursor: nextCursor }).error).toBe("CURSOR");
  const retry = run();
  retry.call("read_blocks");
  retry.call("edit_text", edit);
  expect(retry.call("edit_text", { ...edit, oldText: "标题" }).error).toBe("SCOPE");
  const unchanged = run();
  unchanged.call("read_blocks");
  unchanged.call("edit_text", edit);
  unchanged.call("edit_text", { ...edit, ref: "b1@2", oldText: "摘要", newText: "结论" });
  expect(unchanged.host.finish()).toBeUndefined();
});

it("rejects invalid or ambiguous fields and discards a preceding successful insertion", () => {
  const source = doc([{ id: "a", ...paragraph("aaaa") }]);
  for (const invalid of [
    { oldText: "aa" }, { oldText: "aaa" }, { oldText: "" }, { oldText: "z" }, { newText: undefined },
    { newText: "" }, { newText: "<script>" }, { newText: " " }, { newText: 3 }, { type: "title" },
    { field: "caption" }, { item: 1 }, { ref: "b3@1" }, { ref: "a" }, { ref: "b1@2" },
  ]) {
    const { call, host } = run(source, "edit_document");
    call("read_blocks");
    expect(call("insert_blocks", append).inserted).toHaveLength(1);
    expect(call("edit_text", { ...edit, oldText: "aaaa", ...invalid }).error).toBeTruthy();
    expect(host.failed).toBe(true);
    expect(() => host.finish()).toThrow();
    expect(source.blocks).toEqual([{ id: "a", ...paragraph("aaaa") }]);
  }
});

it("rechecks scope locally, rejecting forged views, unobserved writes and unauthorized handles", () => {
  const source = doc();
  for (const scope of ["document", "selection"] as const) {
    const { call, host } = run(source, scope);
    call("read_blocks");
    expect(call("insert_blocks", append).error).toBe("SCOPE");
    expect(() => host.finish()).toThrow();
    expect(run(source, scope).call("edit_text", edit).error).toBe("SCOPE");
  }
  const view = project(source, "edit_selection", selection);
  if (typeof view === "string") throw new Error(view);
  expect(() => new ToolHost({ ...view, first: 0 }, vi.fn(), { doc: source, selected: selection })).toThrow();
  expect(run().call("insert_blocks", { after: "b3", blocks: [paragraph("text")] }).error).toBe("SCOPE");
  const staged = run();
  staged.call("insert_blocks", append);
  expect(staged.call("edit_text", { ...edit, ref: "b3@1", oldText: "建议" }).error).toBe("SCOPE");
});

it("rejects role and markup tricks, unbounded documents, invalid title locations and malformed JSON", () => {
  for (const item of [
    { ...table, rows: [["a"], ["b", "c"]] }, { ...heading("a"), level: 4 }, { ...list, items: [] },
    { ...heading("第一章 计划") }, { ...table, caption: "表 2 汇总" }, { ...list, items: ["1. 工作"] },
    { type: "image", caption: "x" }, { ...paragraph("x"), id: "a" }, { ...paragraph("x"), style: {} },
    paragraph("## 生成"), paragraph("![](file)"), { type: "title", text: "越界" },
  ]) expect(run().call("insert_blocks", { ...append, blocks: [item] }).error).toBe("INVALID");
  const full = doc(Array.from({ length: 10000 }, (_, i) => ({ id: "p" + i, ...paragraph("x") })));
  expect(run(full, "append").call("insert_blocks", append).error).toBe("INVALID");
  const hasTitle = doc([{ type: "title", text: "标题", id: "t" }]);
  expect(run(hasTitle, "edit_document").call("insert_blocks", { ...append, after: "start" }).error).toBe("INVALID");
  for (const raw of ['{"after":"end","after":"start","blocks":[]}', '{"after":"end",']) {
    expect(run().host.execute(crypto.randomUUID(), "insert_blocks", raw).isError).toBe(true);
  }
});

it("does not treat a read or an updated reference as observed in the same model response", () => {
  for (const phase of ["before read result", "before edit result"]) {
    const { host } = run();
    const execute = (name: ToolName, args: object) => host.execute(crypto.randomUUID(), name, JSON.stringify(args));
    expect(execute("read_blocks", {}).isError).toBe(false);
    if (phase === "before read result") expect(execute("edit_text", edit).isError).toBe(true);
    else {
      host.turnEnd();
      expect(execute("edit_text", edit).isError).toBe(false);
      expect(execute("edit_text", { ...edit, ref: "b1@2", oldText: "摘要", newText: "文字" }).isError).toBe(true);
    }
    host.turnEnd();
    expect(() => host.finish()).toThrow();
  }
});
