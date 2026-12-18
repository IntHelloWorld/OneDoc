// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  SourceFormatProperty, SourceFormatReport, SourceFormatRequest, SourceFormatTarget, SourcePropertyKey,
} from "../../../types/sourceFormat";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../../presets/stylePresets";
import { StudioSourceFormatCard } from "../StudioSourceFormatCard";
import { sourceFormatRows } from "../studioFormatComparison";

const { inspect } = vi.hoisted(() => ({
  inspect: vi.fn<(request: SourceFormatRequest) => Promise<SourceFormatReport>>(),
}));
vi.mock("../../../lib/tauri", () => ({ inspectStudioSourceFormat: inspect }));

const body: SourceFormatTarget = { kind: "body", childIdx: 4 };
const story: SourceFormatTarget = { kind: "headerFooter", sectionIndex: 3, zone: "header", variant: "even" };
const draft = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
draft.typography.title.fontZh = "标题字体";
draft.typography.title.bold = true;
draft.typography.body.fontZh = "正文字体";
draft.typography.body.bold = false;
draft.typography.body.align = "justify";
draft.typography.body.lineSpacingRule = "multiple";
draft.typography.body.lineSpacingValue = 1.5;
draft.page.docGridType = "none";
draft.page.docGridLinePitchPt = 15.6;

function report(overrides: Partial<SourceFormatReport> = {}): SourceFormatReport {
  return {
    part: "word/document.xml", sectionIndex: 2, childIdx: 4, sharedSections: [], locked: false,
    paragraphs: [{ index: 0, excerpt: "项目 ABC", cellPath: [] }], paragraphIndex: 0,
    runs: [{ index: 0, excerpt: "项目" }, { index: 1, excerpt: " ABC" }],
    properties: [
      { key: "fontZh", status: "known", raw: "正文字体", origin: "run" },
      { key: "fontEn", status: "known", raw: "Latin Font", origin: "characterStyle", styleId: "Emphasis", themeRef: "minorHAnsi" },
      { key: "bold", status: "known", raw: "false", unit: "boolean", origin: "run" },
      { key: "sizePt", status: "mixed", reason: "各文字片段的字号不一致" },
      { key: "align", status: "known", raw: "both", origin: "paragraphStyle", styleId: "Base" },
      { key: "lineSpacingRule", status: "known", raw: "auto", origin: "paragraph" },
      { key: "lineSpacingValue", status: "known", raw: "360", unit: "line240", origin: "docDefaults" },
      { key: "keepLines", status: "known", raw: "false", unit: "boolean" },
      { key: "widowControl", status: "unknown", reason: "原文未指定孤行控制" },
    ],
    warnings: [],
    ...overrides,
  };
}

function card(target = body, sessionId = "source") {
  return <StudioSourceFormatCard target={target} sessionId={sessionId} draft={draft} contextLabel="固定区" />;
}

function pick(name: "role" | "paragraph" | "run", value: string) {
  fireEvent.change(screen.getByTestId(`studio-source-format-${name}`), { target: { value } });
}

function value(key: SourcePropertyKey, column: "source" | "template") {
  return screen.getByTestId(`studio-source-format-${key}`)
    .querySelector(`[data-value="${column}"]`)?.textContent;
}

function deferred() {
  let resolve!: (result: SourceFormatReport) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<SourceFormatReport>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

afterEach(() => {
  cleanup();
  inspect.mockReset();
});

describe("read-only source formatting", () => {
  it("waits for an explicit comparison role and keeps direct, inherited, mixed and unknown values distinct", async () => {
    const original = JSON.stringify(draft);
    inspect.mockResolvedValue(report());
    const { rerender } = render(card());
    const role = await screen.findByTestId("studio-source-format-role") as HTMLSelectElement;
    expect(role.value).toBe("");
    expect(value("fontZh", "template")).toBe("—");
    expect(value("fontZh", "source")).toBe("正文字体");
    expect(value("sizePt", "source")).toBe("混合");
    expect(value("widowControl", "source")).toBe("未知");
    const cardText = screen.getByTestId("studio-source-format").textContent;
    for (const text of [
      "固定区", "第 2 节", "第 5 块", "文字直接设置", "段落样式 Base", "字符样式 Emphasis",
      "主题 minorHAnsi", "文档默认值", "各文字片段的字号不一致", "原文未指定孤行控制",
    ]) expect(cardText).toContain(text);

    fireEvent.click(screen.getByRole("checkbox", { name: "原始值" }));
    expect(screen.getByTestId("studio-source-format-lineSpacingValue-detail").textContent).toContain("360 (1/240 行)");
    pick("role", "title");
    expect(value("fontZh", "template")).toBe("标题字体");
    expect(value("bold", "template")).toBe("是");
    expect(value("bold", "source")).toBe("否");
    expect(screen.getByTestId("studio-source-format-bold").dataset.different).toBe("true");
    expect(value("keepLines", "template")).toBe("不支持");
    pick("role", "body");
    expect(value("fontZh", "template")).toBe("正文字体");
    for (const key of ["align", "bold", "lineSpacingRule", "lineSpacingValue", "sizePt"]) {
      expect(screen.getByTestId(`studio-source-format-${key}`).dataset.different).toBe("false");
    }
    expect((screen.getByTestId("studio-source-format-raw") as HTMLInputElement).checked).toBe(true);
    rerender(card({ ...body }));
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ sessionId: "source", target: body });
    expect(JSON.stringify(draft)).toBe(original);
  });

  it("addresses duplicate cells and runs by their original indices, and drops the run when moving paragraphs", async () => {
    const paragraphs = [
      { index: 0, excerpt: "____", cellPath: [{ row: 0, column: 2 }] },
      { index: 3, excerpt: "____", cellPath: [{ row: 1, column: 2 }, { row: 4, column: 1 }] },
    ];
    inspect.mockImplementation(async ({ paragraphIndex, runIndex }) => report({
      paragraphs, paragraphIndex: paragraphIndex ?? 0, runIndex,
      runs: [{ index: 0, excerpt: "__" }, { index: 2, excerpt: "__" }],
      properties: runIndex !== undefined
        ? [{ key: "sizePt", status: "known", origin: "run", raw: "27", unit: "halfPoint" }]
        : [{ key: "sizePt", status: "mixed", reason: "混合字号" }],
    }));
    render(card());
    await screen.findByTestId("studio-source-format-role");
    pick("role", "tableCell");
    fireEvent.click(screen.getByTestId("studio-source-format-raw"));
    pick("run", "0");
    expect((await screen.findByTestId("studio-source-format-sizePt")).textContent).toContain("13.5 磅");
    expect(screen.getByTestId("studio-source-format-sizePt-detail").textContent).toContain("27 (半磅)");
    expect(inspect).toHaveBeenLastCalledWith({ sessionId: "source", target: body, paragraphIndex: 0, runIndex: 0 });
    pick("paragraph", "3");
    expect((await screen.findByTestId("studio-source-format-location")).textContent).toContain("第 2 行第 3 列 › 第 5 行第 2 列");
    expect(inspect).toHaveBeenLastCalledWith({ sessionId: "source", target: body, paragraphIndex: 3 });
    expect(value("sizePt", "source")).toBe("混合");
    pick("run", "2");
    await screen.findByTestId("studio-source-format-sizePt");
    expect(inspect).toHaveBeenLastCalledWith({ sessionId: "source", target: body, paragraphIndex: 3, runIndex: 2 });
    pick("run", "");
    await screen.findByTestId("studio-source-format-sizePt");
    expect(inspect).toHaveBeenLastCalledWith({ sessionId: "source", target: body, paragraphIndex: 3 });
    expect((screen.getByTestId("studio-source-format-role") as HTMLSelectElement).value).toBe("tableCell");
  });

  it("invalidates prior session and body requests when selecting a shared, locked header", async () => {
    const initial = deferred();
    const late = deferred();
    inspect.mockReturnValueOnce(initial.promise).mockReturnValueOnce(late.promise).mockResolvedValue(report({
      part: "word/header3.xml", childIdx: undefined, sectionIndex: 3, sharedSections: [2, 3], locked: true,
      warnings: ["本节沿用上一节的页眉。"],
    }));
    const { rerender } = render(card());
    rerender(card(body, "replacement"));
    rerender(card(story, "replacement"));
    const location = await screen.findByTestId("studio-source-format-location");
    expect(location.textContent).toContain("word/header3.xml");
    expect(location.textContent).toContain("第 2、3 节共用");
    expect(location.textContent).toContain("已锁定");
    expect(screen.getByTestId("studio-source-format-warnings").textContent).toContain("沿用上一节");
    expect(inspect).toHaveBeenLastCalledWith({ sessionId: "replacement", target: story });
    await act(async () => {
      initial.resolve(report());
      late.reject(new Error("late body error"));
    });
    expect(screen.getByTestId("studio-source-format-location").textContent).toContain("word/header3.xml");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("clears stale values while loading, rejects a late run result and supports retry", async () => {
    const delayed = deferred();
    inspect.mockResolvedValueOnce(report({ locked: true }))
      .mockReturnValueOnce(delayed.promise)
      .mockRejectedValueOnce(new Error("无法确定当前文字"))
      .mockResolvedValueOnce(report({
        runIndex: 1,
        properties: [{ key: "fontZh", status: "known", raw: "第二个片段" }],
      }));
    render(card());
    await screen.findByTestId("studio-source-format-fontZh");
    expect(screen.getByText("已锁定")).toBeTruthy();
    pick("run", "0");
    expect(screen.queryByText("已锁定")).toBeNull();
    expect(screen.queryByTestId("studio-source-format-fontZh")).toBeNull();
    pick("run", "1");
    expect((await screen.findByRole("alert")).textContent).toContain("无法确定当前文字");
    expect(screen.queryByText("已锁定")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await screen.findByTestId("studio-source-format-fontZh");
    await act(async () => delayed.resolve(report({ runIndex: 0 })));
    expect(value("fontZh", "source")).toBe("第二个片段");
    expect(inspect).toHaveBeenLastCalledWith({ sessionId: "source", target: body, paragraphIndex: 0, runIndex: 1 });
  });

  it("retains native precision and avoids equating unsupported spacing, grid and numbering settings", () => {
    const known = (
      key: SourcePropertyKey, raw: string, unit?: SourceFormatProperty["unit"]
    ): SourceFormatProperty => ({ key, raw, unit, status: "known" });
    const source = [
      known("firstLineIndentChars", "235", "hundredthChar"), known("firstLineIndent", "247", "twip"),
      known("spaceBeforeLines", "151", "hundredthLine"), known("spaceAfterPt", "111", "twip"),
      known("lineSpacingValue", "241", "line240"), known("lineSpacingRule", "atLeast"),
      known("gridType", "default"), known("gridLinePitch", "312", "twip"), known("align", "distribute"),
      known("numFormat", "upperRoman"), known("numText", "%1."), known("numId", "7"),
    ];
    const rows = new Map(sourceFormatRows(source, draft, "body").map(row => [row.property.key, row]));
    expect(rows.get("firstLineIndentChars")?.source).toBe("2.35 字符");
    expect(rows.get("firstLineIndent")).toMatchObject({ source: "12.35 磅", template: "仅支持字符" });
    expect(rows.get("spaceBeforeLines")).toMatchObject({ source: "1.51 行", template: "仅支持磅值" });
    expect(rows.get("spaceAfterPt")?.source).toBe("5.55 磅");
    expect(rows.get("lineSpacingValue")?.source).toBe("241/240 倍");
    expect(rows.get("lineSpacingRule")).toMatchObject({ source: "最小磅值", different: true });
    expect(rows.get("gridType")).toMatchObject({ source: "无网格", different: false });
    expect(rows.get("gridLinePitch")).toMatchObject({ source: "15.6 磅", different: false });
    expect(rows.get("align")?.note).toContain("不支持");
    expect(rows.get("numFormat")).toMatchObject({ source: "大写罗马数字", template: "不支持" });
    expect(rows.get("numText")).toMatchObject({ source: "%1.", template: "不适用" });
    expect(rows.get("numId")?.template).toBe("不支持");
    const heading = cloneStyleProfile(draft);
    heading.numbering.enabled = true;
    heading.numbering.h1Pattern = "{n1}";
    heading.typography.h1.lineSpacingRule = "exact";
    const headingRows = sourceFormatRows(source, heading, "h1");
    expect(headingRows.find(row => row.property.key === "numText")?.template).toBe("{n1}");
    expect(headingRows.find(row => row.property.key === "lineSpacingRule")?.template).toBe("固定磅值");
  });
});
