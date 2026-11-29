import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemoryStorage } from "../../../tests/setup/memoryStorage";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../presets/stylePresets";

vi.mock("../../lib/tauriBridge", () => ({
  isTauriRuntime: () => false,
  listInstalledStyles: vi.fn(async () => []),
  saveInstalledStyle: vi.fn(async (p) => p),
  deleteInstalledStyle: vi.fn(async () => true),
  migrateLegacyStyles: vi.fn(async () => []),
  scanWorkspace: vi.fn(async () => []),
  readOdFile: vi.fn(async () => {
    throw new Error("unused");
  }),
  readWorkspaceFile: vi.fn(async () => {
    throw new Error("unused");
  }),
  writeOdFile: vi.fn(async () => {
    throw new Error("unused");
  }),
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

describe("PR-4d-2: atomic effectiveStyle derivation & selectors", () => {
  beforeEach(() => {
    vi.resetModules();
    resetMemoryStorage();
  });

  it("removes all module-level mutable style cache variables from styleHelpers.ts", () => {
    const src = readFileSync(
      path.resolve(process.cwd(), "src/store/services/styleHelpers.ts"),
      "utf8"
    );
    expect(src).not.toContain("cachedActiveSnap");
    expect(src).not.toContain("cachedActiveOverrides");
    expect(src).not.toContain("cachedEffectiveStyle");
    expect(src).not.toContain("computeCachedEffectiveStyle");
  });

  it("keeps effectiveStyle reference stable on unrelated updates and updates atomically on template/override changes", async () => {
    const { selectActiveStyle, useAppStore } = await import("../useAppStore");

    const initial = useAppStore.getState();
    const initialRef = selectActiveStyle(initial);
    expect(initialRef).toBe(initial.effectiveStyle);
    expect(initialRef).toBe(initial.getActiveStyle());
    expect(initialRef).toBe(initial.templateSnapshot);

    // Unrelated UI / document mutations MUST NOT churn effectiveStyle identity
    useAppStore.getState().setZoom(1.1);
    useAppStore.getState().updateDocument({
      ...useAppStore.getState().document,
      title: "修改标题测试",
    });
    expect(selectActiveStyle(useAppStore.getState())).toBe(initialRef);

    // Applying document override atomically updates effectiveStyle & getActiveStyle()
    const edited = cloneStyleProfile(initialRef);
    edited.headerFooter.headerText = "原子派生效验页眉";
    const appliedOk = useAppStore.getState().applyStyleToCurrentDoc(edited);
    expect(appliedOk).toBe(true);

    const afterOverride = useAppStore.getState();
    expect(afterOverride.effectiveStyle).not.toBe(initialRef);
    expect(selectActiveStyle(afterOverride)).toBe(afterOverride.effectiveStyle);
    expect(afterOverride.getActiveStyle()).toBe(afterOverride.effectiveStyle);
    expect(afterOverride.effectiveStyle.headerFooter.headerText).toBe(
      "原子派生效验页眉"
    );

    // Resetting override restores effectiveStyle back to templateSnapshot identity
    useAppStore.getState().resetStyleOverride("/headerFooter/headerText");
    const afterReset = useAppStore.getState();
    expect(afterReset.docOverrides).toEqual({});
    expect(afterReset.effectiveStyle).toBe(afterReset.templateSnapshot);
    expect(afterReset.effectiveStyle.headerFooter.headerText).toBe(
      initialRef.headerFooter.headerText
    );

    // Switching template atomically updates effectiveStyle
    const targetPreset = BUILTIN_STYLE_PRESETS[1];
    useAppStore.getState().switchDocumentTemplate(targetPreset.id);
    const afterSwitch = useAppStore.getState();
    expect(afterSwitch.activeStyleId).toBe(targetPreset.id);
    expect(afterSwitch.effectiveStyle.id).toBe(targetPreset.id);
    expect(afterSwitch.effectiveStyle).toBe(afterSwitch.templateSnapshot);
  });
});
