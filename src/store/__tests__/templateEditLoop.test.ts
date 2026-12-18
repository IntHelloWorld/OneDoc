import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemoryStorage } from "../../../tests/setup/memoryStorage";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../presets/stylePresets";
import { IMAGE_BLOCK_TEMPLATE_ERR } from "../../lib/templatePayload";
import type {
  DotxTemplateEntry,
  TemplateEditCopySessionInfo,
  TemplateReloadDiff,
} from "../../types/style";

const mockBridge = {
  writeOdCalls: [] as unknown[][],
  exportEditCopyCalls: [] as unknown[][],
  reloadEditCopyCalls: [] as unknown[][],
  commitUpgradeCalls: [] as unknown[][],
  cancelEditCopyCalls: [] as string[],
  updatePayloadCalls: [] as unknown[][],
  saveAsTemplateCalls: [] as unknown[][],
  dotxEntryV1: null as DotxTemplateEntry | null,
  dotxEntryV2: null as DotxTemplateEntry | null,
  dotxEntryForPayload: null as DotxTemplateEntry | null,
  dotxEntryForImport: null as DotxTemplateEntry | null,
  editSession: null as TemplateEditCopySessionInfo | null,
  reloadDiff: null as TemplateReloadDiff | null,
};

vi.mock("../../lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/tauri")>();
  return {
    ...actual,
    isTauriRuntime: () => true,
    scanWorkspace: vi.fn(async () => []),
    saveRecoveryDraft: vi.fn(async (d) => d),
    loadRecoveryDraft: vi.fn(async () => null),
    clearRecoveryDraft: vi.fn(async () => false),
    writeOdFile: vi.fn(async (...args: unknown[]) => {
      mockBridge.writeOdCalls.push(args);
      const [filePath, doc, templateSnapshot] = args as [
        string,
        import("../../types/document").DocDocument,
        import("../../types/style").StyleProfile
      ];
      return {
        path: filePath,
        docXml: "",
        document: structuredClone(doc),
        manifest: {
          format: "onedoc-document" as const,
          schemaVersion: 1 as const,
          docId: doc.id,
          title: doc.title,
          templateId: templateSnapshot.id,
          templateName: templateSnapshot.name,
          templateHash: "tpl-hash",
          updatedAt: "2026-12-06T00:00:00.000Z",
        },
        assets: {},
        assetsWritten: 0,
        assetsRemoved: 0,
        warnings: [],
      };
    }),
    exportDotxEditCopy: vi.fn(async (...args: unknown[]) => {
      mockBridge.exportEditCopyCalls.push(args);
      return mockBridge.editSession!;
    }),
    reloadDotxEditCopy: vi.fn(async (...args: unknown[]) => {
      mockBridge.reloadEditCopyCalls.push(args);
      return mockBridge.reloadDiff!;
    }),
    commitDotxUpgrade: vi.fn(async (...args: unknown[]) => {
      mockBridge.commitUpgradeCalls.push(args);
      return mockBridge.dotxEntryV2!;
    }),
    cancelDotxEditCopy: vi.fn(async (sessionId: string) => {
      mockBridge.cancelEditCopyCalls.push(sessionId);
      return true;
    }),
    updateDotxTemplatePayload: vi.fn(async (params: {
      templateId: string;
      skeleton?: import("../../types/style").TemplateSkeleton;
      snippets?: import("../../types/style").TemplateSnippet[];
    }) => {
      mockBridge.updatePayloadCalls.push([params]);
      const base = mockBridge.dotxEntryForPayload ?? mockBridge.dotxEntryV1!;
      return {
        ...base,
        ...(params.skeleton ? { skeleton: params.skeleton } : {}),
        ...(params.snippets ? { snippets: params.snippets } : {}),
      };
    }),
    importDotxTemplate: vi.fn(async () => mockBridge.dotxEntryForImport!),
    listDotxTemplates: vi.fn(async () =>
      mockBridge.dotxEntryForImport ? [mockBridge.dotxEntryForImport] : []
    ),
    updateDotxHeadingNumberingMode: vi.fn(
      async (_templateId: string, mode: string) => ({
        ...mockBridge.dotxEntryForImport!,
        doubleNumbering: {
          hasNativeHeadingNumbering: true,
          affectedRoles: [],
          recommendedChoice: mode,
          summary: "native headings",
        },
      })
    ),
    saveDocumentAsDotxTemplate: vi.fn(async (req: import("../../types/style").SaveAsTemplateRequest) => {
      mockBridge.saveAsTemplateCalls.push([req]);
      return {
        ...mockBridge.dotxEntryV1!,
        id: "tpl-saved-1",
        name: req.name,
        description: req.description ?? "",
        shellHash: "hash-saved-1",
        ...(req.includeSkeletonBlocks
          ? { skeleton: { version: 1, blocks: req.includeSkeletonBlocks } }
          : {}),
        ...(req.includeSnippets ? { snippets: req.includeSnippets } : {}),
      };
    }),
  };
});

function buildFixtureDotxEntry(
  id: string,
  shellHash: string,
  headingColor = "#1D4ED8"
): DotxTemplateEntry {
  const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  profile.id = id;
  profile.name = "企业红头模板";
  profile.category = "gov";
  profile.typography.h1.color = headingColor;
  return {
    id,
    name: "企业红头模板",
    description: "固定红头 + 签发人后缀",
    category: "gov",
    shellHash,
    sourceKind: "external_dotx",
    profile,
    roleMap: { body: "Normal", h1: "Heading1" },
    fonts: ["仿宋_GB2312"],
    warnings: [],
    slotMeta: {
      kind: "bodyTag",
      prefixFlow: "independentPage",
      suffixFlow: "inlineFlow",
      hasPrefix: true,
      hasSuffix: true,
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
    skeleton: {
      version: 1,
      blocks: [
        { type: "title", id: "sk-title", text: "关于印发工作方案的通知" },
        { type: "heading", id: "sk-h1", level: 1, text: "一、总体要求" },
      ],
    },
    snippets: [
      {
        id: "snip-footer-note",
        title: "保密提醒段",
        description: "内部资料请注意保管",
        blocks: [
          {
            type: "paragraph",
            id: "snip-p1",
            runs: [{ text: "本件属内部工作资料，请注意妥善保管。" }],
          },
        ],
      },
    ],
  };
}

describe("E04-T05 template edit-copy diff transaction, new-from-template, snippets, and save-as-template", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    resetMemoryStorage();
    mockBridge.writeOdCalls = [];
    mockBridge.exportEditCopyCalls = [];
    mockBridge.reloadEditCopyCalls = [];
    mockBridge.commitUpgradeCalls = [];
    mockBridge.cancelEditCopyCalls = [];
    mockBridge.updatePayloadCalls = [];
    mockBridge.saveAsTemplateCalls = [];

    const entryV1 = buildFixtureDotxEntry("tpl-gov-1", "hash-v1-aaaa");
    const entryV2 = buildFixtureDotxEntry("tpl-gov-1", "hash-v2-bbbb", "#0E7A5F");
    mockBridge.dotxEntryV1 = entryV1;
    mockBridge.dotxEntryV2 = entryV2;
    mockBridge.dotxEntryForPayload = entryV1;
    mockBridge.dotxEntryForImport = null;
    mockBridge.editSession = {
      sessionId: "sess-1",
      templateId: "tpl-gov-1",
      templateName: "企业红头模板",
      baseShellHash: "hash-v1-aaaa",
      editCopyPath: "C:\\AppData\\template-edits\\sess-1.docx",
      initialFileSha256: "deadbeef0001",
      initialMtimeMs: 1700000000000,
    };
    mockBridge.reloadDiff = {
      sessionId: "sess-1",
      candidateToken: "cand-1",
      templateId: "tpl-gov-1",
      baseShellHash: "hash-v1-aaaa",
      candidateShellHash: "hash-v2-bbbb",
      prefixChanged: true,
      suffixChanged: false,
      styleChanged: true,
      styleDiffSummary: ["一级标题颜色变更"],
      fieldDiff: {
        added: [
          {
            key: "issuer",
            label: "主办单位",
            sourceKind: "customToken",
            locations: ["prefixBody"],
            required: false,
          },
        ],
        removed: [],
        modified: [],
        affectedFilledKeys: [],
      },
      skeletonChanged: false,
      snippetsChanged: false,
      warnings: [],
      candidateEntry: entryV2,
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("creates a new .od document from a selected template skeleton with fresh IDs and pinned hash", async () => {
    const { useAppStore } = await import("../useAppStore");
    const entry = mockBridge.dotxEntryV1!;
    useAppStore.setState({
      workspacePath: "C:\\ws",
      dotxTemplates: [entry],
    });

    await useAppStore.getState().createNewDocumentFile("工作方案.od", "od", {
      templateId: entry.id,
    });

    const state = useAppStore.getState();
    expect(state.activeNativeTemplate?.id).toBe("tpl-gov-1");
    expect(state.templateSnapshot.id).toBe("tpl-gov-1");
    expect(state.document.blocks).toHaveLength(2);
    expect(state.document.blocks[0].type).toBe("title");
    expect(state.document.blocks[0].id).not.toBe("sk-title");

    expect(mockBridge.writeOdCalls).toHaveLength(1);
    expect(mockBridge.writeOdCalls[0][7]).toEqual({
      createNew: true,
      nativeTemplateId: "tpl-gov-1",
      nativeShellHash: "hash-v1-aaaa",
    });
  });

  it.each(["userSelectedRange", "bodyTag", "bodyPlaceholder", "styleOnly"] as const)(
    "writes the intended initial body when a %s template has no skeleton",
    async kind => {
      const { useAppStore } = await import("../useAppStore");
      const entry = mockBridge.dotxEntryV1!;
      delete entry.skeleton;
      entry.slotMeta = {
        kind,
        hasPrefix: false,
        hasSuffix: false,
        slotSectionIndex: 0,
      };
      useAppStore.setState({ workspacePath: "C:\\ws", dotxTemplates: [entry] });

      await useAppStore.getState().createNewDocumentFile("工作方案.od", "od", {
        templateId: entry.id,
      });

      const blank = { type: "paragraph", id: "p1", runs: [{ text: "" }] };
      const expected = kind === "styleOnly"
        ? [{ type: "title", id: "ttl1", text: "工作方案" }, blank]
        : [blank];
      expect(mockBridge.writeOdCalls).toHaveLength(1);
      expect(mockBridge.writeOdCalls[0][1]).toMatchObject({
        title: "工作方案",
        blocks: expected,
      });
      expect(useAppStore.getState().document.blocks).toEqual(expected);
    }
  );

  it("executes export -> reload -> confirm upgrade transaction while preserving 100% of body blocks & filled fields", async () => {
    const { useAppStore } = await import("../useAppStore");
    const entryV1 = mockBridge.dotxEntryV1!;
    const doc = {
      id: "doc-active-1",
      title: "已填写正文",
      styleProfileId: entryV1.id,
      updatedAt: "2026-12-06T12:00:00.000Z",
      blocks: [
        { type: "heading" as const, id: "h-cust", level: 1 as const, text: "客户重要段落" },
        {
          type: "paragraph" as const,
          id: "p-cust",
          runs: [{ text: "绝不可丢失的正文细节。" }],
        },
      ],
      fields: { doc_no: "国办函〔2026〕88号" },
    };

    useAppStore.setState({
      workspacePath: "C:\\ws",
      activeFilePath: "C:\\ws\\notice.od",
      activeFileName: "notice.od",
      activeFileKind: "od",
      document: doc,
      templateSnapshot: cloneStyleProfile(entryV1.profile),
      effectiveStyle: cloneStyleProfile(entryV1.profile),
      activeStyleId: entryV1.id,
      activeNativeTemplate: entryV1,
      dotxTemplates: [entryV1],
    });

    const session = await useAppStore.getState().startEditDotxInWord(entryV1.id);
    expect(session?.sessionId).toBe("sess-1");
    expect(useAppStore.getState().activeEditCopySession?.sessionId).toBe("sess-1");
    expect(mockBridge.exportEditCopyCalls[0][1]).toEqual({
      odPath: "C:\\ws\\notice.od",
      expectedShellHash: "hash-v1-aaaa",
      openExternally: true,
    });

    const diff = await useAppStore.getState().reloadDotxEditCopySession();
    expect(diff?.candidateToken).toBe("cand-1");
    expect(useAppStore.getState().pendingTemplateReloadDiff?.candidateShellHash).toBe(
      "hash-v2-bbbb"
    );

    const upgraded = await useAppStore.getState().confirmDotxUpgradeDiff();
    expect(upgraded?.shellHash).toBe("hash-v2-bbbb");

    const after = useAppStore.getState();
    expect(after.activeEditCopySession).toBeNull();
    expect(after.pendingTemplateReloadDiff).toBeNull();
    expect(after.activeNativeTemplate?.shellHash).toBe("hash-v2-bbbb");
    expect(after.effectiveStyle.typography.h1.color).toBe("#0E7A5F");
    // 100% preserved customer content & field values
    expect(after.document.blocks).toEqual(doc.blocks);
    expect(after.document.fields).toEqual({ doc_no: "国办函〔2026〕88号" });
    expect(mockBridge.commitUpgradeCalls[0]).toEqual([
      "sess-1",
      "cand-1",
      "hash-v1-aaaa",
      true,
    ]);
  });

  it("cancels pending template reload cleanly and invokes cancelDotxEditCopy without mutating active snapshot", async () => {
    const { useAppStore } = await import("../useAppStore");
    const entryV1 = mockBridge.dotxEntryV1!;
    useAppStore.setState({
      activeNativeTemplate: entryV1,
      activeEditCopySession: mockBridge.editSession,
      pendingTemplateReloadDiff: mockBridge.reloadDiff,
    });

    await useAppStore.getState().cancelPendingTemplateReload();

    const state = useAppStore.getState();
    expect(state.pendingTemplateReloadDiff).toBeNull();
    expect(state.activeEditCopySession).toBeNull();
    expect(state.activeNativeTemplate?.shellHash).toBe("hash-v1-aaaa");
    expect(mockBridge.cancelEditCopyCalls).toEqual(["sess-1"]);
  });

  it("clears embedded dotx explicitly on save when switching from a .dotx template to a built-in style", async () => {
    const { useAppStore } = await import("../useAppStore");
    const entryV1 = mockBridge.dotxEntryV1!;
    useAppStore.setState({
      workspacePath: "C:\\ws",
      activeFilePath: "C:\\ws\\bound.od",
      activeFileName: "bound.od",
      activeFileKind: "od",
      templateSnapshot: cloneStyleProfile(entryV1.profile),
      effectiveStyle: cloneStyleProfile(entryV1.profile),
      activeStyleId: entryV1.id,
      activeNativeTemplate: entryV1,
      dotxTemplates: [entryV1],
    });

    useAppStore.getState().switchDocumentTemplate("academic-thesis");
    expect(useAppStore.getState().pendingClearDotxOnSave).toBe(true);

    await useAppStore.getState().saveActiveFile();

    expect(mockBridge.writeOdCalls).toHaveLength(1);
    expect(mockBridge.writeOdCalls[0][7]).toEqual({
      nativeTemplateId: "",
    });
    expect(useAppStore.getState().pendingClearDotxOnSave).toBe(false);
  });

  it("inserts template snippets atomically into Undo history and blocks image payloads client-side", async () => {
    const { useAppStore } = await import("../useAppStore");
    const entryV1 = mockBridge.dotxEntryV1!;
    useAppStore.setState({
      activeFileKind: "od",
      activeFileName: "snip.od",
      activeNativeTemplate: entryV1,
      document: {
        id: "doc-s1",
        title: "测试插入",
        styleProfileId: entryV1.id,
        updatedAt: "2026-12-06T12:00:00.000Z",
        blocks: [{ type: "heading", id: "h-1", level: 1, text: "引言" }],
      },
      selectedBlockIds: ["h-1"],
    });

    const ok = useAppStore.getState().insertTemplateSnippet(entryV1.snippets![0]);
    expect(ok).toBe(true);
    const afterBlocks = useAppStore.getState().document.blocks;
    expect(afterBlocks).toHaveLength(2);
    expect(afterBlocks[1].type).toBe("paragraph");
    if (afterBlocks[1].type === "paragraph") {
      expect(afterBlocks[1].runs[0].text).toBe("本件属内部工作资料，请注意妥善保管。");
    }
    expect(afterBlocks[1].id).not.toBe("snip-p1");

    useAppStore.getState().undo();
    expect(useAppStore.getState().document.blocks).toHaveLength(1);

    // Reject image snippet immediately before calling Tauri
    const badResult = await useAppStore.getState().updateDotxPayload({
      templateId: entryV1.id,
      snippets: [
        {
          id: "bad-snip",
          title: "非法含图",
          blocks: [{ type: "image", id: "img-bad", src: "assets/x.png", alt: "x" }],
        },
      ],
    });
    expect(badResult).toBeNull();
    expect(mockBridge.updatePayloadCalls).toHaveLength(0);
    expect(useAppStore.getState().toast?.text).toContain(IMAGE_BLOCK_TEMPLATE_ERR);

    // Valid Save-As-Template delegates to Rust and closes modal
    useAppStore.setState({ saveAsTemplateModalOpen: true });
    const created = await useAppStore.getState().saveCurrentDocAsDotxTemplate({
      name: "月度汇报母版",
      category: "custom",
      styleProfile: BUILTIN_STYLE_PRESETS[0],
      includeSkeletonBlocks: [
        { type: "heading", id: "s1", level: 1, text: "一、总结" },
      ],
    });
    expect(created?.id).toBe("tpl-saved-1");
    expect(useAppStore.getState().saveAsTemplateModalOpen).toBe(false);
    expect(mockBridge.saveAsTemplateCalls).toHaveLength(1);
  });

  it("never silently swaps v1-pinned activeNativeTemplate to v2 on re-import or double-numbering choice", async () => {
    const { useAppStore } = await import("../useAppStore");
    const entryV1 = mockBridge.dotxEntryV1!;
    const entryV2WithDoubleNum: DotxTemplateEntry = {
      ...mockBridge.dotxEntryV2!,
      doubleNumbering: {
        hasNativeHeadingNumbering: true,
        affectedRoles: [],
        recommendedChoice: "native",
        summary: "Word numbering detected",
      },
    };
    mockBridge.dotxEntryForImport = entryV2WithDoubleNum;

    useAppStore.setState({
      activeFileKind: "od",
      activeFilePath: "C:\\ws\\pinned.od",
      activeFileName: "pinned.od",
      templateSnapshot: cloneStyleProfile(entryV1.profile),
      effectiveStyle: cloneStyleProfile(entryV1.profile),
      activeStyleId: entryV1.id,
      activeNativeTemplate: entryV1,
      dotxTemplates: [entryV1],
    });

    await useAppStore
      .getState()
      .importDotxTemplateDialog("C:\\tmp\\corp-v2.dotx");

    let state = useAppStore.getState();
    expect(state.dotxTemplates[0].shellHash).toBe("hash-v2-bbbb");
    expect(state.activeNativeTemplate?.shellHash).toBe("hash-v1-aaaa");
    expect(state.templateUpgradeBanner?.shellHashChanged).toBe(true);
    expect(state.pendingDoubleNumbering?.shellHash).toBe("hash-v2-bbbb");

    await useAppStore
      .getState()
      .resolveDoubleNumberingChoice(entryV1.id, "suppress");

    state = useAppStore.getState();
    expect(state.pendingDoubleNumbering).toBeNull();
    expect(state.activeNativeTemplate?.shellHash).toBe("hash-v1-aaaa");
    expect(state.templateUpgradeBanner?.shellHashChanged).toBe(true);
  });

  it("never silently swaps v1-pinned activeNativeTemplate when updateDotxPayload saves v2 reuse content, but syncs same-hash updates", async () => {
    const { useAppStore } = await import("../useAppStore");
    const entryV1 = mockBridge.dotxEntryV1!;
    const entryV2 = mockBridge.dotxEntryV2!;

    useAppStore.setState({
      activeFileKind: "od",
      activeFilePath: "C:\\ws\\pinned-reuse.od",
      activeFileName: "pinned-reuse.od",
      templateSnapshot: cloneStyleProfile(entryV1.profile),
      effectiveStyle: cloneStyleProfile(entryV1.profile),
      activeStyleId: entryV1.id,
      activeNativeTemplate: entryV1,
      dotxTemplates: [entryV2],
    });

    // Case A: Library is at v2 while doc is pinned to v1 -> must NOT swap activeNativeTemplate to v2
    mockBridge.dotxEntryForPayload = entryV2;
    const updatedV2 = await useAppStore.getState().updateDotxPayload({
      templateId: entryV1.id,
      snippets: [
        {
          id: "snip-new",
          title: "新增片段",
          blocks: [{ type: "paragraph", id: "p-n1", runs: [{ text: "标准条款" }] }],
        },
      ],
    });
    expect(updatedV2?.shellHash).toBe("hash-v2-bbbb");
    expect(useAppStore.getState().activeNativeTemplate?.shellHash).toBe(
      "hash-v1-aaaa"
    );
    expect(useAppStore.getState().templateUpgradeBanner?.shellHashChanged).toBe(
      true
    );

    // Case B: Library and active doc share the exact same shellHash v1 -> syncs updated snippets
    mockBridge.dotxEntryForPayload = entryV1;
    await useAppStore.getState().updateDotxPayload({
      templateId: entryV1.id,
      snippets: [
        {
          id: "snip-same-hash",
          title: "同版本新片段",
          blocks: [{ type: "paragraph", id: "p-s1", runs: [{ text: "同版本内容" }] }],
        },
      ],
    });
    expect(useAppStore.getState().activeNativeTemplate?.shellHash).toBe(
      "hash-v1-aaaa"
    );
    expect(useAppStore.getState().activeNativeTemplate?.snippets?.[0].id).toBe(
      "snip-same-hash"
    );
  });
});
