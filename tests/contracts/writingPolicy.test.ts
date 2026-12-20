// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeTool } from "../../src/lib/agent/toolRegistry";
import { blocksToOdXml } from "../../src/lib/odxml";
import { FIXED_FORMAT, writingChangeIssue } from "../../src/lib/writingPolicy";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../src/presets/stylePresets";
import { useAppStore } from "../../src/store/useAppStore";
import type { DocBlock, DocDocument, OdPackagePayload } from "../../src/types/document";
import type { DotxTemplateEntry, WritingPolicy } from "../../src/types/style";

const bridge = vi.hoisted(() => ({
  readOdFile: vi.fn(), writeOdFile: vi.fn(), loadRecoveryDraft: vi.fn(),
  clearRecoveryDraft: vi.fn(), saveRecoveryDraft: vi.fn(), checkInstalledFonts: vi.fn(),
  exportDocx: vi.fn(), exportDocxRedline: vi.fn(),
}));
vi.mock("../../src/lib/tauri", async original => ({
  ...await original<typeof import("../../src/lib/tauri")>(),
  ...bridge, isTauriRuntime: () => true,
}));

const state = useAppStore.getState;
const initial = state();
const node = { name: "sample.od", path: "C:/ws/sample.od", relativePath: "sample.od", isDir: false, kind: "od" } as const;
const profile = { ...cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]), id: "writing" };
const policy: WritingPolicy = {
  version: 1, docId: "demo", prefixIds: ["fixed", "cover"], suffixIds: ["tail"], editableFieldKeys: ["client"],
};
const writing: DotxTemplateEntry = {
  id: profile.id, profile, name: profile.name, category: profile.category, description: "",
  sourceKind: "protected_writing", writingPolicy: policy, templateRevision: "tpl", shellHash: "shell",
  roleMap: { body: "Normal" }, fonts: [], warnings: [],
  doubleNumbering: { recommendedChoice: "suppress", hasNativeHeadingNumbering: true,
    affectedRoles: [], summary: "" },
};
const p = (id: string, text: string): DocBlock => ({ type: "paragraph", id, runs: [{ text }] });
const doc: DocDocument = {
  id: policy.docId, updatedAt: "2026-12-20T00:00:00Z", title: "Example", styleProfileId: profile.id,
  blocks: [
    { type: "table", id: "fixed", headers: ["A"], rows: [["Fixed cell"]] },
    p("cover", "Duplicate"), p("body", "Duplicate"), p("more", "Body two"), p("tail", "Footer"),
  ],
};
const payload: OdPackagePayload = {
  path: node.path, diskRevision: "disk-1", document: doc, docXml: blocksToOdXml(doc.blocks),
  nativeTemplate: writing, templateSnapshot: profile, docOverrides: {}, assets: {}, warnings: [],
  manifest: {
    format: FIXED_FORMAT, schemaVersion: 1, requiredCapabilities: ["fixed-edges-v1"],
    docId: doc.id, title: doc.title, updatedAt: doc.updatedAt, templateId: profile.id,
    templateName: profile.name, templateHash: "profile",
  },
};

function draft() {
  const s = state();
  return {
    doc: s.document, xml: s.odDocXml, assets: s.odAssets, pending: s.pendingDiff, dirty: s.isDirty,
    version: s.docContentVersion, revision: s.editRevision, undo: s.undoStack, redo: s.redoStack,
    selection: s.selectedBlockIds, template: s.activeNativeTemplate, profile: s.effectiveStyle,
    error: s.odCorruptError, recovery: s.pendingOdRecoveryDraft, disk: s.odDiskRevision,
  };
}

async function tool(name: string, args: object = {}) {
  const res = await executeTool(name, JSON.stringify(args));
  return { isError: res.isError, ...JSON.parse(res.result) };
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  useAppStore.setState({ ...initial, workspacePath: "C:/ws" }, true);
  bridge.readOdFile.mockResolvedValue(payload);
  await state().openFileNode(node);
  expect(state().odDiskRevision).toBe("disk-1");
  expect(state().odDocXml).toContain('id="cover"');
});
afterEach(() => vi.useRealTimers());

describe("one writable body and explicitly permitted document values", () => {
  it("accepts either inner boundary, unselected insertion before the suffix, and reversible field edits", () => {
    const atStart = p("start", "New start");
    const atEnd = p("end", "New end");
    state().toggleBlockSelection("cover");
    state().insertBlockAfterSelected(atStart);
    state().clearSelection();
    state().insertBlockAfterSelected(atEnd);
    expect(state().document.blocks.map(b => b.id)).toEqual(["fixed", "cover", "start", "body", "more", "end", "tail"]);
    state().updateDocumentField("client", "李 A");
    expect(state().document.fields).toEqual({ client: "李 A" });
    state().undo();
    expect(state().document.fields).toBeUndefined();
    state().redo();
    expect(state().document.fields).toEqual({ client: "李 A" });
    expect(state().odDocXml).toContain('id="tail"');
    state().updateDocumentField("client", { leaveBlank: true });
    expect(state().document.fields).toEqual({ client: "" });
    state().updateDocumentField("client", "");
    expect(state().document.fields).toBeUndefined();
    state().updateDocumentFields({ client: "😀".repeat(2048) });
    expect(state().document.fields?.client).toHaveLength(4096);
  });

  it("rejects mixed writes, motion, restyling, duplicate substitutions, sections and binding edits atomically", () => {
    state().toggleBlockSelection("tail");
    const before = draft();
    const [table, cover, body, more, tail] = doc.blocks;
    const changed = p("body", "Changed");
    const invalid: DocBlock[][] = [
      [cover, body, more, tail], [table, body, more, tail], [table, body, cover, more, tail],
      [table, cover, tail], [table, cover, changed, more], [table, cover, changed, more, tail, p("x", "x")],
      [table, cover, p("cover", "Duplicate"), more, tail],
      [table, { ...p("cover", "Duplicate"), type: "paragraph", runs: [{ text: "Duplicate", bold: true }] }, changed, more, tail],
      [table, cover, { type: "section_break", id: "sec", breakType: "nextPage", orientation: "landscape" }, more, tail],
    ];
    for (const blocks of invalid) expect(state().updateDocument({ ...doc, blocks })).toBe(false);
    for (const value of ["a\nb", "😀".repeat(2049), "\u0001", "\ud800"]) state().updateDocumentField("client", value);
    for (const key of ["body", "client2", "__proto__", " client "]) state().updateDocumentField(key, "x");
    state().updateDocumentFields({ client: "legal", unknown: "mixed" });
    state().updateRawText("replacement");
    state().insertBlockAfterSelected(p("n", "outside"));
    expect(state().replaceAllInDocument("Duplicate", "x")).toBe(0);
    expect(state().switchDocumentTemplate(BUILTIN_STYLE_PRESETS[1].id)).toBe(false);
    expect(state().applyStyleToCurrentDoc(profile, "native")).toBe(false);
    expect(state().resetStyleOverride()).toBe(false);
    expect(state().updateDocument({ ...doc, id: "other" })).toBe(false);
    expect(draft()).toEqual(before);
    expect(state().toast?.text).toContain("[OD_PROTECTED]");
    state().undo();
    expect(draft()).toEqual(before);
  });

  it("checks picture placement, nested formatting and values even with unchanged visible text", () => {
    const image: DocBlock = {
      type: "image", id: "tail", src: "assets/one.png",
      layout: { widthEmu: 100, heightEmu: 200, text: "Footer" },
    };
    const original = { ...doc, blocks: [...doc.blocks.slice(0, -1), image] };
    const ctx = { ...state(), document: original };
    for (const replacement of [{ ...image, src: "assets/two.png" }, { ...image, layout: { ...image.layout!, widthEmu: 120 } }]) {
      expect(writingChangeIssue(ctx, { ...doc, blocks: [...doc.blocks.slice(0, -1), replacement] })).toContain("[OD_PROTECTED]");
    }
    const table = doc.blocks[0];
    if (table.type !== "table") throw new Error("Expected table");
    expect(state().updateDocument({ ...doc, blocks: [
      { ...table, rowRuns: [[[{ text: "Fixed cell", italic: true }]]] }, ...doc.blocks.slice(1),
    ] })).toBe(false);
  });

  it("checks raw edits and explicit identities before normalization and never records a rejected paste", async () => {
    const before = draft();
    const xml = before.xml;
    for (const source of [
      xml.replace("Fixed cell", "Other"), xml.replace("Duplicate", "Other"),
      xml.replace('id="cover"', 'id="cover" align="center"'), xml.replace('id="cover"', 'id="unknown"'),
      xml.replace('id="body"', 'id="cover"'), xml.replace('id="tail"', 'style="color:red" id="tail"'),
      xml.replace(/.*id="cover".*\n/, ""), xml.replace("Footer", "<b>Footer</b>"), "<od-doc>",
      xml.replace("</od-doc>", '<od-fields><od-field key="constructor">x</od-field></od-fields></od-doc>'),
    ]) expect(state().updateOdDocXml(source)).toBe(false);
    expect(draft()).toEqual(before);
    await vi.advanceTimersByTimeAsync(2000);
    expect(bridge.saveRecoveryDraft).not.toHaveBeenCalled();
    expect(bridge.writeOdFile).not.toHaveBeenCalled();
    expect(state().updateOdDocXml(xml.replace('id="body">Duplicate', 'id="body">Edited'))).toBe(true);
    expect(state().document.blocks[1]).toEqual(doc.blocks[1]);
    expect(state().odDocXml).toContain("Edited");
    state().undo();
    expect(state().odDocXml).toEqual(xml);
  });

  it("fails before publication on missing policy, unknown capability, corruption, or mismatched IDs", async () => {
    const before = draft();
    bridge.loadRecoveryDraft.mockClear();
    for (const invalid of [
      { ...payload, nativeTemplate: undefined }, { ...payload, error: "corrupt" },
      { ...payload, manifest: { ...payload.manifest, requiredCapabilities: ["unknown"] } },
      { ...payload, manifest: { ...payload.manifest, format: "onedoc-document" } },
      { ...payload, document: { ...doc, id: "foreign" } },
      { ...payload, nativeTemplate: { ...writing, writingPolicy: { ...policy, prefixIds: ["missing"] } } },
    ]) {
      bridge.readOdFile.mockResolvedValueOnce(invalid);
      await state().openFileNode(node);
      expect(draft()).toEqual(before);
    }
    expect(bridge.loadRecoveryDraft).not.toHaveBeenCalled();
  });

  it("checks recovery against live disk bytes, document changes and the protected source before publishing", async () => {
    const xml = state().odDocXml;
    const recover = { docId: doc.id, path: node.path, diskRevision: payload.diskRevision, savedAt: doc.updatedAt,
      xml: xml.replace("Body two", "Recovered") };
    useAppStore.setState({ pendingOdRecoveryDraft: recover });
    bridge.readOdFile.mockResolvedValueOnce({ ...payload, diskRevision: "externally-replaced" });
    const before = draft();
    await state().restoreOdRecoveryDraft();
    expect(draft()).toEqual(before);
    useAppStore.setState({ pendingOdRecoveryDraft: { ...recover, xml: recover.xml.replace("Footer", "Altered") } });
    const rejected = draft();
    await state().restoreOdRecoveryDraft();
    expect(draft()).toEqual(rejected);
    useAppStore.setState({ pendingOdRecoveryDraft: recover });
    await state().restoreOdRecoveryDraft();
    expect(state().pendingOdRecoveryDraft).toBeNull();
    expect(state().odDocXml).toContain("Recovered");
    expect(state().undoStack).toHaveLength(1);
  });

  it("pins both revisions for autosave and retains the newer draft on rejection", async () => {
    bridge.writeOdFile.mockRejectedValueOnce(new Error("stale destination"));
    state().updateDocumentField("client", "New");
    const before = draft();
    await vi.advanceTimersByTimeAsync(1600);
    expect(bridge.writeOdFile.mock.calls[0].at(-1)).toEqual({
      expectedDiskRevision: "disk-1", nativeTemplateId: profile.id, nativeTemplateRevision: "tpl", nativeShellHash: "shell",
    });
    expect(draft()).toEqual(before);
    bridge.writeOdFile.mockImplementationOnce(async (_path: string, document: DocDocument) => ({
      ...payload, document, diskRevision: "disk-2", writingTemplate: writing, assetsRemoved: 0, assetsWritten: 0,
      docXml: blocksToOdXml(document.blocks, { fields: document.fields }),
    }));
    expect(await state().saveActiveFile()).toBe(true);
    expect(state().odDiskRevision).toBe("disk-2");
    expect(state().odDocXml).toContain('id="cover"');
    expect(state().activeNativeTemplate?.writingPolicy).toEqual(policy);
    expect(state().updateOdDocXml(state().odDocXml.replace("Footer", "Changed"))).toBe(false);
    expect(state().isDirty).toBe(false);
    bridge.exportDocx.mockResolvedValueOnce("out.docx");
    await state().exportActiveDocx("out.docx");
    expect(bridge.exportDocx.mock.calls[0].at(-1)).toEqual({
      nativeTemplateId: profile.id, nativeTemplateRevision: "tpl", nativeShellHash: "shell",
    });
  });
});

describe("Agent and review contracts for protected writing", () => {
  it("returns structured errors and leaves no history or partial proposal for rejected writes and automatic fixes", async () => {
    const before = draft();
    const tree = await tool("od_tree");
    const expectedRevision = tree.docRevision;
    expect(tree.protectedWriting).toEqual({
      prefixIds: ["fixed", "cover"], suffixIds: ["tail"], editableFieldKeys: ["client"], requiresExpectedRevision: true,
    });
    const read = await tool("od_read");
    expect(read.revision).toBe(expectedRevision);
    expect((await tool("od_search", { query: "Duplicate" })).docRevision).toBe(expectedRevision);
    const denied = [
      await tool("od_edit", { expectedRevision, edits: [
        { oldText: "Body two", newText: "Accepted alone" }, { oldText: "Footer", newText: "Changed" },
      ] }),
      await tool("od_edit", { edits: [{ oldText: "Body two", newText: "Missing revision" }] }),
      await tool("od_write", { expectedRevision, xml: before.xml.replace("Duplicate", "Changed") }),
      await tool("od_write", { expectedRevision, xml: before.xml.replace('id="cover"', 'id="moved"') }),
      await tool("od_write", { expectedRevision, xml: before.xml.replace("</od-doc>",
        '<od-fields><od-field key="other">Unbound</od-field></od-fields></od-doc>') }),
      await tool("update_style_profile", { numberingEnabled: true, styleId: BUILTIN_STYLE_PRESETS[0].id }),
      await tool("lint_document", { autoFix: true }),
    ];
    for (const result of denied) {
      expect(result).toMatchObject({ ok: false, code: "OD_PROTECTED", isError: true });
      expect(result.error).toContain("[OD_PROTECTED]");
    }
    expect(state().applyAgentProposal("Invalid", doc.blocks.slice(1), "Changed", { client: "new" })).toContain("[OD_PROTECTED]");
    expect(draft()).toEqual(before);
    state().undo();
    expect(draft()).toEqual(before);
    expect(bridge.writeOdFile).not.toHaveBeenCalled();
  });

  it("binds revisions to the current document even after undo restores identical source", async () => {
    const { docRevision: expectedRevision } = await tool("od_tree");
    const xml = state().odDocXml;
    state().updateDocumentField("client", "change");
    state().undo();
    expect(state().odDocXml).toBe(xml);
    expect((await tool("od_tree")).docRevision).not.toBe(expectedRevision);
    const before = draft();
    expect(await tool("od_edit", { expectedRevision, edits: [{ oldText: "Body two", newText: "Changed" }] }))
      .toMatchObject({ ok: false, conflict: true, isError: true });
    expect(draft()).toEqual(before);
  });

  it("edits the named duplicate while preserving fixed IDs across partial acceptance and final review", async () => {
    const { docRevision: expectedRevision } = await tool("od_tree");
    const first = await tool("od_edit", { expectedRevision, edits: [
      { oldText: 'id="body">Duplicate', newText: 'id="body">New 1' },
      { oldText: "Body two", newText: "New 2" },
    ] });
    expect(first).toMatchObject({ isError: false, ok: true });
    expect((await tool("od_tree")).docRevision).toBe(first.docRevision);
    const before = draft();
    const rejected = await tool("od_edit", {
      expectedRevision: first.docRevision, edits: [{ oldText: "Fixed cell", newText: "Changed" }],
    });
    expect(rejected).toMatchObject({ isError: true, code: "OD_PROTECTED" });
    expect(draft()).toEqual(before);
    const key = state().pendingDiff!.entries.find(e => e.newBlock?.id === "body")!.key;
    state().acceptDiffEntry(key);
    expect(state().document.blocks[2]).toEqual(p("body", "New 1"));
    expect(state().document.blocks[3]).toEqual(doc.blocks[3]);
    expect(state().pendingDiff).not.toBeNull();
    state().acceptAllDiffs();
    expect(state().document.blocks[3]).toEqual(p("more", "New 2"));
    expect(state().document.blocks[1]).toEqual(doc.blocks[1]);
    expect(state().pendingDiff).toBeNull();
    expect(state().undoStack).toHaveLength(2);
  });

  it("allows a reviewed full write with field changes and new inner-boundary paragraphs", async () => {
    const { docRevision: expectedRevision } = await tool("od_tree");
    const xml = state().odDocXml
      .replace('  <p id="body"', '  <p>Inner start</p>\n  <p id="body"')
      .replace('  <p id="tail"', '  <p>Inner end</p>\n  <p id="tail"')
      .replace("</od-doc>", '<od-fields><od-field key="client">New</od-field></od-fields>\n</od-doc>');
    const response = await tool("od_write", { expectedRevision, xml });
    expect(response).toMatchObject({ ok: true, isError: false });
    expect((await tool("od_tree")).docRevision).toBe(response.docRevision);
    expect(state().document.fields).toBeUndefined();
    state().acceptAllDiffs();
    expect(state().document.fields).toEqual({ client: "New" });
    expect(state().document.blocks).toHaveLength(7);
    expect(state().document.blocks[2]).toMatchObject({ runs: [{ text: "Inner start" }] });
    expect(state().document.blocks[5]).toMatchObject({ runs: [{ text: "Inner end" }] });
    expect(state().odDocXml).toContain('id="tail"');
    state().undo();
    expect(state().document).toEqual(doc);
  });

  it("applies or dismisses title metadata with the corresponding block during partial review", () => {
    const title: DocBlock = { type: "title", id: "body", text: doc.title };
    const blocks = [...doc.blocks];
    blocks[2] = title;
    expect(state().updateDocument({ ...doc, blocks })).toBe(true);
    const suggest = () => {
      const proposal = [...blocks];
      proposal[2] = { ...title, text: "New title" };
      proposal[3] = p("more", "New body");
      expect(state().applyAgentProposal("Title and body", proposal, "New title")).toBeNull();
      return state().pendingDiff!.entries.find(e => e.newBlock?.id === title.id)!.key;
    };
    state().rejectDiffEntry(suggest());
    state().acceptAllDiffs();
    expect(state().document.title).toBe(doc.title);
    expect(state().document.blocks[2]).toEqual(title);
    state().undo();
    state().acceptDiffEntry(suggest());
    state().rejectAllDiffs();
    expect(state().document.title).toBe("New title");
    expect(state().document.blocks[3]).toEqual(blocks[3]);
  });

  it("revalidates stale proposals for single, bulk and tracked acceptance and can dismiss without rollback", async () => {
    expect(state().applyAgentProposal("Change", doc.blocks.map(b => b.id === "more" ? p("more", "Edited") : b),
      "Proposed title", { client: "Proposed value" })).toBeNull();
    const key = state().pendingDiff!.entries.find(e => e.kind === "modified")!.key;
    expect(state().document.title).toBe(doc.title);
    state().updateDocumentField("client", "Human value");
    const before = draft();
    state().acceptDiffEntry(key);
    state().acceptAllDiffs();
    expect(await state().exportActiveRedlineDocx("out.docx")).toBeNull();
    expect(bridge.exportDocxRedline).not.toHaveBeenCalled();
    expect((await tool("od_tree")).code).toBe("OD_PROTECTED");
    expect(draft()).toEqual(before);
    state().rejectAllDiffs();
    expect(draft()).toEqual({ ...before, pending: null });
    expect(state().document.fields).toEqual({ client: "Human value" });
  });

  it("rejects mismatched policy, disk or malicious mixed entries even at the same editor revision", () => {
    state().applyAgentProposal("Body", doc.blocks.map(b => b.id === "more" ? p("more", "Edited") : b));
    const diff = state().pendingDiff!;
    const key = diff.entries.find(e => e.kind === "modified")!.key;
    for (const patch of [
      { odDiskRevision: "disk-2" },
      { activeNativeTemplate: { ...writing, templateRevision: "changed" } },
      { activeNativeTemplate: { ...writing, writingPolicy: { ...policy, editableFieldKeys: ["other"] } } },
      { pendingDiff: { ...diff, proposedFields: { other: "x" } } },
      { pendingDiff: { ...diff, entries: diff.entries.map(e => e.oldBlock?.id === "tail" ?
        { ...e, newBlock: p("tail", "changed") } : e) } },
    ]) {
      useAppStore.setState({ odDiskRevision: "disk-1", activeNativeTemplate: writing, pendingDiff: diff, ...patch });
      const before = draft();
      state().acceptDiffEntry(key);
      state().acceptAllDiffs();
      expect(draft()).toEqual(before);
      expect(state().toast?.text).toContain("[OD_PROTECTED]");
    }
  });

  it("keeps ordinary documents ID-less and writable with existing revision rules", async () => {
    const { requiredCapabilities: _omit, ...manifest } = payload.manifest;
    bridge.readOdFile.mockResolvedValueOnce({
      ...payload, manifest: { ...manifest, format: "onedoc-document" }, nativeTemplate: undefined,
    });
    await state().openFileNode(node);
    expect(state().odDocXml).not.toContain('id="cover"');
    expect(state().replaceAllInDocument("Duplicate", "Both")).toBe(2);
    expect((await tool("od_edit", { edits: [{ oldText: "Fixed cell", newText: "Changed" }] })).isError).toBe(false);
    state().acceptAllDiffs();
    expect(state().odDocXml).toContain("Changed");
  });
});
