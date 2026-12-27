// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import type { DocDocument, MultiBodyPending } from "../../../types/document";
import type { MultiBodyPolicy, MultiBodySession } from "../../../types/style";
import { multiBodyToXml } from "../../odxml/multiBody";
import { MULTI_BODY_FORMAT } from "../../writingPolicy";
import { buildSystemPrompt } from "../browserFallback";
import { executeTool } from "../toolRegistry";

const bridge = vi.hoisted(() => ({
  isTauriRuntime: vi.fn(), multiBodySession: vi.fn(async () => null), checkInstalledFonts: vi.fn(),
  extractOdText: vi.fn(), readTextFile: vi.fn(), searchWorkspace: vi.fn(),
}));
vi.mock("../../tauri", async original => ({
  ...await original<typeof import("../../tauri")>(), ...bridge,
}));

const state = useAppStore.getState;
const initial = state();
const master = "PRIVATE_MASTER";
const preset = BUILTIN_STYLE_PRESETS[0];
const style = { ...preset, name: master, headerFooter: { ...preset.headerFooter, headerText: master } };
const hex = (i: number) => String(i).padStart(32, "0");
const id = (i: number) => "b_" + hex(i) + "_" + hex(1);
const policy: MultiBodyPolicy = {
  version: 2, docId: "proposal", editableFieldKeys: [],
  owners: [
    { kind: "writable", id: "r_" + hex(1), lineageKey: "l_" + hex(1) },
    { kind: "fixed", id: "r_" + hex(2), lineageKey: "l_" + hex(2), blockIds: [id(2)] },
    { kind: "writable", id: "r_" + hex(3), lineageKey: "l_" + hex(3) },
  ],
};
const key = {
  sessionId: "PRIVATE_SESSION", generation: 3, path: "C:/work/plan.od",
  docId: policy.docId, writingRevision: "PRIVATE_WRITING", diskRevision: "PRIVATE_DISK",
};
const doc: DocDocument = {
  id: policy.docId, title: "Plan", styleProfileId: style.id, updatedAt: "2026-12-26T00:00:00Z",
  blocks: ["Plan", "Prompt", ""].map((text, i) => ({
    type: "paragraph", id: id(i + 1), runs: text ? [{ text }] : [],
  })),
};
const pending: MultiBodyPending = {
  token: "PRIVATE_TOKEN", summary: "PRIVATE_PROPOSAL", assets: {},
  document: { ...doc, blocks: [...doc.blocks.slice(0, 2), {
    type: "paragraph", id: id(3), runs: [{ text: "PRIVATE_PROPOSAL" }],
  }] },
  units: [{ id: "u", kind: "replace", ownerId: policy.owners[2].id, blockIds: [id(3)] }],
};
const fns = {
  getAllStyles: vi.fn(() => [style]), exportActiveDocx: vi.fn(), exportActivePdf: vi.fn(),
  switchDocumentTemplate: vi.fn(), applyStyleToCurrentDoc: vi.fn(), updateDocument: vi.fn(),
};
function open(override: Partial<MultiBodySession> = {}) {
  const session = { key, policy, selection: [], canRedo: false, canUndo: false, dirty: false, ...override };
  useAppStore.setState({
    ...initial, ...fns, activeFileKind: "od", activeFilePath: key.path, document: doc, isDirty: session.dirty,
    workspacePath: "C:/work", autoSaveEnabled: false,
    fileTree: ["plan.od", "ref.od", "note.txt", master + ".odtpl", ".hidden/" + master + ".txt"].map(name => ({
      path: "C:/work/" + name, relativePath: name, name, kind: name.split(".").pop()!, isDir: false,
    })),
    odDocXml: multiBodyToXml(policy, doc), odDiskRevision: key.diskRevision, templateSnapshot: style,
    effectiveStyle: style, activeStyleId: style.id,
    odManifest: {
      format: MULTI_BODY_FORMAT, schemaVersion: 1, requiredCapabilities: ["multi-body-v1"],
      docId: doc.id, title: doc.title, updatedAt: doc.updatedAt, templateId: style.id,
      templateName: style.name, templateHash: "hash",
    },
    activeNativeTemplate: {
      sourceKind: "multibody_writing", profile: style, id: style.id, name: style.name, shellHash: "shell",
      templateRevision: key.writingRevision, category: "custom", description: master, roleMap: {}, warnings: [], fonts: [],
      multiBody: session,
    },
  }, true);
}

async function run(name: string, args = {}, isError = false) {
  const outcome = await executeTool(name, JSON.stringify(args));
  expect(outcome.result).not.toContain("PRIVATE_");
  expect(outcome.isError, outcome.result).toBe(isError);
  const result = JSON.parse(outcome.result);
  if (isError) expect(result).toMatchObject({ ok: false, code: expect.any(String) });
  return result;
}

beforeEach(() => {
  vi.clearAllMocks();
  bridge.isTauriRuntime.mockReturnValue(true);
  open();
});
afterEach(() => { useAppStore.setState(initial, true); });

describe("multi-body tool context in both runtime channels", () => {
  it("uses live target and revision discovery instead of embedding source or library details", () => {
    open({ pending });
    const prompt = buildSystemPrompt();
    expect(prompt.startsWith("[multi-body-v1]")).toBe(true);
    for (const name of [
      "od_tree", "od_read", "targets", "ownerId", "blockId", "fieldKey", "expectedRevision", "docRevision",
      "startLine", "endLine", "writingRegion", "emptyParagraph", 'oldText="</p>"', 'newText="正文</p>"', "不传 action",
      "固定内容不能修改或删除", "说明限制并停止", "不可改写其他位置补偿", "先征询用户",
    ]) {
      expect(prompt).toContain(name);
    }
    for (const stale of ["<od-doc", "PRIVATE_", key.path, id(1), "禁止编写"]) expect(prompt).not.toContain(stale);
    expect(fns.getAllStyles).not.toHaveBeenCalled();
    useAppStore.setState(initial, true);
    expect(buildSystemPrompt()).toContain("<od-doc");
  });

  it.each([true, false])("reports only committed live formatting and diagnostics (desktop=%s)", async desktop => {
    bridge.isTauriRuntime.mockReturnValue(desktop);
    open({ pending });
    const before = state();
    expect(await run("inspect_style_profile")).toMatchObject({
      readOnly: true, availableStyles: [], activeStyle: { page: style.page, typography: style.typography },
    });
    const lint = await run("lint_document");
    expect(lint).toMatchObject({ readOnly: true, autoFixed: false, fixedCount: 0 });
    expect(lint.report.issues).toContainEqual(expect.objectContaining({ blockId: id(3), rule: "empty-block" }));
    for (const issue of lint.report.issues) {
      expect(issue.autoFixable).toBe(false);
      expect(issue).not.toHaveProperty("suggestion");
    }
    await run("update_style_profile", { styleId: master, numberingEnabled: false }, true);
    await run("lint_document", { autoFix: true, checkFonts: true }, true);
    expect(bridge.checkInstalledFonts).not.toHaveBeenCalled();
    for (const fn of Object.values(fns)) expect(fn).not.toHaveBeenCalled();
    expect(state()).toBe(before);
  });

  it("refuses invalid mirrors, late font checks and late workspace reads", async () => {
    useAppStore.setState({ odDiskRevision: "changed" });
    await run("inspect_style_profile", {}, true);
    await run("lint_document", {}, true);
    await run("export_docx", {}, true);
    expect(fns.exportActiveDocx).not.toHaveBeenCalled();
    open();
    bridge.checkInstalledFonts.mockResolvedValueOnce([]);
    bridge.readTextFile.mockResolvedValueOnce(master);
    const lint = run("lint_document", { checkFonts: true }, true);
    const read = run("read_workspace_file", { path: "note.txt" }, true);
    useAppStore.setState(initial, true);
    await Promise.all([lint, read]);
    expect(state().lintReport).toBe(initial.lintReport);
  });

  it("does not auto-fix the next ordinary file when both lack a protected revision", async () => {
    useAppStore.setState(initial, true);
    useAppStore.setState({ activeFilePath: "C:/writing/first.od", activeFileKind: "od" });
    bridge.checkInstalledFonts.mockResolvedValueOnce([]);
    const task = run("lint_document", { checkFonts: true, autoFix: true }, true);
    useAppStore.setState({ activeFilePath: "C:/writing/next.od" });
    expect(await task).toMatchObject({ code: "OD_PROTECTED" });
    expect(state().lintReport).toBe(initial.lintReport);
  });

  it("restricts workspace reads to scanned references and omits private paths and native errors", async () => {
    const { files } = await run("list_workspace_files");
    expect(files.map((f: {relativePath: string}) => f.relativePath)).toEqual(["plan.od", "ref.od", "note.txt"]);
    for (const path of ["plan.od", "c:\\WORK\\PLAN.od", master + ".odtpl", ".hidden/" + master + ".txt", "C:/elsewhere/note.txt"]) {
      await run("read_workspace_file", { path }, true);
    }
    expect(bridge.readTextFile).not.toHaveBeenCalled();
    expect(bridge.extractOdText).not.toHaveBeenCalled();
    bridge.extractOdText.mockRejectedValueOnce(new Error(master));
    await run("read_workspace_file", { path: "c:/work/REF.od/" }, true);
    expect(bridge.extractOdText).toHaveBeenCalledWith("C:/work/ref.od");
    bridge.readTextFile.mockResolvedValueOnce("Reference");
    expect(await run("read_workspace_file", { path: "note.txt" })).toMatchObject({ content: "Reference" });

    bridge.searchWorkspace.mockResolvedValueOnce([
      { path: key.path, snippet: master }, { path: "C:/elsewhere/note.txt", snippet: master },
      { path: "C:/work/note.txt", relativePath: master, snippet: "Reference", matchCount: 1, lineNumber: 5 },
    ]);
    expect(await run("search_workspace", { query: "Ref" })).toMatchObject({
      totalHits: 1, hits: [{ relativePath: "note.txt", snippet: "Reference" }],
    });
    bridge.searchWorkspace.mockRejectedValueOnce(new Error(master));
    await run("search_workspace", { query: "Ref" }, true);
    bridge.isTauriRuntime.mockReturnValue(false);
    await run("read_workspace_file", { path: "note.txt" }, true);
    await run("search_workspace", { query: "Ref" }, true);
    await run("read_workspace_file", { path: { toString: master } }, true);
    await run("search_workspace", { query: { toString: master } }, true);
  });

  it("does not dispatch exports in a browser, with pending review or with recovery issues", async () => {
    for (const override of [{ pending }, { recoveryIssue: master }, { recovery: { revision: "draft", savedAt: "today" } }, {}]) {
      open(override);
      if ("recovery" in override || "recoveryIssue" in override) {
        await run("inspect_style_profile", {}, true);
        await run("lint_document", {}, true);
      }
      bridge.isTauriRuntime.mockReturnValue(Object.keys(override).length > 0);
      await run("export_docx", {}, true);
      await run("export_pdf", {}, true);
    }
    expect(fns.exportActiveDocx).not.toHaveBeenCalled();
    expect(fns.exportActivePdf).not.toHaveBeenCalled();
  });

  it("reports success only after a checked Store export with a nonempty committed path", async () => {
    fns.exportActiveDocx.mockResolvedValueOnce("C:/work/out.docx");
    fns.exportActivePdf.mockResolvedValueOnce({ ok: true, outputPath: "C:/work/out.pdf", message: master });
    for (const format of ["docx", "pdf"]) {
      const filename = "C:/work/out." + format;
      expect(await run("export_" + format, { filename })).toEqual({ ok: true, outputPath: filename });
    }
    expect(fns.exportActiveDocx).toHaveBeenCalledWith("C:/work/out.docx");
    expect(fns.exportActivePdf).toHaveBeenCalledWith("C:/work/out.pdf");
    for (const bad of [null, "  "]) {
      fns.exportActiveDocx.mockResolvedValueOnce(bad);
      await run("export_docx", {}, true);
    }
    for (const bad of [null, { ok: false, outputPath: master }, { ok: true, outputPath: " " }]) {
      fns.exportActivePdf.mockResolvedValueOnce(bad);
      await run("export_pdf", {}, true);
    }
    fns.exportActivePdf.mockResolvedValueOnce({ ok: true, fallbackPrint: true, outputPath: master });
    expect(await run("export_pdf", {}, true)).toMatchObject({ code: "PRINT_PENDING" });
    fns.exportActivePdf.mockRejectedValueOnce(new Error(master));
    await run("export_pdf", {}, true);
    fns.exportActiveDocx.mockResolvedValueOnce("C:/work/out.docx");
    const late = run("export_docx", {}, true);
    useAppStore.setState(initial, true);
    await late;
  });
});
