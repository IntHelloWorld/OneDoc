// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import type { DotxTemplateEntry } from "../../../types/style";
import { buildSystemPrompt } from "../browserFallback";
import { executeTool } from "../toolRegistry";

const native = vi.hoisted(() => ({
  isTauriRuntime: () => true,
  extractOdText: vi.fn(), extractDocxText: vi.fn(), extractPdfText: vi.fn(),
  readTextFile: vi.fn(), searchWorkspace: vi.fn(),
}));
vi.mock("../../tauri", async original => ({
  ...await original<typeof import("../../tauri")>(), ...native,
}));

const state = useAppStore.getState;
const initial = state();
const root = "C:/work";
const proofs = [
  "PRIVATE_MASTER.odtpl", "PRIVATE_PIN.dotx",
  "com.onedoc.desktop/studio-sessions/PRIVATE_SESSION/normalized-source.docx",
  "alternate/studio-sessions/PRIVATE_SESSION/normalized-source.docx",
  "alternate/render-cache/" + "a".repeat(64) + ".pdf",
  "alternate/render-cache/" + "b".repeat(64) + ".meta.json",
  "alternate/render-cache/legacy-docx/PRIVATE.docx",
  "alternate/template-edits/PRIVATE-edit-abc123.docx",
  "com.onedoc.desktop/render-cache/PRIVATE_PRINT.pdf", "render-cache/tmp/onedoc_rs_in_PRIVATE.docx",
  "onedoc_rw_doc_PRIVATE/word.docx", "onedoc_rs_out_PRIVATE.pdf",
  "com.onedoc.desktop/template-edits/PRIVATE_COPY.docx", "onedoc_render_cache/PRIVATE.meta.json",
  "onedoc_rw_conv_PRIVATE/legacy.doc", "onedoc_rw_lo_PRIVATE/render_input.docx",
];
const realReference = { path: "C:/personal/example.pdf", kind: "pdf", name: "example.pdf" };
const profile = { ...BUILTIN_STYLE_PRESETS[0], id: "live", name: "Live" };
const writing: DotxTemplateEntry = {
  id: profile.id, name: profile.name, category: profile.category, description: "",
  sourceKind: "direct_writing", profile, roleMap: {}, warnings: [], fonts: [],
  templateRevision: "writing", shellHash: "shell",
};
const master: DotxTemplateEntry = {
  ...writing, name: "PRIVATE_NAME", profile: { ...profile, name: "PRIVATE_NAME" },
  sourceKind: "direct_master", templateRevision: "PRIVATE_MASTER",
  doubleNumbering: {
    hasNativeHeadingNumbering: true, recommendedChoice: "native", summary: "PRIVATE_NUMBER",
    sampleExpectedHeading: "PRIVATE_HEADING", affectedRoles: [{
      role: "h1", styleId: "s1", styleName: "Heading", actualCombinedPreview: "PRIVATE_PREVIEW",
    }],
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  useAppStore.setState({
    ...initial, workspacePath: root, activeFilePath: root + "/draft.od", activeFileName: "draft.od",
    activeFileKind: "od", autoSaveEnabled: false, activeNativeTemplate: writing, dotxTemplates: [master],
    templateSnapshot: profile, effectiveStyle: profile, activeStyleId: profile.id,
    fileTree: ["doc.txt", "draft.od", "render-cache/notes.pdf", ...proofs, ".hidden/PRIVATE.txt"].map(relativePath => ({
      path: root + "/" + relativePath, relativePath, name: relativePath, kind: "txt", isDir: false,
    })),
    attachedFiles: [
      realReference,
      ...proofs.map(name => ({ path: root + "/" + name, name, kind: "txt" })),
    ],
    document: {
      ...initial.document, title: "Live", styleProfileId: profile.id, blocks: [
        { type: "heading", id: "heading", level: 1, text: "Public outline" },
        { type: "paragraph", id: "text", runs: [{ text: "Public paragraph" }] },
        { type: "image", id: "figure", src: "assets/kept.png" },
      ],
    },
    odAssets: { "assets/kept.png": "data:live", "assets/PRIVATE_OLD.png": "data:old" },
    pendingDiff: null, odCorruptError: null,
  }, true);
});
afterEach(() => { useAppStore.setState(initial, true); });

async function tool(name: string, args = {}, error = false) {
  const out = await executeTool(name, JSON.stringify(args));
  expect(out.result).not.toContain("PRIVATE");
  expect(out.isError, out.result).toBe(error);
  return JSON.parse(out.result);
}

describe("writing references and Studio privacy", () => {
  it("rejects direct proof and master paths before dispatch even in a stale tree or attachments", async () => {
    useAppStore.setState({selectedBlockIds:["PRIVATE_ORPHAN","heading"]});
    const prompt = buildSystemPrompt();
    expect(prompt).toContain("[direct-writing-v1]");
    expect(prompt).toContain("writing.revision");
    expect(prompt).toContain("appendRow");
    expect(prompt).toContain("newTable");
    expect(prompt).toContain(realReference.path);
    expect(prompt).not.toContain("PRIVATE");
    expect((await tool("list_workspace_files")).files).toHaveLength(3);
    for (const path of [
      ...proofs, ...proofs.map(name => root + "/" + name),
      "C:\\WORK\\COM.ONEDOC.DESKTOP\\RENDER-CACHE\\PRIVATE_PRINT.PDF", "C:/private/PRIVATE.od",
      ".hidden/PRIVATE.txt", "../private/PRIVATE.docx", "unlisted.pdf", {},
    ]) {
      expect(await tool("read_workspace_file", { path }, true)).toMatchObject({ code: "OD_PROTECTED" });
    }
    for (const read of [native.extractDocxText, native.extractPdfText, native.extractOdText, native.readTextFile]) {
      expect(read).not.toHaveBeenCalled();
    }
    native.extractPdfText.mockResolvedValueOnce("Reference");
    expect(await tool("read_workspace_file", { path: realReference.path })).toMatchObject({ content: "Reference" });
    native.extractPdfText.mockResolvedValueOnce("Ordinary cache notes");
    expect(await tool("read_workspace_file", { path: "render-cache/notes.pdf" })).toMatchObject({
      content: "Ordinary cache notes",
    });
    native.readTextFile.mockResolvedValueOnce("Reference");
    expect(await tool("read_workspace_file", { path: "DOC.txt", offset: 1 })).toMatchObject({
      path: "C:/work/doc.txt", content: "eference",
    });
    expect(native.readTextFile).toHaveBeenCalledWith("C:/work/doc.txt", { reference: true });
  });

  it("filters search before counting hits and ignores native diagnostic paths", async () => {
    native.searchWorkspace.mockResolvedValueOnce([
      ...proofs.map(name => ({ path: root + "/" + name, snippet: "PRIVATE_PROOF" })),
      { path: "C:/elsewhere/doc.txt", snippet: "PRIVATE_UNLISTED" },
      { path: root + "/doc.txt", name: "PRIVATE", relativePath: "PRIVATE", snippet: "Public", lineNumber: 5, matchCount: 1 },
    ]);
    expect(await tool("search_workspace", { query: "Public" })).toMatchObject({
      totalHits: 1, hits: [{ name: "doc.txt", relativePath: "doc.txt", snippet: "Public" }],
    });
    native.searchWorkspace.mockRejectedValueOnce(new Error("PRIVATE_SESSION"));
    await tool("search_workspace", { query: "Public" }, true);
    native.readTextFile.mockRejectedValueOnce(new Error("PRIVATE_PRINT"));
    await tool("read_workspace_file", { path: "doc.txt" }, true);
  });

  it("drops a result when its reference is detached or the document switches", async () => {
    native.extractPdfText.mockResolvedValueOnce("PRIVATE_PRINT");
    const late = tool("read_workspace_file", { path: realReference.path }, true);
    useAppStore.setState({ attachedFiles: [] });
    await late;
    native.searchWorkspace.mockResolvedValueOnce([{ path: root + "/doc.txt", snippet: "PRIVATE_PRINT" }]);
    const search = tool("search_workspace", { query: "Public" }, true);
    useAppStore.setState({ activeFilePath: root + "/next.od" });
    await search;
  });

  it("keeps master diagnostics and history-only media out of writing tools during proposal review", async () => {
    expect((await tool("inspect_style_profile")).activeStyle.name).toBe("Live");
    expect(await tool("od_edit", {
      summary: "Replace text", edits: [{ oldText: "Public paragraph", newText: "Revised paragraph" }],
    })).toMatchObject({ ok: true });
    expect(state().pendingDiff).not.toBeNull();
    expect(JSON.stringify(state().pendingDiff)).not.toContain("PRIVATE");
    expect(await tool("od_tree")).toMatchObject({
      assets: ["assets/kept.png"], blockCount: 3, hasPendingDiff: true,
      sections: [expect.objectContaining({ title: "Public outline" })],
    });
    expect((await tool("od_read")).content).toContain("Revised paragraph");
    expect((await tool("od_search", { query: "Revised" })).totalHits).toBe(1);
  });
});
