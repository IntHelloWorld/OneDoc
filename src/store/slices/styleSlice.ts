import {
  BUILTIN_STYLE_PRESETS,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import {
  isEditableDocumentKind,
  isNonSemanticDocument,
} from "../../lib/docUtils";
import {
  computeHeadingNumbers,
  findReferencesToChangedNumbers,
} from "../../lib/numbering";
import { normalizeBlocksAgainstProfile } from "../../lib/odxml";
import {
  applyStyleOverrides,
  diffStyleToOverrides,
} from "../../lib/style";
import {
  isTauriRuntime,
  listDotxTemplates,
  listInstalledStyles,
  migrateLegacyStyles,
} from "../../lib/tauri";
import type { DocDocument } from "../../types/document";
import type {
  DocStyleOverrides,
  DotxTemplateEntry,
  StyleProfile,
} from "../../types/style";
import type {
  AppState,
  StoreGet,
  StoreSet,
  WorkspaceRuntimeContext,
} from "../types";
import { scheduleAutoSaveIfNeeded } from "../services/autoSaveController";
import { deriveDocumentRepresentations } from "../services/documentHelpers";
import { createDocxImportActions } from "../services/docxImportService";
import {
  IDENTITY_OVERRIDE_POINTERS,
  STORAGE_LEGACY_MIGRATED_KEY,
  computeTemplateUpgradeBanner,
  deriveEffectiveStyle,
  filterDocumentOverrides,
  loadLocalCustomStyles,
  markWorkspaceStylesMigrated,
  normalizeProfileSchema,
} from "../services/styleHelpers";
import { createStyleLibraryActions } from "../services/styleLibraryService";
import { createTemplateEditActions } from "../services/templateEditService";

export type StyleSlice = Pick<
  AppState,
  | "stylesLoaded"
  | "activeStyleId"
  | "customStyles"
  | "dotxTemplates"
  | "activeNativeTemplate"
  | "pendingDoubleNumbering"
  | "pendingClearDotxOnSave"
  | "activeEditCopySession"
  | "pendingTemplateReloadDiff"
  | "saveAsTemplateModalOpen"
  | "templateSnapshot"
  | "docOverrides"
  | "effectiveStyle"
  | "templateUpgradeBanner"
  | "pendingStyleAnalysis"
  | "pendingConvertOutputHint"
  | "styleVersion"
  | "getAllStyles"
  | "getActiveStyle"
  | "initInstalledStyles"
  | "switchDocumentTemplate"
  | "setActiveStyleId"
  | "applyStyleToCurrentDoc"
  | "resetStyleOverride"
  | "syncUpgradedTemplate"
  | "dismissTemplateUpgradeBanner"
  | "saveStyleProfile"
  | "deleteCustomStyle"
  | "importStyleOdsDialog"
  | "exportStyleOdsDialog"
  | "installEmbeddedTemplate"
  | "importDotxTemplateDialog"
  | "deleteDotxTemplateItem"
  | "resolveDoubleNumberingChoice"
  | "clearPendingDoubleNumbering"
  | "setSaveAsTemplateModalOpen"
  | "startEditDotxInWord"
  | "reloadDotxEditCopySession"
  | "confirmDotxUpgradeDiff"
  | "cancelPendingTemplateReload"
  | "cancelActiveEditCopySession"
  | "updateDotxPayload"
  | "saveCurrentDocAsDotxTemplate"
  | "insertTemplateSnippet"
  | "extractStyleFromDocxDialog"
  | "startAnalyzeDocxForStyle"
  | "startAnalyzeDocxForConvert"
  | "clearPendingStyleAnalysis"
  | "setPendingConvertOutputHint"
  | "consumePendingConvertOutputHint"
  | "confirmExtractStyleWithMapping"
  | "convertDocxToOd"
>;

export function createStyleSlice(
  set: StoreSet,
  get: StoreGet,
  ctx: WorkspaceRuntimeContext,
  initial: { initialStyleId: string; initialTemplateSnapshot: StyleProfile }
): StyleSlice {
  return {
    stylesLoaded: false,
    activeStyleId: initial.initialStyleId,
    customStyles: isTauriRuntime() ? [] : loadLocalCustomStyles(),
    dotxTemplates: [],
    activeNativeTemplate: null,
    pendingDoubleNumbering: null,
    pendingClearDotxOnSave: false,
    activeEditCopySession: null,
    pendingTemplateReloadDiff: null,
    saveAsTemplateModalOpen: false,
    templateSnapshot: initial.initialTemplateSnapshot,
    docOverrides: {},
    effectiveStyle: initial.initialTemplateSnapshot,
    templateUpgradeBanner: null,
    pendingStyleAnalysis: null,
    pendingConvertOutputHint: null,
    styleVersion: 1,

  setPendingConvertOutputHint: (sourcePath, outputName) => {
    const clean = outputName?.trim() ?? "";
    set({
      pendingConvertOutputHint: clean
        ? { sourcePath, outputName: clean }
        : null,
    });
  },

  consumePendingConvertOutputHint: (sourcePath) => {
    const hint = get().pendingConvertOutputHint;
    if (hint && hint.sourcePath === sourcePath) {
      set({ pendingConvertOutputHint: null });
      return hint.outputName;
    }
    return null;
  },

  getAllStyles: () => {
    const base = [...BUILTIN_STYLE_PRESETS, ...get().customStyles];
    const seen = new Set(base.map((s) => s.id));
    for (const d of get().dotxTemplates) {
      if (!seen.has(d.id)) {
        seen.add(d.id);
        base.push(d.profile);
      }
    }
    return base;
  },

  getActiveStyle: () => get().effectiveStyle,

  initInstalledStyles: async () => {
    if (!isTauriRuntime()) {
      set({
        customStyles: loadLocalCustomStyles(),
        stylesLoaded: true,
      });
      return;
    }

    try {
      let alreadyMigrated = false;
      try {
        alreadyMigrated = localStorage.getItem(STORAGE_LEGACY_MIGRATED_KEY) === "true";
      } catch {
        alreadyMigrated = false;
      }

      if (!alreadyMigrated) {
        const legacyLocal = loadLocalCustomStyles();
        const ws = get().workspacePath;
        let migrationOk = true;
        if (legacyLocal.length > 0 || ws) {
          try {
            await migrateLegacyStyles(legacyLocal, ws);
            if (ws) markWorkspaceStylesMigrated(ws);
          } catch (err) {
            migrationOk = false;
            console.error("[useAppStore] Legacy local style migration failed:", err);
            get().showToast(
              "error",
              `旧版样式迁移失败（将在下次启动时重试）：${String(err)}`
            );
          }
        }
        if (migrationOk) {
          try {
            localStorage.setItem(STORAGE_LEGACY_MIGRATED_KEY, "true");
          } catch {
            // ignore
          }
        }
      }

      const installed = await listInstalledStyles();
      let dotxList: DotxTemplateEntry[] = [];
      try {
        dotxList = await listDotxTemplates();
      } catch {
        dotxList = [];
      }
      const seen = new Set([
        ...BUILTIN_STYLE_PRESETS.map((b) => b.id),
        ...installed.map((s) => s.id),
      ]);
      const allStyles = [
        ...BUILTIN_STYLE_PRESETS,
        ...installed,
        ...dotxList.filter((d) => !seen.has(d.id)).map((d) => d.profile),
      ];
      const state = get();
      const banner =
        state.activeFileKind === "od"
          ? computeTemplateUpgradeBanner(
              state.templateSnapshot,
              state.docOverrides,
              allStyles,
              dotxList,
              state.activeNativeTemplate,
              state.document.fields
            )
          : state.templateUpgradeBanner;

      set({
        customStyles: installed,
        dotxTemplates: dotxList,
        stylesLoaded: true,
        templateUpgradeBanner: banner,
      });
    } catch (e) {
      set({ stylesLoaded: true });
      get().showToast("error", `加载本机样式模板库失败: ${String(e)}`);
    }
  },

  switchDocumentTemplate: (styleId, opts) => {
    const all = get().getAllStyles();
    const target = all.find((s) => s.id === styleId);
    if (!target) {
      get().showToast("error", `未找到目标样式模板: ${styleId}`);
      return;
    }

    const nextSnap = cloneStyleProfile(normalizeProfileSchema(target));
    const keepOverrides = opts?.keepOverrides ?? true;
    let nextOverrides: DocStyleOverrides = {};
    let clearedIncompatible = false;

    if (keepOverrides && Object.keys(get().docOverrides).length > 0) {
      const candidate = filterDocumentOverrides(get().docOverrides);
      const probe = applyStyleOverrides(nextSnap, candidate);
      const cleaned: DocStyleOverrides = {};
      const orphanSet = new Set(probe.orphanPointers);
      for (const [k, v] of Object.entries(candidate)) {
        if (!orphanSet.has(k)) {
          cleaned[k] = v;
        }
      }
      const recheck = applyStyleOverrides(nextSnap, cleaned);
      if (recheck.validationError) {
        nextOverrides = {};
        clearedIncompatible = true;
      } else {
        nextOverrides = cleaned;
      }
    }

    const prevStyle = get().effectiveStyle;
    const effective = deriveEffectiveStyle(nextSnap, nextOverrides);
    const curDoc = get().document;
    const kind = get().activeFileKind;
    const skipDocMutation = isNonSemanticDocument(kind, get().activeFileName);

    const norm = skipDocMutation
      ? { blocks: curDoc.blocks, legacyNumMismatches: 0 }
      : normalizeBlocksAgainstProfile(curDoc.blocks, effective, {
          migrateLegacyNum: true,
        });
    const blocksChanged = norm.blocks !== curDoc.blocks;
    const nextDoc: DocDocument = skipDocMutation
      ? curDoc
      : {
          ...curDoc,
          styleProfileId: nextSnap.id,
          blocks: norm.blocks,
          updatedAt: blocksChanged ? new Date().toISOString() : curDoc.updatedAt,
        };

    const prevNumbers = skipDocMutation
      ? new Map<string, string>()
      : computeHeadingNumbers(curDoc.blocks, prevStyle.numbering);
    const nextNumbers = skipDocMutation
      ? new Map<string, string>()
      : computeHeadingNumbers(norm.blocks, effective.numbering);
    const refHits =
      !skipDocMutation &&
      prevStyle.numbering.enabled &&
      effective.numbering.enabled
        ? findReferencesToChangedNumbers(norm.blocks, prevNumbers, nextNumbers)
        : [];

    const repr = skipDocMutation
      ? { rawText: get().rawText, odDocXml: get().odDocXml }
      : deriveDocumentRepresentations({
          doc: nextDoc,
          kind,
          fileName: get().activeFileName,
          activeStyle: effective,
          prevRawText: get().rawText,
        });
    const historyPatch = blocksChanged
      ? ctx.historyManager.record(curDoc, { kind: "discrete" })
      : ctx.historyManager.snapshot();

    const matchedNativeDotx =
      get().dotxTemplates.find(
        (d) => d.id === styleId && d.sourceKind === "external_dotx"
      ) ?? null;
    const hadNativeDotx =
      get().activeNativeTemplate !== null || get().pendingClearDotxOnSave;

    set({
      activeStyleId: nextSnap.id,
      templateSnapshot: nextSnap,
      activeNativeTemplate: matchedNativeDotx,
      pendingClearDotxOnSave: matchedNativeDotx === null ? hadNativeDotx : false,
      docOverrides: nextOverrides,
      effectiveStyle: effective,
      templateUpgradeBanner: null,
      document: nextDoc,
      odDocXml: repr.odDocXml,
      rawText: repr.rawText,
      undoStack: historyPatch.undoStack,
      redoStack: historyPatch.redoStack,
      lastRenumberRefHits: refHits,
      styleVersion: get().styleVersion + 1,
      ...(blocksChanged
        ? { docContentVersion: get().docContentVersion + 1 }
        : {}),
      ...(!skipDocMutation ? { editRevision: get().editRevision + 1 } : {}),
      isDirty:
        !skipDocMutation &&
        (kind === "od" || (blocksChanged && isEditableDocumentKind(kind)))
          ? true
          : get().isDirty,
    });
    if (!skipDocMutation) {
      scheduleAutoSaveIfNeeded(get);
    }

    if (refHits.length > 0) {
      get().showToast(
        "info",
        `已切换模板「${nextSnap.name}」，注意有 ${refHits.length} 处正文交叉引用可能已变化（如“${refHits[0].referenceText}”）`
      );
    } else if (clearedIncompatible) {
      get().showToast(
        "info",
        `已切换模板「${nextSnap.name}」（原文档不兼容的局部样式覆写已重置）`
      );
    }
  },

  setActiveStyleId: (styleId) => {
    get().switchDocumentTemplate(styleId);
  },

  applyStyleToCurrentDoc: (editedProfile) => {
    const snap = get().templateSnapshot;
    const rawOverrides = diffStyleToOverrides(snap, editedProfile);
    const nextOverrides = filterDocumentOverrides(rawOverrides);
    const applied = applyStyleOverrides(snap, nextOverrides);
    if (applied.validationError) {
      get().showToast("error", `文档样式校验失败：${applied.validationError}`);
      return false;
    }

    const state = get();
    const kind = state.activeFileKind;
    const skipDocMutation = isNonSemanticDocument(kind, state.activeFileName);
    const curDoc = state.document;
    const norm = skipDocMutation
      ? { blocks: curDoc.blocks, legacyNumMismatches: 0 }
      : normalizeBlocksAgainstProfile(curDoc.blocks, applied.effective, {
          migrateLegacyNum: true,
        });
    const blocksChanged = norm.blocks !== curDoc.blocks;
    const nextDoc = blocksChanged
      ? { ...curDoc, blocks: norm.blocks, updatedAt: new Date().toISOString() }
      : curDoc;
    const repr = skipDocMutation
      ? { rawText: state.rawText, odDocXml: state.odDocXml }
      : deriveDocumentRepresentations({
          doc: nextDoc,
          kind,
          fileName: state.activeFileName,
          activeStyle: applied.effective,
          prevRawText: state.rawText,
          overrideRawText: blocksChanged ? undefined : state.rawText,
        });

    set({
      docOverrides: nextOverrides,
      effectiveStyle:
        Object.keys(nextOverrides).length === 0 ? snap : applied.effective,
      document: nextDoc,
      odDocXml: repr.odDocXml,
      rawText: repr.rawText,
      styleVersion: state.styleVersion + 1,
      ...(blocksChanged
        ? { docContentVersion: state.docContentVersion + 1 }
        : {}),
      ...(!skipDocMutation ? { editRevision: state.editRevision + 1 } : {}),
      isDirty:
        !skipDocMutation && isEditableDocumentKind(kind)
          ? true
          : state.isDirty,
    });
    if (!skipDocMutation) {
      scheduleAutoSaveIfNeeded(get);
    }
    return true;
  },

  resetStyleOverride: (pointer) => {
    const state = get();
    const kind = state.activeFileKind;
    const skipDocMutation = isNonSemanticDocument(kind, state.activeFileName);
    const curDoc = state.document;

    let nextOverrides: DocStyleOverrides;
    let nextEffective: StyleProfile;
    if (!pointer) {
      nextOverrides = {};
      nextEffective = state.templateSnapshot;
    } else {
      const candidate = { ...state.docOverrides };
      if (!(pointer in candidate)) return;
      delete candidate[pointer];
      const check = applyStyleOverrides(state.templateSnapshot, candidate);
      if (check.validationError) {
        get().showToast(
          "error",
          `无法单独撤销该覆写（与其余覆写组合后非法：${check.validationError}），请先撤销关联参数或恢复全部模板默认`
        );
        return;
      }
      nextOverrides = candidate;
      nextEffective =
        Object.keys(candidate).length === 0
          ? state.templateSnapshot
          : check.effective;
    }

    const norm = skipDocMutation
      ? { blocks: curDoc.blocks, legacyNumMismatches: 0 }
      : normalizeBlocksAgainstProfile(curDoc.blocks, nextEffective, {
          migrateLegacyNum: true,
        });
    const blocksChanged = norm.blocks !== curDoc.blocks;
    const nextDoc = blocksChanged
      ? { ...curDoc, blocks: norm.blocks, updatedAt: new Date().toISOString() }
      : curDoc;
    const repr = skipDocMutation
      ? { rawText: state.rawText, odDocXml: state.odDocXml }
      : deriveDocumentRepresentations({
          doc: nextDoc,
          kind,
          fileName: state.activeFileName,
          activeStyle: nextEffective,
          prevRawText: state.rawText,
          overrideRawText: blocksChanged ? undefined : state.rawText,
        });

    set({
      docOverrides: nextOverrides,
      effectiveStyle: nextEffective,
      document: nextDoc,
      odDocXml: repr.odDocXml,
      rawText: repr.rawText,
      styleVersion: state.styleVersion + 1,
      ...(blocksChanged
        ? { docContentVersion: state.docContentVersion + 1 }
        : {}),
      ...(!skipDocMutation ? { editRevision: state.editRevision + 1 } : {}),
      isDirty:
        !skipDocMutation && isEditableDocumentKind(kind)
          ? true
          : state.isDirty,
    });
    if (!skipDocMutation) {
      scheduleAutoSaveIfNeeded(get);
    }
  },

  syncUpgradedTemplate: (resolutions) => {
    const banner = get().templateUpgradeBanner;
    if (!banner) return false;

    const latest = get()
      .getAllStyles()
      .find((s) => s.id === banner.templateId);
    if (!latest) {
      set({ templateUpgradeBanner: null });
      get().showToast("error", "未在本机模板库中找到对应的升级模板");
      return false;
    }

    const nextSnap = cloneStyleProfile(normalizeProfileSchema(latest));
    const candidateOverrides: DocStyleOverrides = { ...get().docOverrides };
    for (const conflict of banner.conflicts) {
      const choice = resolutions?.[conflict.pointer] ?? "override";
      if (choice === "template") {
        delete candidateOverrides[conflict.pointer];
      }
    }

    // Prune orphan pointers and validate merged profile geometry & typography
    const probe = applyStyleOverrides(nextSnap, candidateOverrides);
    const orphanSet = new Set(probe.orphanPointers);
    const pruned: DocStyleOverrides = {};
    for (const [k, v] of Object.entries(candidateOverrides)) {
      if (!orphanSet.has(k) && !IDENTITY_OVERRIDE_POINTERS.has(k)) {
        pruned[k] = v;
      }
    }

    const validated = applyStyleOverrides(nextSnap, pruned);
    if (validated.validationError) {
      get().showToast(
        "error",
        `模板升级合并校验失败，已拒绝应用：${validated.validationError}`
      );
      return false;
    }

    // Minimize overrides against upgraded template snapshot
    const minimalOverrides = filterDocumentOverrides(
      diffStyleToOverrides(nextSnap, validated.effective)
    );
    const finalCheck = applyStyleOverrides(nextSnap, minimalOverrides);
    if (finalCheck.validationError) {
      get().showToast(
        "error",
        `模板升级合并校验失败，已拒绝应用：${finalCheck.validationError}`
      );
      return false;
    }

    const state = get();
    const kind = state.activeFileKind;
    const skipDocMutation = isNonSemanticDocument(kind, state.activeFileName);
    const curDoc = state.document;
    const norm = skipDocMutation
      ? { blocks: curDoc.blocks, legacyNumMismatches: 0 }
      : normalizeBlocksAgainstProfile(curDoc.blocks, finalCheck.effective, {
          migrateLegacyNum: true,
        });
    const blocksChanged = norm.blocks !== curDoc.blocks;
    const nextDoc = blocksChanged
      ? { ...curDoc, blocks: norm.blocks, updatedAt: new Date().toISOString() }
      : curDoc;
    const repr = skipDocMutation
      ? { rawText: state.rawText, odDocXml: state.odDocXml }
      : deriveDocumentRepresentations({
          doc: nextDoc,
          kind,
          fileName: state.activeFileName,
          activeStyle: finalCheck.effective,
          prevRawText: state.rawText,
          overrideRawText: blocksChanged ? undefined : state.rawText,
        });

    const upgradedDotx =
      banner.dotxEntry ??
      get().dotxTemplates.find((d) => d.id === nextSnap.id) ??
      null;

    set({
      templateSnapshot: nextSnap,
      activeNativeTemplate:
        upgradedDotx?.sourceKind === "external_dotx"
          ? upgradedDotx
          : state.activeNativeTemplate?.id === nextSnap.id
          ? upgradedDotx
          : state.activeNativeTemplate,
      docOverrides: minimalOverrides,
      effectiveStyle:
        Object.keys(minimalOverrides).length === 0
          ? nextSnap
          : finalCheck.effective,
      activeStyleId: nextSnap.id,
      templateUpgradeBanner: null,
      document: nextDoc,
      odDocXml: repr.odDocXml,
      rawText: repr.rawText,
      styleVersion: state.styleVersion + 1,
      ...(blocksChanged
        ? { docContentVersion: state.docContentVersion + 1 }
        : {}),
      ...(!skipDocMutation ? { editRevision: state.editRevision + 1 } : {}),
      isDirty:
        !skipDocMutation && isEditableDocumentKind(kind)
          ? true
          : state.isDirty,
    });
    if (!skipDocMutation) {
      scheduleAutoSaveIfNeeded(get);
    }
    get().showToast("success", `已同步模板「${nextSnap.name}」的最新更新`);
    return true;
  },

  dismissTemplateUpgradeBanner: () => set({ templateUpgradeBanner: null }),


    ...createStyleLibraryActions(set, get),
    ...createDocxImportActions(set, get, ctx),
    ...createTemplateEditActions(set, get, ctx),
  };
}
