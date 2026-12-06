import {
  BUILTIN_STYLE_PRESETS,
  CURRENT_STYLE_SCHEMA_VERSION,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import { isNonSemanticDocument } from "../../lib/docUtils";
import { normalizeBlocksAgainstProfile } from "../../lib/odxml";
import {
  computeStyleFingerprint,
  detectTemplateUpgradeConflicts,
  MAX_STYLE_ID_LEN,
  sanitizeStyleId,
  validateStyleProfile,
} from "../../lib/style";
import {
  deleteDotxTemplate,
  deleteInstalledStyle,
  exportStyleOds,
  importDotxTemplate,
  importStyleOds,
  installEmbeddedDotxFromOd,
  isTauriRuntime,
  listDotxTemplates,
  listInstalledStyles,
  pickExportOdsPath,
  pickImportDotxFile,
  pickImportOdsFile,
  saveInstalledStyle,
  updateDotxHeadingNumberingMode,
} from "../../lib/tauri";
import type { DocDocument } from "../../types/document";
import type { DotxTemplateEntry, StyleProfile } from "../../types/style";
import type { AppState, StoreGet, StoreSet } from "../types";
import { scheduleAutoSaveIfNeeded } from "./autoSaveController";
import { deriveDocumentRepresentations } from "./documentHelpers";
import {
  STORAGE_CUSTOM_STYLES_KEY,
  computeTemplateUpgradeBanner,
  normalizeProfileSchema,
} from "./styleHelpers";

export type StyleLibraryActions = Pick<
  AppState,
  | "saveStyleProfile"
  | "deleteCustomStyle"
  | "importStyleOdsDialog"
  | "exportStyleOdsDialog"
  | "installEmbeddedTemplate"
  | "importDotxTemplateDialog"
  | "deleteDotxTemplateItem"
  | "resolveDoubleNumberingChoice"
  | "clearPendingDoubleNumbering"
>;

export function createStyleLibraryActions(
  set: StoreSet,
  get: StoreGet
): StyleLibraryActions {
  return {
  saveStyleProfile: async (profile) => {
    const validationErr = validateStyleProfile(profile);
    if (validationErr) {
      get().showToast("error", `模板样式校验失败：${validationErr}`);
      return null;
    }

    const existing = get().customStyles;
    const isBuiltin = BUILTIN_STYLE_PRESETS.some((b) => b.id === profile.id);
    const candidate: StyleProfile = isBuiltin
      ? {
          ...cloneStyleProfile(profile),
          schemaVersion: CURRENT_STYLE_SCHEMA_VERSION,
          id: `custom-${Date.now().toString(36)}`,
          name: `${profile.name} (自定义)`,
          category: "custom",
        }
      : {
          ...cloneStyleProfile(profile),
          schemaVersion: profile.schemaVersion ?? CURRENT_STYLE_SCHEMA_VERSION,
          id: sanitizeStyleId(profile.id),
        };

    let savedProfile = candidate;
    if (isTauriRuntime()) {
      try {
        savedProfile = await saveInstalledStyle(candidate);
      } catch (e) {
        get().showToast("error", `保存本机样式模板 (.ods) 失败: ${String(e)}`);
        return null;
      }
    }

    const next = existing.some((s) => s.id === savedProfile.id)
      ? existing.map((s) => (s.id === savedProfile.id ? savedProfile : s))
      : [...existing, savedProfile];

    if (!isTauriRuntime()) {
      try {
        localStorage.setItem(STORAGE_CUSTOM_STYLES_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
    }

    const state = get();
    if (state.activeFileKind === "od") {
      if (state.templateSnapshot.id === savedProfile.id) {
        const hasOverrides = Object.keys(state.docOverrides).length > 0;
        if (!hasOverrides) {
          const nextSnap = cloneStyleProfile(savedProfile);
          const norm = normalizeBlocksAgainstProfile(
            state.document.blocks,
            nextSnap,
            { migrateLegacyNum: true }
          );
          const blocksChanged = norm.blocks !== state.document.blocks;
          const nextDoc = blocksChanged
            ? {
                ...state.document,
                blocks: norm.blocks,
                updatedAt: new Date().toISOString(),
              }
            : state.document;
          const repr = deriveDocumentRepresentations({
            doc: nextDoc,
            kind: state.activeFileKind,
            fileName: state.activeFileName,
            activeStyle: nextSnap,
            prevRawText: state.rawText,
            overrideRawText: blocksChanged ? undefined : state.rawText,
          });

          set({
            customStyles: next,
            templateSnapshot: nextSnap,
            effectiveStyle: nextSnap,
            templateUpgradeBanner: null,
            document: nextDoc,
            odDocXml: repr.odDocXml,
            rawText: repr.rawText,
            styleVersion: state.styleVersion + 1,
            ...(blocksChanged
              ? { docContentVersion: state.docContentVersion + 1 }
              : {}),
            editRevision: state.editRevision + 1,
            isDirty: true,
          });
          scheduleAutoSaveIfNeeded(get);
          get().showToast(
            "success",
            `已保存样式模板「${savedProfile.name}」并同步更新当前文档`
          );
          return savedProfile;
        }
        const conflicts = detectTemplateUpgradeConflicts(
          state.templateSnapshot,
          savedProfile,
          state.docOverrides
        );
        set({
          customStyles: next,
          templateUpgradeBanner: {
            templateId: savedProfile.id,
            templateName: savedProfile.name,
            conflicts,
          },
        });
        get().showToast(
          "info",
          `已更新模板「${savedProfile.name}」；当前文档存在局部微调，可在顶部横幅决定是否同步升级`
        );
        return savedProfile;
      }

      set({ customStyles: next });
      get().showToast("success", `已保存本机样式模板「${savedProfile.name}」(.ods)`);
      return savedProfile;
    }

    if (isNonSemanticDocument(state.activeFileKind, state.activeFileName)) {
      set({ customStyles: next });
      get().showToast("success", `已保存本机样式模板「${savedProfile.name}」(.ods)`);
      return savedProfile;
    }

    const nextSnap = cloneStyleProfile(savedProfile);
    const norm = normalizeBlocksAgainstProfile(state.document.blocks, nextSnap, {
      migrateLegacyNum: true,
    });
    const blocksChanged = norm.blocks !== state.document.blocks;
    const nextDoc: DocDocument = {
      ...state.document,
      styleProfileId: savedProfile.id,
      blocks: norm.blocks,
      updatedAt: blocksChanged ? new Date().toISOString() : state.document.updatedAt,
    };
    const repr = deriveDocumentRepresentations({
      doc: nextDoc,
      kind: state.activeFileKind,
      fileName: state.activeFileName,
      activeStyle: nextSnap,
      prevRawText: state.rawText,
      overrideRawText: blocksChanged ? undefined : state.rawText,
    });

    set({
      customStyles: next,
      activeStyleId: savedProfile.id,
      templateSnapshot: nextSnap,
      docOverrides: {},
      effectiveStyle: nextSnap,
      document: nextDoc,
      odDocXml: repr.odDocXml,
      rawText: repr.rawText,
      styleVersion: state.styleVersion + 1,
      ...(blocksChanged
        ? { docContentVersion: state.docContentVersion + 1 }
        : {}),
    });
    get().showToast("success", `已保存本机样式模板「${savedProfile.name}」(.ods)`);
    return savedProfile;
  },

  deleteCustomStyle: async (styleId) => {
    if (BUILTIN_STYLE_PRESETS.some((b) => b.id === styleId)) {
      get().showToast("info", "内置预置样式模板不可删除");
      return;
    }

    if (isTauriRuntime()) {
      try {
        await deleteInstalledStyle(styleId);
      } catch (e) {
        get().showToast("error", `删除本机样式模板失败: ${String(e)}`);
        return;
      }
    }

    const next = get().customStyles.filter((s) => s.id !== styleId);
    if (!isTauriRuntime()) {
      try {
        localStorage.setItem(STORAGE_CUSTOM_STYLES_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
    }

    const state = get();
    const isBoundToCurrentDoc = state.templateSnapshot.id === styleId;
    const clearBanner = state.templateUpgradeBanner?.templateId === styleId;

    // Preserve document's embedded templateSnapshot so deleting a library template NEVER breaks layout!
    set({
      customStyles: next,
      ...(clearBanner ? { templateUpgradeBanner: null } : {}),
    });

    get().showToast(
      "success",
      isBoundToCurrentDoc
        ? "已从本机模板库删除该模板（当前文档已保留内嵌样式快照，排版不受影响）"
        : "已从本机模板库删除该样式模板"
    );
  },

  importStyleOdsDialog: async () => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中导入 .ods 样式模板");
      return null;
    }
    const sourcePath = await pickImportOdsFile();
    if (!sourcePath) return null;
    try {
      const imported = await importStyleOds(sourcePath);
      const installed = await listInstalledStyles();
      const allStyles = [...BUILTIN_STYLE_PRESETS, ...installed];
      const state = get();
      const banner =
        state.activeFileKind === "od"
          ? computeTemplateUpgradeBanner(
              state.templateSnapshot,
              state.docOverrides,
              allStyles
            )
          : state.templateUpgradeBanner;

      set({
        customStyles: installed,
        stylesLoaded: true,
        templateUpgradeBanner: banner,
      });
      get().showToast("success", `已导入样式模板「${imported.name}」(.ods)`);
      return imported;
    } catch (e) {
      get().showToast("error", `导入 .ods 模板失败: ${String(e)}`);
      return null;
    }
  },

  exportStyleOdsDialog: async (profile) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中导出 .ods 样式模板");
      return null;
    }
    const defaultName = profile.name?.trim() || profile.id || "onedoc-style";
    const targetPath = await pickExportOdsPath(defaultName);
    if (!targetPath) return null;
    try {
      const written = await exportStyleOds(normalizeProfileSchema(profile), targetPath);
      get().showToast("success", `已导出样式模板：${written}`);
      return written;
    } catch (e) {
      get().showToast("error", `导出 .ods 模板失败: ${String(e)}`);
      return null;
    }
  },

  installEmbeddedTemplate: async () => {
    const initialState = get();
    const isEmbeddedNativeDotx =
      isTauriRuntime() &&
      initialState.activeFileKind === "od" &&
      Boolean(initialState.activeFilePath) &&
      initialState.activeNativeTemplate?.id === initialState.templateSnapshot.id;

    if (isEmbeddedNativeDotx && initialState.activeFilePath) {
      let installedNative: DotxTemplateEntry;
      try {
        installedNative = await installEmbeddedDotxFromOd(
          initialState.activeFilePath,
          true
        );
      } catch (e) {
        get().showToast("error", `安装内嵌模板失败: ${String(e)}`);
        return null;
      }
      let refreshedDotxList = get().dotxTemplates;
      try {
        refreshedDotxList = await listDotxTemplates();
      } catch {
        refreshedDotxList = [
          ...refreshedDotxList.filter((d) => d.id !== installedNative.id),
          installedNative,
        ];
      }
      const curState = get();
      const baseAll = [...BUILTIN_STYLE_PRESETS, ...curState.customStyles];
      const seenIds = new Set(baseAll.map((s) => s.id));
      for (const d of refreshedDotxList) {
        if (!seenIds.has(d.id)) {
          seenIds.add(d.id);
          baseAll.push(d.profile);
        }
      }
      const banner = computeTemplateUpgradeBanner(
        curState.templateSnapshot,
        curState.docOverrides,
        baseAll,
        refreshedDotxList,
        installedNative
      );
      set({
        dotxTemplates: refreshedDotxList,
        activeNativeTemplate: installedNative,
        templateUpgradeBanner: banner,
        styleVersion: curState.styleVersion + 1,
      });
      get().showToast(
        "success",
        `已将文档内嵌母版「${installedNative.name}」(.dotx) 安装到本机模板库`
      );
      return installedNative.profile;
    }

    const snap = normalizeProfileSchema(cloneStyleProfile(initialState.templateSnapshot));
    const validationErr = validateStyleProfile(snap);
    if (validationErr) {
      get().showToast("error", `内嵌模板校验失败：${validationErr}`);
      return null;
    }

    const builtinMatch = BUILTIN_STYLE_PRESETS.find((b) => b.id === snap.id);
    if (builtinMatch) {
      const snapFp = computeStyleFingerprint(snap);
      const builtinFp = computeStyleFingerprint(normalizeProfileSchema(builtinMatch));
      if (snapFp === builtinFp) {
        get().showToast("info", "当前文档使用的已是内置预置模板，无需重复安装");
        return builtinMatch;
      }
      const suffix = `-${Date.now().toString(36)}`;
      const baseId = sanitizeStyleId(snap.id).slice(
        0,
        Math.max(1, MAX_STYLE_ID_LEN - "custom-".length - suffix.length)
      );
      snap.id = sanitizeStyleId(`custom-${baseId}${suffix}`);
      snap.name = `${snap.name} (文档内嵌)`;
      snap.category = "custom";
    } else {
      snap.id = sanitizeStyleId(snap.id);
    }

    let saved = snap;
    if (isTauriRuntime()) {
      try {
        saved = await saveInstalledStyle(snap);
      } catch (e) {
        get().showToast("error", `安装内嵌模板失败: ${String(e)}`);
        return null;
      }
    }

    const existing = get().customStyles;
    const next = existing.some((s) => s.id === saved.id)
      ? existing.map((s) => (s.id === saved.id ? saved : s))
      : [...existing, saved];

    if (!isTauriRuntime()) {
      try {
        localStorage.setItem(STORAGE_CUSTOM_STYLES_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
    }

    const allStyles = [...BUILTIN_STYLE_PRESETS, ...next];
    const banner =
      get().activeFileKind === "od"
        ? computeTemplateUpgradeBanner(
            get().templateSnapshot,
            get().docOverrides,
            allStyles,
            get().dotxTemplates,
            get().activeNativeTemplate
          )
        : null;

    set({
      customStyles: next,
      templateUpgradeBanner: banner,
    });
    get().showToast("success", `已将文档内嵌模板「${saved.name}」安装到本机模板库`);
    return saved;
  },

  importDotxTemplateDialog: async (explicitPath) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中导入 .dotx 原生 Word 母版");
      return null;
    }
    const sourcePath = explicitPath ?? (await pickImportDotxFile());
    if (!sourcePath) return null;
    try {
      const entry = await importDotxTemplate(sourcePath);
      let list: DotxTemplateEntry[] = [];
      try {
        list = await listDotxTemplates();
      } catch {
        list = [
          ...get().dotxTemplates.filter((d) => d.id !== entry.id),
          entry,
        ];
      }
      const state = get();
      const allStyles = state.getAllStyles();
      const banner =
        state.activeFileKind === "od"
          ? computeTemplateUpgradeBanner(
              state.templateSnapshot,
              state.docOverrides,
              allStyles,
              list,
              state.activeNativeTemplate,
              state.document.fields
            )
          : state.templateUpgradeBanner;
      const shouldSyncSameHash =
        state.activeNativeTemplate?.id === entry.id &&
        state.activeNativeTemplate.shellHash === entry.shellHash;
      set({
        dotxTemplates: list,
        templateUpgradeBanner: banner,
        ...(shouldSyncSameHash
          ? {
              activeNativeTemplate: entry,
              styleVersion: state.styleVersion + 1,
            }
          : {}),
        ...(entry.doubleNumbering?.hasNativeHeadingNumbering
          ? { pendingDoubleNumbering: entry }
          : {}),
      });
      get().showToast("success", `已导入原生 Word 母版「${entry.name}」(.dotx)`);
      return entry;
    } catch (e) {
      get().showToast("error", `导入 .dotx 母版失败: ${String(e)}`);
      return null;
    }
  },

  deleteDotxTemplateItem: async (templateId) => {
    if (isTauriRuntime()) {
      try {
        await deleteDotxTemplate(templateId);
      } catch (e) {
        get().showToast("error", `删除 .dotx 母版失败: ${String(e)}`);
        return;
      }
    }
    const state = get();
    const nextDotx = state.dotxTemplates.filter((d) => d.id !== templateId);
    const clearBanner = state.templateUpgradeBanner?.templateId === templateId;
    set({
      dotxTemplates: nextDotx,
      ...(clearBanner ? { templateUpgradeBanner: null } : {}),
    });
    get().showToast(
      "success",
      state.templateSnapshot.id === templateId
        ? "已从本机删除该 .dotx 母版（当前文档仍保留内嵌母版，排版与导出不受影响）"
        : "已从本机删除该 .dotx 母版"
    );
  },

  resolveDoubleNumberingChoice: async (templateId, mode) => {
    let updated: DotxTemplateEntry | null = null;
    if (isTauriRuntime()) {
      try {
        updated = await updateDotxHeadingNumberingMode(templateId, mode);
      } catch (e) {
        get().showToast("error", `更新母版编号策略失败: ${String(e)}`);
        return;
      }
    } else {
      const existing = get().dotxTemplates.find((d) => d.id === templateId);
      if (existing?.doubleNumbering) {
        updated = {
          ...existing,
          doubleNumbering: {
            ...existing.doubleNumbering,
            recommendedChoice: mode,
          },
        };
      }
    }
    if (updated) {
      set((state) => {
        const nextList = state.dotxTemplates.map((d) =>
          d.id === templateId ? updated! : d
        );
        const shouldSyncSameHash =
          state.activeNativeTemplate?.id === templateId &&
          state.activeNativeTemplate.shellHash === updated.shellHash;
        const nextActiveNative = shouldSyncSameHash
          ? updated
          : state.activeNativeTemplate;
        const banner =
          state.activeFileKind === "od"
            ? computeTemplateUpgradeBanner(
                state.templateSnapshot,
                state.docOverrides,
                state.getAllStyles(),
                nextList,
                nextActiveNative,
                state.document.fields
              )
            : state.templateUpgradeBanner;
        return {
          dotxTemplates: nextList,
          activeNativeTemplate: nextActiveNative,
          templateUpgradeBanner: banner,
          pendingDoubleNumbering: null,
          styleVersion: state.styleVersion + 1,
        };
      });
      get().showToast(
        "success",
        mode === "native"
          ? "已设置为「采用母版原生编号」，导出将保留 Word 多级编号"
          : "已设置为「抑制母版编号」，将统一使用 OneDoc 标题编号方案"
      );
    } else {
      set({ pendingDoubleNumbering: null });
    }
  },

  clearPendingDoubleNumbering: () => set({ pendingDoubleNumbering: null }),
  };
}
