// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../../../store/useAppStore";
import type { OpenStudioDraftSessionRequest, OpenStudioLibrarySessionRequest } from "../../../types/studioCompare";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";
import { inspectSourceFixture, studioChildren } from "./helpers/studioChildren";
import {
  makeAuditReport, makeOdSaveResult, makeSavedEntry, makeSessionInfo,
} from "./helpers/studioZoningFixtures";

type Api = typeof import("../../../lib/tauri");

const native = vi.hoisted(() => ({
  openStudioDraftSession: vi.fn(),
  inspectDocxBodyStructure: vi.fn<Api["inspectDocxBodyStructure"]>(),
  inspectStudioSourceFormat: vi.fn<Api["inspectStudioSourceFormat"]>(),
  inspectFixedZoneTextView: vi.fn<Api["inspectFixedZoneTextView"]>(),
  applyFixedZoneFieldRewrites: vi.fn<Api["applyFixedZoneFieldRewrites"]>(),
  renderStudioDraftPdf: vi.fn<Api["renderStudioDraftPdf"]>(),
  saveStudioTemplate: vi.fn<Api["saveStudioTemplate"]>(),
  writeOdFile: vi.fn<Api["writeOdFile"]>(),
  exportOdtplTemplate: vi.fn<Api["exportOdtplTemplate"]>(),
  pickSaveOdtplPath: vi.fn<Api["pickSaveOdtplPath"]>(),
  renderDocxPdf: vi.fn<Api["renderDocxPdf"]>(async () => ({
    ok: true, pdfPath: "C:/cache/source.pdf", engine: "word", cached: true, durationMs: 1,
    pages: 2, isTruthGrade: true, warnings: [],
  })),
}));

vi.mock("../../../lib/tauri", async importOriginal => ({
  ...await importOriginal<Api>(),
  ...native,
  isTauriRuntime: () => true,
  closeStudioDraftSession: async () => true,
  auditDotxTemplateLeak: async () => makeAuditReport(),
  getRenderEngines: async () => ({
    available: true, truthPreviewSupported: true, circuitBroken: false,
    engines: [{ kind: "word", displayName: "Microsoft Word", isTruthGrade: true, isDefaultDocxHost: true }],
  }),
  subscribeRenderProgress: async () => () => {},
  cancelRenderJob: async (docKey: string) => ({ docKey, cancelledQueued: false, cancelledActive: false }),
  scanWorkspace: async () => [],
  checkInstalledFonts: async () => [],
  deleteRecoveryDraft: async () => true,
  saveRecoveryDraft: async () => true,
}));

vi.mock("../../pdf/PdfJsSurface", () => ({
  PdfJsSurface: ({ pdfPath }: { pdfPath: string }) => <div data-testid="rendered-pdf">{pdfPath}</div>,
}));

const initial = useAppStore.getState();
const viewport = window.innerWidth;
const source = "C:\\ws\\Orchid survey.docx";
const region = { mode: "userTopLevelRange", startChildIdx: 2, endChildIdxExclusive: 5 };
const entry = makeSavedEntry("tpl-orchid", "Orchid survey");
const rows = ["Station A", "May observations", "Bud counts", "A violet bud opened.", "Weekly comparison"];

function sourceSession() {
  const session = makeSessionInfo();
  session.sourceFilePath = source;
  session.profile.typography.body.sizePt = 29;
  session.roleMap = { body: "SourceOnly" };
  session.anchorMappings = [];
  session.importedDoc.blocks = [{ type: "paragraph", id: "source-example", runs: [{ text: rows[3] }] }];
  return session;
}

beforeEach(() => {
  window.innerWidth = 1680;
  resetModalStackForTests();
  vi.clearAllMocks();
  useAppStore.setState({
    ...initial, workspacePath: "C:\\ws", dotxTemplates: [], isDirty: false,
    activeFilePath: null, agentPanelOpen: false, styleStudioOpen: false,
  });
  const session = sourceSession();
  let generation = 0;
  native.openStudioDraftSession.mockImplementation(async (req: OpenStudioDraftSessionRequest | OpenStudioLibrarySessionRequest) =>
    "templateId" in req ? {
      sessionId: `detached-${++generation}`, draftDocKey: `library-${generation}`, fieldRevision: 0,
      templateId: req.templateId, templateRevision: req.expectedRevision, shellHash: req.expectedShellHash,
    } : session
  );
  native.inspectDocxBodyStructure.mockResolvedValue({
    totalTopLevelChildren: rows.length, children: studioChildren(rows),
    groups: [], existingSlotChildIndices: [], tocNotices: [], warnings: [],
    cutBoundaries: Array.from({ length: rows.length + 1 }, (_, cutIdx) => ({ cutIdx, allowed: true })),
    fieldsSummary: { totalCount: 0, placeholderKeys: [], docpropertyKeys: [], corePropertyKeys: [], fields: [] },
  });
  native.inspectStudioSourceFormat.mockImplementation(async request => ({
    ...await inspectSourceFixture(request),
    properties: [
      { key: "fontZh", origin: "paragraphStyle", styleId: "Observations", raw: "仿宋", status: "known" },
      { key: "sizePt", origin: "run", raw: "45", unit: "halfPoint", status: "known" },
    ],
  }));
  native.inspectFixedZoneTextView.mockImplementation(async req => ({
    targetKind: "studio_session", sessionId: req.sessionId, fieldRevision: req.expectedFieldRevision,
    fields: [], diagnostics: [], paragraphs: [], canEdit: true,
  }));
  native.renderStudioDraftPdf.mockImplementation(async req => ({
    sessionId: req.sessionId, docKey: session.draftDocKey, revision: req.revision,
    fieldRevision: req.expectedFieldRevision, pdfPath: "C:/cache/specimen.pdf", ok: true,
    engine: "word", isTruthGrade: true, pages: 2, warnings: [], durationMs: 1, cached: false,
    slotMeta: session.slotMeta,
  }));
  native.saveStudioTemplate.mockImplementation(async req => ({
    entry: {
      ...entry, profile: { ...req.effectiveProfile, id: entry.id, name: entry.name },
      slotMeta: req.zoneSelection?.mode === "styleOnly"
        ? { kind: "styleOnly", hasPrefix: false, hasSuffix: false, slotSectionIndex: 0 }
        : entry.slotMeta,
      templateRevision: req.templateId ? "revision-2" : entry.templateRevision,
    },
    appliedToLibrary: req.applyToLibrary, upgradedCurrentDocument: false, headerFooterLocked: false,
    splitRoles: [], warnings: [],
  }));
  native.writeOdFile.mockImplementation(async (path, doc, profile) => makeOdSaveResult(path, doc, profile));
});

afterEach(() => {
  cleanup();
  window.innerWidth = viewport;
  resetModalStackForTests();
  useAppStore.setState(initial);
});

function expectManualActions() {
  expect(screen.queryByText(/试填|认领/)).toBeNull();
  expect(screen.queryByRole("button", { name: /试填|认领/ })).toBeNull();
}

async function history(label: "撤销" | "重做") {
  const action = screen.getByLabelText<HTMLButtonElement>(label);
  expect(action.disabled).toBe(false);
  await act(async () => { fireEvent.click(action); });
}

function start() {
  useAppStore.getState().openTemplateStudio({
    mode: "create_from_word", intent: "from_exemplar", sourceDocxPath: source,
  });
  render(<TemplateStudioOverlay />);
}

async function confirmSave(action: "仅保存模板" | "保存模板并新建文档") {
  fireEvent.click(screen.getByTestId("studio-primary-save-btn"));
  const dialog = await screen.findByRole("dialog", { name: "确认保存范围与目标" });
  expectManualActions();
  fireEvent.click(within(dialog).getByRole("button", { name: action }));
}

describe("manual studio workflow across the overlay and application store", () => {
  it("keeps inspection read-only, replays style and range independently, then reuses the clean saved master", async () => {
    start();
    const row = await screen.findByTestId("studio-tree-child-2");
    expect(row.textContent).toContain(rows[2]);
    fireEvent.click(row);
    const run = await screen.findByTestId("studio-source-format-run");
    fireEvent.change(run, { target: { value: "0" } });
    const role = await screen.findByTestId("studio-source-format-role");
    expect(native.inspectStudioSourceFormat).toHaveBeenLastCalledWith({
      sessionId: "studio-sess-1", target: { kind: "body", childIdx: 2 }, paragraphIndex: 0, runIndex: 0,
    });
    const facts = screen.getByTestId("studio-source-format");
    expect(facts.textContent).toContain("段落样式 Observations");
    expect(facts.textContent).toContain("文字直接设置");
    fireEvent.change(role, { target: { value: "body" } });
    fireEvent.click(screen.getByTestId("studio-edit-comparison-role"));
    const size = () => screen.getByLabelText<HTMLInputElement>("字号");
    const original = size().value;
    expect(original).not.toBe("22.5");
    expect(original).not.toBe("29");
    expect(screen.getByLabelText<HTMLButtonElement>("撤销").disabled).toBe(true);
    expect(screen.queryByTestId("studio-dirty-badge")).toBeNull();
    expectManualActions();
    fireEvent.click(screen.getByTestId("studio-more-actions-btn"));
    expectManualActions();
    fireEvent.keyDown(window, { key: "Escape" });

    fireEvent.change(size(), { target: { value: "17.5" } });
    fireEvent.click(screen.getByTestId("studio-tab-segment"));
    const save = () => screen.getByTestId<HTMLButtonElement>("studio-primary-save-btn");
    fireEvent.change(await screen.findByLabelText("正文插槽起点边界"), { target: { value: "2" } });
    expect(save().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("正文插槽终点边界"), { target: { value: "5" } });
    await waitFor(() => expect(save().disabled).toBe(false));
    await history("撤销");
    expect(save().disabled).toBe(false);
    expect(screen.getByText("保留全文")).toBeTruthy();
    fireEvent.click(screen.getByTestId("studio-tab-global"));
    expect(size().value).toBe("17.5");
    await history("撤销");
    expect(size().value).toBe(original);
    await history("重做");
    expect(size().value).toBe("17.5");
    expect(save().disabled).toBe(false);
    await history("重做");
    expect(save().disabled).toBe(false);
    expect(native.saveStudioTemplate).not.toHaveBeenCalled();
    expect(native.applyFixedZoneFieldRewrites).not.toHaveBeenCalled();
    expect(native.renderStudioDraftPdf).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("studio-refresh-specimen"));
    await screen.findByText("C:/cache/specimen.pdf");
    expect(native.renderStudioDraftPdf).toHaveBeenCalledTimes(1);
    const preview = native.renderStudioDraftPdf.mock.calls[0][0];
    expect(preview).toMatchObject({
      sessionId: "studio-sess-1", zoneSelection: region, expectedFieldRevision: 0,
      effectiveProfile: { typography: { body: { sizePt: 17.5 } } },
    });
    expect(preview.doc.blocks).toContainEqual(expect.objectContaining({ type: "heading" }));
    expect(JSON.stringify(preview.doc)).not.toContain(rows[3]);
    await confirmSave("仅保存模板");
    await screen.findByTestId("studio-attach-exemplar-btn");
    const saved = native.saveStudioTemplate.mock.calls[0][0];
    expect(saved.effectiveProfile.headerFooter).toEqual(initial.templateSnapshot.headerFooter);
    expect(saved).toMatchObject({
      sessionId: preview.sessionId, expectedFieldRevision: 0, zoneSelection: region,
      effectiveProfile: preview.effectiveProfile, applyToLibrary: true,
    });
    for (const key of ["doc", "sourceFilePath", "roleMap", "skeleton", "snippets"]) {
      expect(saved).not.toHaveProperty(key);
    }
    const specimenTitle = preview.doc.blocks.find(block => block.type === "title");
    expect(specimenTitle?.text).toBeTruthy();
    expect(JSON.stringify(saved)).not.toContain(specimenTitle!.text);
    expect(JSON.stringify(saved)).not.toMatch(/studio-spec-|studio-preview-doc|violet bud|SourceOnly/);
    expect(native.writeOdFile).not.toHaveBeenCalled();
    expect(useAppStore.getState().dotxTemplates[0].profile.typography.body.sizePt).toBe(17.5);

    fireEvent.click(screen.getByTestId("studio-return-btn"));
    await waitFor(() => expect(useAppStore.getState().styleStudioOpen).toBe(false));
    const opened = native.openStudioDraftSession.mock.calls.length;
    act(() => useAppStore.getState().openTemplateStudio({
      mode: "edit_library", intent: "edit_saved_template", templateId: entry.id,
    }));
    await screen.findByTestId("studio-attach-exemplar-btn");
    await waitFor(() => expect(native.openStudioDraftSession).toHaveBeenLastCalledWith({
      templateId: entry.id, expectedRevision: entry.templateRevision, expectedShellHash: entry.shellHash,
    }));
    expect(native.openStudioDraftSession).toHaveBeenCalledTimes(opened + 1);
    const reopened = await native.openStudioDraftSession.mock.results[opened].value;
    expect(screen.queryByTestId("studio-tree-child-2")).toBeNull();
    expect(screen.getByTestId("studio-track-clip-saved-prefix").dataset.zoneState).toBe("fixed");
    expect(screen.getByTestId("studio-track-clip-saved-body-slot").dataset.zoneState).toBe("body");
    expect(screen.queryByTestId("studio-dirty-badge")).toBeNull();
    expectManualActions();
    await confirmSave("保存模板并新建文档");
    await waitFor(() => expect(native.writeOdFile).toHaveBeenCalledTimes(1));
    const detached = native.saveStudioTemplate.mock.calls[1][0];
    expect(detached).toMatchObject({
      templateId: entry.id, expectedRevision: entry.templateRevision, sourceNativeShellHash: entry.shellHash,
      sessionId: reopened.sessionId, expectedFieldRevision: 0, sourceNativeTemplateId: entry.id,
      effectiveProfile: { typography: { body: { sizePt: 17.5 } } },
    });
    expect(detached).not.toHaveProperty("sourceFilePath");
    expect(detached).not.toHaveProperty("zoneSelection");
    const creation = native.writeOdFile.mock.calls[0];
    const [path, doc, profile] = creation;
    const options = creation[7];
    expect(options).toMatchObject({
      createNew: true, nativeTemplateId: entry.id, nativeShellHash: entry.shellHash,
      nativeTemplateRevision: "revision-2",
    });
    expect(profile.typography.body.sizePt).toBe(17.5);
    expect(doc.blocks).toEqual([{ type: "paragraph", id: "p1", runs: [{ text: "" }] }]);
    expect(useAppStore.getState().activeFilePath).toBe(path);
    const untouched = sourceSession();
    expect(await native.openStudioDraftSession.mock.results[0].value).toEqual(untouched);
    expect(native.inspectDocxBodyStructure).toHaveBeenCalledExactlyOnceWith(untouched.sourceRenderPath);
    expect(native.renderDocxPdf).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ docxPath: untouched.sourceRenderPath }),
    );
    const requests = native.renderStudioDraftPdf.mock.calls.map(([request]) => request);
    expect(requests.filter(request => request.sessionId === preview.sessionId)).toEqual([preview]);
    const compact = requests.find(request => request.sessionId === reopened.sessionId);
    expect(compact?.doc.blocks).toEqual([
      { type: "paragraph", id: "studio-compact-body-slot", runs: [{ text: "" }] },
    ]);
  });

  it("saves an unmarked pinned source, reopens its master, discloses the export and creates only from the writing snapshot", async () => {
    const master = { ...entry, sourceKind: "direct_master", shellHash: "shared", templateRevision: "master-1" };
    const writing = { ...master, sourceKind: "direct_writing", templateRevision: "writing-1" };
    const ordinaryBlocks = [
      { type: "paragraph" as const, id: "letter", runs: [{ text: "Dear {{recipient}}," }] },
      { type: "paragraph" as const, id: "blank", runs: [{ text: "" }] },
    ];
    native.openStudioDraftSession.mockImplementation(async req => "templateId" in req ? {
      sessionId: "master-session", draftDocKey: "library", fieldRevision: 0,
      templateId: req.templateId, templateRevision: req.expectedRevision,
      shellHash: req.expectedShellHash, ordinaryBlocks,
    } : sourceSession());
    native.saveStudioTemplate.mockImplementation(async req => ({
      entry: req.templateId ? { ...master, templateRevision: "master-2" } : master,
      appliedToLibrary: true, upgradedCurrentDocument: false, headerFooterLocked: false,
      splitRoles: [], warnings: [],
    }));
    native.writeOdFile.mockImplementation(async (path, doc, profile) => ({
      ...makeOdSaveResult(path, {
        ...doc, blocks: ordinaryBlocks.map(block => ({ ...block, id: doc.id + block.id })),
      }, profile),
      writingTemplate: writing, diskRevision: "file-revision",
    }));
    native.pickSaveOdtplPath.mockResolvedValue("C:/out/letter.odtpl");
    native.exportOdtplTemplate.mockResolvedValue("C:/out/letter.odtpl");
    start();
    await screen.findByTestId("studio-range-picker");
    fireEvent.click(screen.getByTestId("studio-tab-global"));
    fireEvent.click(screen.getByTestId("studio-accordion-page-btn"));
    expect(screen.getByLabelText<HTMLInputElement>("启用页脚").checked).toBe(false);
    expect(screen.getByLabelText<HTMLInputElement>("显示页眉").checked).toBe(false);
    expect(screen.queryByDisplayValue("内部技术资料 · 请注意保密")).toBeNull();
    fireEvent.click(screen.getByTestId("studio-primary-save-btn"));
    const dialog = await screen.findByRole("dialog", { name: "确认保存范围与目标" });
    expect(dialog.textContent).toContain("全部文字、表格和图片");
    expect(dialog.textContent).not.toContain("同时升级当前文档");
    fireEvent.click(within(dialog).getByRole("button", { name: "仅保存模板" }));
    await waitFor(() => expect(native.renderStudioDraftPdf).toHaveBeenCalledOnce());
    const request = native.saveStudioTemplate.mock.calls[0][0];
    expect(request).toMatchObject({
      directAuthoring: true, sessionId: sourceSession().sessionId, expectedFieldRevision: 0,
      applyToLibrary: true, upgradeCurrentDocument: false,
      effectiveProfile: { description: "", headerFooter: {
        showHeader: false, headerText: "", showFooter: false, footerText: "", showPageNumber: false,
      } },
    });
    expect(request).not.toHaveProperty("description");
    for (const key of ["zoneSelection", "sourceFilePath", "roleMap", "skeleton", "snippets", "doc"]) {
      expect(request).not.toHaveProperty(key);
    }
    expect(native.renderStudioDraftPdf.mock.calls[0][0].doc.blocks).toEqual(ordinaryBlocks);
    expect(native.inspectFixedZoneTextView).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("studio-return-btn"));
    await waitFor(() => expect(useAppStore.getState().styleStudioOpen).toBe(false));
    act(() => useAppStore.getState().openTemplateStudio({
      mode: "edit_library", intent: "edit_saved_template", templateId: entry.id,
    }));
    await waitFor(() => expect(native.renderStudioDraftPdf).toHaveBeenCalledTimes(2));
    expect(native.openStudioDraftSession).toHaveBeenLastCalledWith({
      templateId: master.id, expectedRevision: "master-1", expectedShellHash: "shared",
    });
    expect(native.inspectDocxBodyStructure).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("studio-more-actions-btn"));
    fireEvent.click(screen.getByTestId("studio-more-export-odtpl"));
    const confirm = await screen.findByRole("dialog", { name: "导出完整模板" });
    expect(confirm.textContent).toContain("全部文字、表格和图片");
    expect(native.pickSaveOdtplPath).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole("button", { name: "确认导出" }));
    await waitFor(() => expect(native.exportOdtplTemplate).toHaveBeenCalledWith(expect.objectContaining({
      templateId: entry.id, expectedRevision: "master-1", outputPath: "C:/out/letter.odtpl",
    })));
    await confirmSave("保存模板并新建文档");
    await waitFor(() => expect(useAppStore.getState().activeNativeTemplate).toEqual(writing));
    expect(native.saveStudioTemplate.mock.calls[1][0]).toMatchObject({
      templateId: entry.id, expectedRevision: "master-1", sessionId: "master-session", directAuthoring: true,
    });
    const creation = native.writeOdFile.mock.calls[0];
    expect(creation[1].blocks).toEqual([]);
    expect(creation[7]).toEqual({
      createNew: true, directAuthoring: true, nativeTemplateId: entry.id,
      nativeShellHash: "shared", nativeTemplateRevision: "master-2",
    });
    const current = useAppStore.getState();
    expect(current.document.blocks).toHaveLength(2);
    expect(current.document.blocks[0].id).not.toBe(ordinaryBlocks[0].id);
    expect(current.odDocXml).toContain("Dear {{recipient}},");
    expect(current.odDiskRevision).toBe("file-revision");
    expect(current.dotxTemplates[0].sourceKind).toBe("direct_master");
  });

  it("keeps the source draft intact on rejected conversion and permits a deliberate range instead", async () => {
    native.saveStudioTemplate.mockRejectedValueOnce(Error("段落 3 的图片引用无效"));
    start();
    await screen.findByTestId("studio-range-picker");
    await confirmSave("保存模板并新建文档");
    const dialog = screen.getByTestId("studio-mode-b-confirm-modal");
    await within(dialog).findByText(/图片引用无效/);
    expect(native.writeOdFile).not.toHaveBeenCalled();
    expect(useAppStore.getState().dotxTemplates).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    fireEvent.change(await screen.findByLabelText("正文插槽起点边界"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("正文插槽终点边界"), { target: { value: "5" } });
    await confirmSave("仅保存模板");
    const request = native.saveStudioTemplate.mock.calls[1][0];
    expect(request.zoneSelection).toEqual(region);
    expect(request).not.toHaveProperty("directAuthoring");
  });

  it("drops a late run inspection after switching rows and explicitly saves styles alone", async () => {
    start();
    fireEvent.click(await screen.findByTestId("studio-tree-child-2"));
    const run = await screen.findByTestId("studio-source-format-run");
    let finish!: () => void;
    const waiting = new Promise<void>(resolve => { finish = resolve; });
    native.inspectStudioSourceFormat.mockImplementationOnce(async request => {
      await waiting;
      return {
        ...await inspectSourceFixture(request),
        properties: [{ key: "fontZh", origin: "run", raw: "Stale font", status: "known" }],
      };
    });
    fireEvent.change(run, { target: { value: "0" } });
    await waitFor(() => expect(native.inspectStudioSourceFormat).toHaveBeenLastCalledWith(
      expect.objectContaining({ target: { kind: "body", childIdx: 2 }, runIndex: 0 }),
    ));
    fireEvent.click(screen.getByTestId("studio-tree-child-3"));
    await screen.findByTestId("studio-source-format-role");
    await act(async () => { finish(); });
    expect(screen.getByTestId("studio-source-format-location").textContent).toContain("第 4 块");
    expect(screen.getByTestId("studio-source-format-fontZh").textContent).toContain("仿宋");
    expect(screen.queryByText("Stale font")).toBeNull();
    expect(screen.getByLabelText<HTMLButtonElement>("撤销").disabled).toBe(true);

    fireEvent.change(screen.getByTestId("studio-topbar-style-only-btn"), { target: { value: "style" } });
    fireEvent.click(screen.getByTestId("studio-tab-global"));
    fireEvent.change(screen.getByTestId("studio-quick-body-size"), { target: { value: "16" } });
    await confirmSave("仅保存模板");
    await waitFor(() => expect(native.saveStudioTemplate).toHaveBeenCalledTimes(1));
    const request = native.saveStudioTemplate.mock.calls[0][0];
    expect(request.zoneSelection).toEqual({ mode: "styleOnly" });
    expect(request.effectiveProfile.typography.body.sizePt).toBe(16);
    expect(JSON.stringify(request)).not.toMatch(/Stale font|violet bud|source-example/);
    expect(native.writeOdFile).not.toHaveBeenCalled();
    expect(native.renderStudioDraftPdf).not.toHaveBeenCalled();
  });

  it("applies a local adjustment to the active document without changing its native library master", async () => {
    const snapshot = structuredClone(entry);
    const document = {
      ...makeSessionInfo().importedDoc, styleProfileId: entry.id,
      blocks: [{ type: "paragraph" as const, id: "survey", runs: [{ text: "One fruit on the south plot." }] }],
    };
    useAppStore.setState({
      activeFileKind: "od", activeFileName: "survey.od", activeFilePath: "C:\\ws\\survey.od",
      activeStyleId: entry.id, activeNativeTemplate: entry, templateSnapshot: entry.profile,
      effectiveStyle: entry.profile, document, dotxTemplates: [entry],
    });
    useAppStore.getState().openTemplateStudio({ mode: "tune_active_doc", intent: "tune_active_doc", templateId: entry.id });
    render(<TemplateStudioOverlay />);
    expectManualActions();
    expect(screen.queryByTestId("studio-document-tree")).toBeNull();
    fireEvent.change(screen.getByTestId("studio-quick-body-size"), { target: { value: "16" } });
    expect(useAppStore.getState().docOverrides).toEqual({});
    fireEvent.click(screen.getByTestId("studio-apply-doc-btn"));
    await waitFor(() => expect(useAppStore.getState().effectiveStyle.typography.body.sizePt).toBe(16));
    const state = useAppStore.getState();
    expect(state.docOverrides).toEqual({ "/typography/body/sizePt": 16 });
    expect(state.document.blocks).toEqual([{ type: "paragraph", id: "survey", runs: [{ text: "One fruit on the south plot." }] }]);
    expect(state.dotxTemplates).toEqual([snapshot]);
    expect(state.templateSnapshot).toEqual(snapshot.profile);
    expect(state.isDirty).toBe(true);
    expect(native.inspectDocxBodyStructure).not.toHaveBeenCalled();
    expect(native.saveStudioTemplate).not.toHaveBeenCalled();
    expect(native.writeOdFile).not.toHaveBeenCalled();
  });
});
