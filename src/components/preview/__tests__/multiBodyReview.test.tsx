// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { indexMultiBodyReview } from "../../../lib/docDiff";
import { multiBodyToXml } from "../../../lib/odxml/multiBody";
import { MULTI_BODY_FORMAT } from "../../../lib/writingPolicy";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import { enqueueRecoveryOp } from "../../../store/services/odRecoveryStorage";
import { useAppStore } from "../../../store/useAppStore";
import type { DocBlock, DocDocument, MultiBodyOperation, MultiBodyPending, OdPackagePayload } from "../../../types/document";
import type { MultiBodyPolicy, MultiBodySession } from "../../../types/style";
import { MultiBodyReview } from "../MultiBodyReview";

const transact = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/tauri", async original => ({
  ...await original<typeof import("../../../lib/tauri")>(),
  multiBodySession: transact,
}));

const state = useAppStore.getState;
const initial = state();
const style = BUILTIN_STYLE_PRESETS[0];
const hex = (n: number) => String(n).padStart(32, "0");
const owner = (n: number) => "r_" + hex(n);
const child = (n: number, i = 1) => "b_" + hex(n) + "_" + hex(i);
const paragraph = (n: number, text: string): DocBlock => ({ id: child(n), type: "paragraph", runs: [{ text }] });
const fieldKey = "f_" + hex(1);
const markers = [child(2), child(3, 2)].map((blockId, i) => ({ key: fieldKey, blockId, occurrenceId: "o_" + hex(i) }));
const policy: MultiBodyPolicy = {
  version: 2, docId: "doc", editableFieldKeys: [fieldKey],
  form: { definitions: [{ key: fieldKey, label: "Name" }], occurrences: markers },
  owners: [
    { kind: "writable", id: owner(1), lineageKey: "l_" + hex(1) },
    { kind: "fixed", id: owner(2), lineageKey: "l_" + hex(2), blockIds: [child(2)] },
    { kind: "writable", id: owner(3), lineageKey: "l_" + hex(3) },
  ],
};
const doc = (left = "Plan", right = "Plan"): DocDocument => ({
  id: policy.docId, title: "Proposal", updatedAt: "2026-12-25T00:00:00Z", styleProfileId: style.id,
  fields: { [fieldKey]: "Alex" },
  blocks: [
    paragraph(1, left),
    { id: child(2), type: "paragraph", runs: [{ text: "Prompt " }, { text: "\uFFFC", fieldRef: markers[0].occurrenceId }] },
    paragraph(3, right),
    { id: child(3, 2), type: "paragraph", runs: [{ text: "\uFFFC", fieldRef: markers[1].occurrenceId }] },
  ],
});
const key = (generation: number) => ({
  generation, sessionId: "session", path: "C:/work/plan.od", docId: policy.docId,
  diskRevision: "disk", writingRevision: "writing",
});
const left = { id: "a", kind: "replace", ownerId: owner(1), blockIds: [child(1)] };
const right = { id: "b", kind: "replace", ownerId: owner(3), blockIds: [child(3)] };
const field = { id: "c", kind: "field", fieldKey, blockIds: markers.map(m => m.blockId) };
const suggestion: MultiBodyPending = {
  token: "first", summary: "Both sides", units: [left, right], document: doc("One", "Two"), assets: {},
};
const edits: MultiBodyOperation[] = [left, right].map(({ ownerId }, i) => ({
  kind: "replace", ownerId, before: doc().blocks[2 * i], after: suggestion.document.blocks[2 * i],
}));

function reply(generation: number, document: DocDocument, pending?: MultiBodyPending, dirty = false) {
  const pins = key(generation);
  const multiBody: MultiBodySession = {
    key: pins, policy, pending, dirty, canUndo: dirty, canRedo: false, selection: [child(1)],
  };
  return {
    path: pins.path, diskRevision: pins.diskRevision, document, docXml: multiBodyToXml(policy, document),
    docOverrides: {}, templateSnapshot: style, assets: {}, warnings: [], multiBody,
    manifest: {
      format: MULTI_BODY_FORMAT, schemaVersion: 1, docId: document.id, title: document.title,
      updatedAt: document.updatedAt, templateName: style.name, templateId: style.id, templateHash: "hash",
      requiredCapabilities: ["multi-body-v1", "inline-fields-v1"],
    },
    nativeTemplate: {
      sourceKind: "multibody_writing", profile: style, id: style.id, name: style.name, shellHash: "shell",
      templateRevision: pins.writingRevision, category: "custom", description: "", roleMap: {}, warnings: [], fonts: [],
    },
  } satisfies OdPackagePayload;
}

const row = (id: string) => within(document.querySelector<HTMLElement>('[data-review-unit="' + id + '"]')!);
const click = async (button: HTMLElement) => {
  await act(async () => {
    fireEvent.click(button);
    await enqueueRecoveryOp(async () => {});
  });
};

beforeEach(() => {
  transact.mockReset().mockResolvedValue(null);
  const base = reply(0, doc());
  useAppStore.setState({
    ...initial, activeFileKind: "od", activeFilePath: base.path, document: base.document,
    selectedBlockIds: base.multiBody.selection, odDocXml: base.docXml, odManifest: base.manifest,
    templateSnapshot: style, effectiveStyle: style, odDiskRevision: base.diskRevision,
    activeNativeTemplate: { ...base.nativeTemplate, multiBody: base.multiBody },
    autoSaveEnabled: false, flushOdRecoveryDraft: vi.fn(),
  }, true);
});

afterEach(async () => {
  cleanup();
  useAppStore.setState(initial, true);
  await enqueueRecoveryOp(async () => {});
});

describe("checked multi-body review", () => {
  it("routes duplicate text by the displayed destination and retires stale versions on partial decisions", async () => {
    expect(state().applyAgentProposal("unscoped", doc().blocks)).toContain("OD_PROTECTED");
    expect(transact).not.toHaveBeenCalled();
    transact.mockResolvedValueOnce(reply(1, doc(), suggestion));
    expect(await state().applyAgentProposal(suggestion.summary, { key: key(0), operations: edits })).toBeNull();
    expect(state().pendingDiff).toBeNull();
    expect(state().document).toEqual(doc());
    render(<MultiBodyReview />);
    for (const [id, n, text] of [["a", 1, "One"], ["b", 3, "Two"]] as const) {
      expect(row(id).getByText("Plan")).toBeTruthy();
      const target = row(id).getByText(text).closest<HTMLElement>("[data-review-block-id]")!;
      expect(target.dataset.reviewBlockId).toBe(child(n));
      expect(target.dataset.reviewOwnerId).toBe(owner(n));
    }
    const current = state();
    transact.mockRejectedValueOnce(new Error("Disk revision changed"));
    await click(row("b").getByText("拒绝"));
    expect(screen.getByRole("alert").textContent).toContain("Disk revision changed");
    expect(state()).toBe(current);
    transact.mockResolvedValueOnce(reply(2, doc("One"), { ...suggestion, token: "second", units: [right] }, true));
    await click(row("a").getByText("接受"));
    expect(transact).toHaveBeenLastCalledWith({
      action: "decide", key: key(1), token: "first", unitIds: ["a"], accept: true,
    });
    expect(state().document).toEqual(doc("One"));
    expect(screen.queryByText("One")).toBeNull();
    const partial = state();
    await expect(state().decideMultiBodyReview(key(1), "first", ["b"], true)).rejects.toThrow();
    await expect(state().decideMultiBodyReview(key(2), "first", ["b"], true)).rejects.toThrow();
    expect(state()).toBe(partial);
    transact.mockResolvedValueOnce(reply(3, doc("One"), undefined, true));
    await click(row("b").getByText("拒绝"));
    expect(transact).toHaveBeenLastCalledWith({
      action: "decide", key: key(2), token: "second", unitIds: ["b"], accept: false,
    });
    expect(screen.queryByTestId("multi-body-review")).toBeNull();
    expect(state().document).toEqual(doc("One"));
  });

  it("binds an append to the pending snapshot and combines chained edits, fields and title without splitting hosts", async () => {
    transact.mockResolvedValueOnce(reply(1, doc(), suggestion));
    await state().applyAgentProposal(suggestion.summary, { key: key(0), operations: edits });
    const operations: MultiBodyOperation[] = [
      { kind: "field", fieldKey, before: "Alex", after: "Sam" },
      { kind: "replace", ownerId: owner(1), before: paragraph(1, "One"), after: paragraph(1, "New") },
      { kind: "title", before: "Proposal", after: "Schedule" },
    ];
    const pending = {
      token: "next", summary: "Append", assets: {},
      units: [left, right, field, { ...left, id: "d" }, { id: "e", kind: "title", blockIds: [] }],
      document: { ...doc("New", "Two"), title: "Schedule", fields: { [fieldKey]: "Sam" } },
    };
    expect(await state().applyAgentProposal("Append", { key: key(1), operations })).toContain("OD_PROTECTED");
    transact.mockResolvedValueOnce(reply(2, doc(), pending));
    expect(await state().applyAgentProposal("Append", { key: key(1), operations, parentToken: "first" })).toBeNull();
    render(<MultiBodyReview />);
    expect(row("a").getByText("New")).toBeTruthy();
    expect(row("a").getByText(/合并处理 2/)).toBeTruthy();
    expect(row("c").getAllByText(/联动 2 处/)).toHaveLength(2);
    expect(row("c").getByText("Sam")).toBeTruthy();
    expect(row("e").getByText("Schedule")).toBeTruthy();
    fireEvent.click(row("a").getByRole("checkbox"));
    fireEvent.click(row("c").getByRole("checkbox"));
    const current = state();
    for (const [button, accept, unitIds] of [
      ["接受所选", true, ["a", "c", "d"]], ["拒绝所选", false, ["a", "c", "d"]],
      ["接受全部", true, ["a", "b", "c", "d", "e"]], ["拒绝全部", false, ["a", "b", "c", "d", "e"]],
    ] as const) {
      transact.mockRejectedValueOnce(new Error("Changed"));
      await click(screen.getByText(button));
      expect(transact).toHaveBeenLastCalledWith({ action: "decide", key: key(2), token: "next", unitIds, accept });
      expect(state()).toBe(current);
    }
  });

  it("renders a native-issued insertion from pending assets only", async () => {
    const src = "assets/0000000000000001.png";
    const uri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/NN/COwAAAABJRU5ErkJggg==";
    const proposed = doc();
    proposed.blocks.splice(1, 0, { id: child(1, 2), type: "image", src, alt: "Logo" });
    transact.mockResolvedValueOnce(reply(1, doc(), {
      token: "image", summary: "Logo", assets: { [src]: uri }, document: proposed,
      units: [{ id: "logo", ownerId: owner(1), kind: "insert", blockIds: [child(1, 2)] }],
    }));
    expect(await state().applyAgentProposal("Logo", { key: key(0), operations: [{
      kind: "insert", ownerId: owner(1), side: "after", anchorId: child(1),
      block: { id: "", type: "image", src: uri, alt: "Logo" },
    }] })).toBeNull();
    render(<MultiBodyReview />);
    expect(row("logo").getByRole("img").getAttribute("src")).toBe(uri);
    expect(state().odAssets).toEqual({});
  });

  it("refuses misdirected, omitted, invented and split targets before publishing an IPC reply", async () => {
    const current = state();
    for (const units of [
      [left], [left, { ...right, ownerId: owner(1) }], [left, { ...right, kind: "unknown" }],
      [left, right, { ...field, blockIds: [child(2)] }], [left, right, { ...right, id: "z", blockIds: [child(3, 8)] }],
    ]) {
      transact.mockResolvedValueOnce(reply(1, doc(), { ...suggestion, units }));
      expect(await state().applyAgentProposal("Invalid", { key: key(0), operations: edits })).toContain("OD_PROTECTED");
      expect(state()).toBe(current);
    }
    const hiddenTitle = { ...suggestion, document: { ...suggestion.document, title: "Hidden" } };
    expect(() => indexMultiBodyReview(doc(), hiddenTitle, policy)).toThrow("OD_PROTECTED");
  });
});
