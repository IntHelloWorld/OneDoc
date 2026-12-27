// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../../../store/useAppStore";
import type { OpenStudioDraftSessionRequest, OpenStudioLibrarySessionRequest, StudioPagination } from "../../../types/studioCompare";
import type { StudioDirectChanges } from "../../../types/studioPageMap";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";
import { makeSavedEntry, makeSessionInfo } from "./helpers/studioZoningFixtures";

type Api = typeof import("../../../lib/tauri");
const native = vi.hoisted(() => ({
  pickStudioCompareSourceFile: vi.fn<Api["pickStudioCompareSourceFile"]>(),
  openStudioDraftSession: vi.fn(),
  closeStudioDraftSession: vi.fn(async (_session: string) => true),
  reviewStudioSourceRange: vi.fn<Api["reviewStudioSourceRange"]>(),
  confirmStudioSourceRange: vi.fn<Api["confirmStudioSourceRange"]>(),
  discardStudioSourceRange: vi.fn<Api["discardStudioSourceRange"]>(),
  renderStudioPages: vi.fn<Api["renderStudioPages"]>(),
  saveStudioTemplate: vi.fn<Api["saveStudioTemplate"]>(),
}));
vi.mock("../../../lib/tauri", async importOriginal => ({
  ...await importOriginal<Api>(),
  ...native,
  isTauriRuntime: () => true,
  interceptAppWindowClose: async () => () => {},
  cancelRender: async () => {},
  checkInstalledFonts: async () => [],
}));
vi.mock("../../pdf/PdfJsSurface", () => ({ PdfJsSurface: () => null }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({
    destroy: async () => {},
    promise: Promise.resolve({
      numPages: 1,
      getPage: async (pageNumber: number) => ({
        pageNumber, view: [0,0,200,240], rotate: 0, userUnit: 1,
        getViewport: ({ scale }: { scale: number }) => ({ width: 200*scale, height: 240*scale }),
        render: () => ({ promise: Promise.resolve() }),
        cleanup: vi.fn(),
      }),
    }),
  }),
}));
vi.mock("../studioPdfObjects", () => ({
  readPrintedPage: async () => ({
    width: 200, height: 240, glyphs: [{ x: 21, y: 23, width: 9, height: 12, text: "x" }], objects: [],
  }),
}));

const initial = useAppStore.getState();
const source = "C:\\ws\\Study.docx";
const control = (id: string) => screen.getByTestId<HTMLButtonElement>(id);
const receipt = { sourceRange:"issued", baseHash:"b".repeat(64), operations:[] };
const review = { reviewId:"checked", startChildIdx:1, endChildIdxExclusive:2, tables:0, totalChildren:3 };
const lastPrint = () => native.renderStudioPages.mock.calls.at(-1)![0];
const original = { type:"paragraph" as const, id:"content", runs:[{ text:"x" }] };
let libraryExamples: string[] | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  libraryExamples = undefined;
  useAppStore.setState({ ...initial, styleStudioOpen: false, dotxTemplates: [], workspacePath: "C:\\ws" });
  useAppStore.getState().openTemplateStudio({ mode: "create_from_word", intent: "from_exemplar" });
  native.pickStudioCompareSourceFile.mockResolvedValue(source);
  native.openStudioDraftSession.mockImplementation(async (request: OpenStudioDraftSessionRequest | OpenStudioLibrarySessionRequest) => {
    if ("templateId" in request) return {
      templateId: request.templateId, templateRevision: request.expectedRevision, shellHash: request.expectedShellHash,
      sessionId: "library", draftDocKey: "saved", ordinaryBlocks:[original], fieldRevision:0,
      ...(libraryExamples && { exampleIds:libraryExamples }),
    };
    const { sourceFilePath } = request;
    const info = makeSessionInfo();
    delete info.slotMeta;
    return { ...info, sourceFilePath, sessionId: sourceFilePath === source ? "one" : "two" };
  });
  native.reviewStudioSourceRange.mockResolvedValue(review);
  native.confirmStudioSourceRange.mockReset().mockResolvedValue(receipt);
  native.discardStudioSourceRange.mockReset().mockResolvedValue(undefined);
  native.renderStudioPages.mockImplementation(async req => {
    const pdf = "%PDF-1";
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pdf));
    const data: StudioPagination = {
      sessionId: req.sessionId, documentId: req.documentId, mode: req.mode, revision: req.revision,
      engine: "word", generation: "print-" + req.revision, fieldRevision: 0,
      inputSha256: "a".repeat(64), environmentSha256: "e".repeat(64), pdfBase64: btoa(pdf),
      pdfSha256: Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join(""),
    };
    const reference = req.mode === "reference";
    const changes = req.directDraft?.changes;
    const op = changes?.operations.at(-1);
    const examples = changes?.operations.slice().reverse().find(o => o.type === "setExamples");
    const marked = examples ? examples.action === "mark" : req.sessionId === "library" && libraryExamples?.length;
    if (req.mode === "authoring") data.directContent = {
      baseHash: receipt.baseHash, blocks:[op?.type === "update" ? op.block : original],
      ...(marked && { exampleIds:[original.id] }),
      ...((changes?.sourceRange || req.sessionId === "library") && { nativeFixed:true }),
    };
    if (req.mapPages) data.layout = { pageCount: 1, pages: [{
      pageNumber: 1, cells: [], pictures: [], lines: [{
        x: 20, y: 20, width: 140, height: 18, text: "x", start: 0, end: 1,
        story: 1, rectangle: 1, lineType: 0, owner: {
          blockId: reference ? "source:1" : "content", childIndex: 1, paragraphStart: 0, paragraphEnd: 1,
          marks: [], zone: reference ? "source" : "editable", unit: { ordinal: reference ? 1 : 0, kind: "paragraph", pictureCount: 0 },
        },
      }],
    }] };
    return data;
  });
});

afterEach(() => {
  cleanup();
  resetModalStackForTests();
  useAppStore.setState(initial, true);
});

async function select(authoring = false) {
  await screen.findByLabelText(authoring ? "Word 模板第 1 页" : "Word 参考范文第 1 页");
  fireEvent.click(control("studio-word-locate"));
  await screen.findByTestId("studio-rail-page");
  const port = screen.getByTestId("studio-word-raster");
  Object.defineProperty(port, "clientHeight", { value: 300, configurable:true });
  port.getBoundingClientRect = () => new DOMRect(0,0,320,300);
  port.querySelector("canvas")!.getBoundingClientRect = () => new DOMRect(50,20,200,240);
  fireEvent.keyDown(port, { key: "ArrowDown" });
  expect(port.dataset.members).toBe("1");
  expect(port.dataset.editable).toBe(String(authoring));
}

async function propose() {
  const ui = render(<TemplateStudioOverlay />);
  expect(await screen.findByText(/至少两处不相邻的正文/)).toBeTruthy();
  fireEvent.click(control("studio-source-range-pick"));
  await select();
  fireEvent.click(control("studio-source-range-check"));
  await screen.findByTestId("studio-source-range-confirm");
  return ui;
}

async function generate() {
  await propose();
  fireEvent.click(control("studio-source-range-confirm"));
  await screen.findByLabelText("Word 模板第 1 页");
  expect(control("studio-word-locate").textContent).toBe("选择正文");
  expect(screen.getByTestId("studio-native-fixed")).toBeTruthy();
  expect(lastPrint().directDraft?.changes).toEqual(receipt);
}

describe("Studio source-first entry", () => {
  it("marks and undoes a complete native host and sends the same example plan to both proofs and save", async () => {
    await generate();
    await select(true);
    fireEvent.click(control("studio-example-mark"));
    fireEvent.click(control("studio-example-cancel"));
    expect(lastPrint().directDraft?.changes).toEqual(receipt);
    fireEvent.click(control("studio-example-mark"));
    fireEvent.click(control("studio-example-confirm"));
    const changes = { ...receipt,operations:[{
      type:"setExamples",action:"mark",index:0,id:original.id,ids:[original.id],unlockIds:[],unbindIds:[],
    }] };
    await screen.findByLabelText("仅作示例");
    expect(lastPrint().directDraft?.changes).toEqual(changes);
    fireEvent.click(control("studio-rail-toggle-purpose"));
    expect(screen.queryByLabelText("仅作示例")).toBeNull();
    fireEvent.click(control("studio-rail-toggle-purpose"));
    fireEvent.click(screen.getByLabelText("撤销"));
    await waitFor(() => expect(lastPrint().directDraft?.changes).toEqual(receipt));
    await screen.findByTestId("studio-rail-page");
    expect(screen.queryByLabelText("仅作示例")).toBeNull();
    fireEvent.click(screen.getByLabelText("重做"));
    await screen.findByLabelText("仅作示例");
    for (const [mode,label] of [["complete","完整示例"],["starting","新建文档效果"]]) {
      fireEvent.click(control("studio-direct-"+mode));
      await screen.findByLabelText("Word "+label+"第 1 页");
      expect(lastPrint().directDraft?.changes).toEqual(changes);
      expect(lastPrint().mapPages).toBeUndefined();
      expect(screen.queryByTestId("studio-edit-toolbar")).toBeNull();
      expect(screen.queryByTestId("studio-rail-toggle-purpose")).toBeNull();
    }
    native.saveStudioTemplate.mockRejectedValueOnce(Error("Unable to remove sample assets"));
    fireEvent.click(control("studio-primary-save-btn"));
    expect((await screen.findByTestId("studio-save-examples")).textContent).toContain("1 项仅作示例");
    fireEvent.click(screen.getByRole("button",{ name:"确认保存" }));
    await screen.findByText(/Unable to remove sample assets/);
    expect(native.saveStudioTemplate.mock.calls[0][0].directChanges).toEqual(changes);
    fireEvent.click(screen.getByRole("button",{ name:"返回草稿" }));
    expect(screen.queryByTestId("studio-mode-b-confirm-modal")).toBeNull();
    expect(lastPrint().directDraft?.changes).toEqual(changes);
    expect(screen.getByTestId("studio-dirty-badge")).toBeTruthy();
    expect(useAppStore.getState().dotxTemplates).toEqual([]);
  });

  it.each(["restore","regions","count","invalid","owners","missing"])("rechecks saved native sample membership on reopen (%s)", async scenario => {
    const master = makeSavedEntry("native","Study");
    master.sourceKind = scenario === "owners" || scenario === "regions" ? "multibody_master" : "direct_master";
    master.slotMeta = { kind:"bodyTag",hasPrefix:true,hasSuffix:false,slotSectionIndex:0 };
    master.exampleCount = scenario === "count" ? 2 : 1;
    libraryExamples = [scenario === "invalid" ? "missing" : original.id];
    if (scenario === "regions" || scenario === "missing") {
      const blocks = [original,{ ...original,id:"prompt" },{ ...original,id:"next" }];
      const open = native.openStudioDraftSession.getMockImplementation()!;
      native.openStudioDraftSession.mockImplementationOnce(async req => ({ ...await open(req), ordinaryBlocks:blocks }));
      const print = native.renderStudioPages.getMockImplementation()!;
      native.renderStudioPages.mockImplementation(async req => {
        const result = await print(req);
        if (result.directContent && scenario === "missing") delete result.directContent.exampleIds;
        if (result.directContent && scenario === "regions") {
          result.directContent.blocks = blocks;
          result.directContent.owners = blocks.map(({ id },i) =>
            ({ id:"r_"+String(i+1).repeat(32),fixed:i === 1,blockIds:[id] }));
        }
        return result;
      });
    }
    useAppStore.setState({ styleStudioOpen:false, dotxTemplates:[master] });
    useAppStore.getState().openTemplateStudio({ mode:"edit_library",intent:"edit_saved_template",templateId:master.id });
    render(<TemplateStudioOverlay />);
    if (scenario === "restore" || scenario === "regions") {
      if (scenario === "regions") {
        await screen.findByLabelText("Word 模板第 1 页");
        expect(control("studio-word-locate").textContent).toBe("选择正文和填写位置");
        expect(screen.getByText(/填表时将「定位」/)).toBeTruthy();
      }
      await select(true);
      expect(screen.getByLabelText("仅作示例")).toBeTruthy();
      expect(screen.queryByTestId("studio-example-remove")).toBeNull();
      expect(screen.queryByTestId("studio-example-neutral")).toBeNull();
      fireEvent.click(control("studio-example-restore"));
      fireEvent.click(control("studio-example-confirm"));
      await waitFor(() => expect(lastPrint().directDraft?.changes?.operations).toEqual([{
        type:"setExamples",action:"restore",index:0,id:original.id,ids:[original.id],unlockIds:[],unbindIds:[],
      }]));
      fireEvent.click(control("studio-primary-save-btn"));
      await screen.findByTestId("studio-native-fixed-save");
      expect(screen.queryByTestId("studio-save-examples")).toBeNull();
    } else if (scenario === "owners" || scenario === "missing") {
      expect((await screen.findByTestId("studio-direct-render-error")).textContent).toContain(scenario === "owners" ? "可写区数量" : "示例范围");
      expect(screen.queryByTestId("studio-edit-toolbar")).toBeNull();
    } else {
      await screen.findByText(scenario === "invalid" ? /示例范围/ : /示例数量/);
      expect(native.renderStudioPages).not.toHaveBeenCalled();
      expect(control("studio-primary-save-btn").disabled).toBe(true);
    }
    expect(native.saveStudioTemplate).not.toHaveBeenCalled();
  });

  it("confirms the exact checked print once, undoes to read-only, then replays and resets the slot", async () => {
    await generate();
    expect(native.confirmStudioSourceRange).toHaveBeenCalledWith({
      source:native.reviewStudioSourceRange.mock.calls[0][0], review,
      effectiveProfile:lastPrint().directDraft!.effectiveProfile,
      ...(lastPrint().directDraft!.headingNumberingMode && { headingNumberingMode:lastPrint().directDraft!.headingNumberingMode }),
    });
    expect(screen.getByTestId("studio-dirty-badge")).toBeTruthy();
    fireEvent.keyDown(window,{ ctrlKey:true,key:"z" });
    await screen.findByLabelText("Word 参考范文第 1 页");
    expect(lastPrint().directDraft).toBeUndefined();
    expect(screen.queryByTestId("studio-primary-save-btn")).toBeNull();
    expect(screen.queryByTestId("studio-dirty-badge")).toBeNull();
    fireEvent.keyDown(window,{ ctrlKey:true,key:"s" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(window,{ ctrlKey:true,key:"y" });
    await screen.findByLabelText("Word 模板第 1 页");
    expect(lastPrint().directDraft?.changes).toEqual(receipt);
    fireEvent.click(control("studio-direct-properties"));
    expect(control("studio-page-settings").disabled).toBe(true);
    expect(screen.queryByTestId("studio-legacy-mode")).toBeNull();
    fireEvent.click(control("studio-direct-reset"));
    fireEvent.click(screen.getByText("确认重置"));
    await screen.findByLabelText("Word 参考范文第 1 页");
    expect(screen.queryByTestId("studio-primary-save-btn")).toBeNull();
    fireEvent.click(screen.getByLabelText("撤销"));
    await screen.findByLabelText("Word 模板第 1 页");
    expect(lastPrint().directDraft?.changes).toEqual(receipt);
    expect(native.confirmStudioSourceRange).toHaveBeenCalledOnce();
    expect(native.discardStudioSourceRange).not.toHaveBeenCalled();
    expect(native.saveStudioTemplate).not.toHaveBeenCalled();
  });

  it("preserves the slot through both proofs and a text edit, then saves and reopens without the source", async () => {
    await generate();
    for (const [mode,page] of [["complete","完整示例"],["starting","新建文档效果"]]) {
      fireEvent.click(control("studio-direct-" + mode));
      await screen.findByLabelText("Word " + page + "第 1 页");
      expect(lastPrint().directDraft?.changes).toEqual(receipt);
      expect(screen.queryByTestId("studio-edit-open")).toBeNull();
    }
    fireEvent.click(control("studio-direct-authoring"));
    await select(true);
    expect(control("studio-edit-toolbar").querySelectorAll("button")).toHaveLength(2);
    expect(control("studio-example-mark")).toBeTruthy();
    expect(control("studio-rail-toggle-purpose")).toBeTruthy();
    fireEvent.click(control("studio-edit-open"));
    fireEvent.change(control("studio-edit-text"), { target:{ value:"y" } });
    fireEvent.click(control("studio-edit-confirm"));
    const changed = { ...receipt, operations:[
      { type:"update", index:0, id:original.id, block:{ ...original, runs:[{ text:"y" }] } },
    ] };
    await waitFor(() => expect(lastPrint().directDraft?.changes).toEqual(changed));
    await screen.findByTestId("studio-rail-page");
    const master = makeSavedEntry("native","Study");
    master.sourceKind = "direct_master";
    master.slotMeta = { kind:"bodyTag",hasPrefix:true,hasSuffix:false,slotSectionIndex:0 };
    native.saveStudioTemplate.mockRejectedValueOnce(Error("未能保存，请重试")).mockResolvedValueOnce({
      entry: master, appliedToLibrary:true, upgradedCurrentDocument:false, splitRoles:[],
      warnings:[], headerFooterLocked:false,
    });
    fireEvent.click(control("studio-primary-save-btn"));
    await screen.findByTestId("studio-native-fixed-save");
    fireEvent.click(screen.getByRole("button",{name:"确认保存"}));
    await screen.findByText(/未能保存，请重试/);
    expect(native.saveStudioTemplate.mock.calls[0][0]).toMatchObject({
      directAuthoring:true, directChanges:changed, sessionId:"one",
    });
    expect(screen.getByTestId("studio-dirty-badge")).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"确认保存"}));
    await waitFor(() => expect(control("studio-direct-create").disabled).toBe(false));
    expect(native.saveStudioTemplate.mock.calls[1][0].directChanges).toEqual(changed);
    expect(native.closeStudioDraftSession).toHaveBeenCalledWith("one");
    expect(native.discardStudioSourceRange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("studio-direct-reference")).toBeNull();
    expect(screen.getByTestId("studio-native-fixed")).toBeTruthy();
    await select(true);
    expect(lastPrint().sessionId).toBe("library");
    expect(lastPrint().directDraft?.changes).toBeUndefined();
    expect(control("studio-edit-toolbar").querySelectorAll("button")).toHaveLength(2);
    expect(control("studio-example-mark")).toBeTruthy();
    fireEvent.click(control("studio-direct-properties"));
    expect(control("studio-page-settings").disabled).toBe(true);
  });

  it("publishes only a new native multi-body master for a multi-region receipt", async () => {
    const entry = makeSavedEntry("native-pair", "Study");
    entry.sourceKind = "multibody_master";
    entry.slotMeta = { kind: "bodyTag", hasPrefix: true, hasSuffix: true, slotSectionIndex: 0 };
    const request = {
      category: entry.category, name: entry.name, effectiveProfile: entry.profile, directAuthoring: true as const,
      sessionId: "one", applyToLibrary: true, upgradeCurrentDocument: false,
      directChanges: { ...receipt, sourceRegionCount: 2 },
    };
    const result = {
      entry, appliedToLibrary: true, upgradedCurrentDocument: false, splitRoles: [], warnings: [], headerFooterLocked: false,
    };
    const commit = useAppStore.getState().commitStudioTemplateSave;
    for (const count of [0, 1, 2.5, 257]) {
      expect((await commit({ ...request, directChanges: { ...receipt, sourceRegionCount: count } })).result).toBeNull();
    }
    expect(native.saveStudioTemplate).not.toHaveBeenCalled();
    native.saveStudioTemplate.mockResolvedValueOnce({ ...result, entry: { ...entry, sourceKind: "direct_master" } })
      .mockResolvedValueOnce({ ...result, entry: { ...entry, slotMeta: undefined } })
      .mockResolvedValueOnce(result).mockResolvedValueOnce(result);
    expect((await commit(request)).result).toBeNull();
    expect((await commit(request)).result).toBeNull();
    expect(useAppStore.getState().dotxTemplates).toEqual([]);
    expect((await commit(request)).result?.entry).toEqual(entry);
    expect(useAppStore.getState().dotxTemplates).toEqual([entry]);
    expect((await commit(request)).result).toBeNull();
  });

  it.each(["cancel","unmount","stale","geometry"])("discards an issued source receipt on %s", async reason => {
    let resolve!: (reply: StudioDirectChanges) => void;
    native.confirmStudioSourceRange.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const ui = await propose();
    const page = screen.getByLabelText("Word 参考范文第 1 页");
    if (reason === "stale") page.getBoundingClientRect = () => new DOMRect(0,0,1,1);
    fireEvent.click(control("studio-source-range-confirm"));
    if (reason === "stale") expect(native.confirmStudioSourceRange).not.toHaveBeenCalled();
    else {
      if (reason === "cancel") fireEvent.click(control("studio-source-range-cancel"));
      if (reason === "unmount") ui.unmount();
      if (reason === "cancel" || reason === "unmount") expect(native.discardStudioSourceRange).toHaveBeenCalledOnce();
      if (reason === "geometry") page.getBoundingClientRect = () => new DOMRect(0,0,1,1);
      await act(async () => resolve(receipt));
    }
    if (reason === "stale" || reason === "geometry") expect(control("studio-source-range-error").textContent).toContain("已更新");
    expect(native.discardStudioSourceRange.mock.calls).toEqual([["one",0,review.reviewId]]);
    expect(screen.queryByTestId("studio-native-fixed")).toBeNull();
    expect(screen.queryByTestId("studio-primary-save-btn")).toBeNull();
    expect(native.renderStudioPages).toHaveBeenCalledTimes(2);
    expect(native.saveStudioTemplate).not.toHaveBeenCalled();
  });

  it("requires a new review on conversion refusal and refuses a missing receipt or unsolicited edits", async () => {
    native.confirmStudioSourceRange.mockRejectedValueOnce("第 2 项包含跨区字段")
      .mockResolvedValueOnce({ baseHash:receipt.baseHash, operations:[] })
      .mockResolvedValueOnce({ ...receipt, operations:[{type:"remove",id:"content",index:0}] });
    await propose();
    for (const message of ["第 2 项","已更新","已更新"]) {
      fireEvent.click(await screen.findByTestId("studio-source-range-confirm"));
      expect((await screen.findByTestId("studio-source-range-error")).textContent).toContain(message);
      fireEvent.click(control("studio-source-range-cancel"));
      expect(screen.queryByTestId("studio-primary-save-btn")).toBeNull();
      expect(lastPrint().mode).toBe("reference");
      fireEvent.click(control("studio-source-range-check"));
    }
    fireEvent.click(await screen.findByTestId("studio-source-range-confirm"));
    await screen.findByLabelText("Word 模板第 1 页");
    expect(native.reviewStudioSourceRange).toHaveBeenCalledTimes(4);
    expect(native.discardStudioSourceRange).toHaveBeenCalledTimes(3);
    expect(lastPrint().directDraft?.changes).toEqual(receipt);
  });

  it("pins a reference without a full conversion, reviews a range, then switches files without saving", async () => {
    const ui = render(<TemplateStudioOverlay />);
    fireEvent.click(control("studio-source-range-pick"));
    await select();
    expect(native.openStudioDraftSession.mock.calls[0][0]).toHaveProperty("sourceFirst", true);
    expect(native.openStudioDraftSession.mock.calls[0][0]).not.toHaveProperty("zoneSelection");
    expect(native.reviewStudioSourceRange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("studio-primary-save-btn")).toBeNull();
    expect(screen.queryByTestId("studio-direct-authoring")).toBeNull();
    expect(screen.queryByTestId("studio-dirty-badge")).toBeNull();
    fireEvent.keyDown(window, { ctrlKey:true, key:"s" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(control("studio-source-range-check"));
    await screen.findByTestId("studio-source-range-review");
    expect(native.reviewStudioSourceRange).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: "one", children: [1], revision: native.renderStudioPages.mock.calls[1][0].revision,
    }));
    fireEvent.click(control("studio-source-range-cancel"));
    expect(native.discardStudioSourceRange.mock.calls).toEqual([["one",0,review.reviewId]]);
    native.pickStudioCompareSourceFile.mockResolvedValueOnce("C:\\ws\\Second.docx");
    fireEvent.click(control("studio-source-range-pick"));
    await waitFor(() => expect(native.renderStudioPages).toHaveBeenCalledTimes(3));
    await screen.findByLabelText("Word 参考范文第 1 页");
    expect(native.closeStudioDraftSession).toHaveBeenCalledWith("one");
    expect(screen.queryByTestId("studio-rail-page")).toBeNull();
    expect(control("studio-source-range-check").disabled).toBe(true);
    for (const [req] of native.renderStudioPages.mock.calls) {
      expect(req.mode).toBe("reference");
      expect(req.documentId).toBe(makeSessionInfo().sourceDocKey);
      expect(req.directDraft).toBeUndefined();
      expect(req.draft).toBeUndefined();
    }
    fireEvent.keyDown(window, { metaKey:true, shiftKey:true, key:"s" });
    fireEvent.click(control("studio-source-range-exit"));
    await screen.findByTestId("studio-direct-pick");
    expect(native.closeStudioDraftSession).toHaveBeenCalledWith("two");
    expect(native.saveStudioTemplate).not.toHaveBeenCalled();
    expect(native.renderStudioPages).toHaveBeenCalledTimes(3);
    ui.unmount();
  });

  it("keeps ordinary authoring and reuses its pinned source after a full conversion refusal", async () => {
    native.renderStudioPages.mockRejectedValueOnce(Error("无法保留原稿第 1 项"));
    render(<TemplateStudioOverlay />);
    fireEvent.click(control("studio-direct-pick"));
    await screen.findByText("无法保留原稿第 1 项");
    expect(native.renderStudioPages.mock.calls[0][0].mode).toBe("authoring");
    fireEvent.click(control("studio-source-range-open"));
    await select();
    fireEvent.click(control("studio-source-range-check"));
    await screen.findByTestId("studio-source-range-review");
    fireEvent.click(control("studio-source-range-cancel"));
    fireEvent.click(control("studio-source-range-exit"));
    await screen.findByLabelText("Word 模板第 1 页");
    expect(native.openStudioDraftSession).toHaveBeenCalledOnce();
    expect(native.renderStudioPages.mock.calls.map(([req]) => req.mode)).toEqual([
      "authoring", "reference", "reference", "authoring",
    ]);
    expect(control("studio-primary-save-btn").disabled).toBe(false);
    fireEvent.keyDown(window, { ctrlKey:true, key:"s" });
    await screen.findByRole("dialog", { name:"确认保存范围与目标" });
  });

  it("does not proceed after cancelled file selection, failed intake or an unavailable Word engine", async () => {
    native.pickStudioCompareSourceFile.mockResolvedValueOnce(null);
    native.openStudioDraftSession.mockRejectedValueOnce("文档含活动控件");
    native.renderStudioPages.mockRejectedValueOnce(Error("Word 不可用"));
    render(<TemplateStudioOverlay />);
    fireEvent.click(control("studio-source-range-pick"));
    await waitFor(() => expect(control("studio-source-range-pick").disabled).toBe(false));
    expect(native.openStudioDraftSession).not.toHaveBeenCalled();
    fireEvent.click(control("studio-source-range-pick"));
    await screen.findByText("文档含活动控件");
    expect(native.renderStudioPages).not.toHaveBeenCalled();
    fireEvent.click(control("studio-direct-retry"));
    await screen.findByText("Word 不可用");
    expect(native.renderStudioPages).toHaveBeenCalledOnce();
    expect(native.renderStudioPages.mock.calls[0][0].mode).toBe("reference");
    expect(screen.queryByTestId("studio-source-range-check")).toBeNull();
    fireEvent.keyDown(window, { ctrlKey:true, key:"s" });
    expect(native.reviewStudioSourceRange).not.toHaveBeenCalled();
    expect(native.saveStudioTemplate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
