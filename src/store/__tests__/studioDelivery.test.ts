// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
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
