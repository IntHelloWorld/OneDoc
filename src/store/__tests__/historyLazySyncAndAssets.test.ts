import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemoryStorage } from "../../../tests/setup/memoryStorage";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../presets/stylePresets";
import { blocksToOdXml } from "../../lib/odxml";
import { computeStyleFingerprint } from "../../lib/style";
import type { DocDocument, OdPackagePayload } from "../../types/document";
import type { HeadingLayout, ParagraphLayout, TableLayout } from "../../types/layouts";
import {
  EMPTY_OD_ASSETS,
  pruneUnreferencedOdAssets,
  reconcileSavedOdAssets,
  transitionOdAssets,
} from "../services/assetManager";
import { HistoryManager } from "../services/historyManager";

const diskOd = new Map<string, OdPackagePayload>();
const diskText = new Map<string, { kind: "md" | "txt"; name: string; content: string }>();
const writeOdCalls: Array<{
  path: string;
  doc: DocDocument;
  fallbackAssets?: Record<string, string> | null;
}> = [];

vi.mock("../../lib/tauri", () => ({
  isTauriRuntime: () => true,
  listDotxTemplates: vi.fn(async () => []),
  saveDocumentAsDotxTemplate: vi.fn(async () => {
    throw new Error("unused");
  }),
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
  writeOdFile: vi.fn(
    async (
      filePath: string,
      doc: DocDocument,
      templateSnapshot: (typeof BUILTIN_STYLE_PRESETS)[0],
      docOverrides?: Record<string, unknown> | null,
      _workspaceRoot?: string | null,
      _sourceOdPath?: string | null,
      fallbackAssets?: Record<string, string> | null
    ) => {
      writeOdCalls.push({ path: filePath, doc: structuredClone(doc), fallbackAssets });
      const prevDisk = diskOd.get(filePath);
      const prevDiskAssets = prevDisk?.assets ?? {};
      const nextAssets: Record<string, string> = {};
      for (const b of doc.blocks) {
        if (b.type === "image" && b.src.startsWith("assets/")) {
          const resolved = prevDiskAssets[b.src] ?? fallbackAssets?.[b.src];
          if (!resolved) {
            throw new Error(`missing_assets: ${b.src}`);
          }
          nextAssets[b.src] = resolved;
        }
      }
      const prevKeys = new Set(Object.keys(prevDiskAssets));
      const nextKeys = new Set(Object.keys(nextAssets));
      let assetsWritten = 0;
      let assetsRemoved = 0;
      for (const k of nextKeys) {
        if (!prevKeys.has(k)) assetsWritten += 1;
      }
      for (const k of prevKeys) {
        if (!nextKeys.has(k)) assetsRemoved += 1;
      }
      const docXml = blocksToOdXml(doc.blocks, { profile: templateSnapshot });
      const manifest = {
        format: "onedoc-document" as const,
        schemaVersion: 1 as const,
        docId: doc.id,
        title: doc.title,
        templateId: templateSnapshot.id,
        templateName: templateSnapshot.name,
        templateHash: computeStyleFingerprint(templateSnapshot),
        updatedAt: "2026-06-01T12:00:00.000Z",
      };
      diskOd.set(filePath, {
        path: filePath,
        manifest,
        docXml,
        document: structuredClone(doc),
        templateSnapshot: cloneStyleProfile(templateSnapshot),
        docOverrides: (docOverrides ?? {}) as Record<string, never>,
        assets: nextAssets,
        warnings: [],
      });
      return {
        path: filePath,
        docXml,
        document: structuredClone(doc),
        manifest,
        assets: nextAssets,
        assetsWritten,
        assetsRemoved,
        warnings: [],
      };
    }
  ),
  writeTextFile: vi.fn(async () => {}),
  pickSaveOdPath: vi.fn(async () => null),
  pickWorkspaceFolder: vi.fn(async () => null),
  pickDocxFile: vi.fn(async () => null),
  pickImportDotxFile: vi.fn(async () => null),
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
    writeOdCalls.length = 0;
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

  it("saves and reopens detached heading layouts and references without matching labels", async () => {
    const { useAppStore } = await import("../useAppStore");
    const base = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
    const layouts: HeadingLayout[] = [
      { id: "last", level: 1, name: "末章", beforeTwips: 0, afterTwips: 80 },
      { id: "list", level: 2, name: "小节", leftTwips: 360, hangingTwips: 341 },
    ];
    const path = "C:/ws/heading.od";
    const document: DocDocument = {
      ...makeDoc("heading-layout-doc", ""), styleProfileId: base.id,
      blocks: [
        { type: "heading", id: "a", level: 1, text: "相同" },
        { type: "heading", id: "b", level: 2, text: "小节", layoutRef: "list" },
        { type: "heading", id: "c", level: 1, text: "相同", layoutRef: "last" },
      ],
    };
    useAppStore.setState({
      activeFileKind: "od", activeFilePath: path, activeFileName: "heading.od",
      workspacePath: "C:/ws", isDirty: true, document, templateSnapshot: base,
      activeStyleId: base.id, effectiveStyle: { ...base, headingLayouts: layouts },
      docOverrides: { "/headingLayouts": layouts },
    });
    expect(await useAppStore.getState().saveActiveFile()).toBe(true);
    expect(diskOd.get(path)?.docXml).toContain('layoutRef="last"');
    useAppStore.setState({
      activeFilePath: null, document: makeDoc("other", "其他"),
      docOverrides: {}, effectiveStyle: base,
    });
    await useAppStore.getState().openFileNode({
      name: "heading.od", relativePath: "heading.od", path, isDir: false, kind: "od",
    });
    const reopened = useAppStore.getState();
    expect(reopened.effectiveStyle.headingLayouts).toEqual(layouts);
    expect(reopened.templateSnapshot).not.toHaveProperty("headingLayouts");
    expect(reopened.document.blocks).toEqual(document.blocks);
  });

  it("reopens a detached table layout override and protects the edited grid during reset and undo", async () => {
    const { useAppStore: store } = await import("../useAppStore");
    const state = store.getState;
    const base = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
    const layout: TableLayout = {
      id: "small", name: "窄表", widthTwips: 1000, columnTwips: [200, 800],
      cells: [{ row: 0, col: 0, style: { fill: "none", paragraphFill: "#224466" } }],
    };
    const effective = { ...base, tableLayouts: [layout] };
    const path = "C:/ws/table.od";
    const document = makeDoc("table-layout-doc", "");
    store.setState({
      activeFileKind: "od", activeFilePath: path, activeFileName: "table.od",
      workspacePath: "C:/ws", document, templateSnapshot: base,
      activeStyleId: base.id, effectiveStyle: base, docOverrides: {},
    });
    expect(state().applyStyleToCurrentDoc(effective)).toBe(true);
    const body = '<table data-layout-ref="small"><tr><td colspan="2"><p>Title</p><p/></td></tr></table>';
    expect(state().updateOdDocXml("<od-doc>" + body + body + "<p>After</p></od-doc>")).toBe(true);
    const authored = state().document.blocks;
    expect(await state().saveActiveFile()).toBe(true);
    expect(diskOd.get(path)?.docXml.match(/data-layout-ref="small"/g)).toHaveLength(2);
    store.setState({
      activeFilePath: null, document: makeDoc("other", "其他"),
      docOverrides: {}, effectiveStyle: base,
    });
    await state().openFileNode({
      name: "table.od", relativePath: "table.od", path, isDir: false, kind: "od",
    });
    expect(state().effectiveStyle.tableLayouts).toEqual([layout]);
    expect(state().templateSnapshot).not.toHaveProperty("tableLayouts");
    expect(state().document.blocks).toEqual(authored);
    expect(state().resetStyleOverride("/tableLayouts")).toBe(false);
    expect(state().applyStyleToCurrentDoc({
      ...base, tableLayouts: [{ ...layout, columnTwips: [1000] }],
    })).toBe(false);
    expect(state().updateOdDocXml("<od-doc><p>After</p></od-doc>")).toBe(true);
    expect(state().resetStyleOverride("/tableLayouts")).toBe(true);
    const beforeUndo = state();
    beforeUndo.undo();
    expect(state().toast?.text).toContain("small");
    expect(state().undoStack).toBe(beforeUndo.undoStack);
    expect(state().redoStack).toBe(beforeUndo.redoStack);
    expect(state().applyStyleToCurrentDoc(effective)).toBe(true);
    state().undo();
    expect(state().document.blocks).toEqual(authored);
    state().redo();
    expect(state().document.blocks).toHaveLength(1);
  });

  it("rejects unresolved table layouts before writing or exporting and allows repair", async () => {
    const { useAppStore: store } = await import("../useAppStore");
    const { exportDocx, exportPdf } = await import("../../lib/tauri");
    const state = store.getState;
    const base = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
    const path = "C:/ws/table.od";
    store.setState({
      activeFileKind: "od", activeFilePath: path, activeFileName: "table.od",
      workspacePath: "C:/ws", document: makeDoc("table", ""), templateSnapshot: base,
      activeStyleId: base.id, effectiveStyle: base, docOverrides: {},
    });
    const xml = '<od-doc><table data-layout-ref="absent"><tr><td>Retain</td></tr></table></od-doc>';
    expect(state().updateOdDocXml(xml)).toBe(true);
    expect(await state().saveActiveFile()).toBe(false);
    expect(writeOdCalls).toEqual([]);
    expect(state().toast?.text).toContain("absent");
    expect(await state().exportActiveDocx("C:/ws/table.docx")).toBeNull();
    expect(await state().exportActivePdf("C:/ws/table.pdf")).toBeNull();
    expect(exportDocx).not.toHaveBeenCalled();
    expect(exportPdf).not.toHaveBeenCalled();
    expect(state().isDirty).toBe(true);
    expect(state().updateOdDocXml(xml.replace('data-layout-ref="absent"', 'data-grid="true"'))).toBe(true);
    expect(await state().saveActiveFile()).toBe(true);
    expect(diskOd.get(path)?.docXml).toContain("<td>Retain</td>");
  });

  it("reopens detached paragraph layouts, marks, blank lines and derived headings through ODXML", async () => {
    const { useAppStore } = await import("../useAppStore");
    const base = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
    const layouts: ParagraphLayout[] = [{
      id: "gap", name: "空行", beforeTwips: 0, snapToGrid: false, line: { rule: "exact", value: 345 },
      mark: { sizeHalfPt: 19, eastAsia: "宋体", snapToGrid: false },
    }];
    const headingLayouts: HeadingLayout[] = [{ id: "label", name: "标签", level: 2, paragraphLayoutRef: "gap" }];
    const path = "C:/ws/paragraph.od";
    const document: DocDocument = {
      ...makeDoc("paragraph-layout-doc", ""), styleProfileId: base.id,
      blocks: [
        { type: "heading", id: "h1", level: 2, layoutRef: "label", text: "标签" },
        { type: "paragraph", id: "a", layoutRef: "gap", indent: false, align: "right", runs: [{ text: "" }] },
        { type: "paragraph", id: "b", runs: [{ text: "" }] },
      ],
    };
    useAppStore.setState({
      activeFileKind: "od", activeFilePath: path, activeFileName: "paragraph.od",
      workspacePath: "C:/ws", isDirty: true, document, templateSnapshot: base,
      activeStyleId: base.id, effectiveStyle: { ...base, paragraphLayouts: layouts, headingLayouts },
      docOverrides: { "/paragraphLayouts": layouts, "/headingLayouts": headingLayouts },
    });
    expect(await useAppStore.getState().saveActiveFile()).toBe(true);
    expect(diskOd.get(path)?.docXml).toContain('indent="false" layoutRef="gap"></p>');
    useAppStore.setState({
      activeFilePath: null, document: makeDoc("other", "其他"), docOverrides: {}, effectiveStyle: base,
    });
    await useAppStore.getState().openFileNode({
      name: "paragraph.od", relativePath: "paragraph.od", path, isDir: false, kind: "od",
    });
    const reopened = useAppStore.getState();
    expect(reopened.templateSnapshot).not.toHaveProperty("paragraphLayouts");
    expect(reopened.effectiveStyle).toMatchObject({ paragraphLayouts: layouts, headingLayouts });
    expect(reopened.document.blocks).toStrictEqual(document.blocks);

    expect(reopened.updateOdDocXml(reopened.odDocXml.replace('layoutRef="gap"', 'layoutRef="missing"'))).toBe(true);
    expect(await useAppStore.getState().saveActiveFile()).toBe(false);
    expect(writeOdCalls).toHaveLength(1);
    expect(useAppStore.getState().toast?.text).toContain("missing");
    expect(useAppStore.getState().odDocXml).toContain('layoutRef="missing"');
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

  it("CB-4F-P1-01: deleting an embedded image, saving (disk GC), then Ctrl+Z Undo preserves odAssets and succeeds on subsequent save", async () => {
    const { useAppStore } = await import("../useAppStore");
    const template = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
    const filePath = "C:\\ws\\with-image.od";
    const assetKey = "assets/pic1.png";
    const assetData = "data:image/png;base64,iVBORw0KGgo=";

    const docWithImg: DocDocument = {
      id: "od-img-undo-1",
      title: "含图文档",
      styleProfileId: template.id,
      updatedAt: "2026-06-01T12:00:00.000Z",
      blocks: [
        { type: "paragraph", id: "p1", runs: [{ text: "图文混排" }] },
        { type: "image", id: "img1", src: assetKey, alt: "示例图" },
      ],
    };

    diskOd.set(filePath, {
      path: filePath,
      manifest: {
        format: "onedoc-document",
        schemaVersion: 1,
        docId: docWithImg.id,
        title: docWithImg.title,
        templateId: template.id,
        templateName: template.name,
        templateHash: computeStyleFingerprint(template),
        updatedAt: docWithImg.updatedAt,
      },
      docXml: blocksToOdXml(docWithImg.blocks, { profile: template }),
      document: docWithImg,
      templateSnapshot: template,
      docOverrides: {},
      assets: { [assetKey]: assetData },
      warnings: [],
    });

    await useAppStore.getState().openFileNode({
      name: "with-image.od",
      path: filePath,
      relativePath: "with-image.od",
      isDir: false,
      kind: "od",
    });
    expect(useAppStore.getState().odAssets[assetKey]).toBe(assetData);

    // 1. Delete image block -> undoStack still references assetKey
    const docWithoutImg: DocDocument = {
      ...useAppStore.getState().document,
      blocks: [{ type: "paragraph", id: "p1", runs: [{ text: "图文混排" }] }],
    };
    useAppStore.getState().updateDocument(docWithoutImg, true);
    expect(useAppStore.getState().odAssets[assetKey]).toBe(assetData);

    // 2. Save to disk -> Rust write_od_file GCs unreferenced assetKey on disk (saved.assets = {})
    const firstSaveOk = await useAppStore.getState().saveActiveFile({ silent: true });
    expect(firstSaveOk).toBe(true);
    expect(diskOd.get(filePath)?.assets).toEqual({});
    // In-memory odAssets MUST STILL retain assetKey because undoStack still references it!
    expect(useAppStore.getState().odAssets[assetKey]).toBe(assetData);

    // 3. Ctrl+Z Undo restores image block AND assetKey is intact for preview + re-save!
    useAppStore.getState().undo();
    expect(
      useAppStore.getState().document.blocks.some(
        (b) => b.type === "image" && b.src === assetKey
      )
    ).toBe(true);
    expect(useAppStore.getState().odAssets[assetKey]).toBe(assetData);

    // 4. Subsequent save MUST pass fallbackAssets containing assetKey so Rust re-embeds it instead of failing missing_assets!
    const secondSaveOk = await useAppStore.getState().saveActiveFile({ silent: true });
    expect(secondSaveOk).toBe(true);
    expect(writeOdCalls).toHaveLength(2);
    expect(writeOdCalls[1].fallbackAssets?.[assetKey]).toBe(assetData);
    expect(diskOd.get(filePath)?.assets[assetKey]).toBe(assetData);
  });
});
