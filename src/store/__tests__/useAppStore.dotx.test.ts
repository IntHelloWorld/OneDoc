// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../presets/stylePresets";
import { computeTemplateUpgradeBanner } from "../services/styleHelpers";
import type {
  DeleteDotxTemplateRequest,
  DotxTemplateEntry,
  SaveAsTemplateRequest,
  StyleProfile,
} from "../../types/style";

const mockBridge = vi.hoisted(() => ({
  isTauri: true,
  dotxList: [] as DotxTemplateEntry[],
  exportDocxCalls: [] as unknown[][],
  updateModeCalls: [] as { id: string; mode: string }[],
  saveDocumentAsDotxCalls: [] as SaveAsTemplateRequest[],
  installEmbeddedDotxCalls: [] as { odPath: string; overwrite?: boolean }[],
}));

vi.mock("../../lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/tauri")>();
  return {
    ...actual,
    isTauriRuntime: () => mockBridge.isTauri,
    listDotxTemplates: vi.fn(async () => mockBridge.dotxList),
    saveDocumentAsDotxTemplate: vi.fn(async (req: SaveAsTemplateRequest) => {
      mockBridge.saveDocumentAsDotxCalls.push(req);
      const savedProfile = cloneStyleProfile(req.styleProfile);
      savedProfile.id = "tpl-saved-from-od";
      const entry: DotxTemplateEntry = {
        id: savedProfile.id,
        name: req.name,
        description: req.description ?? "",
        category: req.category,
        shellHash: "hash-saved-od",
        sourceKind: "external_dotx",
        profile: savedProfile,
        roleMap: {},
        fonts: [],
        warnings: [],
      };
      mockBridge.dotxList = [
        ...mockBridge.dotxList.filter((d) => d.id !== entry.id),
        entry,
      ];
      return entry;
    }),
    installEmbeddedDotxFromOd: vi.fn(async (odPath: string, overwrite?: boolean) => {
      mockBridge.installEmbeddedDotxCalls.push({ odPath, overwrite });
      const base = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
      base.id = "tpl-embedded-1";
      base.name = "内嵌企业母版";
      const entry: DotxTemplateEntry = {
        id: base.id,
        name: base.name,
        description: "Embedded dotx",
        category: "custom",
        shellHash: "hash-emb-1",
        sourceKind: "external_dotx",
        profile: base,
        roleMap: { body: "Normal", h1: "Heading1" },
        fonts: ["仿宋_GB2312"],
        warnings: [],
      };
      mockBridge.dotxList = [
        ...mockBridge.dotxList.filter((d) => d.id !== entry.id),
        entry,
      ];
      return entry;
    }),
    importDotxTemplate: vi.fn(async (path: string): Promise<DotxTemplateEntry> => {
      const base = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
      base.id = "tpl-corp-1";
      base.name = `企业公文 (${path})`;
      const entry: DotxTemplateEntry = {
        id: base.id,
        name: base.name,
        description: "Corp dotx",
        category: "custom",
        shellHash: "hash-v1",
        templateRevision: "rev-v1",
        sourceKind: "external_dotx",
        profile: base,
        roleMap: { body: "Normal", h1: "Heading1" },
        fonts: ["仿宋_GB2312", "黑体"],
        warnings: [],
        doubleNumbering: {
          hasNativeHeadingNumbering: true,
          affectedRoles: [
            {
              role: "h1",
              styleId: "Heading1",
              styleName: "heading 1",
              numId: "5",
              ilvl: 0,
              sampleFormat: "chineseCountingThousand (%1、)",
            },
          ],
          recommendedChoice: "native",
          summary: "h1 has native w:numPr",
        },
      };
      mockBridge.dotxList = [entry];
      return entry;
    }),
    deleteDotxTemplate: vi.fn(async ({ templateId }: DeleteDotxTemplateRequest) => {
      mockBridge.dotxList = mockBridge.dotxList.filter((d) => d.id !== templateId);
      return true;
    }),
    updateDotxHeadingNumberingMode: vi.fn(
      async (id: string, mode: "native" | "suppress" | "none") => {
        mockBridge.updateModeCalls.push({ id, mode });
        const target = mockBridge.dotxList.find((d) => d.id === id)!;
        const updated: DotxTemplateEntry = {
          ...target,
          doubleNumbering: target.doubleNumbering
            ? { ...target.doubleNumbering, recommendedChoice: mode }
            : undefined,
        };
        mockBridge.dotxList = mockBridge.dotxList.map((d) =>
          d.id === id ? updated : d
        );
        return updated;
      }
    ),
    exportDocx: vi.fn(async (...args: unknown[]) => {
      mockBridge.exportDocxCalls.push(args);
      return "/out/native.docx";
    }),
    scanWorkspace: vi.fn(async () => []),
  };
});

import { useAppStore } from "../useAppStore";
import { deleteDotxTemplate } from "../../lib/tauri";

const INITIAL_STATE = useAppStore.getState();

function makeEntry(overrides?: Partial<DotxTemplateEntry>): DotxTemplateEntry {
  const prof: StyleProfile = {
    ...cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]),
    id: "tpl-corp-1",
    name: "企业公文母版",
  };
  return {
    id: prof.id,
    name: prof.name,
    description: "Native corp shell",
    category: "custom",
    shellHash: "hash-v1",
    sourceKind: "external_dotx",
    profile: prof,
    roleMap: { body: "Normal", h1: "Heading1" },
    fonts: ["仿宋_GB2312"],
    warnings: [],
    ...overrides,
  };
}

describe("useAppStore .dotx NativeShell binding, double-numbering, and shellHash drift", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBridge.isTauri = true;
    mockBridge.dotxList = [];
    mockBridge.exportDocxCalls = [];
    mockBridge.updateModeCalls = [];
    mockBridge.saveDocumentAsDotxCalls = [];
    mockBridge.installEmbeddedDotxCalls = [];
    useAppStore.setState(INITIAL_STATE, true);
  });

  it("imports .dotx, triggers double-numbering prompt, persists mode, and passes nativeTemplateId on export", async () => {
    const imported = await useAppStore
      .getState()
      .importDotxTemplateDialog("/templates/corp.dotx");
    expect(imported?.id).toBe("tpl-corp-1");
    expect(useAppStore.getState().pendingDoubleNumbering?.id).toBe("tpl-corp-1");

    await useAppStore
      .getState()
      .resolveDoubleNumberingChoice("tpl-corp-1", "suppress");
    expect(mockBridge.updateModeCalls).toEqual([
      { id: "tpl-corp-1", mode: "suppress" },
    ]);
    expect(useAppStore.getState().pendingDoubleNumbering).toBeNull();
    expect(useAppStore.getState().styleVersion).toBeGreaterThan(
      INITIAL_STATE.styleVersion
    );

    useAppStore.getState().switchDocumentTemplate("tpl-corp-1");
    expect(useAppStore.getState().activeNativeTemplate?.id).toBe("tpl-corp-1");
    expect(
      useAppStore.getState().activeNativeTemplate?.doubleNumbering
        ?.recommendedChoice
    ).toBe("suppress");

    await useAppStore.getState().exportActiveDocx("/out/native.docx");
    expect(mockBridge.exportDocxCalls).toHaveLength(1);
    expect(mockBridge.exportDocxCalls[0][5]).toEqual({
      nativeTemplateId: "tpl-corp-1",
      nativeShellHash: "hash-v1",
      headingNumberingMode: "suppress",
    });

    // Deleting .dotx from library leaves open doc snapshot unaffected
    const confirmed = { templateId: "tpl-corp-1", expectedRevision: "rev-v1" };
    expect(await useAppStore.getState().deleteDotxTemplateItem(confirmed)).toBe(true);
    expect(deleteDotxTemplate).toHaveBeenCalledWith(confirmed);
    expect(useAppStore.getState().dotxTemplates).toHaveLength(0);
    expect(useAppStore.getState().templateSnapshot.id).toBe("tpl-corp-1");
  });

  it("rejects missing or stale delete revisions before IPC and preserves the row on native failure", async () => {
    const entry = makeEntry({ templateRevision: "rev-v1" });
    const rows = [entry];
    useAppStore.setState({ dotxTemplates: rows, activeNativeTemplate: entry });
    const remove = useAppStore.getState().deleteDotxTemplateItem;
    for (const expectedRevision of ["", " ", "older"]) {
      expect(await remove({ templateId: entry.id, expectedRevision })).toBe(false);
    }
    expect(deleteDotxTemplate).not.toHaveBeenCalled();
    const confirmed = { templateId: entry.id, expectedRevision: "rev-v1" };
    vi.mocked(deleteDotxTemplate).mockRejectedValueOnce(new Error("[TEMPLATE_CAS_CONFLICT]"));
    expect(await remove(confirmed)).toBe(false);
    vi.mocked(deleteDotxTemplate).mockResolvedValueOnce(false);
    expect(await remove(confirmed)).toBe(false);
    expect(useAppStore.getState().dotxTemplates).toBe(rows);
    expect(useAppStore.getState().activeNativeTemplate).toBe(entry);
  });

  it("ignores a late delete success when a new revision now occupies the same library id", async () => {
    const old = makeEntry({ templateRevision: "rev-v1" });
    const replacement = makeEntry({ templateRevision: "rev-v2" });
    useAppStore.setState({ dotxTemplates: [old] });
    vi.mocked(deleteDotxTemplate).mockResolvedValueOnce(true);
    const completion = useAppStore.getState().deleteDotxTemplateItem({
      templateId: old.id, expectedRevision: "rev-v1",
    });
    useAppStore.setState({ dotxTemplates: [replacement] });
    expect(await completion).toBe(false);
    expect(useAppStore.getState().dotxTemplates).toEqual([replacement]);
  });

  it("computeTemplateUpgradeBanner flags shellHash drift even when StyleProfile fingerprint is unchanged", () => {
    const v1 = makeEntry({ shellHash: "hash-v1" });
    const v2 = makeEntry({ shellHash: "hash-v2" });

    const noDrift = computeTemplateUpgradeBanner(
      v1.profile,
      {},
      [...BUILTIN_STYLE_PRESETS],
      [v1],
      v1
    );
    expect(noDrift).toBeNull();

    const drifted = computeTemplateUpgradeBanner(
      v1.profile,
      {},
      [...BUILTIN_STYLE_PRESETS],
      [v2],
      v1
    );
    expect(drifted).not.toBeNull();
    expect(drifted?.templateId).toBe("tpl-corp-1");
    expect(drifted?.shellHashChanged).toBe(true);
    expect(drifted?.conflicts).toEqual([]);
  });

  it("installEmbeddedTemplate installs .dotx into templates library via installEmbeddedDotxFromOd or saveDocumentAsDotxTemplate", async () => {
    const embProfile: StyleProfile = {
      ...cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]),
      id: "tpl-embedded-1",
      name: "内嵌企业母版",
    };
    const embEntry = makeEntry({
      id: embProfile.id,
      name: embProfile.name,
      profile: embProfile,
    });
    useAppStore.setState({
      activeFileKind: "od",
      activeFilePath: "/ws/embedded.od",
      templateSnapshot: embEntry.profile,
      effectiveStyle: embEntry.profile,
      activeStyleId: embEntry.id,
      activeNativeTemplate: embEntry,
    });

    const res = await useAppStore.getState().installEmbeddedTemplate();
    expect(res?.id).toBe("tpl-embedded-1");
    expect(mockBridge.installEmbeddedDotxCalls).toEqual([
      { odPath: "/ws/embedded.od", overwrite: true },
    ]);
    expect(mockBridge.saveDocumentAsDotxCalls).toHaveLength(0);
    expect(useAppStore.getState().dotxTemplates.map((d) => d.id)).toEqual([
      "tpl-embedded-1",
    ]);

    // Non-native embedded style snapshot falls back to saveDocumentAsDotxTemplate
    const styleOnlyProfile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
    styleOnlyProfile.id = "custom-embedded-style";
    styleOnlyProfile.name = "纯样式内嵌快照";
    styleOnlyProfile.category = "custom";
    useAppStore.setState({
      activeFileKind: "od",
      activeFilePath: "/ws/style-only.od",
      templateSnapshot: styleOnlyProfile,
      effectiveStyle: styleOnlyProfile,
      activeStyleId: styleOnlyProfile.id,
      activeNativeTemplate: null,
    });

    const res2 = await useAppStore.getState().installEmbeddedTemplate();
    expect(res2?.id).toBe("tpl-saved-from-od");
    expect(mockBridge.saveDocumentAsDotxCalls).toHaveLength(1);
    expect(useAppStore.getState().dotxTemplates.map((d) => d.id)).toEqual([
      "tpl-embedded-1",
      "tpl-saved-from-od",
    ]);
  });

  it("switchDocumentTemplate matches any dotxTemplates entry regardless of sourceKind", () => {
    const savedProf: StyleProfile = {
      ...cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]),
      id: "tpl-saved-seed",
      name: "自建模板",
    };
    const savedEntry = makeEntry({
      id: savedProf.id,
      name: savedProf.name,
      sourceKind: "onedoc_saved",
      profile: savedProf,
    });
    useAppStore.setState({
      dotxTemplates: [savedEntry],
    });

    useAppStore.getState().switchDocumentTemplate("tpl-saved-seed");
    expect(useAppStore.getState().activeStyleId).toBe("tpl-saved-seed");
    expect(useAppStore.getState().activeNativeTemplate?.id).toBe("tpl-saved-seed");
  });
});
