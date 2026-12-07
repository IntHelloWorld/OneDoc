import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemoryStorage } from "../../../tests/setup/memoryStorage";
import {
  readRepoJsonFile,
  readRepoTextFile,
} from "../../../tests/setup/fixtureIo.mjs";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../presets/stylePresets";
import { blocksToOdXml } from "../../lib/odxml";
import { computeStyleFingerprint } from "../../lib/style";
import type {
  DocDocument,
  OdManifest,
  OdPackagePayload,
  OdSaveResult,
  RecoveryDraft,
} from "../../types/document";
import type {
  DocStyleOverrides,
  DotxTemplateEntry,
  SaveAsTemplateRequest,
  StyleProfile,
} from "../../types/style";
import type { FileTreeNode } from "../../types/workspace";

interface StoreBridgeMock {
  isTauri: boolean;
  odDiskStore: Map<string, OdPackagePayload>;
  writeOdCalls: Array<{
    path: string;
    doc: DocDocument;
    templateSnapshot: StyleProfile;
    docOverrides?: DocStyleOverrides | null;
  }>;
  exportPdfCalls: Array<{
    outputPath: string;
    workspaceRoot?: string | null;
    htmlContent?: string | null;
    odPath?: string | null;
  }>;
  exportDocxRedlineCalls: Array<{
    outputPath: string;
    author?: string;
    odPath?: string | null;
  }>;
  savedTemplateRequests: SaveAsTemplateRequest[];
  switchedDocSessions: string[];
  recoveryDrafts: Map<string, RecoveryDraft>;
}

function recoveryKeyForPath(p: string): string {
  return `path:${p.trim().replace(/\\/g, "/").toLowerCase()}`;
}

function recoveryKeyForDoc(docId: string): string {
  return `doc:${docId.trim()}`;
}

const bridge: StoreBridgeMock = {
  isTauri: true,
  odDiskStore: new Map(),
  writeOdCalls: [],
  exportPdfCalls: [],
  exportDocxRedlineCalls: [],
  savedTemplateRequests: [],
  switchedDocSessions: [],
  recoveryDrafts: new Map(),
};

function resetStoreBridge(): void {
  bridge.isTauri = true;
  bridge.odDiskStore.clear();
  bridge.writeOdCalls = [];
  bridge.exportPdfCalls = [];
  bridge.exportDocxRedlineCalls = [];
  bridge.savedTemplateRequests = [];
  bridge.switchedDocSessions = [];
  bridge.recoveryDrafts.clear();
}

function getPreset(id: string): StyleProfile {
  const found = BUILTIN_STYLE_PRESETS.find((p) => p.id === id);
  if (!found) throw new Error(`Missing preset ${id}`);
  return cloneStyleProfile(found);
}

vi.mock("../../lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/tauri")>();
  return {
    ...actual,
    isTauriRuntime: () => bridge.isTauri,
    scanWorkspace: vi.fn(async (): Promise<FileTreeNode[]> => []),
    readOdFile: vi.fn(async (path: string): Promise<OdPackagePayload> => {
      const payload = bridge.odDiskStore.get(path);
      if (!payload) {
        throw new Error(`Mock .od file not found: ${path}`);
      }
      return JSON.parse(JSON.stringify(payload)) as OdPackagePayload;
    }),
    writeOdFile: vi.fn(
      async (
        path: string,
        doc: DocDocument,
        templateSnapshot: StyleProfile,
        docOverrides?: DocStyleOverrides | null,
        _workspaceRoot?: string | null,
        _sourceOdPath?: string | null,
        fallbackAssets?: Record<string, string> | null
      ): Promise<OdSaveResult> => {
        const savedDoc = JSON.parse(JSON.stringify(doc)) as DocDocument;
        const savedTemplate = cloneStyleProfile(templateSnapshot);
        const savedOverrides = docOverrides
          ? (JSON.parse(JSON.stringify(docOverrides)) as DocStyleOverrides)
          : {};
        const docXml = blocksToOdXml(savedDoc.blocks, { profile: savedTemplate });
        const now = new Date().toISOString();
        const manifest: OdManifest = {
          format: "onedoc-document",
          schemaVersion: 1,
          docId: savedDoc.id,
          title: savedDoc.title,
          templateId: savedTemplate.id,
          templateName: savedTemplate.name,
          templateHash: computeStyleFingerprint(savedTemplate),
          updatedAt: now,
        };
        const assets = fallbackAssets ? { ...fallbackAssets } : {};

        bridge.writeOdCalls.push({
          path,
          doc: savedDoc,
          templateSnapshot: savedTemplate,
          docOverrides: savedOverrides,
        });
        bridge.odDiskStore.set(path, {
          path,
          manifest,
          docXml,
          document: savedDoc,
          templateSnapshot: savedTemplate,
          docOverrides: savedOverrides,
          assets,
          warnings: [],
        });

        return {
          path,
          manifest,
          docXml,
          document: savedDoc,
          assets,
          assetsWritten: 0,
          assetsRemoved: 0,
          warnings: [],
        };
      }
    ),
    saveDocumentAsDotxTemplate: vi.fn(
      async (request: SaveAsTemplateRequest): Promise<DotxTemplateEntry> => {
        bridge.savedTemplateRequests.push(request);
        const cloned = cloneStyleProfile(request.styleProfile);
        return {
          id: cloned.id,
          name: request.name,
          description: request.description ?? "",
          category: request.category,
          shellHash: "mock-shell-hash",
          sourceKind: "external_dotx",
          profile: cloned,
          roleMap: {},
          fonts: [],
          warnings: [],
        };
      }
    ),
    exportPdf: vi.fn(
      async (
        _doc: DocDocument,
        _style: StyleProfile,
        outputPath: string,
        workspaceRoot?: string | null,
        htmlContent?: string | null,
        odPath?: string | null
      ) => {
        bridge.exportPdfCalls.push({ outputPath, workspaceRoot, htmlContent, odPath });
        return { ok: true, outputPath, engine: "mock", message: "ok" };
      }
    ),
    exportDocxRedline: vi.fn(
      async (
        _baseDoc: DocDocument,
        _proposedDoc: DocDocument,
        _style: StyleProfile,
        outputPath: string,
        author?: string,
        odPath?: string | null
      ) => {
        bridge.exportDocxRedlineCalls.push({ outputPath, author, odPath });
        return outputPath;
      }
    ),
    listDotxTemplates: vi.fn(async (): Promise<DotxTemplateEntry[]> => []),
    saveRecoveryDraft: vi.fn(async (draft: RecoveryDraft): Promise<RecoveryDraft> => {
      const stored: RecoveryDraft = { ...draft };
      const key = stored.path?.trim()
        ? recoveryKeyForPath(stored.path)
        : recoveryKeyForDoc(stored.docId);
      bridge.recoveryDrafts.set(key, stored);
      return stored;
    }),
    loadRecoveryDraft: vi.fn(
      async (
        filePath?: string | null,
        docId?: string | null
      ): Promise<RecoveryDraft | null> => {
        if (filePath?.trim()) {
          const byPath = bridge.recoveryDrafts.get(recoveryKeyForPath(filePath));
          if (byPath) return { ...byPath };
        }
        if (docId?.trim()) {
          const byDoc = bridge.recoveryDrafts.get(recoveryKeyForDoc(docId));
          if (byDoc) return { ...byDoc };
        }
        return null;
      }
    ),
    clearRecoveryDraft: vi.fn(
      async (
        filePath?: string | null,
        docId?: string | null
      ): Promise<boolean> => {
        let removed = false;
        if (filePath?.trim()) {
          removed = bridge.recoveryDrafts.delete(recoveryKeyForPath(filePath)) || removed;
        }
        if (docId?.trim()) {
          removed = bridge.recoveryDrafts.delete(recoveryKeyForDoc(docId)) || removed;
        }
        return removed;
      }
    ),
    piStartSidecar: vi.fn(async () => ({
      running: false,
      instanceId: 1,
    })),
    piSendCommand: vi.fn(async () => 1),
    subscribePiToolRequest: vi.fn(async () => () => {}),
    subscribePiAgentEvent: vi.fn(async () => () => {}),
    subscribePiSidecarExit: vi.fn(async () => () => {}),
  };
});

function makeOdPayload(opts: {
  path: string;
  docId: string;
  title: string;
  template: StyleProfile;
  docOverrides?: DocStyleOverrides;
  docBlocks: DocDocument["blocks"];
  docXml?: string;
  updatedAt?: string;
}): OdPackagePayload {
  const updatedAt = opts.updatedAt ?? "2026-01-01T00:00:00.000Z";
  const doc: DocDocument = {
    id: opts.docId,
    title: opts.title,
    styleProfileId: opts.template.id,
    blocks: opts.docBlocks,
    updatedAt,
  };
  return {
    path: opts.path,
    manifest: {
      format: "onedoc-document",
      schemaVersion: 1,
      docId: opts.docId,
      title: opts.title,
      templateId: opts.template.id,
      templateName: opts.template.name,
      templateHash: computeStyleFingerprint(opts.template),
      updatedAt,
    },
    docXml: opts.docXml ?? blocksToOdXml(doc.blocks, { profile: opts.template }),
    document: doc,
    templateSnapshot: cloneStyleProfile(opts.template),
    docOverrides: opts.docOverrides ?? {},
    assets: {},
    warnings: [],
  };
}

describe("useAppStore P0 characterization suite", () => {
  beforeEach(async () => {
    vi.resetModules();
    resetMemoryStorage();
    resetStoreBridge();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
    const { storeEvents } = await import("../services/storeEvents");
    storeEvents.on("document:switched", ({ docKey }) => {
      if (docKey) bridge.switchedDocSessions.push(docKey);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("Scenario 1: opens .od file, reconciles block IDs against payload blocks, and switches agent session", async () => {
    const { useAppStore } = await import("../useAppStore");
    const academic = getPreset("academic-thesis");
    const filePath = "C:\\ws\\report.od";

    // Payload `document.blocks` carries stable IDs (`s1`, `p1`, `p2`); `docXml` carries no `id` attrs
    // and edits p2 slightly + adds a new paragraph -> reconcileBlockIds must preserve s1, p1, p2 and allocate fresh p3.
    const payload = makeOdPayload({
      path: filePath,
      docId: "doc-open-1",
      title: "季度技术报告",
      template: academic,
      docOverrides: { "/headerFooter/headerText": "专项页眉" },
      docBlocks: [
        { type: "heading", id: "s1", level: 1, text: "总体进展" },
        { type: "paragraph", id: "p1", runs: [{ text: "第一段稳定基准文本。" }] },
        { type: "paragraph", id: "p2", runs: [{ text: "第二段待轻微修订的基准文本。" }] },
      ],
      docXml: [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<od-doc version="1">',
        "  <h1>总体进展</h1>",
        "  <p>第一段稳定基准文本。</p>",
        "  <p>第二段待轻微修订的新版本文本。</p>",
        "  <p>全新追加的末尾总结段落。</p>",
        "</od-doc>",
      ].join("\n"),
    });
    bridge.odDiskStore.set(filePath, payload);

    await useAppStore.getState().openFileNode({
      name: "report.od",
      path: filePath,
      relativePath: "report.od",
      isDir: false,
      kind: "od",
    });

    const st = useAppStore.getState();
    expect(st.activeFilePath).toBe(filePath);
    expect(st.activeFileKind).toBe("od");
    expect(st.isDirty).toBe(false);
    expect(st.getActiveStyle().headerFooter.headerText).toBe("专项页眉");
    expect(st.document.blocks.map((b) => b.id)).toEqual(["s1", "p1", "p2", "p3"]);
    expect(bridge.switchedDocSessions).toContain(filePath);
  });

  it("Scenario 1b: opens Rust G1 golden od_package_payload.json directly into useAppStore", async () => {
    const { useAppStore } = await import("../useAppStore");
    const g1Payload = readRepoJsonFile<OdPackagePayload>(
      "src-tauri",
      "tests",
      "fixtures",
      "ipc",
      "od_package_payload.json"
    );
    bridge.odDiskStore.set(g1Payload.path, g1Payload);

    await useAppStore.getState().openFileNode({
      name: "report.od",
      path: g1Payload.path,
      relativePath: "report.od",
      isDir: false,
      kind: "od",
    });

    const st = useAppStore.getState();
    expect(st.activeFilePath).toBe(g1Payload.path);
    expect(st.activeFileKind).toBe("od");
    expect(st.isDirty).toBe(false);
    expect(st.odManifest?.docId).toBe(g1Payload.manifest.docId);
    expect(st.activeStyleId).toBe(g1Payload.templateSnapshot.id);
    expect(st.docOverrides).toEqual(g1Payload.docOverrides);
    expect(st.getActiveStyle().headerFooter.headerText).toBe("自定义页眉");
    expect(Object.keys(st.odAssets)).toEqual(["assets/0123456789abcdef.png"]);
    // G1 docXml contains `<od-title>OneDoc IPC 黄金契约样张</od-title>`, which reconciles to `ttl1`
    expect(st.document.blocks).toHaveLength(1);
    expect(st.document.blocks[0]).toMatchObject({
      type: "title",
      id: "ttl1",
      text: "OneDoc IPC 黄金契约样张",
    });
    expect(bridge.switchedDocSessions).toContain(g1Payload.path);
  });

  it("Scenario 2: edit -> undo/redo -> 1500ms auto-save -> manual save -> reopen round-trip", async () => {
    const { useAppStore } = await import("../useAppStore");
    const academic = getPreset("academic-thesis");
    const filePath = "C:\\ws\\roundtrip.od";

    bridge.odDiskStore.set(
      filePath,
      makeOdPayload({
        path: filePath,
        docId: "doc-rt-1",
        title: "往返测试文档",
        template: academic,
        docBlocks: [
          { type: "heading", id: "s1", level: 1, text: "引言" },
          { type: "paragraph", id: "p1", runs: [{ text: "初始正文" }] },
        ],
      })
    );

    const node: FileTreeNode = {
      name: "roundtrip.od",
      path: filePath,
      relativePath: "roundtrip.od",
      isDir: false,
      kind: "od",
    };
    await useAppStore.getState().openFileNode(node);

    // Edit document
    const editedDoc: DocDocument = {
      ...useAppStore.getState().document,
      blocks: [
        { type: "heading", id: "s1", level: 1, text: "引言" },
        { type: "paragraph", id: "p1", runs: [{ text: "修改后的正文内容" }] },
      ],
    };
    useAppStore.getState().updateDocument(editedDoc, true);
    expect(useAppStore.getState().isDirty).toBe(true);
    expect(useAppStore.getState().undoStack).toHaveLength(1);

    // Undo and redo verify state fidelity
    useAppStore.getState().undo();
    expect(
      (
        useAppStore.getState().document.blocks[1] as Extract<
          DocDocument["blocks"][number],
          { type: "paragraph" }
        >
      ).runs[0].text
    ).toBe("初始正文");
    useAppStore.getState().redo();
    expect(
      (
        useAppStore.getState().document.blocks[1] as Extract<
          DocDocument["blocks"][number],
          { type: "paragraph" }
        >
      ).runs[0].text
    ).toBe("修改后的正文内容");

    // Auto-save fires after 1500ms debounce
    await vi.advanceTimersByTimeAsync(1500);
    expect(bridge.writeOdCalls).toHaveLength(1);
    expect(useAppStore.getState().isDirty).toBe(false);
    expect(useAppStore.getState().lastSavedAt).not.toBeNull();

    // Another edit + explicit manual save + reopen
    useAppStore.getState().updateDocument(
      {
        ...useAppStore.getState().document,
        blocks: [
          { type: "heading", id: "s1", level: 1, text: "引言" },
          { type: "paragraph", id: "p1", runs: [{ text: "手动保存最终稿" }] },
        ],
      },
      true
    );
    const savedOk = await useAppStore.getState().saveActiveFile();
    expect(savedOk).toBe(true);
    expect(bridge.writeOdCalls).toHaveLength(2);
    expect(useAppStore.getState().isDirty).toBe(false);

    // Reopen from mock disk store and confirm clean round-trip
    await useAppStore.getState().openFileNode(node);
    const reopened = useAppStore.getState();
    expect(reopened.isDirty).toBe(false);
    expect(
      (
        reopened.document.blocks[1] as Extract<
          DocDocument["blocks"][number],
          { type: "paragraph" }
        >
      ).runs[0].text
    ).toBe("手动保存最终稿");
  });

  it("Scenario 3: template switching, RFC 6901 overrides, override reset, and cross-ref tracking", async () => {
    const { useAppStore } = await import("../useAppStore");
    const academic = getPreset("academic-thesis");
    const filePath = "C:\\ws\\style-switch.od";

    bridge.odDiskStore.set(
      filePath,
      makeOdPayload({
        path: filePath,
        docId: "doc-style-1",
        title: "样式切换测试",
        template: academic,
        docBlocks: [
          { type: "heading", id: "s1", level: 1, text: "绪论" },
          { type: "heading", id: "s2", level: 2, text: "研究现状" },
          { type: "paragraph", id: "p1", runs: [{ text: "详见第 1.1 节分析。" }] },
        ],
      })
    );

    await useAppStore.getState().openFileNode({
      name: "style-switch.od",
      path: filePath,
      relativePath: "style-switch.od",
      isDir: false,
      kind: "od",
    });

    // Apply local document override
    const editedStyle = cloneStyleProfile(useAppStore.getState().getActiveStyle());
    editedStyle.headerFooter.headerText = "局部自定义页眉";
    editedStyle.typography.body.sizePt = 13;
    const applied = useAppStore.getState().applyStyleToCurrentDoc(editedStyle);
    expect(applied).toBe(true);
    expect(useAppStore.getState().docOverrides).toEqual({
      "/headerFooter/headerText": "局部自定义页眉",
      "/typography/body/sizePt": 13,
    });
    expect(useAppStore.getState().getActiveStyle().typography.body.sizePt).toBe(13);

    // Reset a single override pointer
    useAppStore.getState().resetStyleOverride("/typography/body/sizePt");
    expect(useAppStore.getState().docOverrides).toEqual({
      "/headerFooter/headerText": "局部自定义页眉",
    });
    expect(useAppStore.getState().getActiveStyle().typography.body.sizePt).toBe(12);

    // Switch template keeping compatible overrides
    const prevBlocksRef = useAppStore.getState().document.blocks;
    const prevStyleVer = useAppStore.getState().styleVersion;
    useAppStore
      .getState()
      .switchDocumentTemplate("gov-gbt9704", { keepOverrides: true });

    const afterSwitch = useAppStore.getState();
    expect(afterSwitch.activeStyleId).toBe("gov-gbt9704");
    expect(afterSwitch.styleVersion).toBe(prevStyleVer + 1);
    expect(afterSwitch.getActiveStyle().headerFooter.headerText).toBe("局部自定义页眉");
    expect(afterSwitch.getActiveStyle().numbering.schemeId).toBe("gov");
    // Characterizes why B4 happens: pure template switch keeps `document.blocks` unchanged when no block mutated
    expect(afterSwitch.document.blocks).toBe(prevBlocksRef);
  });

  it("Scenario 4: corrupt XML recovery draft 500ms debounce, save block, reopen detection, restore & discard", async () => {
    const { useAppStore } = await import("../useAppStore");
    const academic = getPreset("academic-thesis");
    const filePath = "C:\\ws\\recovery.od";

    bridge.odDiskStore.set(
      filePath,
      makeOdPayload({
        path: filePath,
        docId: "doc-rec-1",
        title: "恢复草稿测试",
        template: academic,
        updatedAt: "2026-06-01T10:00:00.000Z",
        docBlocks: [
          { type: "paragraph", id: "p1", runs: [{ text: "磁盘上的合法正文" }] },
        ],
      })
    );

    const node: FileTreeNode = {
      name: "recovery.od",
      path: filePath,
      relativePath: "recovery.od",
      isDir: false,
      kind: "od",
    };
    await useAppStore.getState().openFileNode(node);

    // Introduce invalid XML in source mode -> marks odCorruptError & schedules 500ms recovery draft
    const brokenXml = '<od-doc version="1">\n  <p>未闭合的草稿段落\n</od-doc>';
    const ok = useAppStore.getState().updateOdDocXml(brokenXml);
    expect(ok).toBe(false);
    expect(useAppStore.getState().odCorruptError).toBeTruthy();
    expect(useAppStore.getState().isDirty).toBe(true);

    // Advance 500ms -> recovery draft written via native recoveryApi (OD-4 B); zero localStorage fallback & auto-save MUST NOT fire
    await vi.advanceTimersByTimeAsync(2000);
    expect(bridge.writeOdCalls).toHaveLength(0);
    const nativeDraft = bridge.recoveryDrafts.get(recoveryKeyForPath(filePath));
    expect(nativeDraft).toBeDefined();
    expect(nativeDraft?.xml).toBe(brokenXml);
    expect(nativeDraft?.path).toBe(filePath);
    // Strict OD-4 B invariant: zero localStorage recovery writes
    for (let i = 0; i < localStorage.length; i += 1) {
      expect(localStorage.key(i)).not.toContain("odRecovery");
    }

    // Explicit manual save while corrupt must refuse writeOdFile and return false
    const saveResult = await useAppStore.getState().saveActiveFile();
    expect(saveResult).toBe(false);
    expect(bridge.writeOdCalls).toHaveLength(0);

    // Reopen same file (disk updatedAt is 10:00 < draft savedAt 12:00) -> pendingOdRecoveryDraft detected via loadRecoveryDraft!
    await useAppStore.getState().openFileNode(node);
    expect(useAppStore.getState().pendingOdRecoveryDraft).not.toBeNull();
    expect(useAppStore.getState().pendingOdRecoveryDraft?.xml).toBe(brokenXml);

    // Restore draft -> loads brokenXml into odDocXml and switches viewMode to "source"
    useAppStore.getState().restoreOdRecoveryDraft();
    expect(useAppStore.getState().viewMode).toBe("source");
    expect(useAppStore.getState().odDocXml).toBe(brokenXml);
    expect(useAppStore.getState().odCorruptError).toBeTruthy();

    // Discard draft clears native recovery draft via clearRecoveryDraft
    useAppStore.getState().discardOdRecoveryDraft();
    await Promise.resolve();
    expect(bridge.recoveryDrafts.get(recoveryKeyForPath(filePath))).toBeUndefined();
    expect(useAppStore.getState().pendingOdRecoveryDraft).toBeNull();

    // Verify odRecoveryStorage.ts has zero localStorage fallback references
    const recoverySrc = readRepoTextFile(
      "src",
      "store",
      "services",
      "odRecoveryStorage.ts"
    );
    expect(recoverySrc).not.toContain("localStorage");
    expect(recoverySrc).not.toContain("odRecovery.v1");
  });

  it("Scenario 5: Agent proposal -> partial accept/reject -> acceptAll/rejectAll diff review", async () => {
    const { useAppStore } = await import("../useAppStore");
    const academic = getPreset("academic-thesis");
    const filePath = "C:\\ws\\diff-review.od";

    bridge.odDiskStore.set(
      filePath,
      makeOdPayload({
        path: filePath,
        docId: "doc-diff-1",
        title: "审阅测试",
        template: academic,
        docBlocks: [
          { type: "heading", id: "s1", level: 1, text: "章节一" },
          { type: "paragraph", id: "p1", runs: [{ text: "第一段原文内容" }] },
          { type: "paragraph", id: "p2", runs: [{ text: "第二段原文内容" }] },
        ],
      })
    );
    await useAppStore.getState().openFileNode({
      name: "diff-review.od",
      path: filePath,
      relativePath: "diff-review.od",
      isDir: false,
      kind: "od",
    });

    useAppStore.getState().setViewMode("source");
    useAppStore.getState().applyAgentProposal("修订两段表述", [
      { type: "heading", id: "s1", level: 1, text: "章节一" },
      { type: "paragraph", id: "p1", runs: [{ text: "第一段 AI 修订后内容" }] },
      { type: "paragraph", id: "p2", runs: [{ text: "第二段 AI 修订后内容" }] },
    ]);

    const diff = useAppStore.getState().pendingDiff;
    expect(diff).not.toBeNull();
    expect(useAppStore.getState().viewMode).toBe("preview");

    const modEntries = diff!.entries.filter((e) => e.kind === "modified");
    expect(modEntries).toHaveLength(2);

    // Accept first modified entry, reject second
    useAppStore.getState().acceptDiffEntry(modEntries[0].key);
    expect(useAppStore.getState().pendingDiff).not.toBeNull();
    expect(useAppStore.getState().isDirty).toBe(true);

    const remainingKey = useAppStore
      .getState()
      .pendingDiff!.entries.find((e) => e.kind === "modified")!.key;
    useAppStore.getState().rejectDiffEntry(remainingKey);

    expect(useAppStore.getState().pendingDiff).toBeNull();
    const texts = useAppStore
      .getState()
      .document.blocks.filter((b) => b.type === "paragraph")
      .map((b) => (b.type === "paragraph" ? b.runs[0].text : ""));
    expect(texts).toEqual(["第一段 AI 修订后内容", "第二段原文内容"]);

    // Second proposal + acceptAllDiffs
    useAppStore.getState().applyAgentProposal("全部采纳测试", [
      { type: "heading", id: "s1", level: 1, text: "章节一" },
      { type: "paragraph", id: "p1", runs: [{ text: "第一段终稿" }] },
      { type: "paragraph", id: "p2", runs: [{ text: "第二段终稿" }] },
    ]);
    useAppStore.getState().acceptAllDiffs();
    expect(useAppStore.getState().pendingDiff).toBeNull();
    const finalTexts = useAppStore
      .getState()
      .document.blocks.filter((b) => b.type === "paragraph")
      .map((b) => (b.type === "paragraph" ? b.runs[0].text : ""));
    expect(finalTexts).toEqual(["第一段终稿", "第二段终稿"]);
  });

  it("OutlinePanel entries useMemo depends on headingDisplayMap and activeStyle.numbering (B4)", () => {
    const outlineSource = readRepoTextFile(
      "src",
      "components",
      "sidebar",
      "OutlinePanel.tsx"
    );
    const entriesMemoMatch = outlineSource.match(
      /const entries = useMemo<OutlineEntry\[\]>\([\s\S]*?\n\s*\}, \[([^\]]+)\]\);/
    );
    expect(entriesMemoMatch).not.toBeNull();
    const deps = entriesMemoMatch![1];
    expect(deps).toContain("headingDisplayMap");
    expect(deps).toContain("activeStyle.numbering");
  });

  it("saveStyleProfile sanitizes Windows reserved style IDs and preserves IDs up to 128 chars (B10)", async () => {
    const { useAppStore } = await import("../useAppStore");
    const reserved = getPreset("gov-gbt9704");
    reserved.id = "CON";
    reserved.name = "保留名测试";
    reserved.category = "custom";

    await useAppStore.getState().saveStyleProfile(reserved);
    expect(bridge.savedTemplateRequests).toHaveLength(1);
    expect(
      bridge.savedTemplateRequests[0].styleProfile.id.toUpperCase()
    ).not.toBe("CON");
    expect(bridge.savedTemplateRequests[0].styleProfile.id).toBe("custom-con");

    const longCustom = getPreset("gov-gbt9704");
    longCustom.id = "x".repeat(120);
    longCustom.name = "长 ID 测试";
    longCustom.category = "custom";

    await useAppStore.getState().saveStyleProfile(longCustom);
    expect(bridge.savedTemplateRequests[1].styleProfile.id).toHaveLength(120);
  });

  it("forwards active .od path to exportPdf and exportDocxRedline (OD-3 B)", async () => {
    const { useAppStore } = await import("../useAppStore");
    const store = useAppStore.getState();

    useAppStore.setState({
      workspacePath: "C:\\ws",
      activeFileKind: "od",
      activeFilePath: "C:\\ws\\report.od",
      activeFileName: "report.od",
      pendingDiff: {
        id: "diff-export-1",
        summary: "修订测试",
        baseBlocks: store.document.blocks,
        proposedBlocks: [
          ...store.document.blocks,
          { type: "paragraph", id: "p-added", runs: [{ text: "新增内容" }] },
        ],
        entries: [],
      },
    });

    await useAppStore.getState().exportActivePdf("C:\\ws\\out.pdf");
    expect(bridge.exportPdfCalls).toHaveLength(1);
    expect(bridge.exportPdfCalls[0].odPath).toBe("C:\\ws\\report.od");

    await useAppStore.getState().exportActiveRedlineDocx("C:\\ws\\out_redline.docx");
    expect(bridge.exportDocxRedlineCalls).toHaveLength(1);
    expect(bridge.exportDocxRedlineCalls[0].odPath).toBe("C:\\ws\\report.od");

    // Non-.od active file passes null odPath
    useAppStore.setState({
      activeFileKind: "md",
      activeFilePath: "C:\\ws\\notes.md",
      activeFileName: "notes.md",
    });
    await useAppStore.getState().exportActivePdf("C:\\ws\\out2.pdf");
    expect(bridge.exportPdfCalls[1].odPath).toBeNull();
  });
});
