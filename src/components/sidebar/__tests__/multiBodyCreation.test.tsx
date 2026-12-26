// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { multiBodyToXml } from "../../../lib/odxml/multiBody";
import { MULTI_BODY_FORMAT } from "../../../lib/writingPolicy";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import { enqueueRecoveryOp } from "../../../store/services/odRecoveryStorage";
import { useAppStore } from "../../../store/useAppStore";
import type { DocDocument, OdPackagePayload, OdSaveResult } from "../../../types/document";
import type { DotxTemplateEntry, MultiBodyPolicy } from "../../../types/style";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { MultiBodyReader } from "../../preview/MultiBodyReader";
import { buildInitialStudioSnapshot } from "../../style-studio/studioDraftInit";
import { FileTreeSidebar } from "../FileTreeSidebar";

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), open: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: bridge.invoke,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: bridge.open, save: bridge.save }));

const state = useAppStore.getState;
const initial = state();
const workspacePath = "C:/ws";
const profile = { ...BUILTIN_STYLE_PRESETS[0], id: "tpl-letter", name: "研究报告" };
const master: DotxTemplateEntry = {
  profile, id: profile.id, name: profile.name, description: "", category: "custom",
  shellHash: "master-shell", templateRevision: "master-version", sourceKind: "multibody_master",
  roleMap: {}, fonts: [], warnings: [],
  doubleNumbering: {
    recommendedChoice: "suppress", hasNativeHeadingNumbering: true, affectedRoles: [], summary: "",
  },
};
const opts = { nativeEntry: master, templateId: master.id };
const hex = (i: number) => String(i).padStart(32, "0");
const sourcePath = "C:/outside/file-name-is-not-template-name.odtpl";

function pair(name: string, n: number) {
  const path = workspacePath + "/" + name + ".od";
  const owner = (i: number) => hex(n * 10 + i);
  const id = (i: number) => "b_" + owner(i) + "_" + hex(1);
  const policy: MultiBodyPolicy = {
    version: 2, docId: "doc-" + hex(n), editableFieldKeys: [],
    owners: [
      { kind: "writable", id: "r_" + owner(1), lineageKey: "l_" + hex(1) },
      { kind: "fixed", id: "r_" + owner(2), lineageKey: "l_" + hex(2), blockIds: [id(2)] },
      { kind: "writable", id: "r_" + owner(3), lineageKey: "l_" + hex(3) },
    ],
  };
  const document: DocDocument = {
    id: policy.docId, title: name, styleProfileId: profile.id, updatedAt: "2026-12-26T00:00:00Z",
    blocks: ["Plan", "Prompt", "Plan"].map((text, i) => ({
      type: "paragraph", id: id(i + 1), runs: [{ text }],
    })),
  };
  const writingTemplate = {
    ...master, sourceKind: "multibody_writing", shellHash: "writing-shell", templateRevision: "writing-" + n,
  };
  const key = {
    path, docId: document.id, sessionId: "session-" + n, generation: 0,
    diskRevision: "disk-" + n, writingRevision: writingTemplate.templateRevision,
  };
  const saved: OdSaveResult = {
    path, writingTemplate, document, diskRevision: key.diskRevision, docXml: multiBodyToXml(policy, document),
    manifest: {
      format: MULTI_BODY_FORMAT, schemaVersion: 1, requiredCapabilities: ["multi-body-v1"],
      docId: document.id, title: document.title, updatedAt: document.updatedAt, templateId: profile.id,
      templateName: profile.name, templateHash: "hash",
    },
    assets: {}, assetsWritten: 0, assetsRemoved: 0, warnings: [],
  };
  const read: OdPackagePayload = {
    path, document, manifest: saved.manifest, diskRevision: saved.diskRevision, docXml: saved.docXml,
    nativeTemplate: writingTemplate, templateSnapshot: profile, assets: {}, docOverrides: {}, warnings: [],
    multiBody: { key, policy, dirty: false, selection: [], canUndo: false, canRedo: false },
  };
  return { saved, read, key };
}

const a = pair("A", 1);
const b = pair("B", 2);
const toast = vi.fn();
const calls = (command: string) => bridge.invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);
const desktop = window as unknown as Record<string, unknown>;

beforeEach(() => {
  vi.resetAllMocks();
  desktop.__TAURI_INTERNALS__ = {};
  useAppStore.setState({
    ...initial, workspacePath, autoSaveEnabled: false, isDirty: false, showToast: toast,
    dotxTemplates: [master], refreshFileTree: async () => {},
  }, true);
  bridge.invoke.mockImplementation(async (name, args) => {
    switch (name) {
      case "import_dotx_template": return master;
      case "list_dotx_templates": return [master];
      case "delete_dotx_template": return true;
      case "create_od_file": return args.path === a.read.path ? a.saved : b.saved;
      case "read_od_file": return args.path === a.read.path ? a.read : b.read;
      case "multi_body_session": return null;
      default: throw new Error("Unexpected call " + name);
    }
  });
});
afterEach(async () => {
  cleanup();
  resetModalStackForTests();
  useAppStore.setState(initial, true);
  await enqueueRecoveryOp(async () => {});
  delete desktop.__TAURI_INTERNALS__;
});

const node = (file: typeof a) => ({
  path: file.key.path, name: file.read.document.title + ".od", kind: "od", isDir: false,
  relativePath: file.read.document.title + ".od",
});

async function deferSwitch(create: boolean) {
  let complete!: (result: OdPackagePayload) => void;
  const response = new Promise<OdPackagePayload>(resolve => { complete = resolve; });
  if (create) bridge.invoke.mockResolvedValueOnce(b.saved);
  bridge.invoke.mockReturnValueOnce(response);
  const attempt = create ? state().createNewDocumentFile("B", "od", opts) : state().requestOpenFileNode(node(b));
  await waitFor(() => expect(calls("read_od_file")).toContainEqual({ path: b.key.path }));
  return async (retained = true) => {
    await act(async () => {
      complete(b.read);
      const result = await attempt;
      if (create) expect(result).toBe(false);
      await enqueueRecoveryOp(async () => {});
    });
    expect(state().activeFilePath).toBe(retained ? a.key.path : b.key.path);
    expect(calls("multi_body_session")).toEqual([{ request: { action: "close", key: retained ? b.key : a.key } }]);
  };
}

describe("the current multi-body writer owns local edits while files open", () => {
  beforeEach(async () => { await state().openFileNode(node(a)); });

  it.each([
    ["inline", true], ["inline", false], ["paragraph", false], ["source", true],
  ] as const)("retains an unfinished %s draft when a read completes (new=%s)", async (mode, create) => {
    render(<MultiBodyReader renderFields={() => null} />);
    const first = screen.getByTestId("multi-body-document").querySelector<HTMLElement>("[data-writer-content]")!;
    fireEvent.click(first);
    const finish = await deferSwitch(create);
    if (mode === "inline") fireEvent.doubleClick(first);
    else fireEvent.click(screen.getAllByRole("button", { name: mode === "source" ? "编辑区域源码" : "编辑段落" })[0]);
    const edit = screen.getByRole<HTMLTextAreaElement>("textbox");
    fireEvent.change(edit, { target: { value: "Local input" } });
    await finish();
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Local input");
    expect(state().selectedBlockIds).toEqual([a.read.document.blocks[0].id]);
    expect(state().isDirty).toBe(false);
  });

  it("allows selection alone to change without invalidating an in-flight open", async () => {
    render(<MultiBodyReader renderFields={() => null} />);
    const finish = await deferSwitch(false);
    fireEvent.click(screen.getByTestId("multi-body-document").querySelector<HTMLElement>("[data-writer-content]")!);
    expect(state().selectedBlockIds).toEqual([a.read.document.blocks[0].id]);
    await finish(false);
    expect(state().selectedBlockIds).toEqual([]);
  });

  it("blocks a clean document with an undecided proposal, including one arriving during a read", async () => {
    const finish = await deferSwitch(false);
    const original = a.read.document;
    const proposal = structuredClone(original);
    proposal.blocks[0] = { id: original.blocks[0].id, type: "paragraph", runs: [{ text: "Proposed change" }] };
    const pending = {
      token: "proposal", summary: "Edit", assets: {},
      units: [{ id: "one", kind: "replace", ownerId: a.read.multiBody!.policy.owners[0].id, blockIds: [original.blocks[0].id] }],
      document: proposal,
    };
    const activeNativeTemplate = {
      ...a.read.nativeTemplate!, multiBody: { ...a.read.multiBody!, pending },
    };
    useAppStore.setState({ activeNativeTemplate });
    await finish();
    await state().requestOpenFileNode(node(b));
    await state().openFileNode(node(b));
    expect(calls("read_od_file")).toHaveLength(2);
    expect(state().isDirty).toBe(false);
    expect(state().activeNativeTemplate?.multiBody?.pending).toBe(pending);
    expect(state().pendingSwitchNode).toBeNull();
  });

  it.each(["review", "apply"])("keeps A during upgrade %s when a prior open of B finishes", async stage => {
    render(<MultiBodyReader renderFields={() => null} />);
    const earlier = stage === "review" ? await deferSwitch(false) : undefined;
    bridge.invoke.mockResolvedValueOnce([master]).mockResolvedValueOnce({
      key: a.key, reviewId: "one", previousName: profile.name, nextName: master.name,
      masterRevision: master.templateRevision, fixedCount: 1, writableCount: 2, fieldCount: 0,
    });
    fireEvent.click(screen.getByRole("button", { name: "检查模板更新" }));
    await screen.findByRole("dialog", { name: "核对模板版本" });
    const finish = earlier ?? await deferSwitch(false);
    if (stage === "apply") {
      bridge.save.mockResolvedValueOnce(null);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "另存升级副本" })); });
      expect(bridge.save).toHaveBeenCalledTimes(1);
    }
    await finish();
    expect(screen.getByRole("button", { name: "另存升级副本" })).toBeTruthy();
  });

  it.each([true, false])("uses a built-in for implicit library management (installed=%s)", installed => {
    if (!installed) useAppStore.setState({ dotxTemplates: [] });
    state().openTemplateStudio({ mode: "edit_library", templateId: master.id });
    expect(state().styleStudioOpen).toBe(installed);
    if (installed) {
      const opened = buildInitialStudioSnapshot(state());
      expect(opened.entryIntent).toBe("edit_saved_template");
      expect(opened.draft).toEqual(master.profile);
      state().closeTemplateStudio();
    }
    state().openTemplateStudio({ mode: "edit_library" });
    expect(state().styleStudioOpen).toBe(true);
    const snapshot = buildInitialStudioSnapshot(state());
    expect(snapshot.entryIntent).toBe("browse_builtin");
    expect(BUILTIN_STYLE_PRESETS.some(preset => preset.id === snapshot.draft.id)).toBe(true);
    expect(snapshot.draft.id).not.toBe(master.id);
    expect(state().activeNativeTemplate?.multiBody?.key).toEqual(a.key);
  });
});

describe("New document from an installed multi-body template", () => {
  it("imports by the native chooser, creates two detached files and retains the active session on deletion", async () => {
    useAppStore.setState({ dotxTemplates: [] });
    bridge.open.mockResolvedValueOnce(sourcePath);
    render(<FileTreeSidebar />);
    fireEvent.click(screen.getByTitle("新建文档"));
    fireEvent.click(screen.getByRole("button", { name: "导入模板" }));
    const select = await screen.findByLabelText<HTMLSelectElement>("选择新建模板");
    expect(select.textContent).toContain("研究报告（多正文）");
    expect(select.value).toBe(master.id);
    expect(bridge.open.mock.calls[0][0].filters[0].extensions).toContain("odtpl");
    expect(calls("import_dotx_template")).toEqual([{ sourcePath }]);
    expect(state().pendingDoubleNumbering).toBeNull();
    expect(state().getAllStyles().some(s => s.id === master.id)).toBe(false);
    const filename = screen.getByPlaceholderText("输入文档名称...");
    fireEvent.change(filename, { target: { value: "wen" } });
    fireEvent.keyDown(filename, { key: "Enter", isComposing: true });
    fireEvent.keyDown(filename, { key: "Escape", keyCode: 229 });
    expect(screen.getByPlaceholderText("输入文档名称...")).toBe(filename);
    expect(calls("create_od_file")).toHaveLength(0);
    for (const [name, instance] of [["A", a], ["B", b]] as const) {
      if (name === "B") {
        fireEvent.click(screen.getByTitle("新建文档"));
        fireEvent.change(screen.getByLabelText("选择新建模板"), { target: { value: master.id } });
      }
      fireEvent.change(screen.getByPlaceholderText("输入文档名称..."), { target: { value: name } });
      fireEvent.click(screen.getByRole("button", { name: "创建" }));
      await waitFor(() => expect(state().activeFilePath).toBe(instance.key.path));
      expect(state().activeNativeTemplate?.multiBody?.key).toEqual(instance.key);
      expect(state().document).toEqual(instance.read.document);
      expect(state().odDocXml).toBe(instance.read.docXml);
      expect(state().templateUpgradeBanner).toBeNull();
      expect(state().isDirty).toBe(false);
      expect(calls("create_od_file").at(-1)).toEqual({
        path: instance.key.path, directAuthoring: true, nativeTemplateId: master.id,
        nativeTemplateRevision: master.templateRevision, nativeShellHash: master.shellHash,
        workspaceRoot: workspacePath, docOverrides: {}, templateSnapshot: profile,
        doc: { id: expect.any(String), title: name, updatedAt: expect.any(String), styleProfileId: master.id, blocks: [] },
      });
      expect(calls("read_od_file").at(-1)).toEqual({ path: instance.key.path });
    }
    expect(calls("multi_body_session")).toEqual([{ request: { action: "close", key: a.key } }]);
    const snapshot = state().activeNativeTemplate;
    await act(async () => {
      expect(await state().deleteDotxTemplateItem({ templateId: master.id, expectedRevision: master.templateRevision! })).toBe(true);
    });
    expect(state().dotxTemplates).toEqual([]);
    expect(state().activeNativeTemplate).toBe(snapshot);
    expect(state().odDiskRevision).toBe(b.key.diskRevision);
    expect(calls("delete_dotx_template")).toEqual([{ templateId: master.id, expectedRevision: master.templateRevision }]);
    expect(calls("import_dotx_template")).toHaveLength(1);
  });

  it("retains the selected name after refusal and requires reselection on removal", async () => {
    bridge.invoke.mockRejectedValueOnce(new Error("Version conflict"));
    render(<FileTreeSidebar />);
    fireEvent.click(screen.getByTitle("新建文档"));
    fireEvent.change(screen.getByLabelText("选择新建模板"), { target: { value: master.id } });
    const input = screen.getByPlaceholderText<HTMLInputElement>("输入文档名称...");
    fireEvent.change(input, { target: { value: "A" } });
    fireEvent.click(screen.getByRole("button", { name: "创建" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("error", expect.stringContaining("Version conflict")));
    expect(input.value).toBe("A");
    act(() => useAppStore.setState({ dotxTemplates: [] }));
    expect(screen.getByLabelText("选择新建模板").textContent).toContain("模板已变更");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(calls("create_od_file")).toHaveLength(1);
    expect(calls("read_od_file")).toHaveLength(0);
  });

  it("rejects missing, forged, stale and browser-only masters before dispatch", async () => {
    for (const entry of [
      { ...master, templateRevision: "" }, { ...master, shellHash: "" },
      { ...master, templateRevision: "changed" }, { ...master, profile: { ...profile, name: "Fake" } },
      { ...master, sourceKind: "external_dotx" },
    ]) {
      expect(await state().createNewDocumentFile("A", "od", { nativeEntry: entry })).toBe(false);
    }
    useAppStore.setState({ dotxTemplates: [] });
    expect(await state().createNewDocumentFile("A", "od", opts)).toBe(false);
    expect(await state().createNewDocumentFile("A", "od", { templateId: master.id })).toBe(false);
    useAppStore.setState({ dotxTemplates: [master] });
    delete desktop.__TAURI_INTERNALS__;
    expect(await state().createNewDocumentFile("A", "od", opts)).toBe(false);
    expect(bridge.invoke).not.toHaveBeenCalled();
  });

  it("keeps the master unavailable as a style, a Word edit copy or a numbering target", async () => {
    const before = state().document;
    state().openTemplateStudio({ mode: "edit_library", templateId: master.id });
    expect(state().styleStudioOpen).toBe(true);
    state().closeTemplateStudio();
    state().openTemplateStudio({ mode:"tune_active_doc", templateId:master.id });
    expect(state().styleStudioOpen).toBe(false);
    expect(state().switchDocumentTemplate(master.id)).toBe(false);
    expect(await state().startEditDotxInWord(master.id)).toBeNull();
    await state().resolveDoubleNumberingChoice(master.id, "native");
    expect(state().document).toBe(before);
    expect(bridge.invoke).not.toHaveBeenCalled();
  });

  it("never activates an ordinary or mismatched creation receipt", async () => {
    const before = state().document;
    for (const invalid of [{ writingTemplate: undefined }, { diskRevision: undefined }, { path: b.key.path }]) {
      bridge.invoke.mockResolvedValueOnce({ ...a.saved, ...invalid });
      expect(await state().createNewDocumentFile("A", "od", opts)).toBe(false);
    }
    expect(state().document).toBe(before);
    expect(calls("read_od_file")).toHaveLength(0);
  });

  it("closes late or replaced sessions, preserving the active document without publishing again", async () => {
    for (const invalid of [
      { ...b.read, path: a.key.path, multiBody: { ...b.read.multiBody!, key: { ...b.key, path: a.key.path } } },
      { ...a.read, multiBody: { ...a.read.multiBody!, key: { ...a.key, generation: 1 } } },
      { ...a.read, manifest: { ...a.read.manifest, requiredCapabilities: [] } },
    ]) {
      bridge.invoke.mockResolvedValueOnce(a.saved).mockResolvedValueOnce(invalid);
      expect(await state().createNewDocumentFile("A", "od", opts)).toBe(false);
      await enqueueRecoveryOp(async () => {});
      expect(calls("multi_body_session").at(-1)).toEqual({ request: { action: "close", key: invalid.multiBody!.key } });
    }
    bridge.invoke.mockResolvedValueOnce(a.saved).mockRejectedValueOnce(new Error("[ALREADY_EXISTS]"));
    expect(await state().createNewDocumentFile("A", "od", { ...opts, autoIncrementOnExists: true })).toBe(false);
    expect(calls("create_od_file")).toHaveLength(4);
    expect(state().document).toBe(initial.document);
  });

  it.each(["document", "workspace"])("does not activate after a %s switch during reopen", async switched => {
    let complete!: (result: OdPackagePayload) => void;
    const reply = new Promise<OdPackagePayload>(resolve => { complete = resolve; });
    bridge.invoke.mockResolvedValueOnce(a.saved).mockReturnValueOnce(reply);
    const attempt = state().createNewDocumentFile("A", "od", opts);
    await waitFor(() => expect(calls("read_od_file")).toHaveLength(1));
    useAppStore.setState(switched === "workspace"
      ? { workspacePath: "C:/elsewhere" }
      : { activeFilePath: b.key.path, document: b.read.document });
    complete(a.read);
    expect(await attempt).toBe(false);
    await enqueueRecoveryOp(async () => {});
    expect(state().document).toBe(switched === "workspace" ? initial.document : b.read.document);
    expect(calls("multi_body_session")).toEqual([{ request: { action: "close", key: a.key } }]);
  });
});
