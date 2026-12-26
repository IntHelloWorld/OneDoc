import { FIXED_STYLE_ERROR, isProtectedWriting, isWritingSnapshot } from "../../lib/writingPolicy";
import { cloneStyleProfile } from "../../presets/stylePresets";
import {
  isEditableDocumentKind,
  isNonSemanticDocument,
} from "../../lib/docUtils";
import {
  computeHeadingNumbers,
  findReferencesToChangedNumbers,
} from "../../lib/numbering";
import { normalizeBlocksAgainstProfile } from "../../lib/odxml";
import { documentLayoutIssue, validateParagraphLayouts } from "../../lib/style/paragraphLayouts";
import { validateTableLayouts } from "../../lib/style/tableLayouts";
import {
  applyStyleOverrides,
  diffStyleToOverrides,
  mergeLibraryStyles,
} from "../../lib/style";
import {
  isTauriRuntime,
  listDotxTemplates,
} from "../../lib/tauri";
import type { DocDocument } from "../../types/document";
import type {
  DocStyleOverrides,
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
  computeTemplateUpgradeBanner,
  deriveEffectiveStyle,
  filterDocumentOverrides,
  normalizeProfileSchema,
} from "../services/styleHelpers";
import { createStyleLibraryActions } from "../services/styleLibraryService";
import { createTemplateEditActions } from "../services/templateEditService";

export type StyleSlice = Pick<
  AppState,
  | "stylesLoaded"
  | "activeStyleId"
  | "dotxTemplates"
  | "activeNativeTemplate"
  | "pendingDoubleNumbering"
  | "resolvedDoubleNumberingKeys"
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
  | "auditStudioTemplateLeak"
  | "commitStudioTemplateSave"
  | "exportStudioOdtplTemplate"
  | "insertTemplateSnippet"
  | "insertMultiBodySnippet"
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
  function acceptsLayouts(blocks: DocDocument["blocks"], style: StyleProfile, action: string) {
    const issue = documentLayoutIssue(blocks, style);
    if (!issue) return true;
    get().showToast("error", `无法${action}：${issue}`);
    return false;
  }

  return {
    stylesLoaded: false,
    activeStyleId: initial.initialStyleId,
    dotxTemplates: [],
    activeNativeTemplate: null,
    pendingDoubleNumbering: null,
    resolvedDoubleNumberingKeys: {},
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

  getAllStyles: () => mergeLibraryStyles(get().dotxTemplates),

  getActiveStyle: () => get().effectiveStyle,

  initInstalledStyles: async () => {
    if (!isTauriRuntime()) {
      set({ stylesLoaded: true });
      return;
    }

    try {
      const dotxList = await listDotxTemplates();
      const allStyles = mergeLibraryStyles(dotxList);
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
        dotxTemplates: dotxList,
        stylesLoaded: true,
        templateUpgradeBanner: banner,
      });
    } catch (e) {
      set({ stylesLoaded: true });
      get().showToast("error", `加载本机模板库失败: ${String(e)}`);
    }
  },

  switchDocumentTemplate: (styleId, opts) => {
    if (isProtectedWriting(get())) {
      get().showToast("error", FIXED_STYLE_ERROR);
      return false;
    }
    const matchedNativeDotx = get().dotxTemplates.find((d) => d.id === styleId) ?? null;
    if (matchedNativeDotx?.sourceKind === "direct_master") {
      get().showToast("info", "请在新建文档时选择此模板，当前文档将保留原内容。");
      return false;
    }
    const all = get().getAllStyles();
    const target = all.find((s) => s.id === styleId);
    if (!target) {
      get().showToast("error", `未找到目标样式模板: ${styleId}`);
      return false;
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
    if (!skipDocMutation && !acceptsLayouts(norm.blocks, effective, "切换模板")) return false;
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
    return true;
  },

  setActiveStyleId: (styleId) => get().switchDocumentTemplate(styleId),

  applyStyleToCurrentDoc: (editedProfile, headingNumberingMode) => {
    if (isProtectedWriting(get())) {
      get().showToast("error", FIXED_STYLE_ERROR);
      return false;
    }
    const layoutError = validateTableLayouts(editedProfile.tableLayouts)
      ?? validateParagraphLayouts(editedProfile.paragraphLayouts);
    if (layoutError) {
      get().showToast("error", layoutError);
      return false;
    }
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
    if (!skipDocMutation && !acceptsLayouts(norm.blocks, applied.effective, "应用样式")) return false;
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

    const native = state.activeNativeTemplate;
    const numbering = native?.doubleNumbering;
    const applyNumbering = headingNumberingMode && numbering && native.id === snap.id;
    set({
      ...(applyNumbering ? {
        activeNativeTemplate: {
          ...native,
          doubleNumbering: { ...numbering, recommendedChoice: headingNumberingMode },
        },
      } : {}),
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
    if (isProtectedWriting(state)) {
      state.showToast("error", FIXED_STYLE_ERROR);
      return false;
    }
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
      if (!(pointer in candidate)) return false;
      delete candidate[pointer];
      const check = applyStyleOverrides(state.templateSnapshot, candidate);
      if (check.validationError) {
        get().showToast(
          "error",
          `无法单独撤销该覆写（与其余覆写组合后非法：${check.validationError}），请先撤销关联参数或恢复全部模板默认`
        );
        return false;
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
    if (!skipDocMutation && !acceptsLayouts(norm.blocks, nextEffective, "重置样式")) return false;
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
    return true;
  },

  syncUpgradedTemplate: (resolutions) => {
    const banner = get().templateUpgradeBanner;
    if (!banner) return false;
    if (banner.dotxEntry?.sourceKind === "direct_master" ||
        isWritingSnapshot(get().activeNativeTemplate) ||
        get().dotxTemplates.some(d => d.id === banner.templateId && d.sourceKind === "direct_master")) {
      get().showToast("error", "无法用制模内容替换文档的写作快照。");
      return false;
    }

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
    if (!skipDocMutation && !acceptsLayouts(norm.blocks, finalCheck.effective, "升级模板")) return false;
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
      activeNativeTemplate: upgradedDotx ?? state.activeNativeTemplate,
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
