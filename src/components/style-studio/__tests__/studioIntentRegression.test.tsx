// @vitest-environment happy-dom
import { createRef, useImperativeHandle, useState } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocxBodyStructureReport, StudioLibrarySessionInfo } from "../../../types/studioCompare";
import type {
  ApplyFixedZoneFieldRewritesRequest, DotxTemplateEntry, FixedZoneParaItem, FixedZoneTextView,
  FixedZoneTextViewRequest, StudioFieldPlan, StudioZoneSelection,
} from "../../../types/style";
import { StudioRangeConfirmation, useStudioRangeGuard } from "../StudioRangeConfirmation";
import { StudioSegmentFields } from "../StudioSegmentFields";
import { useStudioFieldSessions } from "../useStudioFieldSessions";
import { useStudioFixedZoneFields } from "../useStudioFixedZoneFields";
import { useStudioZoning } from "../useStudioZoning";
import { studioChildren } from "./helpers/studioChildren";
import { makeSavedEntry } from "./helpers/studioZoningFixtures";

beforeEach(() => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.stubGlobal("__TAURI_EVENT_PLUGIN_INTERNALS__", {});
});

afterEach(() => {
  cleanup();
  clearMocks();
  vi.unstubAllGlobals();
});

const entry: DotxTemplateEntry = {
  ...makeSavedEntry("harbour", "Harbour log"), templateRevision: "third",
  slotMeta: { kind: "bodyTag", hasPrefix: false, hasSuffix: true, slotSectionIndex: 0 },
};
const library: StudioLibrarySessionInfo = {
  sessionId: "saved", draftDocKey: "log-draft", fieldRevision: 0,
  templateId: entry.id, templateRevision: "third", shellHash: entry.shellHash,
};
const label = { fieldKey: "port", label: "Port of call" };
const mark = {
  fieldKey: label.fieldKey, part: "suffix", paraIndex: 0, charStart: 0, charEnd: 4,
  expectedSelectedText: "Pine", occurrenceIndex: 0,
};
const paragraph: FixedZoneParaItem = {
  part: "suffix", zone: "suffix", paraIndex: 0, text: "Pine",
  inTableCell: false, lockedSpans: [], existingTokens: [],
};

function sessionView(sessionId: string, fieldRevision: number, paragraphs: FixedZoneParaItem[]): FixedZoneTextView {
  return { targetKind: "studio_session", sessionId, fieldRevision, canEdit: true, paragraphs, fields: [], diagnostics: [] };
}

interface Target {
  identity: string;
  template?: DotxTemplateEntry;
  sourceOdPath?: string;
}

const saved: Target = { identity: "edit_saved_template", template: entry };

function useTarget({ identity, template, sourceOdPath }: Target) {
  const sessions = useStudioFieldSessions(identity, template);
  const fields = useStudioFixedZoneFields({
    active: true, sessions, sessionId: sessions.library.session?.sessionId,
    templateId: template?.id, expectedRevision: template?.templateRevision, sourceOdPath,
  });
  return { sessions, fields };
}

const captions = ["Voyage", "Tides", "Weather", "Pine / Pine"];
const structure: DocxBodyStructureReport = {
  totalTopLevelChildren: captions.length,
  children: studioChildren(captions, { 3: { kind: "table" } }),
  cutBoundaries: Array.from({ length: captions.length + 1 }, (_, cutIdx) => ({ cutIdx, allowed: true })),
  existingSlotChildIndices: [], groups: [], tocNotices: [], warnings: [],
  fieldsSummary: { totalCount: 0, placeholderKeys: [], docpropertyKeys: [], corePropertyKeys: [], fields: [] },
};

const body = (endChildIdxExclusive: number) => ({
  mode: "userTopLevelRange" as const, startChildIdx: 0, endChildIdxExclusive,
});

// Moving a paragraph into the body shifts both fixed paragraph indices.
// The last candidate deliberately changes the cell order while retaining identical text.
function projectedView(zone: StudioZoneSelection, revision: number) {
  if (zone.mode === "styleOnly") return sessionView("voyage", revision, []);
  if (zone.mode !== "userTopLevelRange") throw Error("Unexpected automatic range");
  const end = zone.endChildIdxExclusive;
  const notes = captions.slice(end, 3).map((text, paraIndex) => ({
    ...paragraph, text, paraIndex, sourceChildIdx: end + paraIndex,
  }));
  const cells = (end === 3 ? [1, 0] : [0, 1]).map((rowIndex, i) => ({
    ...paragraph, inTableCell: true, rowIndex, colIndex: 0, tableId: "ports",
    sourceChildIdx: 3, paraIndex: notes.length + i,
  }));
  return sessionView("voyage", revision, [...notes, ...cells]);
}

function useVoyage() {
  const [, setBusy] = useState(false);
  const sourceFilePath = "C:/fiction/voyage.docx";
  const identity = "voyage-draft";
  const sessionId = "voyage";
  const sessions = useStudioFieldSessions(identity);
  const zoning = useStudioZoning(sourceFilePath, { identity, beforeChange: change => guard.beforeChange(change) });
  const guard = useStudioRangeGuard({ identity, sessionId, sessions, report: zoning.report, setBusy });
  const fields = useStudioFixedZoneFields({
    active: true, sessions, sessionId, sourceFilePath, zoneSelection: zoning.zoneSelection,
  });
  return { zoning, guard, fields };
}

async function markSecondPort() {
  const writes: ApplyFixedZoneFieldRewritesRequest[] = [];
  mockIPC((command, payload) => {
    if (command === "inspect_docx_body_structure") return structure;
    const { request } = payload as { request: FixedZoneTextViewRequest };
    if (!request.zoneSelection || request.expectedFieldRevision === undefined) throw Error("Unpinned view");
    if (command === "inspect_fixed_zone_text_view") {
      return projectedView(request.zoneSelection, request.expectedFieldRevision);
    }
    if (command === "apply_fixed_zone_field_rewrites") {
      writes.push(request as ApplyFixedZoneFieldRewritesRequest);
      return { view: projectedView(request.zoneSelection, request.expectedFieldRevision + 1) };
    }
    throw Error("Unexpected command " + command);
  });
  const ref = createRef<ReturnType<typeof useVoyage>>();
  function Editor() {
    const state = useVoyage();
    useImperativeHandle(ref, () => state);
    return <>
      <StudioSegmentFields fieldsState={state.fields} zoning={state.zoning}
        activeSegment={null} section={null} onOpenFields={vi.fn()} />
      <StudioRangeConfirmation guard={state.guard} />
    </>;
  }
  render(<Editor />);
  const current = () => ref.current!;
  await waitFor(() => expect(current().zoning.report).toEqual(structure));
  expect(current().zoning.zoneSelection).toBeUndefined();
  act(() => {
    current().zoning.applyRange(body(1));
    current().zoning.selectChild(3);
  });
  await screen.findByTestId("fz-table-fallback-picker");
  expect(screen.getAllByTestId(/^fz-table-cell-pick-/)).toHaveLength(2);
  expect(screen.queryByTestId(/^fz-whole-/)).toBeNull();
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByTestId("fz-table-cell-pick-suffix-3"));
  fireEvent.click(screen.getByTestId("fz-whole-suffix-3"));
  fireEvent.change(screen.getByTestId("fz-manual-key-input"), { target: { value: label.fieldKey } });
  fireEvent.change(screen.getByTestId("fz-manual-label-input"), { target: { value: label.label } });
  fireEvent.click(screen.getByTestId("fz-manual-apply-btn"));
  await waitFor(() => expect(current().fields.view?.fieldRevision).toBe(1));
  expect(writes).toEqual([{
    sessionId: "voyage", zoneSelection: body(1), expectedFieldRevision: 0,
    ops: [{ ...mark, sourceChildIdx: 3, paraIndex: 3 }], labels: [label],
  }]);
  return { writes, current };
}

describe("manual field targets across author intents", () => {
  it("discards a late native template edit after switching to the read-only current document", async () => {
    let resolve!: (value: { view: FixedZoneTextView }) => void;
    const delayed = new Promise<{ view: FixedZoneTextView }>(done => { resolve = done; });
    const sourceOdPath = "C:/fiction/current.od";
    const currentDoc: FixedZoneTextView = {
      targetKind: "od_readonly", canEdit: false, readOnlyReason: "Document only",
      paragraphs: [{ ...paragraph, text: "Oak" }], fields: [], diagnostics: [],
    };
    const ipc = vi.fn<Parameters<typeof mockIPC>[0]>((command, payload) => {
      switch (command) {
        case "open_studio_draft_session": return library;
        case "inspect_fixed_zone_text_view":
          return (payload as { request: FixedZoneTextViewRequest }).request.sourceOdPath
            ? currentDoc : sessionView(library.sessionId, 0, [paragraph]);
        case "apply_fixed_zone_field_rewrites": return delayed;
        case "close_studio_draft_session": return true;
        default: throw Error("Unexpected command " + command);
      }
    });
    mockIPC(ipc);
    const { result, rerender } = renderHook(useTarget, { initialProps: saved });
    await waitFor(() => expect(result.current.fields.view?.sessionId).toBe(library.sessionId));
    const plan: StudioFieldPlan = { ops: [mark], labels: [label] };
    let pending!: Promise<boolean>;
    act(() => {
      result.current.fields.focusTargetParagraph({ part: "suffix", paraIndex: 0 });
      result.current.fields.setGlobalInventoryOpen(true);
      pending = result.current.fields.applyFieldPlan(plan);
    });
    expect(result.current.fields.applying).toBe(true);
    rerender({ identity: "tune_active_doc", sourceOdPath });
    await waitFor(() => expect(result.current.fields.view).toEqual(currentDoc));
    await act(async () => {
      resolve({ view: sessionView(library.sessionId, 1, [paragraph]) });
      expect(await pending).toBe(false);
    });
    expect(result.current.fields).toMatchObject({
      view: currentDoc, targetMode: "od_readonly", applying: false, activeTargetHighlight: null,
      globalInventoryOpen: false, fieldPlan: { ops: [], labels: [] }, errorMsg: null, statusMsg: null,
    });
    expect(result.current.sessions.marks).toBeUndefined();
    expect(result.current.sessions.revision(library.sessionId)).toBe(0);
    await act(async () => { expect(await result.current.fields.applyFieldPlan(plan)).toBe(false); });
    expect(result.current.fields.errorMsg).toBe(currentDoc.readOnlyReason);
    expect(ipc.mock.calls).toEqual([
      ["open_studio_draft_session", { request: {
        templateId: entry.id, expectedRevision: entry.templateRevision, expectedShellHash: entry.shellHash,
      } }],
      ["inspect_fixed_zone_text_view", { request: { sessionId: "saved", expectedFieldRevision: 0 } }],
      ["apply_fixed_zone_field_rewrites", { request: { ...plan, sessionId: "saved", expectedFieldRevision: 0 } }],
      ["close_studio_draft_session", { sessionId: "saved" }],
      ["inspect_fixed_zone_text_view", { request: { sourceOdPath } }],
    ]);
  });

  it("rejects a reopened template at the wrong revision before exposing any editable fields", async () => {
    const ipc = vi.fn((command: string) => {
      if (command === "open_studio_draft_session") return { ...library, templateRevision: "fourth" };
      if (command === "close_studio_draft_session") return true;
      throw Error("Unexpected command " + command);
    });
    mockIPC(ipc);
    const { result, unmount } = renderHook(useTarget, { initialProps: saved });
    await waitFor(() => expect(result.current.sessions.library.error).toContain("模板版本已变化"));
    expect(result.current.fields.view).toBeNull();
    expect(result.current.fields.targetMode).toBe("none");
    unmount();
    expect(ipc.mock.calls.map(([command]) => command)).toEqual([
      "open_studio_draft_session", "close_studio_draft_session",
    ]);
  });

  it("rebases an explicitly chosen cell but rejects reordered cells with the same text", async () => {
    const { writes, current } = await markSecondPort();
    act(() => { current().zoning.applyRange(body(2)); });
    await waitFor(() => expect(current().fields.view?.fieldRevision).toBe(2));
    const rebased = { ops: [{ ...mark, sourceChildIdx: 3, paraIndex: 2 }], labels: [label] };
    expect(writes[1]).toEqual({
      sessionId: "voyage", expectedFieldRevision: 1, zoneSelection: body(2), ...rebased,
    });
    act(() => { current().zoning.applyRange(body(3)); });
    await waitFor(() => expect(current().guard.error).toMatch(/port.*位置无法核实/));
    expect(current().zoning.zoneSelection).toEqual(body(2));
    expect(current().fields.fieldPlan).toMatchObject(rebased);
    expect(current().guard.pending).toBeNull();
    expect(writes).toHaveLength(2);
  });

  it("removes marks and labels from a style-only draft and restores them only after confirmation", async () => {
    const { writes, current } = await markSecondPort();
    act(() => { current().zoning.toggleStyleOnly(true); });
    expect((await screen.findByRole("dialog")).textContent).toContain("port · 原文第 4 项，第 2 行，第 1 列");
    expect(writes).toHaveLength(1);
    fireEvent.click(screen.getByTestId("studio-confirm-range-change"));
    await waitFor(() => expect(current().zoning.styleOnly).toBe(true));
    expect(writes[1]).toEqual({
      sessionId: "voyage", expectedFieldRevision: 1, zoneSelection: { mode: "styleOnly" }, ops: [], labels: [],
    });
    expect(current().fields.fieldPlan).toEqual({ ops: [], labels: [], reservedKeys: ["port"] });
    act(() => { current().zoning.toggleStyleOnly(false); });
    expect((await screen.findByRole("dialog")).textContent).toContain("将恢复 port");
    expect(writes).toHaveLength(2);
    fireEvent.click(screen.getByTestId("studio-confirm-range-change"));
    await waitFor(() => expect(current().zoning.zoneSelection).toEqual(body(1)));
    expect(writes[2]).toEqual({ ...writes[0], expectedFieldRevision: 2 });
    expect(current().fields.fieldPlan.reservedKeys).toEqual([]);
  });
});
