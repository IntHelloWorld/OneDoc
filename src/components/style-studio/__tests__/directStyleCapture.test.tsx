// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { SourceFormatProperty, SourceFormatReport } from "../../../types/sourceFormat";
import { applyStyleChange, captureTextStyle } from "../directStyleCapture";
import { directDraftProfile } from "../studioDraftDerived";
import { type Studio, useDirectStudioControls } from "../useDirectStudioControls";

vi.mock("../useStudioHistory", () => ({ useStudioWindowClose: () => "" }));
afterEach(cleanup);

const profile = BUILTIN_STYLE_PRESETS[0];
function capture(...properties: SourceFormatProperty[]) {
  const report: SourceFormatReport = {
    part: "word/document.xml", sectionIndex: 1, sharedSections: [], locked: false,
    paragraphs: [], paragraphIndex: 0, runs: [], properties, warnings: [],
  };
  return captureTextStyle(report, profile, "body");
}

describe("capture from reviewed Word properties", () => {
  it("converts exact native measurements, flags and colours without rewriting numbering or unrelated roles", () => {
    const plan = capture(
      { key: "color", status: "known", raw: "ab0123" },
      { key: "sizePt", status: "known", raw: "25", unit: "halfPoint", origin: "paragraphStyle" },
      { key: "align", status: "known", raw: "both" },
      { key: "bold", status: "known", raw: "false", unit: "boolean" },
      { key: "keepWithNext", status: "known", raw: "true", unit: "boolean" },
      { key: "spaceBeforePt", status: "known", raw: "0", unit: "twip" },
      { key: "spaceAfterPt", status: "known", raw: "123", unit: "twip" },
      { key: "firstLineIndentChars", status: "known", raw: "125", unit: "hundredthChar" },
      { key: "lineSpacingValue", status: "known", raw: "287", unit: "line240" },
      { key: "lineSpacingRule", status: "known", raw: "auto" },
      { key: "numText", status: "known", raw: "%1." },
      { key: "ilvl", status: "known", raw: "0" },
    );
    expect(plan.error).toBeUndefined();
    expect(plan.skipped).toEqual([]);
    expect(plan.spec).toEqual({
      ...profile.typography.body, bold: false, color: "#AB0123", sizePt: 12.5, align: "justify",
      spaceBeforePt: 0, spaceAfterPt: 6.15, keepWithNext: true, firstLineIndentChars: 1.25,
      lineSpacingRule: "multiple", lineSpacingValue: 287 / 240,
    });
    const next = applyStyleChange(profile, { role: "body", spec: plan.spec }, profile);
    expect(next.typography.body).toBe(plan.spec);
    expect(next.typography.h1).toBe(profile.typography.h1);
    expect(next.numbering).toBe(profile.numbering);
  });

  it.each(["exact", "atLeast"])("retains twips for %s and skips mixed or shadowed properties", rule => {
    const plan = capture(
      { key: "lineSpacingRule", status: "known", raw: rule },
      { key: "lineSpacingValue", status: "known", raw: "341", unit: "twip" },
      { key: "fontZh", status: "mixed" },
      { key: "italic", status: "unknown" },
      { key: "color", status: "known", raw: "auto" },
      { key: "spaceBeforeLines", status: "known", raw: "150", unit: "hundredthLine" },
      { key: "spaceBeforePt", status: "known", raw: "999", unit: "twip", reason: "ineffective" },
      { key: "firstLineIndentChars", status: "known", raw: "700", unit: "hundredthChar" },
      { key: "hangingIndent", status: "known", raw: "240", unit: "twip" },
    );
    expect(plan.spec).toEqual({ ...profile.typography.body, lineSpacingRule: rule, lineSpacingValue: 17.05 });
    expect(plan.skipped).toHaveLength(4);
  });

  it("accepts resolved toggles and identical run values with differing provenance", () => {
    const plan = capture(
      { key: "italic", status: "known", unit: "boolean", raw: "true", reason: "inherited toggle" },
      { key: "fontEn", status: "known", raw: "Georgia", reason: "same value in two styles" },
    );
    expect(plan.spec).toEqual({ ...profile.typography.body, italic: true, fontEn: "Georgia" });
    expect(plan.skipped).toEqual([]);
  });

  it("refuses ambiguous, unsupported and mislabelled input without a partial line-spacing change", () => {
    const plan = capture(
      { key: "lineSpacingRule", status: "known", raw: "exact" },
      { key: "lineSpacingValue", status: "known", raw: "240", unit: "line240" },
      { key: "align", status: "known", raw: "distribute" },
      { key: "sizePt", status: "known", raw: "0", unit: "halfPoint" },
      { key: "bold", status: "known", raw: "off", unit: "boolean" },
      { key: "spaceBeforePt", status: "known", raw: "-4", unit: "twip" },
    );
    expect(plan.spec).toEqual(profile.typography.body);
    expect(plan.error).toBeTruthy();
    expect(plan.changed).toEqual([]);
    expect(capture({ key: "fontZh", status: "known", raw: "a" },
      { key: "fontZh", status: "known", raw: "b" }).error).toBeTruthy();
  });

  it("keeps generated layout ordering and refuses unresolved picture hosts", () => {
    const placement = { layout: { paragraphLayoutRef: "p2", widthEmu: 900000, heightEmu: 600000 } };
    const paragraphLayouts = [{ id: "p1", name: "first" }, { id: "p2", name: "second" }];
    const reviewed = { ...profile, paragraphLayouts, description: "ignore" };
    expect(applyStyleChange(profile, { placement }, reviewed)).toEqual({
      ...profile, paragraphLayouts, picturePlacement: placement,
    });
    expect(() => applyStyleChange(profile, { placement }, profile)).toThrow();
  });

  it("tracks explicit preset-valued body edits through page changes, undo and reset", () => {
    const source = { ...profile.typography.body, sizePt: 33, color: "#123456" };
    const { result } = renderHook(() => {
      const [draft, setDraft] = useState(() => structuredClone(profile));
      const studio = { draft, setDraft, isDirtyDraft: false, externalDirtyRef: { current: false } } as Studio;
      const { history, dirty } = useDirectStudioControls(studio, undefined, true, true);
      const effective = directDraftProfile(draft, profile, history.bodyEdited ? undefined : source);
      return { history, dirty, body: effective.typography.body };
    });
    const preset = profile.typography.body;
    const content = { baseHash: "a".repeat(64), blocks: [] };
    expect(result.current.dirty).toBe(false);
    expect(result.current.body).toEqual(source);
    act(() => result.current.history.change("name", "Renamed"));
    act(() => result.current.history.applyStyle("a", { role: "h1", spec: preset }, profile));
    act(() => result.current.history.applyPage(content, structuredClone(profile), []));
    expect(result.current.body).toEqual(source);
    act(() => result.current.history.applyStyle("a", { role: "body", spec: structuredClone(preset) }, profile));
    expect(result.current.body).toEqual(preset);
    expect(result.current.dirty).toBe(true);
    act(() => result.current.history.applyPage(content, structuredClone(profile), []));
    expect(result.current.body).toEqual(preset);
    act(() => result.current.history.undo());
    act(() => result.current.history.undo());
    expect(result.current.body).toEqual(source);
    act(() => result.current.history.redo());
    expect(result.current.body).toEqual(preset);
    act(() => result.current.history.reset());
    expect(result.current.body).toEqual(source);
    act(() => result.current.history.undo());
    expect(result.current.body).toEqual(preset);
  });

  it("undoes a reusable change independently from the occurrence edit, including reset", () => {
    const { result } = renderHook(() => {
      const [draft, setDraft] = useState(profile);
      const studio = { draft, setDraft, externalDirtyRef: { current: false } } as Studio;
      return { draft, history: useDirectStudioControls(studio, undefined, true).history };
    });
    const block = { id: "a", type: "paragraph", runs: [{ text: "content" }] } as const;
    act(() => result.current.history.commit(
      { baseHash: "a".repeat(64), blocks: [{ ...block, runs: [...block.runs] }] },
      { type: "assignRole", role: "h1", id: "a", index: 0 },
    ));
    const changes = result.current.history.changes;
    const spec = { ...profile.typography.h1, color: "#135792" };
    act(() => result.current.history.applyStyle("a", { role: "h1", spec }, profile));
    expect(result.current.draft.typography.h1).toBe(spec);
    act(() => result.current.history.undo());
    expect(result.current.draft).toBe(profile);
    expect(result.current.history.changes).toBe(changes);
    expect(result.current.history.restoreId).toBe("a");
    act(() => result.current.history.redo());
    act(() => result.current.history.reset());
    expect(result.current.draft).toBe(profile);
    expect(result.current.history.changes).toBeUndefined();
    act(() => result.current.history.undo());
    expect(result.current.draft.typography.h1).toBe(spec);
    expect(result.current.history.changes).toBe(changes);
  });
});
