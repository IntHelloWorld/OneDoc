import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemoryStorage } from "../../../tests/setup/memoryStorage";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../presets/stylePresets";
import { blocksToOdXml } from "../../lib/odXmlCodec";
import { computeStyleFingerprint } from "../../lib/styleOverrides";
import type { DocDocument, OdPackagePayload } from "../../types/document";
import {
  EMPTY_OD_ASSETS,
  pruneUnreferencedOdAssets,
  reconcileSavedOdAssets,
  transitionOdAssets,
} from "../services/assetManager";
import { HistoryManager } from "../services/historyManager";

const diskOd = new Map<string, OdPackagePayload>();
const diskText = new Map<string, { kind: "md" | "txt"; name: string; content: string }>();

vi.mock("../../lib/tauriBridge", () => ({
  isTauriRuntime: () => true,
  listInstalledStyles: vi.fn(async () => []),
  saveInstalledStyle: vi.fn(async (p) => p),
  deleteInstalledStyle: vi.fn(async () => true),
  migrateLegacyStyles: vi.fn(async () => []),
  scanWorkspace: vi.fn(async () => []),
  readOdFile: vi.fn(async (p: string) => {
    const found = diskOd.get(p);
    if (!found) throw new Error(`missing .od: ${p}`);
    return structuredClone(found);
  }),
  readWorkspaceFile: vi.fn(async (p: string) => {
    const found = diskText.get(p);
    if (!found) throw new Error(`missing file: ${p}`);
    return { path: p, ...found };
  }),
  writeOdFile: vi.fn(async (req: { path: string; docXml: string; document: DocDocument; templateSnapshot: typeof BUILTIN_STYLE_PRESETS[0] }) => ({
    path: req.path,
    docXml: req.docXml,
    document: req.document,
    manifest: {
      format: "onedoc-document",
      schemaVersion: 1,
      docId: req.document.id,
      title: req.document.title,
      templateId: req.templateSnapshot.id,
      templateName: req.templateSnapshot.name,
      templateHash: computeStyleFingerprint(req.templateSnapshot),
      updatedAt: "2026-06-01T12:00:00.000Z",
    },
    assets: {},
    warnings: [],
  })),
  writeTextFile: vi.fn(async () => {}),
  pickSaveOdPath: vi.fn(async () => null),
  pickWorkspaceFolder: vi.fn(async () => null),
  pickDocxFile: vi.fn(async () => null),
  pickImportOdsFile: vi.fn(async () => null),
  pickExportOdsPath: vi.fn(async () => null),
  pickSaveDocxPath: vi.fn(async () => null),
  pickSavePdfPath: vi.fn(async () => null),
  createSampleWorkspace: vi.fn(async () => ""),
  analyzeDocxStyles: vi.fn(async () => {
    throw new Error("unused");
  }),
  applyRoleMappingToProfile: vi.fn(async () => {
    throw new Error("unused");
  }),
  extractDocxStyleProfile: vi.fn(async () => {
    throw new Error("unused");
  }),
  importDocxToAstWithMapping: vi.fn(async () => {
    throw new Error("unused");
  }),
  importStyleOds: vi.fn(async () => {
    throw new Error("unused");
  }),
  exportStyleOds: vi.fn(async () => ""),
  checkInstalledFonts: vi.fn(async () => []),
  exportDocx: vi.fn(async () => ""),
  exportDocxRedline: vi.fn(async () => ""),
  exportPdf: vi.fn(async () => ({ ok: true })),
  saveRecoveryDraft: vi.fn(async (d) => d),
  loadRecoveryDraft: vi.fn(async () => null),
  clearRecoveryDraft: vi.fn(async () => false),
}));

function makeDoc(id: string, text: string): DocDocument {
  return {
    id,
    title: "测试文档",
    styleProfileId: BUILTIN_STYLE_PRESETS[0].id,
    updatedAt: "2026-06-01T12:00:00.000Z",
    blocks: [{ type: "paragraph", id: "p1", runs: [{ text }] }],
  };
}

describe("PR-4d-3: HistoryManager (800ms coalescing), lazy serialization, and odAssets lifecycle", () => {
  beforeEach(() => {
    vi.resetModules();
    resetMemoryStorage();
    diskOd.clear();
    diskText.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("HistoryManager coalesces typing edits within 800ms and splits frames after >800ms or on discrete ops", () => {
    const hm = new HistoryManager({ maxSteps: 50, coalesceWindowMs: 800 });
    const d0 = makeDoc("doc-1", "v0");
    const d1 = makeDoc("doc-1", "v1");
    const d2 = makeDoc("doc-1", "v2");
    const d3 = makeDoc("doc-1", "v3");
    const d4 = makeDoc("doc-1", "v4");

    // Typing burst: t=0, t=300, t=1000 (700ms delta <= 800ms) -> single undo frame holding d0
    hm.record(d0, { kind: "typing-raw", now: 1000 });
    hm.record(d1, { kind: "typing-raw", now: 1300 });
    const afterBurst = hm.record(d2, { kind: "typing-raw", now: 2000 });
    expect(afterBurst.undoStack).toEqual([d0]);

    // Pause > 800ms (2900 - 2000 = 900ms) -> new undo frame holding d3
    const afterPause = hm.record(d3, { kind: "typing-raw", now: 2900 });
    expect(afterPause.undoStack).toEqual([d0, d3]);

    // Discrete op immediately after (within 100ms) -> NEVER coalesces
    const afterDiscrete = hm.record(d4, { kind: "discrete", now: 3000 });
    expect(afterDiscrete.undoStack).toEqual([d0, d3, d4]);

    // Undo / Redo round-trip
    const u1 = hm.undo(makeDoc("doc-1", "v5"));
    expect(u1.target).toBe(d4);
    expect(u1.undoStack).toEqual([d0, d3]);
    expect(u1.redoStack).toHaveLength(1);

    const r1 = hm.redo(d4);
    expect(r1.target?.blocks[0]).toMatchObject({ runs: [{ text: "v5" }] });
    expect(r1.undoStack).toEqual([d0, d3, d4]);
    expect(r1.redoStack).toHaveLength(0);
  });

  it("store coalesces rapid updateRawText / updateOdDocXml edits within 800ms and lazily serializes by file kind", async () => {
    const { useAppStore } = await import("../useAppStore");
    const template = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);

    // 1. Open .md file -> odDocXml stays empty (lazy), rawText holds markdown
    diskText.set("C:\\ws\\notes.md", {
      kind: "md",
      name: "notes.md",
      content: "# 标题\n\n第一行",
    });
    await useAppStore.getState().openFileNode({
      name: "notes.md",
      path: "C:\\ws\\notes.md",
      relativePath: "notes.md",
      isDir: false,
      kind: "md",
    });
    expect(useAppStore.getState().odDocXml).toBe("");
    expect(useAppStore.getState().rawText).toContain("第一行");

    // Rapid typing in .md within 800ms -> 1 coalesced undo frame, odDocXml still ""
    useAppStore.getState().updateRawText("# 标题\n\n第一行A");
    vi.advanceTimersByTime(250);
    useAppStore.getState().updateRawText("# 标题\n\n第一行AB");
    vi.advanceTimersByTime(250);
    useAppStore.getState().updateRawText("# 标题\n\n第一行ABC");
    expect(useAppStore.getState().undoStack).toHaveLength(1);
    expect(useAppStore.getState().odDocXml).toBe("");

    // Pause > 800ms -> 2nd undo frame
    vi.advanceTimersByTime(900);
    useAppStore.getState().updateRawText("# 标题\n\n第一行ABCD");
    expect(useAppStore.getState().undoStack).toHaveLength(2);
    expect(useAppStore.getState().odDocXml).toBe("");

    // 2. Open .od file -> rawText stays empty (lazy), odDocXml holds XML
    const doc = makeDoc("od-lazy-1", "初始段落");
    const xml = blocksToOdXml(doc.blocks, { profile: template });
    diskOd.set("C:\\ws\\lazy.od", {
      path: "C:\\ws\\lazy.od",
      manifest: {
        format: "onedoc-document",
        schemaVersion: 1,
        docId: doc.id,
        title: doc.title,
        templateId: template.id,
        templateName: template.name,
        templateHash: computeStyleFingerprint(template),
        updatedAt: doc.updatedAt,
      },
      docXml: xml,
      document: doc,
      templateSnapshot: template,
      docOverrides: {},
      assets: { "assets/pic1.png": "data:image/png;base64,AAAA" },
      warnings: [],
    });

    await useAppStore.getState().openFileNode({
      name: "lazy.od",
      path: "C:\\ws\\lazy.od",
      relativePath: "lazy.od",
      isDir: false,
      kind: "od",
    });
    expect(useAppStore.getState().rawText).toBe("");
    expect(useAppStore.getState().odDocXml).toContain("初始段落");
    expect(useAppStore.getState().undoStack).toHaveLength(0);

    // Rapid XML typing within 800ms -> 1 coalesced undo frame, rawText stays ""
    useAppStore.getState().updateOdDocXml('<?xml version="1.0" encoding="UTF-8"?>\n<od-doc version="1">\n  <p>改1</p>\n</od-doc>');
    vi.advanceTimersByTime(300);
    useAppStore.getState().updateOdDocXml('<?xml version="1.0" encoding="UTF-8"?>\n<od-doc version="1">\n  <p>改2</p>\n</od-doc>');
    expect(useAppStore.getState().undoStack).toHaveLength(1);
    expect(useAppStore.getState().rawText).toBe("");

    // Undo restores initial paragraph and still skips eager markdown serialization
    useAppStore.getState().undo();
    expect(useAppStore.getState().rawText).toBe("");
    expect(useAppStore.getState().odDocXml).toContain("初始段落");
  });

  it("odAssets lifecycle preserves unchanged refs, prunes orphans safely, and revokes unused blob URLs", () => {
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    const initial = transitionOdAssets(EMPTY_OD_ASSETS, {
      "assets/a.png": "blob:onedoc/a",
      "assets/b.png": "blob:onedoc/b",
    });
    expect(Object.keys(initial)).toEqual(["assets/a.png", "assets/b.png"]);

    // Identical saved map preserves exact object identity (zero memo churn)
    const afterSameSave = reconcileSavedOdAssets(
      initial,
      { "assets/a.png": "blob:onedoc/a", "assets/b.png": "blob:onedoc/b" },
      false
    );
    expect(afterSameSave).toBe(initial);
    expect(revokeSpy).not.toHaveBeenCalled();

    // Pruning keeps assets referenced in active doc OR undo stack, drops unreferenced & revokes blob URL
    const pruned = pruneUnreferencedOdAssets(initial, [
      [{ type: "image", id: "img1", src: "assets/a.png" }],
    ]);
    expect(Object.keys(pruned)).toEqual(["assets/a.png"]);
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith("blob:onedoc/b");

    // Switching to non-.od document releases remaining blob URL and returns frozen EMPTY_OD_ASSETS
    const cleared = transitionOdAssets(pruned, null);
    expect(cleared).toBe(EMPTY_OD_ASSETS);
    expect(revokeSpy).toHaveBeenCalledTimes(2);
    expect(revokeSpy).toHaveBeenLastCalledWith("blob:onedoc/a");
  });
});
