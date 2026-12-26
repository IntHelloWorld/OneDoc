// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGlobalShortcuts } from "../../../hooks/useGlobalShortcuts";
import { executeTool } from "../../../lib/agent/toolRegistry";
import { multiBodyToXml } from "../../../lib/odxml/multiBody";
import { MULTI_BODY_FORMAT } from "../../../lib/writingPolicy";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import type { DocBlock } from "../../../types/document";
import type { MultiBodySession } from "../../../types/style";
import { AgentComposer } from "../../agent/AgentComposer";
import { DocumentCanvas } from "../../canvas/DocumentCanvas";
import { OutlinePanel } from "../../sidebar/OutlinePanel";
import { mapWriterText } from "../multiBodyDom";

vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn().mockResolvedValue(null),
}));
vi.mock("pdfjs-dist", () => ({ GlobalWorkerOptions: {} }));
vi.mock("pdfjs-dist/web/pdf_viewer.mjs", () => ({}));

const initial = useAppStore.getState();
const hex = (n: number) => String(n).padStart(32, "0");
const owner = (n: number) => "r_" + hex(n);
const child = (n: number, i = 1) => "b_" + hex(n) + "_" + hex(i);
const key = {
  sessionId: "writer", generation: 2, docId: "read", path: "C:/test.od",
  diskRevision: "disk", writingRevision: "writing",
};
const field = "f_" + hex(1);
const ref = "o_" + hex(1);
const display = "柏🌲";
const tableRows = Array.from({ length: 85 }, (_, i) => ["Row " + i, "note"]);
const blocks: DocBlock[] = [
  { id: child(1), type: "paragraph", runs: [] },
  { id: child(1, 2), type: "heading", level: 1, text: "Same" },
  { id: child(1, 3), type: "paragraph", runs: [{ text: "North", bold: true }] },
  { id: child(2), type: "paragraph", runs: [{ text: "North North " }, { text: "\uFFFC", fieldRef: ref }] },
  { id: child(2, 2), type: "table", headers: ["Title", "Memo"], rows: tableRows },
  { id: child(3), type: "heading", level: 1, text: "Same" },
  { id: child(3, 2), type: "paragraph", runs: [{ text: "South" }] },
];
const session: MultiBodySession = {
  key, selection: [], canUndo: true, canRedo: false, dirty: false,
  policy: {
    version: 2, docId: key.docId, editableFieldKeys: [field],
    owners: [
      { id: owner(1), lineageKey: "l_" + hex(1), kind: "writable" },
      { id: owner(2), lineageKey: "l_" + hex(2), kind: "fixed", blockIds: [child(2), child(2, 2)] },
      { id: owner(3), lineageKey: "l_" + hex(3), kind: "writable" },
    ],
    form: {
      definitions: [{ key: field, label: "姓名" }],
      occurrences: [{ key: field, occurrenceId: ref, blockId: child(2) }],
    },
  },
};
const edit = vi.fn().mockResolvedValue(true);
const command = vi.fn().mockResolvedValue(true);
const undo = vi.fn();
const profile = BUILTIN_STYLE_PRESETS[0];
const state = useAppStore.getState;
const feedback = () => screen.getByTestId("multi-body-feedback").textContent;
function Writer() {
  useGlobalShortcuts();
  return <><aside><OutlinePanel /></aside><DocumentCanvas /></>;
}

function mount() {
  const { container } = render(<Writer />);
  const article = screen.getByTestId("multi-body-document");
  const nodes = Array.from(article.querySelectorAll<HTMLElement>("[data-block-id]"));
  const content = nodes.map(node => node.querySelector<HTMLElement>("[data-writer-content]")!);
  const clip = { setData: vi.fn(), getData: vi.fn(() => "inserted") };
  return { article, nodes, content, clip, container };
}

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({
    activeFilePath: key.path, activeFileKind: "od", templateSnapshot: profile, effectiveStyle: profile,
    activeNativeTemplate: {
      id: profile.id, name: profile.name, category: "custom", description: "", templateRevision: key.writingRevision,
      profile, roleMap: {}, warnings: [], sourceKind: "multibody_writing", shellHash: "shell", fonts: [], multiBody: session,
    },
    document: { id: key.docId, styleProfileId: profile.id, blocks, title: "Internal only",
      updatedAt: "2026-12-26T00:00:00Z", fields: { [field]: display } },
    editMultiBody: edit, runMultiBodyCommand: command, undo,
  });
});

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  useAppStore.setState(initial, true);
});

describe("continuous multi-body gestures", () => {
  it("sends the current drag to the Agent without losing a prompt or granting fixed text write access", async () => {
    const doc = state().document;
    useAppStore.setState({
      odDocXml: multiBodyToXml(session.policy, doc), odDiskRevision: key.diskRevision,
      odManifest: {
        format: MULTI_BODY_FORMAT, schemaVersion: 1, docId: doc.id, updatedAt: doc.updatedAt, title: doc.title,
        templateId: profile.id, templateName: profile.name, templateHash: "hash",
        requiredCapabilities: ["multi-body-v1", "inline-fields-v1"],
      },
    });
    const { nodes, content } = mount();
    render(<AgentComposer desktopMode />);
    const prompt = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(prompt, { target: { value: "改写所选内容" } });
    const targets = async () => {
      const result = await executeTool("od_tree", "{}");
      expect(result.isError).toBe(false);
      const tree: { targets: { selected: boolean; writable: boolean; blockId: string }[] } = JSON.parse(result.result);
      return tree.targets.filter(t => t.selected).map(t => [t.blockId, t.writable]);
    };
    const drag = (first: number, start: number, last: number, end: number) => {
      fireEvent.pointerDown(content[first]);
      const range = document.createRange();
      const text = (i: number) => document.createTreeWalker(content[i], NodeFilter.SHOW_TEXT).nextNode()!;
      range.setStart(text(first), start);
      range.setEnd(text(last), end);
      act(() => {
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
      });
    };
    fireEvent.click(content[2]);
    expect(await targets()).toEqual([[child(1, 3), true]]);
    fireEvent.keyDown(nodes[2], { key: "ArrowDown", shiftKey: true });
    drag(6, 1, 6, 4);
    expect(await targets()).toEqual([[child(3, 2), true]]);
    fireEvent.keyDown(document.body, { key: "ArrowDown", shiftKey: true });
    expect(await targets()).toEqual([[child(3, 2), true]]);
    expect(nodes[2].dataset.selected).toBe("false");
    expect(nodes[6].dataset.selected).toBe("true");
    fireEvent.keyDown(nodes[6], { key: "ArrowUp", shiftKey: true });
    expect(await targets()).toEqual([[child(3), true], [child(3, 2), true]]);
    drag(2, 5, 5, 0);
    expect(await targets()).toEqual([[child(2), false], [child(2, 2), false]]);
    drag(2, 3, 5, 2);
    expect(await targets()).toEqual([
      [child(1, 3), true], [child(2), false], [child(2, 2), false], [child(3), true],
    ]);
    expect(screen.getByText("已选 4 块")).toBeTruthy();
    act(() => {
      prompt.focus();
      window.getSelection()!.removeAllRanges();
      prompt.select();
      document.dispatchEvent(new Event("selectionchange"));
    });
    fireEvent.keyDown(prompt, { key: "a", ctrlKey: true });
    expect(state().selectedBlockIds).toEqual(blocks.slice(2, 6).map(b => b.id));
    fireEvent.click(screen.getByLabelText("取消选中区块"));
    expect(await targets()).toEqual([]);
    expect(prompt.value).toBe("改写所选内容");
    expect(edit).not.toHaveBeenCalled();
    expect(command).not.toHaveBeenCalled();
  });

  it("keeps ordered IDs on reverse extension and rejects stale or discontinuous range updates", () => {
    const { nodes } = mount();
    fireEvent.keyDown(nodes[6], { key: "ArrowUp", shiftKey: true });
    fireEvent.keyDown(nodes[5], { key: "ArrowUp", shiftKey: true });
    const selected = state().selectedBlockIds;
    expect(selected).toEqual([child(2, 2), child(3), child(3, 2)]);
    act(() => {
      state().setMultiBodySelection({ ...key, sessionId: "closed" }, [child(1)]);
      state().setMultiBodySelection({ ...key, generation: key.generation - 1 }, []);
      state().setMultiBodySelection(key, [child(1, 3), child(3)]);
    });
    expect(state().selectedBlockIds).toBe(selected);
    fireEvent.keyDown(nodes[4], { key: "Escape" });
    expect(state().selectedBlockIds).toEqual([]);
    expect(window.getSelection()?.isCollapsed).toBe(true);
    fireEvent.keyDown(nodes[4], { key: "ArrowDown", shiftKey: true });
    expect(state().selectedBlockIds).toEqual([child(2, 2), child(3)]);
  });

  it("uses a flat outline and exact identity for repeated headings after reflow", () => {
    const { nodes, article } = mount();
    expect(screen.getByTestId("multi-body-count").textContent).toBe("可写 20 字");
    expect(nodes[3].textContent).toContain(display);
    const outline = within(screen.getByRole("complementary"));
    expect(outline.queryByLabelText("重新编号")).toBeNull();
    const headings = outline.getAllByRole("button");
    expect(headings).toHaveLength(2);
    fireEvent.click(headings[1]);
    expect(document.activeElement).toBe(nodes[5]);
    expect(state().selectedBlockIds).toEqual([child(3)]);
    article.style.width = "330px";
    fireEvent(window, new Event("resize"));
    fireEvent.keyDown(nodes[5], { key: "Home", ctrlKey: true });
    expect(document.activeElement).toBe(nodes[0]);
    fireEvent.keyDown(nodes[0], { key: "End", ctrlKey: true });
    expect(document.activeElement).toBe(nodes[6]);
    fireEvent.keyDown(nodes[6], { key: "z", ctrlKey: true });
    expect(undo).toHaveBeenCalledOnce();
  });

  it("inserts on the writable sides and blocks cross-lock movement", () => {
    const { nodes } = mount();
    fireEvent.click(screen.getByTestId("insert-before-lock"));
    fireEvent.click(screen.getByTestId("insert-after-lock"));
    expect(edit.mock.calls.map(call => call[1][0])).toEqual([
      { kind: "insert", ownerId: owner(1), anchorId: child(1, 3), side: "after", block: { type: "paragraph", id: "", runs: [] } },
      { kind: "insert", ownerId: owner(3), anchorId: child(3), side: "before", block: { type: "paragraph", id: "", runs: [] } },
    ]);
    fireEvent.keyDown(nodes[2], { key: "ArrowDown", altKey: true });
    expect(command).not.toHaveBeenCalled();
    expect(feedback()).toContain("固定");
    fireEvent.keyDown(nodes[2], { key: "ArrowUp", altKey: true });
    expect(command).toHaveBeenCalledWith(key, { action: "move", blockId: child(1, 3),
      gap: { ownerId: owner(1), anchorId: child(1, 2), side: "before" } });
  });

  it("preserves IME composition on an empty start and never deletes into another block", async () => {
    const { nodes } = mount();
    fireEvent.keyDown(nodes[0], { key: "Enter" });
    const input = screen.getByTestId("multi-body-inline") as HTMLTextAreaElement;
    expect(input.selectionStart).toBe(0);
    for (const key of ["Delete", "Backspace"]) {
      fireEvent.keyDown(input, { key });
      expect(feedback()).toContain("边界");
    }
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "输入" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(edit).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    await act(async () => { fireEvent.keyDown(input, { key: "Enter", ctrlKey: true }); });
    expect(edit).toHaveBeenCalledWith(key, [{ kind: "replace", ownerId: owner(1), before: blocks[0],
      after: { id: child(1), type: "paragraph", runs: [{ text: "输入" }] } }], true, expect.any(Function));
    expect(document.activeElement).toBe(nodes[0]);
  });

  it("restores the local caret and commits a styled split as one operation batch", async () => {
    const { nodes, content } = mount();
    fireEvent.doubleClick(content[2]);
    const input = screen.getByTestId("multi-body-inline") as HTMLTextAreaElement;
    input.setSelectionRange(2, 2);
    fireEvent(window, new Event("resize"));
    expect(input.selectionStart).toBe(2);
    await act(async () => { fireEvent.keyDown(input, { key: "Enter", ctrlKey: true }); });
    fireEvent.keyDown(nodes[2], { key: "Enter" });
    const restored = screen.getByTestId("multi-body-inline") as HTMLTextAreaElement;
    expect(restored.selectionStart).toBe(2);
    await act(async () => { fireEvent.keyDown(restored, { key: "Enter" }); });
    expect(edit.mock.calls[0][1]).toEqual([
      { kind: "replace", ownerId: owner(1), before: blocks[2],
        after: { id: child(1, 3), type: "paragraph", runs: [{ text: "No", bold: true }] } },
      { kind: "insert", ownerId: owner(1), side: "after", anchorId: child(1, 3),
        block: { id: "", type: "paragraph", runs: [{ text: "rth", bold: true }] } },
    ]);
  });

  it("copies a partial drag across fixed values and a long table but refuses all mixed edits", () => {
    const { nodes, content, clip } = mount();
    const selection = document.createRange();
    selection.setStart(document.createTreeWalker(content[2], NodeFilter.SHOW_TEXT).nextNode()!, 2);
    selection.setEnd(document.createTreeWalker(content[6], NodeFilter.SHOW_TEXT).nextNode()!, 3);
    window.getSelection()!.addRange(selection);
    fireEvent.copy(document.body, { clipboardData: clip });
    expect(clip.setData).toHaveBeenCalledWith("text/plain",
      ["rth", "North North " + display, "Title\tMemo", ...tableRows.map(row => row.join("\t")), "Same", "Sou"].join("\n"));
    fireEvent.cut(document.body, { clipboardData: clip });
    fireEvent.paste(document.body, { clipboardData: clip });
    fireEvent.keyDown(nodes[2], { key: "x" });
    fireEvent.keyDown(nodes[2], { key: "Delete" });
    expect(feedback()).toContain("固定");
    expect(clip.setData).toHaveBeenCalledOnce();
    expect(command).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
    expect(window.getSelection()!.isCollapsed).toBe(false);
  });

  it("projects select-all and shift-arrow selections without UI text, markers or IDs", () => {
    const { nodes, clip } = mount();
    fireEvent.keyDown(nodes[2], { key: "ArrowDown", shiftKey: true });
    expect(state().selectedBlockIds).toEqual([child(1, 3), child(2)]);
    fireEvent.copy(nodes[3], { clipboardData: clip });
    expect(clip.setData).toHaveBeenCalledWith("text/plain", "North\nNorth North " + display);
    fireEvent.keyDown(nodes[3], { key: "a", ctrlKey: true });
    expect(state().selectedBlockIds).toEqual(blocks.map(block => block.id));
    fireEvent.copy(nodes[3], { clipboardData: clip });
    const text = clip.setData.mock.calls[1][1];
    expect(text).toContain("North\nNorth North 柏🌲\nTitle\tMemo");
    expect(text.endsWith("South")).toBe(true);
    expect(text).not.toMatch(/Internal only|姓名|固定内容|正文|源码|\uFFFC|b_[0-9a-f]{32}/);
    fireEvent.keyDown(nodes[3], { key: "Backspace" });
    expect(feedback()).toContain("固定");
    expect(edit).not.toHaveBeenCalled();
    expect(command).not.toHaveBeenCalled();
  });

  it.each(["cut", "Delete"])("clips %s to element child boundaries even in the first formatted run", async action => {
    const styled: DocBlock = { id: child(1, 3), type: "paragraph",
      runs: [{ text: "first", bold: true }, { text: "last", italic: true }] };
    useAppStore.setState({ document: { ...state().document, blocks: blocks.map((b, i) => i === 2 ? styled : b) } });
    const { nodes, content, clip } = mount();
    const range = document.createRange();
    range.selectNodeContents(content[2].querySelector("p > span")!);
    window.getSelection()!.addRange(range);
    await act(async () => {
      if (action === "cut") fireEvent.cut(nodes[2], { clipboardData: clip });
      else fireEvent.keyDown(nodes[2], { key: "Delete" });
    });
    if (action === "cut") expect(clip.setData).toHaveBeenCalledWith("text/plain", "first");
    expect(edit.mock.calls[0][1]).toEqual([{ kind: "replace", before: styled, ownerId: owner(1),
      after: { ...styled, runs: [{ text: "last", italic: true }] } }]);
    expect(command).not.toHaveBeenCalled();
  });

  it("excludes the language label and empty-field hints in both DOM directions", () => {
    const code: DocBlock = { id: child(1, 3), type: "code_block", language: "js", code: "const js = 42" };
    const host: DocBlock = { id: child(2), type: "paragraph", runs: [
      { text: "\uFFFC", fieldRef: ref }, { text: "〔姓名〕后面的文字" },
    ] };
    const doc = { ...state().document, blocks: blocks.map((b, i) => i === 2 ? code : i === 3 ? host : b) };
    delete doc.fields;
    useAppStore.setState({ document: doc });
    const { nodes, content, clip } = mount();
    const codeNode = content[2].querySelector("code")!.firstChild!;
    const selection = document.createRange();
    selection.setStart(codeNode, 11);
    selection.setEnd(codeNode, 13);
    window.getSelection()!.addRange(selection);
    fireEvent.copy(nodes[2], { clipboardData: clip });
    expect(clip.setData).toHaveBeenCalledWith("text/plain", "42");
    const mapping = mapWriterText(content[2], code.code)!;
    expect(mapping.range({ start: 6, end: 8 })!.startContainer).toBe(codeNode);
    expect(mapping.range({ start: 11, end: 13 })!.toString()).toBe("42");
    const resolved = mapWriterText(content[3], "〔姓名〕后面的文字")!.range({ start: 0, end: 4 })!;
    expect(resolved.startContainer.parentElement!.closest("[data-writer-decoration]")).toBeNull();
    expect(resolved.toString()).toBe("〔姓名〕");
  });

  it("types over a selection in one draft without issuing a stale first-character edit", async () => {
    const { nodes, content } = mount();
    const text = document.createTreeWalker(content[2], NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange();
    range.setStart(text, 1);
    range.setEnd(text, 3);
    window.getSelection()!.addRange(range);
    fireEvent.keyDown(nodes[2], { key: "a" });
    const input = screen.getByTestId("multi-body-inline") as HTMLTextAreaElement;
    expect(input.value).toBe("Nath");
    expect(input.selectionStart).toBe(2);
    expect(edit).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "Nabth", selectionStart: 3, selectionEnd: 3 } });
    await act(async () => { fireEvent.keyDown(input, { key: "Enter", ctrlKey: true }); });
    expect(edit).toHaveBeenCalledOnce();
    expect(edit.mock.calls[0][1][0].after.runs).toEqual([{ text: "Nabth", bold: true }]);
  });

  it.each(["paste", "cut"])("keeps the correct paragraph caret after partial %s", async action => {
    const { nodes, content, clip } = mount();
    const text = document.createTreeWalker(content[2], NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange();
    range.setStart(text, 1);
    range.setEnd(text, 3);
    window.getSelection()!.addRange(range);
    clip.getData.mockReturnValueOnce("a");
    await act(async () => {
      if (action === "paste") fireEvent.paste(nodes[2], { clipboardData: clip });
      else fireEvent.cut(nodes[2], { clipboardData: clip });
    });
    const edited = edit.mock.calls[0][1][0].after;
    act(() => useAppStore.setState({
      document: { ...state().document, blocks: blocks.map((b, i) => i === 2 ? edited : b) },
      activeNativeTemplate: { ...state().activeNativeTemplate!, multiBody: {
        ...session, key: { ...session.key, generation: 3 }, selection: [edited.id],
      } },
    }));
    fireEvent.keyDown(nodes[2], { key: "Enter" });
    const input = screen.getByTestId("multi-body-inline") as HTMLTextAreaElement;
    expect(input.value).toBe(action === "paste" ? "Nath" : "Nth");
    expect(input.selectionStart).toBe(action === "paste" ? 2 : 1);
  });

  it("replaces a paragraph selection with independent styled text and refuses pasted markers", () => {
    const { nodes, content, clip } = mount();
    const text = document.createTreeWalker(content[2], NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange();
    range.setStart(text, 2);
    range.setEnd(text, 4);
    window.getSelection()!.addRange(range);
    clip.getData.mockReturnValueOnce("\uFFFC");
    fireEvent.paste(nodes[2], { clipboardData: clip });
    expect(edit).not.toHaveBeenCalled();
    expect(feedback()).toContain("标记");
    clip.getData.mockReturnValueOnce("A\r\nB");
    fireEvent.paste(nodes[2], { clipboardData: clip });
    expect(edit.mock.calls[0][1]).toEqual([
      { kind: "replace", ownerId: owner(1), before: blocks[2],
        after: { id: child(1, 3), type: "paragraph", runs: [{ text: "NoA", bold: true }] } },
      { kind: "insert", ownerId: owner(1), anchorId: child(1, 3), side: "after",
        block: { id: "", type: "paragraph", runs: [{ text: "Bh", bold: true }] } },
    ]);
    expect(clip.getData).toHaveBeenCalledWith("text/plain");
  });

  it("follows native selection on history replay and drops local text and focus on reopen", () => {
    const { nodes } = mount();
    const active = state().activeNativeTemplate!;
    act(() => useAppStore.setState({
      activeNativeTemplate: { ...active, multiBody: {
        ...session, key: { ...session.key, generation: 3 }, selection: [child(3, 2)],
      } },
      selectedBlockIds: [child(3, 2)],
    }));
    expect(document.activeElement).toBe(nodes[6]);
    fireEvent.keyDown(nodes[6], { key: "Enter" });
    const input = screen.getByTestId("multi-body-inline");
    fireEvent.change(input, { target: { value: "Private draft" } });
    act(() => useAppStore.setState({
      activeNativeTemplate: { ...active, multiBody: {
        ...session, key: { ...session.key, sessionId: "reopened", generation: 0 },
      } },
      selectedBlockIds: [],
    }));
    expect(screen.queryByTestId("multi-body-inline")).toBeNull();
    expect(screen.queryByText("Private draft")).toBeNull();
    expect(edit).not.toHaveBeenCalled();
  });

  it("finds each duplicate and linked display in order and rejects global replacement over a lock", () => {
    const { nodes } = mount();
    fireEvent.keyDown(nodes[0], { key: "h", ctrlKey: true });
    const input = screen.getByTestId("multi-body-find");
    const results = screen.getByTestId("multi-body-results");
    fireEvent.change(input, { target: { value: "North" } });
    expect(results.textContent).toBe("1 / 3");
    expect(nodes[2].dataset.findStart).toBe("0");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(nodes[3].dataset.findStart).toBe("0");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(nodes[3].dataset.findStart).toBe("6");
    fireEvent.change(screen.getByLabelText("替换为"), { target: { value: "New" } });
    fireEvent.click(screen.getByText("全部替换"));
    expect(feedback()).toContain("固定");
    expect(command).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: display } });
    expect(results.textContent).toBe("1 / 1");
    expect(nodes[3].dataset.findStart).toBe("12");
    fireEvent.change(input, { target: { value: "note" } });
    expect(results.textContent).toBe("1 / 85");
    fireEvent.change(input, { target: { value: "South" } });
    fireEvent.click(screen.getByText("全部替换"));
    expect(command).toHaveBeenCalledWith(key, { action: "replaceAll", ownerId: owner(3),
      find: "South", replace: "New", caseSensitive: false });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(document.activeElement).toBe(nodes[6]);
    expect(state().selectedBlockIds).toEqual([child(3, 2)]);
  });
});
