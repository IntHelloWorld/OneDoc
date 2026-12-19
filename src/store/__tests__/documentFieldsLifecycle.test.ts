import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemoryStorage } from "../../../tests/setup/memoryStorage";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../presets/stylePresets";
import { blocksToOdXml } from "../../lib/odxml";
import { computeStyleFingerprint } from "../../lib/style";
import type { DocDocument, OdPackagePayload } from "../../types/document";
import type { DotxTemplateEntry } from "../../types/style";

const diskOd = new Map<string, OdPackagePayload>();
const exportDocxMock = vi.fn(async () => "C:/ws/out.docx");
const exportPdfMock = vi.fn(async () => ({ ok: true, outputPath: "C:/ws/out.pdf" }));
const exportRedlineMock = vi.fn<
  (
    baseDoc: DocDocument,
    proposedDoc: DocDocument,
    ...rest: unknown[]
  ) => Promise<string>
>(async () => "C:/ws/redline.docx");
const saveRecoveryMock = vi.fn(async (d) => d);
const clearRecoveryMock = vi.fn(async () => false);

vi.mock("../../lib/tauri", () => ({
  isTauriRuntime: () => true,
  listDotxTemplates: vi.fn(async () => []),
  deleteDotxTemplate: vi.fn(async () => true),
  saveDocumentAsDotxTemplate: vi.fn(async () => {
    throw new Error("unused");
  }),
  scanWorkspace: vi.fn(async () => []),
  readOdFile: vi.fn(async (p: string) => {
    const found = diskOd.get(p);
    if (!found) throw new Error(`missing .od: ${p}`);
    return structuredClone(found);
  }),
  writeOdFile: vi.fn(
    async (
      filePath: string,
      doc: DocDocument,
      templateSnapshot: (typeof BUILTIN_STYLE_PRESETS)[0],
      docOverrides?: Record<string, unknown> | null
    ) => {
      const docXml = blocksToOdXml(doc.blocks, {
        profile: templateSnapshot,
        ...(doc.fields ? { fields: doc.fields } : {}),
      });
      const manifest = {
        format: "onedoc-document" as const,
        schemaVersion: 1 as const,
        docId: doc.id,
        title: doc.title,
        templateId: templateSnapshot.id,
        templateName: templateSnapshot.name,
        templateHash: computeStyleFingerprint(templateSnapshot),
        updatedAt: "2026-12-06T00:00:00.000Z",
      };
      diskOd.set(filePath, {
        path: filePath,
        manifest,
        docXml,
        document: structuredClone(doc),
        templateSnapshot: cloneStyleProfile(templateSnapshot),
        docOverrides: (docOverrides ?? {}) as Record<string, never>,
        assets: {},
        warnings: [],
      });
      return {
        path: filePath,
        docXml,
        document: structuredClone(doc),
        manifest,
        assets: {},
        assetsWritten: 0,
        assetsRemoved: 0,
        warnings: [],
      };
    }
  ),
  exportDocx: exportDocxMock,
  exportPdf: exportPdfMock,
  exportDocxRedline: exportRedlineMock,
  checkInstalledFonts: vi.fn(async () => []),
  saveRecoveryDraft: saveRecoveryMock,
  loadRecoveryDraft: vi.fn(async () => null),
  clearRecoveryDraft: clearRecoveryMock,
  getDefaultWorkspaceRoot: vi.fn(async () => "C:/ws"),
  loadProviderConfig: vi.fn(async () => null),
  saveProviderConfig: vi.fn(async () => {}),
  listSessions: vi.fn(async () => []),
  readWorkspaceFile: vi.fn(async () => ({ path: "", kind: "txt", name: "", content: "" })),
  writeTextFile: vi.fn(async () => {}),
  pickSaveDocxPath: vi.fn(async () => "C:/ws/picked.docx"),
  pickSavePdfPath: vi.fn(async () => "C:/ws/picked.pdf"),
  pickSaveOdPath: vi.fn(async () => "C:/ws/picked.od"),
  pickWorkspaceFolder: vi.fn(async () => null),
  pickDocxFile: vi.fn(async () => null),
  pickImportDotxFile: vi.fn(async () => null),
  createSampleWorkspace: vi.fn(async () => ""),
  watchWorkspace: vi.fn(async () => {}),
  unwatchWorkspace: vi.fn(async () => {}),
}));

describe("E04-T04 document fields anti-loss lifecycle & Agent/Diff/Undo integration", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    resetMemoryStorage();
    diskOd.clear();
    exportDocxMock.mockClear();
    exportPdfMock.mockClear();
    exportRedlineMock.mockClear();
    saveRecoveryMock.mockClear();
    clearRecoveryMock.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("updates document.fields + odDocXml, coalesces undo within 800ms, deletes empty keys, and preserves pendingDiff", async () => {
    const { useAppStore } = await import("../useAppStore");
    useAppStore.setState({
      activeFileKind: "od",
      activeFileName: "life.od",
    });
    const store = useAppStore.getState();
    store.updateDocument(
      {
        id: "doc-fields-life",
        title: "字段生命周期",
        styleProfileId: BUILTIN_STYLE_PRESETS[0].id,
        updatedAt: "2026-12-06T00:00:00Z",
        blocks: [{ type: "paragraph", id: "p1", runs: [{ text: "正文段落" }] }],
      },
      false
    );
    // Clear undo history cleanly by resetting via discrete field call on clean doc
    useAppStore.getState().applyAgentProposal("AI建议", [
      { type: "paragraph", id: "p1", runs: [{ text: "AI改写段落" }] },
    ]);
    const diffBefore = useAppStore.getState().pendingDiff;
    expect(diffBefore).not.toBeNull();

    // Rapid typing inside 800ms coalesces into 1 undo frame
    useAppStore.setState({ undoStack: [], redoStack: [], isDirty: false });
    const revBefore = useAppStore.getState().editRevision;
    useAppStore.getState().updateDocumentField("  issuer ", "发");
    vi.advanceTimersByTime(100);
    useAppStore.getState().updateDocumentField("issuer", "办公厅");
    expect(useAppStore.getState().document.fields).toEqual({ issuer: "办公厅" });
    expect(useAppStore.getState().odDocXml).toContain('<od-field key="issuer">办公厅</od-field>');
    expect(useAppStore.getState().pendingDiff).toEqual(diffBefore);
    expect(useAppStore.getState().isDirty).toBe(true);
    expect(useAppStore.getState().editRevision).toBe(revBefore + 2);
    expect(useAppStore.getState().undoStack).toHaveLength(1);

    // >800ms creates a second undo step
    vi.advanceTimersByTime(900);
    useAppStore.getState().updateDocumentField("doc_no", "2026-01");
    expect(useAppStore.getState().undoStack).toHaveLength(2);

    // Undo restores previous fields AND odDocXml
    useAppStore.getState().undo();
    expect(useAppStore.getState().document.fields).toEqual({ issuer: "办公厅" });
    expect(useAppStore.getState().odDocXml).not.toContain("doc_no");

    // Redo brings back doc_no
    useAppStore.getState().redo();
    expect(useAppStore.getState().document.fields).toEqual({
      doc_no: "2026-01",
      issuer: "办公厅",
    });

    // Clearing all fields drops fields property and omits <od-fields>
    vi.advanceTimersByTime(900);
    useAppStore.getState().updateDocumentField("doc_no", "");
    vi.advanceTimersByTime(900);
    useAppStore.getState().updateDocumentField("issuer", "");
    expect(useAppStore.getState().document.fields).toBeUndefined();
    expect(useAppStore.getState().odDocXml).not.toContain("<od-fields");
  });

  it("records explicit blank, template default and filled states as separate edits", async () => {
    const { useAppStore } = await import("../useAppStore");
    useAppStore.setState({ activeFileKind: "od", activeFileName: "application.od" });
    const state = useAppStore.getState;
    state().updateDocumentField("ref", "B21");
    state().updateDocumentField("ref", "");
    expect(state().document.fields).toBeUndefined();
    state().updateDocumentField("ref", { leaveBlank: true });
    expect(state().odDocXml).toContain('<od-field key="ref"></od-field>');
    state().updateDocumentField("ref", "");
    expect(state().odDocXml).not.toContain("<od-fields");
    state().undo();
    expect(state().document.fields).toEqual({ ref: "" });
    state().undo();
    expect(state().document.fields).toBeUndefined();
    state().redo();
    expect(state().document.fields).toEqual({ ref: "" });
    state().updateDocumentField("ref", "A35");
    expect(state().document.fields).toEqual({ ref: "A35" });
  });

  it("preserves fields across Markdown updateRawText, empty-body crash recovery, and Agent od_write/Diff actions", async () => {
    const { useAppStore } = await import("../useAppStore");
    const { executeOdEdit, executeOdWrite } = await import(
      "../../lib/agent/executors/odTools"
    );

    useAppStore.setState({
      activeFileKind: "od",
      activeFileName: "fields.od",
      activeFilePath: "C:/ws/fields.od",
    });
    useAppStore.getState().updateDocument(
      {
        id: "doc-agent-preserve",
        title: "字段保活",
        styleProfileId: BUILTIN_STYLE_PRESETS[0].id,
        fields: { issuer: "科技部", doc_no: "2026-99" },
        blocks: [],
        updatedAt: "2026-12-06T00:00:00Z",
      },
      false
    );

    // 1. Corrupt XML with 0 body blocks preserves <od-fields> in recovery draft and restores back
    const corruptWithFields =
      '<?xml version="1.0" encoding="UTF-8"?>\n<od-doc version="1">\n  <od-fields>\n    <od-field key="issuer">科技部</od-field>\n    <od-field key="doc_no">2026-99</od-field>\n  </od-fields>\n  <p>broken\n</od-doc>\n';
    expect(useAppStore.getState().updateOdDocXml(corruptWithFields)).toBe(false);
    useAppStore.getState().flushOdRecoveryDraft();
    await Promise.resolve();
    await Promise.resolve();
    expect(saveRecoveryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "C:/ws/fields.od",
        docId: "doc-agent-preserve",
        xml: corruptWithFields,
      })
    );
    const fixedXml = corruptWithFields.replace("<p>broken", "<p>repaired</p>");
    useAppStore.setState({
      pendingOdRecoveryDraft: {
        docId: "doc-agent-preserve",
        path: "C:/ws/fields.od",
        xml: fixedXml,
        savedAt: new Date().toISOString(),
        baseUpdatedAt: "2026-12-06T00:00:00Z",
        editRevision: 1,
      },
    });
    useAppStore.getState().restoreOdRecoveryDraft();
    expect(useAppStore.getState().document.fields).toEqual({
      doc_no: "2026-99",
      issuer: "科技部",
    });

    // 2. Markdown raw text update preserves fields
    useAppStore.setState({ activeFileKind: "welcome" });
    useAppStore.getState().updateRawText("# 新标题\n\nMarkdown 正文");
    expect(useAppStore.getState().document.fields).toEqual({
      doc_no: "2026-99",
      issuer: "科技部",
    });

    // 3. Body-only od_write (even when starting from empty blocks!) MUST preserve cur.fields
    useAppStore.setState({ activeFileKind: "od" });
    useAppStore.getState().updateDocument(
      {
        ...useAppStore.getState().document,
        blocks: [],
      },
      false
    );
    const bodyOnlyEmptyStart = executeOdWrite(
      { xml: "<p>首段草稿</p>", summary: "起草首段" },
      useAppStore.getState()
    );
    expect(bodyOnlyEmptyStart.isError).toBe(false);
    expect(useAppStore.getState().document.fields).toEqual({
      doc_no: "2026-99",
      issuer: "科技部",
    });

    // 4. Whole-doc od_write with explicit <od-fields> updates pendingDiff.proposedFields
    const withFieldDiff = executeOdWrite(
      {
        xml:
          '<?xml version="1.0" encoding="UTF-8"?>\n<od-doc version="1">\n  <od-fields>\n    <od-field key="issuer">发改委</od-field>\n    <od-field key="doc_no">2026-99</od-field>\n  </od-fields>\n  <p>改写正文</p>\n</od-doc>\n',
        summary: "修改机构与正文",
      },
      useAppStore.getState()
    );
    expect(withFieldDiff.isError).toBe(false);
    expect(useAppStore.getState().pendingDiff?.proposedFields).toEqual({
      doc_no: "2026-99",
      issuer: "发改委",
    });

    // Redline export includes proposedFields on proposedDoc
    await useAppStore.getState().exportActiveRedlineDocx("C:/ws/redline.docx");
    expect(exportRedlineMock).toHaveBeenCalledTimes(1);
    const [, proposedDocArg] = exportRedlineMock.mock.calls[0];
    expect(proposedDocArg.fields).toEqual({
      doc_no: "2026-99",
      issuer: "发改委",
    });

    // Rejecting diff leaves cur.fields intact (even if user edited a field while diff was open)
    useAppStore.getState().updateDocumentField("doc_no", "2026-100");
    useAppStore.getState().rejectAllDiffs();
    expect(useAppStore.getState().document.fields).toEqual({
      doc_no: "2026-100",
      issuer: "科技部",
    });

    // Explicit clear via od_edit removing <od-fields> clears cur.fields after acceptAllDiffs
    const clearEditRes = executeOdEdit(
      {
        summary: "清空字段",
        edits: [
          {
            oldText:
              '  <od-fields>\n    <od-field key="doc_no">2026-100</od-field>\n    <od-field key="issuer">科技部</od-field>\n  </od-fields>\n',
            newText: "",
          },
          { oldText: "首段草稿", newText: "二稿正文" },
        ],
      },
      useAppStore.getState()
    );
    expect(clearEditRes.isError).toBe(false);
    expect(useAppStore.getState().pendingDiff?.proposedFields).toEqual({});
    useAppStore.getState().acceptAllDiffs();
    expect(useAppStore.getState().document.fields).toBeUndefined();
    expect(useAppStore.getState().odDocXml).not.toContain("<od-fields");
  });

  it("preserves pendingDiff.proposedFields across cumulative body-only od_edit and od_write", async () => {
    const { useAppStore } = await import("../useAppStore");
    const { executeOdEdit, executeOdWrite } = await import(
      "../../lib/agent/executors/odTools"
    );
    const baseStyle = useAppStore.getState().getActiveStyle();
    useAppStore.setState({
      workspacePath: "C:/ws",
      activeFileKind: "od",
      activeFilePath: "C:/ws/cumulative.od",
      document: {
        id: "doc-cum",
        title: "累积修改测试",
        styleProfileId: baseStyle.id,
        fields: { doc_no: "2026-01", issuer: "办公厅" },
        updatedAt: "2026-12-06T00:00:00Z",
        blocks: [
          { type: "heading", id: "h1", level: 1, text: "总则" },
          { type: "paragraph", id: "p1", runs: [{ text: "第一版正文" }] },
        ],
      },
    });
    useAppStore.getState().updateDocument(useAppStore.getState().document, false);

    // Step 1: Agent edits <od-fields> into pendingDiff.proposedFields
    const step1 = executeOdEdit(
      {
        summary: "修改发文字号",
        edits: [
          {
            oldText: '<od-field key="doc_no">2026-01</od-field>',
            newText: '<od-field key="doc_no">2026-88</od-field>',
          },
        ],
      },
      useAppStore.getState()
    );
    expect(step1.isError).toBe(false);
    expect(useAppStore.getState().pendingDiff?.proposedFields).toEqual({
      doc_no: "2026-88",
      issuer: "办公厅",
    });

    // Step 2a: Cumulative sectionId-scoped od_write (body-only) must NOT drop proposedFields
    const step2a = executeOdWrite(
      {
        sectionId: "h1",
        xml: '<h1 id="h1">总则</h1>\n<p id="p1">第二版正文</p>',
        summary: "改写总则正文",
      },
      useAppStore.getState()
    );
    expect(step2a.isError).toBe(false);
    expect(useAppStore.getState().pendingDiff?.proposedFields).toEqual({
      doc_no: "2026-88",
      issuer: "办公厅",
    });

    // Step 2b: Cumulative body-only whole-doc od_edit also preserves Step 1's proposedFields
    const step2b = executeOdEdit(
      {
        summary: "微调正文",
        edits: [{ oldText: "第二版正文", newText: "第三版正文" }],
      },
      useAppStore.getState()
    );
    expect(step2b.isError).toBe(false);
    expect(useAppStore.getState().pendingDiff?.proposedFields).toEqual({
      doc_no: "2026-88",
      issuer: "办公厅",
    });

    useAppStore.getState().acceptAllDiffs();
    expect(useAppStore.getState().pendingDiff).toBeNull();
    expect(useAppStore.getState().document.fields).toEqual({
      doc_no: "2026-88",
      issuer: "办公厅",
    });
    expect(useAppStore.getState().document.blocks[1]).toMatchObject({
      runs: [{ text: "第三版正文" }],
    });
  });

  it("emits non-blocking post-export warnings for missing required fields and passes nativeTemplate to lint", async () => {
    const { useAppStore } = await import("../useAppStore");
    const govStyle = BUILTIN_STYLE_PRESETS.find((s) => s.category === "gov")!;
    const govTemplate: DotxTemplateEntry = {
      id: govStyle.id,
      name: "红头母版",
      description: "",
      category: "gov",
      shellHash: "hash-gov",
      sourceKind: "external_dotx",
      profile: govStyle,
      roleMap: {},
      fonts: [],
      warnings: [],
      slotMeta: {
        kind: "bodyTag",
        hasPrefix: true,
        hasSuffix: false,
        slotSectionIndex: 0,
      },
      fields: [
        {
          key: "doc_no",
          label: "发文字号",
          sourceKind: "customToken",
          locations: ["prefixBody"],
          required: true,
        },
      ],
      diagnostics: [],
    };

    useAppStore.setState({
      workspacePath: "C:/ws",
      activeFileKind: "od",
      activeFilePath: "C:/ws/doc.od",
      activeStyleId: govStyle.id,
      templateSnapshot: cloneStyleProfile(govStyle),
      effectiveStyle: cloneStyleProfile(govStyle),
      activeNativeTemplate: govTemplate,
      document: {
        id: "doc-gov",
        title: "通知",
        styleProfileId: govStyle.id,
        updatedAt: "2026-12-06T00:00:00Z",
        blocks: [
          { type: "title", id: "ttl1", text: "通知" },
          { type: "paragraph", id: "p1", runs: [{ text: "正文内容。" }] },
        ],
      },
    });

    const report = await useAppStore.getState().runDocumentLint();
    expect(
      report.issues.some((i) => i.id === "gov-compliance-redline-divider")
    ).toBe(false);

    const outDocx = await useAppStore.getState().exportActiveDocx("C:/ws/out.docx");
    expect(outDocx).toBe("C:/ws/out.docx");
    expect(exportDocxMock).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().toast?.type).toBe("info");
    expect(useAppStore.getState().toast?.text).toContain("发文字号");

    expect(useAppStore.getState().toast?.text).not.toContain("已按设置留空");
    useAppStore.getState().updateDocumentField("doc_no", { leaveBlank: true });
    const pdfRes = await useAppStore.getState().exportActivePdf("C:/ws/out.pdf");
    expect(pdfRes?.ok).toBe(true);
    expect(exportPdfMock).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().toast?.text).toContain("1 项已按设置留空");
    expect(useAppStore.getState().toast?.type).toBe("info");
    expect(useAppStore.getState().toast?.text).toContain("发文字号");

    useAppStore.setState({
      pendingDiff: {
        id: "diff-req",
        summary: "测试红线缺失字段提醒",
        baseBlocks: useAppStore.getState().document.blocks,
        proposedBlocks: useAppStore.getState().document.blocks,
        entries: [],
      },
    });
    const rlOut = await useAppStore
      .getState()
      .exportActiveRedlineDocx("C:/ws/redline.docx");
    expect(rlOut).toBe("C:/ws/redline.docx");
    expect(useAppStore.getState().toast?.type).toBe("info");
    expect(useAppStore.getState().toast?.text).toContain("发文字号");
  });
});
