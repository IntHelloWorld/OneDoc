// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildOdPreviewCacheKey } from "../../lib/odPreviewController";
import { cloneStyleProfile, BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import type { DocDocument } from "../../types/document";
import type { DotxTemplateEntry, StudioTemplateSaveRequest, TemplateReloadDiff } from "../../types/style";
import { useAppStore } from "../useAppStore";

const bridge = vi.hoisted(() => ({
  saveStudioTemplate: vi.fn(),
  reloadDotxEditCopy: vi.fn(),
  commitDotxUpgrade: vi.fn(),
  importDotxTemplate: vi.fn(),
  listDotxTemplates: vi.fn(),
  pickWorkspaceFolder: vi.fn(),
  writeOdFile: vi.fn(),
  readOdFile: vi.fn(),
  loadRecoveryDraft: vi.fn(),
  saveRecoveryDraft: vi.fn(),
  clearRecoveryDraft: vi.fn(),
  pickSaveDocxPath: vi.fn(),
  pickSavePdfPath: vi.fn(),
  exportDocx: vi.fn(),
  exportPdf: vi.fn(),
  exportDocxRedline: vi.fn(),
}));

vi.mock("../../lib/tauri", async importOriginal => ({
  ...await importOriginal<typeof import("../../lib/tauri")>(),
  ...bridge,
  isTauriRuntime: () => true,
  scanWorkspace: async () => [{ path: "C:/ws/a.od", name: "a.od", kind: "od", isDir: false }],
}));

const initial = useAppStore.getState();
const launch = { mode: "tune_active_doc" } as const;
const store = useAppStore.getState;

function entry(revision: string): DotxTemplateEntry {
  const profile = { ...cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]), name: revision, id: "tpl-delivery" };
  return {
    id: profile.id, name: profile.name, description: "", category: "custom", profile,
    templateRevision: revision, shellHash: "shell-" + revision, sourceKind: "external_dotx",
    fields: [{ key: "year", label: "Issue year", sourceKind: "manual", required: true, locations: ["suffixBody"] }],
    roleMap: { body: "Normal" }, fonts: [], warnings: [],
    slotMeta: { kind: "userSelectedRange", hasPrefix: true, hasSuffix: true, slotSectionIndex: 0 },
    doubleNumbering: { recommendedChoice: "suppress", hasNativeHeadingNumbering: true,
      affectedRoles: [], summary: "" },
  };
}

const original = entry("first");
const saved = entry("saved");
const master = { ...original, sourceKind: "direct_master", templateRevision: "master" };
const writing = { ...original, sourceKind: "direct_writing", templateRevision: "writing" };
const node = { name: "b.od", path: "C:/ws/b.od", relativePath: "b.od", isDir: false, kind: "od" } as const;
const session = {
  sessionId: "copy", templateId: original.id, templateName: original.name,
  baseShellHash: original.shellHash, editCopyPath: "C:/ws/copy.dotx",
  initialFileSha256: "original", initialMtimeMs: 1,
};
const diff: TemplateReloadDiff = {
  sessionId: session.sessionId, templateId: original.id, baseShellHash: original.shellHash,
  candidateToken: "candidate", candidateShellHash: saved.shellHash, candidateEntry: saved,
  prefixChanged: true, suffixChanged: false, styleChanged: false, styleDiffSummary: [],
  fieldDiff: { added: [], removed: [], modified: [], affectedFilledKeys: [] },
  skeletonChanged: false, snippetsChanged: false, warnings: [],
};
const request: StudioTemplateSaveRequest = {
  templateId: original.id, expectedRevision: original.templateRevision,
  name: saved.name, category: "custom", effectiveProfile: saved.profile,
  applyToLibrary: true, upgradeCurrentDocument: true, activeOdPath: "C:/ws/a.od",
};

beforeEach(() => {
  vi.resetAllMocks();
  useAppStore.setState({
    ...initial, activeFileKind: "od", activeFilePath: "C:/ws/a.od", activeFileName: "a.od",
    workspacePath: "C:/ws", document: { ...initial.document, id: "a", styleProfileId: original.id },
    activeNativeTemplate: original, templateSnapshot: original.profile, effectiveStyle: original.profile,
    activeStyleId: original.id, dotxTemplates: [original], isDirty: false,
  }, true);
  store().openTemplateStudio(launch);
  bridge.saveStudioTemplate.mockResolvedValue({
    entry: saved, appliedToLibrary: true, upgradedCurrentDocument: true,
    warnings: [], headerFooterLocked: false, splitRoles: [],
  });
  bridge.writeOdFile.mockImplementation(async (path: string, document: DocDocument) => ({
    path, document, manifest: {}, assets: {}, warnings: [],
  }));
});

describe("Direct masters and writing snapshots", () => {
  it("keeps native fixed edges pinned through edits, Agent review, undo and save", async () => {
    const native: DotxTemplateEntry = { ...writing, fields: undefined,
      slotMeta:{ kind:"bodyTag",hasPrefix:true,hasSuffix:true,slotSectionIndex:0,
        prefixFlow:"inlineFlow",suffixFlow:"inlineFlow" } };
    const manifest = { format:"onedoc-protected-document",schemaVersion:1,docId:"a",title:"A",
      requiredCapabilities:["native-slot-v1"],
      templateId:native.id,templateName:native.name,templateHash:"style",updatedAt:"today" };
    const paragraph = (text: string) => ({ type:"paragraph" as const,id:"draft",runs:[{text}] });
    const doc = { ...store().document,blocks:[paragraph("Editable")] };
    useAppStore.setState({
      document:doc, activeNativeTemplate:native, odManifest:manifest, odDiskRevision:"disk",
      dotxTemplates:[], autoSaveEnabled:false, styleStudioOpen:false,
    });
    const preset = BUILTIN_STYLE_PRESETS[0];
    expect(store().switchDocumentTemplate(preset.id)).toBe(false);
    expect(store().applyStyleToCurrentDoc(preset)).toBe(false);
    expect(store().pendingClearDotxOnSave).toBe(false);
    expect(store().activeNativeTemplate).toBe(native);
    const section = { type:"section_break" as const,id:"split" };
    expect(store().updateDocument({ ...doc,blocks:[...doc.blocks,section] })).toBe(false);
    expect(store().applyAgentProposal("Invalid", [paragraph("Edited"),section])).toContain("OD_PROTECTED");
    expect(store().pendingDiff).toBeNull();
    expect(store().applyAgentProposal("Update", [paragraph("Proposed")])).toBeNull();
    store().acceptAllDiffs();
    expect(store().odDocXml).toContain("Proposed");
    expect(store().odDocXml).not.toContain('id="draft"');
    await store().undo();
    expect(store().odDocXml).toContain("Editable");
    expect(store().updateOdDocXml(store().odDocXml.replace("Editable","Edited"))).toBe(true);
    bridge.writeOdFile.mockImplementationOnce(async (path: string, document: DocDocument) => ({
      path, document, manifest, assets:{}, warnings:[], writingTemplate:native, diskRevision:"saved",
      docXml:store().odDocXml,
    }));
    expect(await store().saveActiveFile()).toBe(true);
    expect(bridge.writeOdFile.mock.calls[0][7]).toMatchObject({
      expectedDiskRevision:"disk", nativeTemplateId:native.id, nativeShellHash:native.shellHash,
      nativeTemplateRevision:native.templateRevision,
    });
    expect(store().odDiskRevision).toBe("saved");
    expect(store().activeNativeTemplate).toBe(native);
  });

  it("rejects either missing side of the native-slot binding before recovery", async () => {
    const native = { ...writing,slotMeta:{kind:"bodyTag",hasPrefix:true,hasSuffix:true,slotSectionIndex:0} };
    const manifest = { format:"onedoc-protected-document",schemaVersion:1,docId:"a",templateId:native.id,
      requiredCapabilities:["native-slot-v1"] };
    for (const broken of [
      { manifest },
      { manifest, nativeTemplate:writing },
      { manifest:{ ...manifest,requiredCapabilities:["native-slot-v1","inline-fields-v1"] },nativeTemplate:native },
      { manifest:{ ...manifest,format:"onedoc-document",requiredCapabilities:undefined },nativeTemplate:native },
    ]) {
      bridge.readOdFile.mockResolvedValueOnce({ path:node.path,document:store().document,docXml:store().odDocXml,
        templateSnapshot:native.profile,diskRevision:"disk",docOverrides:{},assets:{},warnings:[],...broken });
      await store().openFileNode(node);
      expect(store().activeNativeTemplate).toBe(original);
      expect(bridge.loadRecoveryDraft).not.toHaveBeenCalled();
    }
  });

  it("allows changing a style-only writing snapshot and a legacy body tag", () => {
    for (const template of [
      { ...original,slotMeta:{ kind:"bodyTag" as const,hasPrefix:true,hasSuffix:false,slotSectionIndex:0 } },
      { ...writing,slotMeta:{ kind:"styleOnly" as const,hasPrefix:false,hasSuffix:false,slotSectionIndex:0 } },
    ]) {
      useAppStore.setState({activeNativeTemplate:template,autoSaveEnabled:false});
      expect(store().switchDocumentTemplate(BUILTIN_STYLE_PRESETS[0].id)).toBe(true);
      expect(store().pendingClearDotxOnSave).toBe(true);
    }
  });

  it("publishes only the native writing projection through the first change, undo and recovery", async () => {
    const library = {
      ...master, templateRevision: "authoring", exampleCount: 2,
      doubleNumbering: {
        ...master.doubleNumbering!, summary: "PRIVATE_REPORT", sampleExpectedHeading: "PRIVATE_HEADING",
      },
    };
    useAppStore.setState({
      dotxTemplates: [library], autoSaveEnabled: false,
      odAssets: { "assets/PRIVATE_OLD.png": "data:private" },
      undoStack: [{ ...store().document, title: "PRIVATE_HISTORY" }],
    });
    const old = store().document;
    const activation: string[] = [];
    const unsubscribe = useAppStore.subscribe(s => {
      if (s.document === old && s.activeFilePath === "C:/ws/a.od") return;
      activation.push(JSON.stringify([
        s.document, s.odDocXml, s.odAssets, s.odManifest, s.activeNativeTemplate,
        s.undoStack, s.redoStack, s.pendingDiff, s.pendingOdRecoveryDraft, s.odCorruptError,
      ]));
    });
    try {
      bridge.writeOdFile.mockImplementationOnce(async (path: string, draft: DocDocument) => {
        expect(draft.blocks).toEqual([]);
        expect(draft.fields).toBeUndefined();
        expect(activation).toEqual([]);
        return {
          path, manifest: { docId: draft.id }, diskRevision: "live-disk", writingTemplate: writing,
          assets: { "assets/kept.png": "data:live" }, warnings: [],
          document: {
            ...draft, blocks: [
              { type: "paragraph", id: "body", runs: [{ text: "Writing text" }] },
              { type: "image", id: "image", src: "assets/kept.png" },
            ],
          },
        };
      });
      expect(await store().createNewDocumentFile("draft", "od", { nativeEntry: library })).toBe(true);
      expect(JSON.stringify(bridge.writeOdFile.mock.calls)).not.toContain("PRIVATE");
      expect(activation.length).toBeGreaterThan(0);
      expect(store().activeNativeTemplate).toBe(writing);
      expect(store().undoStack).toEqual([]);
      expect(store().odAssets).toEqual({ "assets/kept.png": "data:live" });
      const xml = store().odDocXml;
      expect(xml).toContain("Writing text");
      expect(store().updateOdDocXml(xml.replace("Writing text", "New text"))).toBe(true);
      expect(store().undoStack).toHaveLength(1);
      await store().undo();
      expect(store().odDocXml).toContain("Writing text");
      const broken = store().odDocXml.slice(0, -4);
      expect(store().updateOdDocXml(broken)).toBe(false);
      store().flushOdRecoveryDraft();
      await vi.waitFor(() => expect(bridge.saveRecoveryDraft).toHaveBeenCalledWith(expect.objectContaining({
        xml: broken, docId: store().document.id, diskRevision: "live-disk",
      })));
      expect(JSON.stringify(bridge.saveRecoveryDraft.mock.calls)).not.toContain("PRIVATE");
      expect(activation.join("")).not.toContain("PRIVATE");
    } finally {
      unsubscribe();
    }
  });

  it("keeps a writing snapshot independent on reopen, same-hash reimport and upgrade", async () => {
    useAppStore.setState({ dotxTemplates: [master] });
    bridge.readOdFile.mockResolvedValue({
      path: node.path, document: { ...store().document, id: "b" }, docXml: store().odDocXml,
      templateSnapshot: original.profile, nativeTemplate: writing, diskRevision: "disk",
      manifest: { docId: "b" }, assets: {}, warnings: [],
    });
    await store().openFileNode(node);
    expect(store().activeNativeTemplate).toBe(writing);
    expect(store().odDiskRevision).toBe("disk");
    const replacement = { ...master, templateRevision: "reinstalled" };
    bridge.importDotxTemplate.mockResolvedValue(replacement);
    bridge.listDotxTemplates.mockResolvedValue([replacement]);
    expect(await store().importDotxTemplateDialog("C:/ws/master.odtpl")).toBe(replacement);
    expect(store().activeNativeTemplate).toBe(writing);
    expect(store().templateUpgradeBanner).toBeNull();
    expect(store().pendingDoubleNumbering).toBeNull();
    expect(store().switchDocumentTemplate(master.id)).toBe(false);
    useAppStore.setState({ templateUpgradeBanner: {
      templateId: master.id, templateName: master.name, conflicts: [], dotxEntry: master,
    } });
    expect(store().syncUpgradedTemplate()).toBe(false);
    expect(await store().installEmbeddedTemplate()).toBeNull();
    expect((await store().commitStudioTemplateSave({ ...request, activeOdPath: node.path })).result).toBeNull();
    expect(bridge.saveStudioTemplate).not.toHaveBeenCalled();
    expect(store().activeNativeTemplate).toBe(writing);
  });

  it("refuses to open or recover an authoring package embedded as a writing snapshot", async () => {
    bridge.readOdFile.mockResolvedValue({ nativeTemplate: master });
    await store().openFileNode(node);
    expect(store().activeNativeTemplate).toBe(original);
    expect(store().toast?.text).toContain("写作快照");
    expect(bridge.loadRecoveryDraft).not.toHaveBeenCalled();
  });

  it("binds default New to a built-in style and never promotes the current detached snapshot", async () => {
    useAppStore.setState({ dotxTemplates: [master], activeNativeTemplate: writing });
    expect(await store().createNewDocumentFile("test", "od", { nativeEntry: writing })).toBe(false);
    expect(bridge.writeOdFile).not.toHaveBeenCalled();
    expect(await store().createNewDocumentFile("blank")).toBe(true);
    const args = bridge.writeOdFile.mock.calls[0];
    expect(args[2].id).toBe(BUILTIN_STYLE_PRESETS[0].id);
    expect(args.at(-1)).toEqual({ createNew: true });
    expect(store().activeNativeTemplate).toBeNull();
  });

  it("refuses to fabricate ordinary blocks on missing workspace or invalid creation response", async () => {
    useAppStore.setState({ dotxTemplates: [master], workspacePath: null });
    expect(await store().createNewDocumentFile("test", "od", { templateId: master.id })).toBe(false);
    expect(bridge.writeOdFile).not.toHaveBeenCalled();
    useAppStore.setState({ workspacePath: "C:/ws" });
    expect(await store().createNewDocumentFile("test", "od", { templateId: master.id })).toBe(false);
    expect(bridge.writeOdFile.mock.calls[0][1].blocks).toEqual([]);
    expect(store().activeNativeTemplate).toBe(original);
    expect(store().toast?.text).toContain("写作快照");
  });

  it("advances both committed revisions while keeping newer edits dirty", async () => {
    useAppStore.setState({ activeNativeTemplate: writing, odDiskRevision: "disk1" });
    bridge.writeOdFile.mockImplementation(async (path: string, document: DocDocument) => {
      const next = bridge.writeOdFile.mock.calls.length + 1;
      if (next === 2) store().updateDocumentField("year", "2030");
      return {
        path, document, manifest: {}, assets: {}, warnings: [], diskRevision: "disk" + next,
        writingTemplate: { ...writing, templateRevision: "writing" + next },
      };
    });
    store().updateDocumentField("year", "2029");
    expect(await store().saveActiveFile()).toBe(true);
    expect(bridge.writeOdFile.mock.calls[0].at(-1)).toMatchObject({
      expectedDiskRevision: "disk1", nativeTemplateRevision: "writing",
    });
    expect(store().document.fields?.year).toBe("2030");
    expect(store().isDirty).toBe(true);
    expect(store().odDiskRevision).toBe("disk2");
    expect(store().activeNativeTemplate?.templateRevision).toBe("writing2");
    expect(await store().saveActiveFile()).toBe(true);
    expect(bridge.writeOdFile.mock.calls[1].at(-1)).toMatchObject({
      expectedDiskRevision: "disk2", nativeTemplateRevision: "writing2",
    });
    expect(store().odDiskRevision).toBe("disk3");
    expect(store().isDirty).toBe(false);
  });

  it("recreates a deleted document exclusively without borrowing the old source", async () => {
    useAppStore.setState({ odDiskRevision: "old", activeFileDeletedOnDisk: true, isDirty: true });
    bridge.writeOdFile.mockImplementationOnce(async (path: string, document: DocDocument) => ({
      path, document, manifest: {}, assets: {}, warnings: [], diskRevision: "fresh",
    }));
    expect(await store().saveActiveFile()).toBe(true);
    const write = bridge.writeOdFile.mock.calls[0];
    expect(write[5]).toBeNull();
    expect(write[7]).not.toHaveProperty("expectedDiskRevision");
    expect(store().odDiskRevision).toBe("fresh");
    expect(store().activeFileDeletedOnDisk).toBe(false);
  });

  it("uses the reviewed disk revision for a Studio upgrade", async () => {
    useAppStore.setState({ odDiskRevision: "disk1" });
    bridge.saveStudioTemplate.mockResolvedValue({
      entry: saved, appliedToLibrary: true, upgradedCurrentDocument: true,
      warnings: [], headerFooterLocked: false, splitRoles: [], diskRevision: "disk2",
    });
    expect((await store().commitStudioTemplateSave(request)).result?.entry).toBe(saved);
    expect(bridge.saveStudioTemplate).toHaveBeenCalledWith({ ...request, expectedDiskRevision: "disk1" });
    expect(store().odDiskRevision).toBe("disk2");
  });

  it("records recovery against the opened bytes and preserves a draft from a different revision", async () => {
    const pending = {
      path: node.path, docId: "b", diskRevision: "old", xml: "<draft/>", savedAt: "2026-01-01T00:00:00Z",
    };
    bridge.loadRecoveryDraft.mockResolvedValue(pending);
    bridge.readOdFile.mockResolvedValue({
      path: node.path, document: { ...store().document, id: "b" }, docXml: store().odDocXml,
      templateSnapshot: original.profile, diskRevision: "new", assets: {}, warnings: [],
      manifest: { docId: "b", updatedAt: "2026-02-01T00:00:00Z" },
    });
    useAppStore.setState({ dotxTemplates: [master] });
    await store().openFileNode(node);
    expect(store().activeNativeTemplate).toBeNull();
    const opened = store().document;
    store().restoreOdRecoveryDraft();
    expect(store().document).toBe(opened);
    expect(store().pendingOdRecoveryDraft).toBe(pending);
    expect(store().toast?.text).toContain("文件版本不一致");
    expect(bridge.clearRecoveryDraft).not.toHaveBeenCalled();
    useAppStore.setState({ odCorruptError: "invalid", odDocXml: "<doc" });
    store().flushOdRecoveryDraft();
    await vi.waitFor(() => expect(bridge.saveRecoveryDraft).toHaveBeenCalledWith(
      expect.objectContaining({ docId: "b", path: node.path, diskRevision: "new", xml: "<doc" })
    ));
  });

  it("pins document preview and export to the exact writing revision", async () => {
    const base = { odPath: node.path, docContentVersion: 1, styleVersion: 1,
      nativeTemplateId: writing.id, nativeShellHash: writing.shellHash };
    expect(buildOdPreviewCacheKey({ ...base, nativeTemplateRevision: "writing" }))
      .not.toBe(buildOdPreviewCacheKey({ ...base, nativeTemplateRevision: "writing2" }));
    useAppStore.setState({ activeNativeTemplate: writing, dotxTemplates: [master] });
    bridge.pickSaveDocxPath.mockResolvedValue("C:/out.docx");
    bridge.exportDocx.mockResolvedValue("C:/out.docx");
    await store().exportActiveDocx();
    expect(bridge.exportDocx.mock.calls[0].at(-1)).toMatchObject({
      nativeTemplateId: writing.id, nativeShellHash: writing.shellHash, nativeTemplateRevision: "writing",
    });
  });
});

describe("Studio delivery owns the selected document and package revision", () => {
  it("rejects a mismatched destination before writing to disk", async () => {
    const result = await store().commitStudioTemplateSave({ ...request, activeOdPath: "C:/ws/b.od" });
    expect(result.result).toBeNull();
    expect(bridge.saveStudioTemplate).not.toHaveBeenCalled();
  });

  it.each(["path", "document", "edit", "reopen"])("keeps a later %s out of the original upgrade", async reason => {
    const saving = store().commitStudioTemplateSave(request);
    if (reason === "path") useAppStore.setState({ activeFilePath: "C:/ws/b.od" });
    if (reason === "document") useAppStore.setState({ document: { ...store().document, id: "b" } });
    if (reason === "edit") store().updateDocumentField("year", "2027");
    if (reason === "reopen") {
      store().closeTemplateStudio();
      store().openTemplateStudio(launch);
    }
    const latest = store();
    expect((await saving).result).toBeNull();
    expect(store().activeNativeTemplate).toBe(original);
    expect(store().document).toBe(latest.document);
    expect(store().editRevision).toBe(latest.editRevision);
    expect(store().templateStudioContext).toBe(latest.templateStudioContext);
    expect(store().dotxTemplates).toEqual([saved]);
  });

  it("keeps a newer library revision when a save resolves out of order", async () => {
    const saving = store().commitStudioTemplateSave(request);
    const newer = entry("newer");
    useAppStore.setState({ dotxTemplates: [newer] });
    expect((await saving).result).toBeNull();
    expect(store().dotxTemplates).toEqual([newer]);
    expect(store().activeNativeTemplate).toBe(original);
  });

  it("ignores a reload read after the working document has changed", async () => {
    useAppStore.setState({ activeEditCopySession: session });
    bridge.reloadDotxEditCopy.mockResolvedValue(diff);
    const reload = store().reloadDotxEditCopySession();
    store().updateDocumentField("year", "2030");
    expect(await reload).toBeNull();
    expect(store().pendingTemplateReloadDiff).toBeNull();
    expect(store().activeEditCopySession).toBe(session);
  });

  it.each(["edit", "session", "diff", "reopen", "library"])(
    "does not replace a newer %s after an edit-copy commit", async reason => {
      useAppStore.setState({ activeEditCopySession: session, pendingTemplateReloadDiff: diff });
      bridge.commitDotxUpgrade.mockResolvedValue(saved);
      const committing = store().confirmDotxUpgradeDiff();
      const newer = entry("newer");
      if (reason === "edit") store().updateDocumentField("year", "2030");
      if (reason === "session") useAppStore.setState({ activeEditCopySession: { ...session, sessionId: "new" } });
      if (reason === "diff") useAppStore.setState({ pendingTemplateReloadDiff: { ...diff, candidateToken: "new" } });
      if (reason === "reopen") store().openTemplateStudio(launch);
      if (reason === "library") useAppStore.setState({ dotxTemplates: [newer] });
      const latest = store();
      expect(await committing).toBeNull();
      expect(bridge.commitDotxUpgrade).toHaveBeenCalledOnce();
      expect(store().document).toBe(latest.document);
      expect(store().editRevision).toBe(latest.editRevision);
      expect(store().activeNativeTemplate).toBe(original);
      expect(store().activeEditCopySession).toBe(latest.activeEditCopySession);
      expect(store().pendingTemplateReloadDiff).toBe(latest.pendingTemplateReloadDiff);
      expect(store().dotxTemplates).toEqual([reason === "library" ? newer : saved]);
    },
  );

  it("creates from the exact saved entry despite a different installed revision", async () => {
    const ok = await store().createOdFromSavedTemplate(saved, { openAgentPanel: false });
    expect(ok, store().toast?.text).toBe(true);
    const args = bridge.writeOdFile.mock.calls[0];
    expect(args[1].blocks).toEqual([{ type: "paragraph", id: "p1", runs: [{ text: "" }] }]);
    expect(args[2]).toMatchObject({ id: saved.id, name: saved.name });
    expect(args.at(-1)).toMatchObject({
      createNew: true, nativeTemplateId: saved.id, nativeShellHash: saved.shellHash,
      nativeTemplateRevision: saved.templateRevision,
    });
    expect(store().templateSnapshot.name).toBe(saved.name);
    expect(store().activeNativeTemplate).toBe(saved);
    expect(store().styleStudioOpen).toBe(false);
  });

  it("rejects mismatches between the selected ID, profile and shell", async () => {
    expect(await store().createNewDocumentFile("a", "od", {
      nativeEntry: saved, templateId: "another",
    })).toBe(false);
    expect(await store().createOdFromSavedTemplate({
      ...saved, profile: { ...saved.profile, id: "another" },
    })).toBe(false);
    expect(bridge.writeOdFile).not.toHaveBeenCalled();
  });

  it("does not continue an old workspace picker into a new Studio", async () => {
    useAppStore.setState({ workspacePath: null });
    bridge.pickWorkspaceFolder.mockResolvedValue("C:/picked");
    const creating = store().createOdFromSavedTemplate(saved);
    store().openTemplateStudio(launch);
    expect(await creating).toBe(false);
    expect(store().workspacePath).toBeNull();
    expect(bridge.writeOdFile).not.toHaveBeenCalled();
  });

  it("keeps a new Studio open while the old create request finishes", async () => {
    const creating = store().createOdFromSavedTemplate(saved);
    store().openTemplateStudio(launch);
    expect(await creating).toBe(false);
    expect(store().styleStudioOpen).toBe(true);
    expect(store().activeFilePath).toBe("C:/ws/a.od");
  });

  it("drops a pending discard decision on Studio exit", async () => {
    useAppStore.setState({ isDirty: true });
    expect(await store().createOdFromSavedTemplate(saved)).toBe(false);
    expect(store().pendingCreateFromTemplate?.entry).toBe(saved);
    store().closeTemplateStudio();
    store().openTemplateStudio(launch);
    expect(await store().confirmCreateFromTemplate("discard")).toBe(false);
    expect(store().activeFilePath).toBe("C:/ws/a.od");
    expect(bridge.writeOdFile).not.toHaveBeenCalled();
  });

  it("reports when import preserved the installed template under a conflicting ID", async () => {
    const copy = { ...entry("copy"), id: "tpl-copy", warnings: ["[ODTPL_IMPORTED_COPY] renamed"] };
    copy.profile.id = copy.id;
    bridge.importDotxTemplate.mockResolvedValue(copy);
    bridge.listDotxTemplates.mockResolvedValue([original, copy]);
    expect(await store().importDotxTemplateDialog("C:/ws/test.odtpl")).toBe(copy);
    expect(store().toast?.text).toContain("作为副本导入");
    expect(store().activeNativeTemplate).toBe(original);
  });

  it("resolves explicit export filenames under the workspace without showing a picker", async () => {
    bridge.exportDocx.mockResolvedValue("C:/ws/report.docx");
    bridge.exportPdf.mockResolvedValue({ ok: true, outputPath: "C:/ws/report.pdf" });
    bridge.exportDocxRedline.mockResolvedValue("C:/ws/changes.docx");
    store().applyAgentProposal("proposed", [{ type: "paragraph", id: "b", runs: [{ text: "changed" }] }]);

    await store().exportActiveDocx("report.docx");
    await store().exportActivePdf("report.pdf");
    await store().exportActiveRedlineDocx("changes.docx");

    expect(bridge.exportDocx.mock.calls[0][2]).toBe("C:/ws/report.docx");
    expect(bridge.exportPdf.mock.calls[0][2]).toBe("C:/ws/report.pdf");
    expect(bridge.exportDocxRedline.mock.calls[0][3]).toBe("C:/ws/changes.docx");
    expect(bridge.pickSaveDocxPath).not.toHaveBeenCalled();
    expect(bridge.pickSavePdfPath).not.toHaveBeenCalled();
  });

  it.each(["exportActiveDocx", "exportActivePdf", "exportActiveRedlineDocx"] as const)(
    "pins %s to the original fields, shell and origin when a picker yields", async method => {
      bridge.pickSaveDocxPath.mockResolvedValue("C:/out.docx");
      bridge.pickSavePdfPath.mockResolvedValue("C:/out.pdf");
      bridge.exportDocx.mockResolvedValue("C:/out.docx");
      bridge.exportDocxRedline.mockResolvedValue("C:/out.docx");
      bridge.exportPdf.mockResolvedValue({ ok: true, outputPath: "C:/out.pdf" });
      store().applyAgentProposal("proposed", [{ type: "paragraph", id: "b", runs: [{ text: "changed" }] }]);
      const exporting = store()[method]();
      useAppStore.setState({
        activeFilePath: "C:/other/b.od", workspacePath: "C:/other",
        activeNativeTemplate: { ...saved, fields: [] }, effectiveStyle: saved.profile,
        document: { ...store().document, id: "b", fields: { year: "2050" } },
      });
      await exporting;
      const fn = method === "exportActiveDocx" ? bridge.exportDocx :
        method === "exportActivePdf" ? bridge.exportPdf : bridge.exportDocxRedline;
      const args = fn.mock.calls[0];
      expect(args[0].id).toBe("a");
      expect(args).toContain(original.profile);
      expect(args.at(-2)).toBe("C:/ws/a.od");
      expect(args.at(-1)).toEqual({
        nativeTemplateId: original.id, nativeShellHash: original.shellHash, headingNumberingMode: "suppress",
      });
      expect(store().toast?.text).toContain("Issue year");
    },
  );
});
