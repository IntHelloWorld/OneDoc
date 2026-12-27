// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { StudioDirectContent, StudioDirectOperation } from "../../../types/studioPageMap";
import type { StyleProfile } from "../../../types/style";
import { DirectPageSettings } from "../DirectPageSettings";
import { type Studio, useDirectStudioControls } from "../useDirectStudioControls";

vi.mock("../useStudioHistory", () => ({ useStudioWindowClose: () => "" }));
afterEach(cleanup);

const profile = BUILTIN_STYLE_PRESETS[0];
function example(): StudioDirectContent {
  return {
    baseHash: "a".repeat(64),
    settings: {
      page: profile.page,
      headerFooter: profile.headerFooter,
      headerFooterLock: { locked: false, lockedParts: [], reasons: [] },
      priorContents: { contents: ["Old title\t2"] },
      printedLabels: {},
    },
    blocks: [
      { type: "paragraph", id: "cover", runs: [{ text: "Cover" }] },
      { type: "toc", id: "contents", maxLevel: 2, title: "Contents" },
      { type: "heading", id: "chapter", level: 1, text: "Current title", numbered: false },
      { type: "paragraph", id: "body", runs: [{ text: "First observation", bold: true }] },
      { type: "heading", id: "chart", level: 2, text: "Wide chart", numbered: false },
    ],
  };
}

function dialog(content = example()) {
  const onApply = vi.fn<(updated: StyleProfile, operations: StudioDirectOperation[]) => void>();
  const onCancel = vi.fn();
  render(<DirectPageSettings content={content} profile={profile} onApply={onApply} onCancel={onCancel} />);
  return { onApply, onCancel };
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function select(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe("direct page settings", () => {
  it("discards a staged break and its local header without modifying the printed snapshot", () => {
    const source = example();
    const original = structuredClone(source);
    const { onApply, onCancel } = dialog(source);
    click("分节与分页");
    select("起始内容", "chart");
    click("插入分节符");
    select("纸张方向", "landscape");
    select("本节页眉", "empty");
    click("取消");
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onApply).not.toHaveBeenCalled();
    expect(source).toEqual(original);
  });

  it.each(["empty", "inherit"])("keeps %s distinct when turning only the last section sideways", mode => {
    const source = example();
    const { onApply } = dialog(source);
    click("分节与分页");
    select("起始内容", "chart");
    click("插入分节符");
    select("纸张方向", "landscape");
    select("本节页眉", mode);
    click("应用设置");
    expect(onApply).toHaveBeenCalledOnce();
    const [next, ops] = onApply.mock.calls[0];
    expect(next.typography).toEqual(profile.typography);
    expect(next.numbering).toEqual(profile.numbering);
    expect(next.headerFooter).toEqual(profile.headerFooter);
    expect(ops).toHaveLength(1);
    const [op] = ops;
    expect(op).toMatchObject({ type: "layout", id: "chart", index: 4, insert: true,
      block: { type: "section_break", orientation: "landscape" } });
    if (op.type !== "layout" || op.block?.type !== "section_break") throw Error("Expected a section");
    expect(op.block.headerText).toBe(mode === "empty" ? "" : undefined);
    expect(op.block.id).not.toBe("chart");
    expect(source).toEqual(example());
  });

  it("binds a manual page break to the selected content", () => {
    const { onApply } = dialog();
    click("分节与分页");
    select("起始内容", "body");
    click("插入分页符");
    click("应用设置");
    expect(onApply.mock.calls[0][1]).toMatchObject([
      { type: "layout", id: "body", index: 3, insert: true, block: { type: "page_break" } },
    ]);
  });

  it("reviews cached titles against current headings without copying the cache into the new contents", () => {
    const { onApply } = dialog();
    click("目录");
    expect(document.body.textContent).toContain("Old title");
    expect(document.body.textContent).toContain("Current title");
    expect(document.body.textContent).toContain("Wide chart");
    expect(onApply).not.toHaveBeenCalled();
    click("重建链接目录");
    click("应用设置");
    const [, operations] = onApply.mock.calls[0];
    expect(operations).toMatchObject([
      { type: "layout", id: "contents", index: 1, insert: false, block: { type: "toc", id: "contents" } },
    ]);
    expect(JSON.stringify(operations)).not.toContain("Old title");
  });

  it("enables generated labels for existing headings without rewriting the titles", () => {
    const source = example();
    const { onApply } = dialog(source);
    click("标题编号");
    fireEvent.click(screen.getByRole("button", { name: /学术体/ }));
    fireEvent.click(screen.getByLabelText("编号现有标题"));
    click("目录");
    expect(document.body.textContent).toContain("Current title");
    click("应用设置");
    expect(onApply.mock.calls[0][1]).toEqual([
      { type: "numberHeading", id: "chapter", index: 2, enabled: true },
      { type: "numberHeading", id: "chart", index: 4, enabled: true },
    ]);
    expect(source.blocks).toEqual(example().blocks);
  });

  it("can override the first page and restart its counter without changing story text", () => {
    const { onApply } = dialog();
    click("分节与分页");
    click("设置首节");
    select("首页版式", "true");
    select("页码样式", "upperRoman");
    const input = screen.getByLabelText("起始页码");
    fireEvent.change(input, { target: { value: "0" } });
    expect(screen.getByRole("alert").textContent).toContain("起始页码");
    click("应用设置");
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "4" } });
    click("应用设置");
    expect(onApply.mock.calls[0][1]).toMatchObject([
      { type: "layout", index: 0, id: "cover", insert: true,
        block: { type: "section_break", differentFirstPage: true, pageNumberStart: 4, pageNumberStyle: "upperRoman" } },
    ]);
  });

  it("leaves a protected outer range out of the page-break choices", () => {
    const source = example();
    source.protection = { prefixIds: ["cover"], suffixIds: ["chart"], editableFieldKeys: [] };
    dialog(source);
    click("分节与分页");
    const menu = screen.getByLabelText("起始内容") as HTMLSelectElement;
    expect(Array.from(menu.options, option => option.value)).toEqual(["contents", "chapter", "body"]);
    expect((screen.getByRole("button", { name: "插入分节符" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "插入分页符" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("refuses native fixed instructions before appending a draft operation", () => {
    const content: StudioDirectContent = {
      baseHash: "a".repeat(64), nativeFixed: true,
      blocks: ["before", "same", "after"].map(id => ({ type: "paragraph", id, runs: [{ text: "same" }] })),
      owners: ["before", "same", "after"].map(id => ({ id, blockIds: [id], fixed: id === "same" })),
    };
    const { result } = renderHook(() => {
      const [draft, setDraft] = useState(profile);
      const studio = { draft, setDraft, externalDirtyRef: { current: false } } as Studio;
      return useDirectStudioControls(studio, undefined, true).history;
    });
    expect(() => result.current.commit(content, {
      type: "update", index: 1, id: "same", block: { type: "paragraph", id: "same", runs: [{ text: "Changed" }] },
    })).toThrow("可写区");
    expect(result.current.changes).toBeUndefined();
  });

  it("groups profile and layout changes, restores the prior edit, and rejects a different base", () => {
    const content = example();
    const { result } = renderHook(() => {
      const [draft, setDraft] = useState(profile);
      const studio = { draft, setDraft, externalDirtyRef: { current: false } } as Studio;
      return { draft, history: useDirectStudioControls(studio, undefined, true).history };
    });
    act(() => result.current.history.commit(content, {
      type: "assignRole", index: 3, id: "body", role: "h2",
    }));
    const sectioned: StudioDirectContent = { ...content, blocks: [
      content.blocks[0], { type: "section_break", id: "section", breakType: "nextPage" }, content.blocks[3],
    ] };
    expect(() => result.current.history.commit(sectioned, { type: "remove", index: 0, id: "cover" })).toThrow("分节符");
    const before = result.current.history.changes;
    const next = { ...profile, numbering: BUILTIN_STYLE_PRESETS[2].numbering };
    const ops: StudioDirectOperation[] = [
      { type: "numberHeading", index: 2, id: "chapter", enabled: true },
      { type: "layout", id: "chart", index: 4, insert: true, block: { type: "page_break", id: "break" } },
    ];
    act(() => result.current.history.applyPage(content, next, ops));
    expect(result.current.draft.numbering).toEqual(next.numbering);
    expect(result.current.history.changes?.operations).toEqual([...before!.operations, ...ops]);
    act(() => result.current.history.undo());
    expect(result.current.draft).toEqual(profile);
    expect(result.current.history.changes).toEqual(before);
    act(() => result.current.history.redo());
    const after = result.current.history.changes;
    expect(after?.operations).toEqual([...before!.operations, ...ops]);
    expect(() => result.current.history.applyPage({ ...content, baseHash: "b".repeat(64) }, profile, ops)).toThrow();
    expect(result.current.history.changes).toBe(after);
    expect(result.current.draft).toEqual(next);
  });
});

describe("heading labels", () => {
  it("reviews native Word labels and only solidifies managed prefixes", () => {
    const content = example();
    content.settings!.nativeLevels = [1];
    content.settings!.nativePrefixes = { chapter: "Article 3 " };
    content.blocks[2] = { type: "heading", id: "chapter", level: 1, text: "Current title" };
    content.blocks[4] = { type: "heading", id: "chart", level: 2, text: "Wide chart", runs: [{ text: "Wide chart", bold: true }] };
    const onApply = vi.fn();
    render(<DirectPageSettings content={content} profile={BUILTIN_STYLE_PRESETS[2]} onApply={onApply} onCancel={vi.fn()} />);
    click("目录");
    expect(document.body.textContent).toContain("Article 3 Current title");
    click("标题编号");
    fireEvent.click(screen.getByLabelText("启用自动编号"));
    click("固化编号到标题文本（应用时执行）");
    click("应用设置");
    expect(onApply.mock.calls[0][1]).toEqual([
      { type: "numberHeading", index: 4, id: "chart", enabled: true, migration: { before: "", after: expect.stringMatching(/^1\.1/) } },
    ]);
  });
});
