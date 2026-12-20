// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DotxTemplateEntry } from "../../types/style";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { DocumentFieldsForm } from "../canvas/DocumentFieldsForm";
import { CodeEditor } from "../CodeEditor";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("protected source editing", () => {
  it("keeps refused paste out of the DOM, selection, CodeMirror undo and delayed source callbacks", () => {
    const onChange = vi.fn();
    const commit = vi.fn((next: string) => next.startsWith("Fixed\n"));
    const { container, rerender } = render(
      <CodeEditor value={"Fixed\nBody"} language="xml" onChange={onChange} commitChange={commit} />
    );
    const view = EditorView.findFromDOM(container.querySelector(".cm-content")!)!;
    act(() => view.dispatch({ changes: { from: 0, to: 10, insert: "Mixed paste" }, userEvent: "input.paste" }));
    expect(commit).toHaveBeenCalledWith("Mixed paste", "Fixed\nBody");
    expect(view.state.doc.toString()).toBe("Fixed\nBody");
    expect(view.state.selection.main.head).toBe(0);
    expect(undo(view)).toBe(false);
    act(() => view.dispatch({ changes: { from: 6, to: 10, insert: "New" }, userEvent: "input.paste" }));
    expect(commit).toHaveBeenCalledWith("Fixed\nNew", "Fixed\nBody");
    expect(view.state.doc.toString()).toBe("Fixed\nNew");
    act(() => { undo(view); });
    expect(view.state.doc.toString()).toBe("Fixed\nBody");
    act(() => view.dispatch({ changes: { from: 0, to: 5, insert: "Deleted" }, userEvent: "input.paste" }));
    expect(view.state.doc.toString()).toBe("Fixed\nBody");
    const count = commit.mock.calls.length;
    rerender(<CodeEditor value={"Fixed\nSaved"} language="xml" onChange={onChange} commitChange={commit} />);
    expect(view.state.doc.toString()).toBe("Fixed\nSaved");
    expect(commit).toHaveBeenCalledTimes(count);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("presents only the declared value inputs, including a key with no saved value", () => {
    const onChangeField = vi.fn();
    const profile = BUILTIN_STYLE_PRESETS[0];
    const nativeTemplate: DotxTemplateEntry = {
      id: profile.id, profile, name: profile.name, category: profile.category, description: "",
      sourceKind: "protected_writing", templateRevision: "tpl", shellHash: "shell",
      roleMap: { body: "Normal" }, fonts: [], warnings: [],
      writingPolicy: { version: 1, docId: "doc", prefixIds: ["first"], suffixIds: [], editableFieldKeys: ["client"] },
      fields: [{ key: "legacy", label: "Other key", required: true, sourceKind: "manual", locations: ["prefixBody"] }],
    };
    const doc = { id: "doc", title: "Example", updatedAt: "", styleProfileId: profile.id, blocks: [] };
    const { rerender } = render(<DocumentFieldsForm doc={doc} nativeTemplate={nativeTemplate} onChangeField={onChangeField} />);
    expect(screen.queryByText("Other key")).toBeNull();
    const input = screen.getByRole("textbox", { name: "client" });
    fireEvent.change(input, { target: { value: "Guest" } });
    expect(onChangeField).toHaveBeenCalledWith("client", "Guest");
    rerender(<DocumentFieldsForm doc={doc} nativeTemplate={nativeTemplate} onChangeField={onChangeField}
      readOnly proposedFields={{ client: "Suggested" }} />);
    expect(screen.getByText("AI 建议改为「Suggested」")).toBeTruthy();
    expect(input.hasAttribute("disabled")).toBe(true);
  });
});
