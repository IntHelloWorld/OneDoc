import { expect, it, vi } from "vitest";
import report from "../../../resources/report.json";
import { documentSchema, type DocBlock } from "../../model";
import { parsePaste } from "../paste";

function paste(source: string, format: "plain" | "markdown" = "markdown") {
  let serial = 0;
  const result = parsePaste(source, format, () => "p" + ++serial);
  expect(serial).toBe(result.blocks.length);
  documentSchema.parse({
    format: "onedoc-next.document", version: 1, id: "draft", name: "监测记录",
    blocks: result.blocks, template: report,
  });
  return result;
}

function originalLines(blocks: DocBlock[]): string {
  return blocks.map(block => {
    if (block.type !== "paragraph") throw Error("Expected a literal paragraph");
    return block.text;
  }).join("\n");
}

it("keeps plain text literal, including tabs, empty paragraphs and the last line ending", () => {
  const text = "  # 水质  \r\n\r- 采样\t\n| a | b |\r\n\t   \n";
  const result = paste(text, "plain");
  expect(result.warnings).toEqual([]);
  expect(result.blocks).toHaveLength(6);
  expect(originalLines(result.blocks)).toBe("  # 水质  \n\n- 采样\t\n| a | b |\n\t   \n");
  expect(paste("")).toEqual({ blocks: [], warnings: [] });
});

it("recognizes semantic roles in order without adding numbers or trimming authored text", () => {
  const text = [
    "# 出水报告", "pH 监测  ", "##  采样", "###\t🧪 A 区", "",
    "-  样本 A ", "* 样本 B", "+ 样本 C", "1. 核对", "2) 归档",
    "| 样本 | pH | 备注 |", "| :--- | ---: | :---: |", "| A |  7.0  | |", "| B | 6.9 | 留存 |",
    "收尾",
  ].join("\r\n");
  expect(paste(text)).toEqual({
    blocks: [
      { type: "heading", id: "p1", level: 1, text: "出水报告" },
      { type: "paragraph", id: "p2", text: "pH 监测  " },
      { type: "heading", id: "p3", level: 2, text: " 采样" },
      { type: "heading", id: "p4", level: 3, text: "🧪 A 区" },
      { type: "paragraph", id: "p5", text: "" },
      { type: "list", id: "p6", ordered: false, items: [" 样本 A ", "样本 B", "样本 C"] },
      { type: "list", id: "p7", ordered: true, items: ["核对", "归档"] },
      {
        type: "table", id: "p8", caption: "",
        rows: [["样本", "pH", "备注"], ["A", " 7.0 ", ""], ["B", "6.9", "留存"]],
      },
      { type: "paragraph", id: "p9", text: "收尾" },
    ],
    warnings: [],
  });
});

it("recognizes borderless tables, keeps empty columns and leaves existing prose numbers alone", () => {
  const { blocks, warnings } = paste("站点 | A | B\n---|---|---\n湖心 || 0\n# 2.1 原标号\n3. 甲\n7. 乙");
  expect(blocks).toEqual([
    { type: "table", id: "p1", rows: [["站点", "A", "B"], ["湖心", "", "0"]], caption: "" },
    { type: "heading", id: "p2", level: 1, text: "2.1 原标号" },
    { type: "list", id: "p3", ordered: true, items: ["甲", "乙"] },
  ]);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("编号");
});

it.each([
  ["indented mixed list", "- 甲\n  1. 一\n\t- 二\n- 乙"],
  ["task list", "- [x] 归档\n- [ ] 待办"],
  ["missing table body", "| a | b |\n| --- | --- |"],
  ["bad divider", "| a | b |\n| --- | 错误 |\n| 1 | 2 |"],
  ["ragged final row", "| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 | 5 |"],
  ["escaped pipe", "| a | b |\n| --- | --- |\n| v\\|x | 2 |"],
  ["inline code containing a pipe", "a|b\n---|---\n`1|2`|3"],
  ["unsupported heading and quote", "#### 附录\n> 说明"],
  ["unterminated fence", "~~~markdown\n# 代码\n- 不转换\n\n1. 仍是原文"],
])("keeps the entire %s visible", (_, source) => {
  const result = paste(source);
  expect(originalLines(result.blocks)).toBe(source);
  expect(result.warnings.length).toBeGreaterThan(0);
});

it("resumes after a matching code fence, ignoring shorter and unrelated delimiters", () => {
  const code = "````md\n|A|B|\n|---|---|\n|1|2|\n```\n# literal\n~~~\n````";
  const { blocks } = paste(code + "\n# 继续");
  expect(originalLines(blocks.slice(0, -1))).toBe(code);
  expect(blocks.at(-1)).toMatchObject({ type: "heading", text: "继续" });
});

it("does not fetch links or interpret markup, even inside headings and table cells", () => {
  const fetch = vi.fn(() => { throw Error("Unexpected request"); });
  vi.stubGlobal("fetch", fetch);
  const image = "![图](https://example.invalid/sample.png)";
  const html = '<img src="x" onerror="alert(1)">';
  const link = "[原文](file:///x)";
  try {
    const result = paste("# **说明**\n" + image + "\n" + html + "\n|链接|\n|---|\n|" + link + "|");
    expect(result.blocks).toEqual([
      { type: "heading", id: "p1", level: 1, text: "**说明**" },
      { type: "paragraph", id: "p2", text: image },
      { type: "paragraph", id: "p3", text: html },
      { type: "table", id: "p4", rows: [["链接"], [link]], caption: "" },
    ]);
    expect(result.warnings).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("bounds output by the native limits without truncating large inputs", () => {
  const large = "# 标题\r\n".repeat(10_001) + "终";
  const collapsed = paste(large);
  expect(collapsed.blocks).toHaveLength(1);
  expect(originalLines(collapsed.blocks)).toBe(large.replace(/\r\n/g, "\n"));
  expect(collapsed.warnings).toHaveLength(1);
  const list = Array(1001).fill("- 记录").join("\n");
  expect(originalLines(paste(list).blocks)).toBe(list);
  const wide = "|" + "列|".repeat(64) + "\n|" + "---|".repeat(64) + "\n|" + "1|".repeat(64);
  expect(originalLines(paste(wide).blocks)).toBe(wide);
  const table = "|" + "列|".repeat(63) + "\n|" + "---|".repeat(63) + ("\n|" + "1|".repeat(63)).repeat(999);
  const result = paste(table + "\n\n" + table);
  expect(result.blocks[0].type).toBe("table");
  expect(originalLines(result.blocks.slice(2))).toBe(table);
  expect(result.warnings).toHaveLength(1);
});

it("keeps thematic rules as literal lines even between list items", () => {
  for (const rule of ["- - -", "* * *", " _  _ _ ", "----"]) {
    const result = paste("- 甲\n" + rule + "\n- 乙");
    expect(result.warnings).toHaveLength(1);
    expect(result.blocks.map(b => b.type)).toEqual(["list", "paragraph", "list"]);
    expect(result.blocks[1]).toMatchObject({ text: rule });
  }
});
