import { expect, it } from "vitest";
import vectors from "./labels.json";
import water from "../../resources/water.json";
import brief from "../../resources/brief.json";
import report from "../../resources/report.json";
import { blockSchema, templateSchema, type DocBlock } from "../../src/model";
import { chineseNumber, numberBlocks } from "../../src/numbering";

const blocks = water.blocks.map(block => blockSchema.parse(block));
const decimal = templateSchema.parse(report).numbering;
const chinese = templateSchema.parse(brief).numbering;
const none = { headings: "none", tables: false, figures: false } as const;

it("matches native numbering across missing ancestors, restarts and Chinese place values", () => {
  const headings = vectors.levels.map((level, i) =>
    blockSchema.parse({ type: "heading", level, id: "h" + i, text: "同名" }),
  );
  expect([...numberBlocks(headings, decimal).values()]).toEqual(vectors.decimal);
  expect([...numberBlocks(headings, chinese).values()]).toEqual(vectors.chinese);
  for (const [n, label] of vectors.numerals) expect(chineseNumber(Number(n))).toBe(label);
  for (const n of [0, 1.5, 10_001]) expect(() => chineseNumber(n)).toThrow();
});

it("numbers two figures and tables independently and never edits the source", () => {
  const before = structuredClone(blocks);
  const labels = numberBlocks(blocks, decimal);
  expect([...labels.values()]).toEqual([
    "1", "图 1", "1.1", "1.1.1", "2", "表 1", "2.1", "表 2", "图 2", "2.1.1",
  ]);
  expect(numberBlocks(blocks, none).size).toBe(0);
  const figures = numberBlocks(blocks, { ...none, figures: true });
  expect([...figures.values()]).toEqual(["图 1", "图 2"]);
  const tables = numberBlocks(blocks, { ...none, tables: true });
  expect([...tables.values()]).toEqual(["表 1", "表 2"]);
  expect(numberBlocks(blocks, chinese).get("oxygen")).toBe("（一）");
  expect(numberBlocks(blocks, decimal)).toEqual(labels);
  expect(blocks).toEqual(before);
});

it("counts empty captions, reordered headings and explicit level changes", () => {
  const id = (name: string) => blocks.find(block => block.id === name)!;
  const first = id("results");
  const moved: DocBlock[] = [first, id("overview"), { type: "heading", id: "new", level: 2, text: "" }];
  const labels = numberBlocks(moved, decimal);
  expect(labels.get("results")).toBe("1");
  expect(labels.get("overview")).toBe("2");
  expect(labels.get("new")).toBe("2.1");
  const blank = blocks.map(block => block.type === "table" ? { ...block, caption: "" } : block);
  expect(numberBlocks(blank, decimal).get("weekly-table")).toBe("表 2");
});
