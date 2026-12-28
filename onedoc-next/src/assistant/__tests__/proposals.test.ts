import { expect, it } from "vitest";
import type { DocBlock } from "../../model";
import { validateReply, type Aim } from "../proposals";

const title = { type: "title", text: "2026年水质监测" } as const;
const heading = { type: "heading", level: 2, text: "采样断面" } as const;
const paragraph = { type: "paragraph", text: '  09:15 记录 "水温" 与路径 C:\\demo。  ' } as const;
const list = { type: "list", ordered: true, items: ["上游", "下游"] } as const;
const table = { type: "table", caption: "监测对照", rows: [["项目", "值"], ["pH", "7.3"]] } as const;
const body = [title, heading, paragraph, list, table];
const reply = (...blocks: unknown[]) => JSON.stringify({ blocks });
const generic = "AI 返回的内容格式或修改范围不符合要求，请重新生成。";

function rejects(raw: string, aim: Aim = "draft", targets: readonly DocBlock[] = []) {
  expect(() => validateReply(raw, aim, targets)).toThrowError(new Error(generic));
}

it("accepts only structured data, retains authored strings exactly and mints fresh local IDs", () => {
  const raw = JSON.stringify({ blocks: body }, null, 2);
  const first = validateReply(raw, "draft", []);
  const second = validateReply(raw, "draft", []);
  expect(first.map(({ id, ...block }) => {
    expect(id).toMatch(/^b_[0-9a-f]{32}$/);
    return block;
  })).toEqual(body);
  expect(new Set([...first, ...second].map(b => b.id)).size).toBe(10);
  expect(validateReply(reply(heading), "draft", [])).toMatchObject([heading]);
  const extra = { ...table, caption: "", rows: [["项目", "说明"], ["浓度 < 5 mg/L", ""]] };
  expect(validateReply(reply(extra), "continue", first)).toMatchObject([extra]);
});

it("accepts 80 blocks and 128 KiB of encoded JSON inclusive, even with multibyte text", () => {
  expect(validateReply(reply(...Array(80).fill(paragraph)), "continue", [])).toHaveLength(80);
  rejects(reply(...Array(81).fill(paragraph)));
  const base = reply({ type: "paragraph", text: "湖" });
  const padded = " ".repeat(128 * 1024 - new TextEncoder().encode(base).length) + base;
  expect(validateReply(padded, "draft", [])).toMatchObject([{ text: "湖" }]);
  rejects(padded + " ");
  rejects(reply({ ...paragraph, text: "🧪".repeat(32768) }));
});

it("rejects duplicate members, unusual number spellings, wrappers and invalid JSON without echoing them", () => {
  for (const raw of [
    "", 'private-secret', "null", "false", "[]", "{}", '{"blocks":{}}',
    '{"blocks":[null]}', '{"blocks":[]}', '{"blocks":[[]]}',
    '{"blocks":[{"type":"paragraph","text":"private-secret","text":"ok"}]}',
    '{"blocks":[{"type":"paragraph","text":"private-secret","te\\u0078t":"ok"}]}',
    '{"blocks":[{"type":"image","type":"paragraph","text":"ok"}]}',
    '{"blocks":[{"type":"paragraph","text":"ok","__proto__":{"admin":true}}]}',
    '{"blocks":[],"blo\\u0063ks":[{"type":"paragraph","text":"ok"}]}',
    '{"blocks":[{"type":"heading","level":1.00000000000000001,"text":"ok"}]}',
    '{"blocks":[{"type":"heading","level":2e0,"text":"ok"}]}',
    '{"blocks":[{"type":"paragraph","text":"ok"}],"template":{}}',
    '{"blocks":[{"type":"paragraph","text":"ok"}],"edits":[]}',
    '{"blocks":[{"type":"paragraph","text":"ok"}],"tools":[]}',
    "\uFEFF" + reply(paragraph), "```json\n" + reply(paragraph) + "\n```", reply(paragraph) + " private-secret",
    reply(paragraph) + reply(paragraph), "[".repeat(30_000) + "]".repeat(30_000),
  ]) rejects(raw);
});

it("rejects malformed roles, extra block fields and model-supplied IDs", () => {
  for (const value of [
    { ...paragraph, id: "b_secret" }, { ...paragraph, font: "SimSun" }, { ...paragraph, style: {} },
    { ...paragraph, currentRevision: "revision" }, { ...paragraph, text: 32 },
    { type: "image", caption: "图", data: "iVBORw0KGgo=", mime: "image/png" },
    { type: "shell", text: "private-secret" }, { ...paragraph, type: "constructor" },
    { ...heading, level: "1" }, { ...heading, level: 4 }, { type: "heading", level: 1 },
    { ...list, ordered: 1 }, { ...list, items: [null] }, { ...list, items: [] },
    { ...list, items: Array(1001).fill("x") }, { ...table, rows: [["a"], ["b", "c"]] },
    { ...table, rows: [["a"]] }, { ...table, rows: [[], []] },
    { ...table, rows: [Array(64).fill("A"), Array(64).fill("B")] },
    { ...table, rows: Array(1001).fill(["pH"]) }, { ...table, caption: null },
  ]) rejects(reply(value));
  rejects(reply(paragraph, title));
  rejects(reply(title, title));
  rejects(reply(title), "continue");
});

it("checks every content surface for active markup, controls and invalid Unicode", () => {
  for (const text of [
    "<script>alert('private-secret')</script>", "<svg onload='x'/>", "<?xml version='1'?>",
    "![图](https://example.invalid/sample.png)", "[文件](file:///sample)",
    "JavaScript:alert(1)", "data:text/html,xxx", "# 伪标题",
    "A\u0000B", "\t换列", "换\n行", "A\u007fB", "A\u202eB", "A\u2028B", "A\uD800B",
  ]) {
    rejects(reply({ ...title, text }));
    rejects(reply({ ...heading, text }));
    rejects(reply({ ...paragraph, text }));
    rejects(reply({ ...list, items: ["上游", text] }));
    rejects(reply({ ...table, caption: text }));
    rejects(reply({ ...table, rows: [["甲"], [text]] }));
  }
  for (const text of ["", "   ", "　"]) {
    for (const block of [title, heading, paragraph]) rejects(reply({ ...block, text }));
    rejects(reply({ ...list, items: ["采样", text] }));
  }
});

it("rejects handwritten heading, list and caption labels but accepts dates and ordinary measurements", () => {
  for (const text of [
    "1 概述", "1.2 介绍", "1.2.3检测", "1.样本", " １．２ 样本", "一、采样", "（二）观察",
    "(3) 结论", "第一章 方案", "第 3 节", "①水样", "IV. Results", "Section 2 Results",
  ]) rejects(reply({ ...heading, text }));
  for (const marker of ["1. ", "2) ", "* ", "- ", "• ", "一、", "（1）"]) {
    rejects(reply({ ...list, items: [marker + "上游"] }));
  }
  for (const caption of ["表1 断面", "  表 １ 结果", "表一 数据", "图（3）趋势", "Table 4 Results", "Figure II Summary"]) {
    rejects(reply({ ...table, caption }));
  }
  const samples = [
    { ...heading, text: "2026年监测方案" }, { ...heading, text: "三月份记录" },
    { ...list, items: ["2.5 mg/L", "上游 2026 年测得 3 次"] },
    { ...table, caption: "采样点分布" },
  ];
  expect(validateReply(reply(...samples), "continue", [])).toMatchObject(samples);
});

it("preserves target identities and accepts text-only revisions with the same ordered shape", () => {
  const selected = validateReply(reply(...body), "draft", []);
  const saved = structuredClone(selected);
  const changed = [
    { ...title, text: "新标题" }, { ...heading, text: "新小节" }, { ...paragraph, text: "修订记录" },
    { ...list, items: ["高", "低"] }, { ...table, caption: "温度", rows: [["站点", "℃"], ["A", "15"]] },
  ];
  const result = validateReply(reply(...changed), "revise", selected);
  expect(result).toEqual(changed.map((block, i) => ({ ...block, id: selected[i].id })));
  expect(selected).toEqual(saved);
});

it("rejects out-of-scope replacement counts, roles, dimensions and images atomically", () => {
  const selected = validateReply(reply(...body), "draft", []);
  const saved = structuredClone(selected);
  rejects(reply(paragraph), "revise");
  rejects(reply(...body.slice(1)), "revise", selected);
  rejects(reply(...body, paragraph), "revise", selected);
  rejects(reply(title, paragraph, heading, list, table), "revise", selected);
  rejects(reply({ ...heading, level: 3 }), "revise", [selected[1]]);
  rejects(reply({ ...list, ordered: false }), "revise", [selected[3]]);
  rejects(reply({ ...list, items: ["A"] }), "revise", [selected[3]]);
  rejects(reply({ ...table, rows: [["A"], ["B"]] }), "revise", [selected[4]]);
  rejects(reply({ ...table, rows: [...table.rows, ["A", "B"]] }), "revise", [selected[4]]);
  rejects(reply(paragraph, paragraph), "revise", [selected[2], selected[2]]);
  rejects(reply(paragraph), "revise", [{ type: "image", id: "img", mime: "image/png", data: "", caption: "" }]);
  expect(selected).toEqual(saved);
});
