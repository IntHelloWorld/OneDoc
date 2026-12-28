import { expect, it } from "vitest";
import report from "../../../resources/report.json";
import brief from "../../../resources/brief.json";
import water from "../../../resources/water.json";
import { documentSchema, templateSchema, type DocBlock } from "../../model";
import { asText, begin, change, draftError, emptyBlock, move, range, step, textRole } from "../changes";

const sample = documentSchema.parse({
  ...water, format: "onedoc-next.document", version: 1, template: report,
});

it("coalesces typing in one field only and preserves a monotonic revision even after undo", () => {
  const first = { ...sample, name: "测" };
  const second = { ...sample, name: "测试" };
  const h = change(change(begin(sample), first, "name", 0), second, "name", 800);
  expect(h.past).toEqual([sample]);
  const third = { ...sample, name: "测试文档" };
  const next = change(h, third, "name", 1601);
  expect(next.past).toEqual([sample, second]);
  const different = change(next, first, "other", 1650);
  expect(different.past).toHaveLength(3);
  const undo = step(different, "undo");
  expect(undo.current).toBe(third);
  const redo = step(undo, "redo");
  expect(redo.current).toBe(first);
  expect(redo.serial).toBeGreaterThan(different.serial);
  expect(change(undo, second).future).toHaveLength(0);
  expect(step(redo, "redo")).toBe(redo);
});

it("bounds history and restores the original snapshot and all media after a template change", () => {
  const switched = { ...sample, template: templateSchema.parse(brief) };
  const updated = change(begin(sample), switched);
  expect(updated.current.blocks).toBe(sample.blocks);
  expect(step(updated, "undo").current).toBe(sample);
  let h = begin(sample);
  for (let i = 0; i < 100; i++) h = change(h, { ...sample, name: String(i) });
  expect(h.past).toHaveLength(80);
  expect(h.past[0].name).toBe("19");
});

it("keeps authored text when changing a role and preserves IDs during moves", () => {
  const block = { id: "station", text: "断面 A" };
  for (const role of ["paragraph", "title", "h1", "h2", "h3"] as const) {
    const changed = asText(role, block);
    expect(textRole(changed)).toBe(role);
    expect(changed).toMatchObject(block);
  }
  const next = move(sample.blocks, sample.blocks[0].id, 1);
  expect(next[1]).toBe(sample.blocks[0]);
  expect(move(next, next[1].id, -1)).toEqual(sample.blocks);
  expect(() => move(next, "missing", 1)).toThrow();
  expect(() => move(next, next[0].id, -1)).toThrow();
  expect(range(next, { anchor: next[4].id, end: next[1].id })).toEqual({ first: 1, last: 4 });
  expect(range(next, { anchor: next[4].id, end: "missing" })).toBeUndefined();
});

it("permits all new block shapes and rejects invalid saves with an actionable reason", () => {
  const blocks: DocBlock[] = (["title", "paragraph", "h1", "h2", "h3", "list", "ordered", "table"] as const).map(emptyBlock);
  expect(draftError({ ...sample, blocks })).toBeUndefined();
  expect(draftError({ ...sample, name: " " })).toContain("文档名");
  expect(draftError({ ...sample, blocks: [...blocks, emptyBlock("title")] })).toContain("一个总标题");
  expect(draftError({ ...sample, blocks: [{ ...asText("paragraph", { id: "x", text: "a\0b" }) }] })).toContain("第 1 个");
});
