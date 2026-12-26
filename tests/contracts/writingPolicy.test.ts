// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writingFieldRows } from "../../src/lib/writingFields";
import { executeTool } from "../../src/lib/agent/toolRegistry";
import { blocksToOdXml, odXmlToBlocks } from "../../src/lib/odxml";
import { FIXED_FORMAT, writingChangeIssue, writingContextIssue, writingRevision } from "../../src/lib/writingPolicy";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../src/presets/stylePresets";
import { useAppStore } from "../../src/store/useAppStore";
import type { DocBlock, DocDocument, OdPackagePayload } from "../../src/types/document";
import type { DotxTemplateEntry, WritingFieldForm, WritingPolicy } from "../../src/types/style";

it("keeps duplicate display names distinct from a literal numbered name", () => {
  const definitions = ["Name","Name","Name（1）"].map((label,i) => ({ label,key:"f_"+String(i).repeat(32) }));
  const occurrences = definitions.map(({key},i) => ({
    key,blockId:"b",occurrenceId:"o_"+String(i).repeat(32),
  }));
  const rows = writingFieldRows({ definitions,occurrences });
  expect(rows.map(r => r.label)).toEqual(["Name（2）","Name（3）","Name（1）"]);
  expect(rows.flatMap(r => r.occurrences)).toEqual(occurrences);
});

const bridge = vi.hoisted(() => ({
  readOdFile: vi.fn(), writeOdFile: vi.fn(), loadRecoveryDraft: vi.fn(),
  clearRecoveryDraft: vi.fn(), saveRecoveryDraft: vi.fn(), checkInstalledFonts: vi.fn(),
  exportDocx: vi.fn(), exportDocxRedline: vi.fn(), exportPdf: vi.fn(),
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
      await tool("od_edit", { summary: "Edit body and footer", expectedRevision, edits: [
        { oldText: "Body two", newText: "Accepted alone" }, { oldText: "Footer", newText: "Changed" },
      ] }),
      await tool("od_edit", { summary: "Edit body", edits: [{ oldText: "Body two", newText: "Missing revision" }] }),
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
    expect(await tool("od_edit", { summary: "Edit body", expectedRevision, edits: [{ oldText: "Body two", newText: "Changed" }] }))
      .toMatchObject({ ok: false, conflict: true, isError: true });
    expect(draft()).toEqual(before);
  });

  it("edits the named duplicate while preserving fixed IDs across partial acceptance and final review", async () => {
    const { docRevision: expectedRevision } = await tool("od_tree");
    const first = await tool("od_edit", { summary: "Edit two paragraphs", expectedRevision, edits: [
      { oldText: 'id="body">Duplicate', newText: 'id="body">New 1' },
      { oldText: "Body two", newText: "New 2" },
    ] });
    expect(first).toMatchObject({ isError: false, ok: true });
    expect((await tool("od_tree")).docRevision).toBe(first.docRevision);
    const before = draft();
    const rejected = await tool("od_edit", {
      summary: "Change fixed cell",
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
    expect((await tool("od_edit", { summary: "Change cell", edits: [{ oldText: "Fixed cell", newText: "Changed" }] })).isError).toBe(false);
    state().acceptAllDiffs();
    expect(state().odDocXml).toContain("Changed");
  });
});

describe("detached inline field references", () => {
  const key = "f_" + "a".repeat(32);
  const other = "f_" + "b".repeat(32);
  const [first, second, third] = ["1", "2", "3"].map(n => "o_" + n.repeat(32));
  const marker = (fieldRef: string) => ({ text: "\ufffc", fieldRef });
  const form: WritingFieldForm = {
    definitions: [{ key, label: "姓名" }, { key: other, label: "姓名" }],
    occurrences: [
      { key, occurrenceId: first, blockId: "cover" },
      { key, occurrenceId: second, blockId: "table", cell: { row: 1, col: 1 } },
      { key: other, occurrenceId: third, blockId: "body" },
    ],
  };
  const table: Extract<DocBlock, { type: "table" }> = {
    type: "table", id: "table", grid: { cells: [{ row: 0, col: 0, rowSpan: 2 }] },
    headers: ["Author", "Name"], rows: [["", "\ufffc"]], rowRuns: [[[], [marker(second)]]],
  };
  const marked = { ...marker(third), bold: true, color: "#000000", typography: { sizeHalfPt: 23 } };
  const body: Extract<DocBlock, { type: "paragraph" }> = {
    type: "paragraph", id: "body", runs: [{ text: "left" }, marked, { text: "right" }],
  };
  const guarded: DocDocument = {
    ...doc, fields: { [other]: "Initial" },
    blocks: [
      { type: "paragraph", id: "cover", runs: [{ text: "{{room}}\ufffc" }, marker(first)] },
      table, body,
    ],
  };
  const boundPolicy: WritingPolicy = {
    ...policy, prefixIds: [], suffixIds: [], editableFieldKeys: [key, other, "client"], form,
  };
  const guardedPayload = {
    ...payload, manifest: { ...payload.manifest, requiredCapabilities: ["inline-fields-v1"] },
    document: guarded, nativeTemplate: { ...writing, writingPolicy: boundPolicy },
    docXml: blocksToOdXml(guarded.blocks, { fields: guarded.fields }),
  };
  beforeEach(async () => {
    bridge.readOdFile.mockResolvedValue(guardedPayload);
    await state().openFileNode(node);
    expect(state().document).toEqual(guarded);
  });

  it("never prints a live review as the accepted PDF when native engines cannot print a form", async () => {
    bridge.exportPdf.mockResolvedValue({ ok:false, fallbackPrint:true, message:"engine unavailable" });
    const nonce = state().printRequestedNonce;
    const print = vi.spyOn(window,"print").mockImplementation(() => {});
    try {
      const result = await state().exportActivePdf("C:/ws/out.pdf");
      expect(bridge.exportPdf).toHaveBeenCalledOnce();
      expect(result?.ok).toBe(false);
      expect(result?.fallbackPrint).toBeUndefined();
      expect(result?.message).toContain("填写项");
      expect(state().printRequestedNonce).toBe(nonce);
      await vi.advanceTimersByTimeAsync(80);
      expect(print).not.toHaveBeenCalled();
    } finally {
      print.mockRestore();
    }
  });

  it("roundtrips a styled body and plain grid reference without fixed edges and preserves editable neighbors", () => {
    const xml = state().odDocXml;
    expect(xml).toContain('{{room}}\ufffc<od-ref id="' + first + '"/>');
    expect(xml).toContain('<td><od-ref id="' + second + '"/></td>');
    expect(xml).toContain('color="#000000"');
    expect(odXmlToBlocks(xml).error).toContain("[OD_PROTECTED]");
    const options = { profile, protectedSource: { policy: boundPolicy, blocks: guarded.blocks } };
    const normalized = odXmlToBlocks(xml, options).normalizedXml;
    expect(odXmlToBlocks(normalized, options).blocks).toEqual(guarded.blocks);
    expect(state().updateOdDocXml(xml.replace("left", "before").replace("right", "after"))).toBe(true);
    expect(state().document.blocks).toEqual([
      guarded.blocks[0], table, { ...body, runs: [{ text: "before" }, marked, { text: "after" }] },
    ]);
    expect(state().replaceAllInDocument("\ufffc", "literal")).toBe(1);
    expect(state().odDocXml).toContain('{{room}}literal<od-ref id="' + first + '"/>');
    expect(state().replaceAllInDocument("before", "revised")).toBe(1);
    state().updateDocumentField(key, "New");
    expect(state().document.fields).toEqual({ [key]: "New", [other]: "Initial" });
    state().updateDocumentField(other, "");
    expect(state().document.fields).toEqual({ [key]: "New" });
    state().updateDocumentField("client", "Loose value");
    expect(state().document.fields?.client).toBe("Loose value");
  });

  it("retains the entire host formatting through a field-only Agent review and source edit", async () => {
    const dark = cloneStyleProfile(profile);
    dark.typography.body.align = "left";
    for (const role of ["body", "tableCell", "tableHeader"] as const) dark.typography[role].color = "#123456";
    const blocks: DocBlock[] = [
      guarded.blocks[0],
      {
        ...table, rows: [["", "ID: \ufffc"]],
        headerRuns: [[{ text: "Author", color: "#111111" }], [{ text: "Name", color: "#123456" }]],
        rowRuns: [[[], [{ text: "ID: ", color: "#333333" }, marker(second)]]],
      },
      {
        ...body, align: "left", indent: false,
        runs: [{ text: "Name: ", color: "#222222" }, marked, { text: " Jr.", color: "#123456", italic: true }],
      },
    ];
    bridge.readOdFile.mockResolvedValueOnce({
      ...guardedPayload, templateSnapshot: dark, nativeTemplate: { ...guardedPayload.nativeTemplate, profile: dark },
      document: { ...guarded, blocks }, docXml: blocksToOdXml(blocks, { fields: guarded.fields }),
    });
    await state().openFileNode(node);
    const { docRevision: expectedRevision } = await tool("od_tree");
    const proposal = await tool("od_edit", { summary: "Fill field", expectedRevision, edits: [
      { oldText: "Initial", newText: "Filled" },
    ] });
    expect(proposal).toMatchObject({ ok: true, isError: false });
    expect(state().pendingDiff?.proposedBlocks).toStrictEqual(blocks);
    expect(state().pendingDiff?.entries.every(entry => entry.kind === "unchanged")).toBe(true);
    state().acceptAllDiffs();
    expect(state().document.fields).toEqual({ [other]: "Filled" });
    expect(state().document.blocks).toStrictEqual(blocks);
    const xml = state().odDocXml;
    expect(xml).toContain('color="#222222"');
    expect(xml).toContain('align="left"');
    expect(xml).toContain('color="#111111"');
    expect(xml).toContain('color="#333333"');
    expect(state().updateOdDocXml(xml.replace("Filled", "Via source"))).toBe(true);
    expect(state().document.fields).toEqual({ [other]: "Via source" });
    expect(state().document.blocks).toStrictEqual(blocks);
  });

  it("requires exactly the declared capabilities, bindings, valid origins and detached definitions", () => {
    const issue = (next: WritingPolicy, requiredCapabilities = ["inline-fields-v1"]) =>
      writingContextIssue({ ...state(), activeNativeTemplate: { ...writing, writingPolicy: next },
        odManifest: { ...payload.manifest, requiredCapabilities } });
    expect(issue(boundPolicy)).toBeNull();
    expect(issue(boundPolicy, ["fixed-edges-v1"])).toContain("[OD_PROTECTED]");
    const fixed = { ...boundPolicy, prefixIds: ["cover"] };
    expect(issue(fixed)).toContain("[OD_PROTECTED]");
    expect(issue(fixed, ["fixed-edges-v1", "inline-fields-v1"])).toBeNull();
    const { definitions, occurrences } = form;
    for (const invalid of [
      { ...form, definitions: [definitions[0], definitions[0]] },
      { ...form, definitions: [{ ...definitions[0], initial: "proof" }, definitions[1]] },
      { ...form, definitions: [{ ...definitions[0], label: "bad\u2028label" }, definitions[1]] },
      { ...form, occurrences: [occurrences[0], ...occurrences] },
      { ...form, occurrences: [occurrences[0], { ...occurrences[1], cell: { row: 1, col: 0 } }, occurrences[2]] },
      { ...form, occurrences: [occurrences[0], occurrences[1], { ...occurrences[2], start: 0 }] },
      { ...form, occurrences: occurrences.slice(0, 2) },
      { ...form, occurrences: [...occurrences].reverse() },
    ]) expect(issue({ ...boundPolicy, form: invalid })).toContain("[OD_PROTECTED]");
    const before = draft();
    state().updateDocumentField(key, "\u0081");
    state().updateDocumentField(key, "A\u2028B");
    expect(draft()).toEqual(before);
  });

  it("refuses raw, AST and Agent marker substitution, duplication, relocation and formatting changes", async () => {
    const before = draft();
    const xml = before.xml;
    const ref = '<od-ref id="' + third + '"/>';
    for (const next of [
      xml.replace(ref, ""), xml.replace(ref, "\ufffc"), xml.replace(ref, ref + ref),
      xml.replace(ref, "<i>" + ref + "</i>"), xml.replace('color="#000000"', 'color="#111111"'),
      xml.replace(ref, '<od-ref id="' + third + '" id="' + third + '"/>'),
      xml.replace(ref, '<od-ref id="' + third + '"></od-ref>'),
      xml.replace('id="body"', 'id="moved"'), xml.replace(third, first), xml.replace(ref, "{{name}}"),
      xml.replace('id="body"', 'id="moved" id="body"'), xml.replace('id="body"', 'id=" body "'),
      xml.replace('key="' + other + '"', 'key="unbound" key="' + other + '"'),
      xml.replace("Author", "<od-ref/>"), xml.replace("</od-doc>", "<h1>" + ref + "</h1></od-doc>"),
    ]) expect(state().updateOdDocXml(next)).toBe(false);
    for (const changed of [
      { ...body, runs: [marker(third)] }, { ...body, runs: [...body.runs, marker(first)] },
      { ...body, runs: [{ ...marked, text: "name" }] },
      { ...body, runs: [{ ...marked, math: "omml" as const }] },
    ]) expect(state().updateDocument({ ...guarded, blocks: [guarded.blocks[0], table, changed] })).toBe(false);
    for (const changed of [
      { ...table, grid: undefined }, { ...table, caption: "title" }, { ...table, rows: [["", "bad"]] },
    ]) expect(state().updateDocument({ ...guarded, blocks: [guarded.blocks[0], changed, body] })).toBe(false);
    const tree = await tool("od_tree");
    expect(tree.protectedWriting.form).toEqual(form);
    const proposal = await tool("od_edit", { summary: "Remove reference", expectedRevision: tree.docRevision, edits: [
      { oldText: "Initial", newText: "Mixed" }, { oldText: ref, newText: "" },
    ] });
    expect(proposal).toMatchObject({ isError: true, code: "OD_PROTECTED" });
    expect(draft()).toEqual(before);
  });

  it("keeps submitted values in review, preserving the bound baseline and rejecting stale Agent edits", async () => {
    const tree = await tool("od_tree");
    const xml = state().odDocXml.replace("Initial", "Proposed").replace("left", "Revised");
    const response = await tool("od_write", { expectedRevision: tree.docRevision, xml });
    expect(response).toMatchObject({ ok: true, isError: false });
    expect(state().document).toEqual(guarded);
    expect(state().pendingDiff?.proposedFields).toEqual({ [other]: "Proposed" });
    state().acceptAllDiffs();
    expect(state().document.fields).toEqual({ [other]: "Proposed" });
    expect(state().odDocXml).toContain("Revised");
    state().undo();
    expect(state().document).toEqual(guarded);
    expect(await tool("od_write", { expectedRevision: tree.docRevision, xml }))
      .toMatchObject({ conflict: true, isError: true });
  });
});

describe("fixed form cell policy", () => {
  const key = "f_" + "a".repeat(32);
  const other = "f_" + "b".repeat(32);
  const first = "o_" + "1".repeat(32);
  const last = "o_" + "2".repeat(32);
  const form: WritingFieldForm = {
    definitions:[{ key,label:"Site" },{ key:other,label:"Details" }],
    occurrences:[
      { key,occurrenceId:first,blockId:"fixed",cell:{ row:1,col:1 } },
      { key:other,occurrenceId:last,blockId:"fixed",cell:{ row:2,col:1 } },
    ],
  };
  const fixed: Extract<DocBlock,{ type:"table" }> = {
    id:"fixed", type:"table", headers:["Label","Name","Notes"],
    rows:[["Place","\ufffc",""],["Summary","Before\n\n\ufffc",""]],
    rowRuns:[
      [[{ text:"Place" }],[{ text:"\ufffc",fieldRef:first }],[]],
      [[{ text:"Summary" }],[{ text:"Before\n\n" },{ text:"\ufffc",fieldRef:last,bold:true }],[]],
    ],
    grid:{ cells:[{ row:1,col:1,colSpan:2 }, { row:2,col:1,colSpan:2,paragraphs:true }] },
  };
  const guarded: DocDocument = { ...doc, blocks:[fixed,...doc.blocks.slice(1)], fields:{ [key]:"Initial" } };
  const plan: WritingPolicy = { ...policy, editableFieldKeys:[key,other],form };
  const data = {
    ...payload, document:guarded,nativeTemplate:{ ...writing,writingPolicy:plan },
    manifest:{ ...payload.manifest, requiredCapabilities:["fixed-edges-v1","inline-fields-v1"] },
    docXml:blocksToOdXml(guarded.blocks,{ fields:guarded.fields }),
  };
  beforeEach(async () => {
    bridge.readOdFile.mockResolvedValue(data);
    await state().openFileNode(node);
    expect(state().document).toEqual(guarded);
    expect(writingContextIssue(state())).toBeNull();
  });

  it("roundtrips typed runs with blank paragraphs and rejects a mutable multi-paragraph host", () => {
    const options = { profile,protectedSource:{ policy:plan,blocks:guarded.blocks } };
    const original = state().odDocXml;
    expect(original).toContain("<p>Before</p><p></p>");
    const parsed = odXmlToBlocks(original,options);
    expect(parsed.error).toBeUndefined();
    expect(parsed.normalizedXml).toBe(original);
    expect(writingContextIssue({ ...state(), activeNativeTemplate:{
      ...writing,writingPolicy:{ ...plan,prefixIds:[] },
    } })).toContain("[OD_PROTECTED]");
    const value = "段".repeat(4096);
    state().updateDocumentField(other,value);
    expect(state().document.fields?.[other]).toBe(value);
    expect(state().document.blocks).toEqual(guarded.blocks);
    expect(state().odDocXml).toContain("<p>Before</p><p></p>");
    state().undo();
    expect(state().document.fields).toEqual(guarded.fields);
    state().redo();
    expect(state().document.fields?.[other]).toBe(value);
  });

  it("rejects combined writer and Agent mutations of labels, locked neighbors, styles, paragraphs or grid", async () => {
    const tree = await tool("od_tree");
    const before = draft();
    for (const value of ["x\ty", "x\ny", "x".repeat(4097)]) state().updateDocumentField(other,value);
    for (const [oldText,newText] of [
      ["Place","Moved"], ["Before","After"], ["<p></p>","<p>Added</p>"],
      ['colspan="2"','colspan="1"'], ['<b><od-ref id="'+last+'"/></b>','<od-ref id="'+last+'"/>'],
    ]) {
      expect(before.xml).toContain(oldText);
      const xml = before.xml.replace("Initial","Changed").replace(oldText,newText);
      expect(state().updateOdDocXml(xml)).toBe(false);
      expect(await tool("od_write",{ expectedRevision:tree.docRevision,xml }))
        .toMatchObject({ isError:true });
      expect(draft()).toEqual(before);
    }
    const next = { ...fixed,headers:["Forged","Name","Notes"] };
    expect(state().updateDocument({ ...guarded,blocks:[next,...guarded.blocks.slice(1)],fields:{[key]:"Changed"} })).toBe(false);
    expect(draft()).toEqual(before);
    expect(await tool("od_write",{ expectedRevision:tree.docRevision,xml:before.xml.replace("Initial","Accepted") }))
      .toMatchObject({ ok:true,isError:false });
    expect(state().pendingDiff?.proposedFields).toEqual({ [key]:"Accepted" });
    expect(state().document).toEqual(guarded);
  });

  const repeat = {
    ...data,
    nativeTemplate:{ ...writing,writingPolicy:{ ...plan,form:{ ...form,repeatRows:[
      { blockId:"fixed",patternRow:1,beforeRow:2,occurrenceIds:[first] },
    ] } } },
    manifest:{ ...data.manifest, requiredCapabilities:[...data.manifest.requiredCapabilities,"repeat-rows-v1"] },
  };
  const table = () => state().document.blocks[0] as typeof fixed;
  const revision = () => writingRevision(state())!;
  const append = { type:"append",blockId:"fixed" } as const;
  const cell = (rowId:string,value:string) => ({ type:"value",blockId:"fixed",rowId,key,value } as const);

  it("appends distinct blank rows, saves, reopens and protects the stored instances during recovery", async () => {
    bridge.readOdFile.mockResolvedValue(repeat);
    await state().openFileNode(node);
    const stale = revision();
    expect(state().editRepeatRow(stale,append)).toBe(true);
    const id = table().grid!.repeatRows![0].id;
    expect(id).toMatch(/^r_[a-f0-9]{32}$/);
    expect(table().grid!.repeatRows).toEqual([{ id,values:{} }]);
    expect(state().editRepeatRow(stale,append)).toBe(false);
    expect(state().editRepeatRow(revision(),cell(id,"Hi"))).toBe(true);
    expect(state().editRepeatRow(revision(),cell(id,"A&B's"))).toBe(true);
    expect(state().editRepeatRow(revision(),append)).toBe(true);
    const next = table().grid!.repeatRows![1].id;
    expect(next).not.toBe(id);
    state().undo();
    expect(table().grid!.repeatRows).toEqual([{ id,values:{ [key]:"A&B's" } }]);
    state().undo();
    expect(table().grid!.repeatRows).toEqual([{ id,values:{} }]);
    state().undo();
    expect(table()).toEqual(fixed);
    state().redo(); state().redo(); state().redo();
    expect(state().editRepeatRow(revision(),cell(next,"Second"))).toBe(true);
    const rows = [{ id,values:{ [key]:"A&B's" } },{ id:next,values:{ [key]:"Second" } }];
    expect(table()).toEqual({ ...fixed,grid:{ ...fixed.grid,repeatRows:rows } });
    expect(state().document.fields).toEqual(guarded.fields);
    expect(state().odDocXml).toContain("A&amp;B&apos;s");
    const document = state().document;
    const saved = { ...repeat,document,diskRevision:"disk-2",docXml:blocksToOdXml(document.blocks,{ fields:document.fields }) };
    bridge.writeOdFile.mockResolvedValueOnce({ ...saved,writingTemplate:saved.nativeTemplate,assetsRemoved:0,assetsWritten:0 });
    expect(await state().saveActiveFile()).toBe(true);
    expect(bridge.writeOdFile.mock.calls[0][1].blocks[0].grid.repeatRows).toEqual(rows);
    bridge.readOdFile.mockResolvedValue(saved);
    await state().openFileNode(node);
    expect(table().grid!.repeatRows).toEqual(rows);
    expect(bridge.saveRecoveryDraft).not.toHaveBeenCalled();
    const recover = { docId:doc.id,path:node.path,diskRevision:saved.diskRevision,savedAt:doc.updatedAt,
      xml:state().odDocXml.replace("Body two","Recovered") };
    useAppStore.setState({ pendingOdRecoveryDraft:{ ...recover,xml:recover.xml.replace(next,id) } });
    const before = draft();
    await state().restoreOdRecoveryDraft();
    expect(draft()).toEqual(before);
    useAppStore.setState({ pendingOdRecoveryDraft:recover });
    await state().restoreOdRecoveryDraft();
    expect(state().odDocXml).toContain("Recovered");
    expect(table().grid!.repeatRows).toEqual(rows);
  });

  it("checks escaped XML bytes before creating a row history entry", async () => {
    const body = p("body","字".repeat(Math.floor((20*1024*1024 - 10_000)/3)));
    const blocks = guarded.blocks.map(b => b.id === "body" ? body : b);
    bridge.readOdFile.mockResolvedValue({ ...repeat,document:{ ...guarded,blocks },
      docXml:blocksToOdXml(blocks,{ fields:guarded.fields }) });
    await state().openFileNode(node);
    expect(state().editRepeatRow(revision(),append)).toBe(true);
    const id = table().grid!.repeatRows![0].id;
    const before = draft();
    expect(state().editRepeatRow(revision(),cell(id,"&".repeat(4096)))).toBe(false);
    expect(state().toast?.text).toContain("20 MiB");
    expect(draft()).toEqual(before);
    state().undo();
    expect(table()).toEqual(fixed);
  });

  it("rejects unapproved actions, arbitrary source, Agent and typed replacements atomically", async () => {
    expect(state().editRepeatRow(revision(),append)).toBe(false);
    bridge.readOdFile.mockResolvedValue(repeat);
    await state().openFileNode(node);
    expect(writingContextIssue({ ...state(),odManifest:data.manifest })).toContain("[OD_PROTECTED]");
    expect(state().editRepeatRow(revision(),append)).toBe(true);
    const id = table().grid!.repeatRows![0].id;
    expect(state().editRepeatRow(revision(),cell(id,"Visible"))).toBe(true);
    const tree = await tool("od_tree");
    const before = draft();
    for (const op of [cell(id,"X\tY"),cell(id,"X\nY"),cell(id,"A".repeat(4097)),cell("missing","X"),
      { ...cell(id,"X"),key:other },{ ...append,blockId:"tail" },{ ...append,values:{ [key]:"X" } }]) {
      expect(state().editRepeatRow(revision(),op)).toBe(false);
    }
    for (const xml of [before.xml.replace("Visible","Forged"),before.xml.replace(id,"r_"+"9".repeat(32)),
      before.xml.replace(/ data-repeat-rows="[^"]+"/,""),before.xml.replace("Summary","Changed")]) {
      expect(state().updateOdDocXml(xml)).toBe(false);
      expect(await tool("od_write",{ expectedRevision:tree.docRevision,xml })).toMatchObject({ isError:true });
    }
    const forged = { ...fixed,grid:{ ...fixed.grid,repeatRows:[{ id,values:{} }] } };
    expect(state().updateDocument({ ...before.doc,blocks:[forged,...before.doc.blocks.slice(1)] })).toBe(false);
    expect(draft()).toEqual(before);
    expect(await tool("od_write",{ expectedRevision:tree.docRevision,xml:before.xml.replace("Body two","Accepted") }))
      .toMatchObject({ ok:true,isError:false });
    expect(state().editRepeatRow(revision(),append)).toBe(false);
  });
});
