import { isProjectionMaster, isWritingSnapshot } from "../../lib/writingPolicy";
import {
  BUILTIN_STYLE_PRESETS,
  CURRENT_STYLE_SCHEMA_VERSION,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import { isNonSemanticDocument } from "../../lib/docUtils";
import { normalizeBlocksAgainstProfile } from "../../lib/odxml";
import { documentLayoutIssue } from "../../lib/style/paragraphLayouts";
import { templateContentIssue } from "../../lib/templatePayload";
import {
  computeStyleFingerprint,
  detectTemplateUpgradeConflicts,
  MAX_STYLE_ID_LEN,
  mergeLibraryStyles,
  sanitizeStyleId,
  validateStyleProfile,
} from "../../lib/style";
import {
  deleteDotxTemplate,
  importDotxTemplate,
  installEmbeddedDotxFromOd,
  isTauriRuntime,
  listDotxTemplates,
  pickImportDotxFile,
  saveDocumentAsDotxTemplate,
  updateDotxHeadingNumberingMode,
} from "../../lib/tauri";
import type { DocDocument } from "../../types/document";
import type { DotxTemplateEntry, StyleProfile } from "../../types/style";
import type { AppState, StoreGet, StoreSet } from "../types";
import { scheduleAutoSaveIfNeeded } from "./autoSaveController";
import { deriveDocumentRepresentations } from "./documentHelpers";
import {
  canRefreshLegacyShell,
  computeTemplateUpgradeBanner,
  normalizeProfileSchema,
} from "./styleHelpers";

export type StyleLibraryActions = Pick<
  AppState,
  | "saveStyleProfile"
  | "installEmbeddedTemplate"
  | "importDotxTemplateDialog"
  | "deleteDotxTemplateItem"
  | "resolveDoubleNumberingChoice"
  | "clearPendingDoubleNumbering"
>;

function makeInMemoryDotxEntry(
  profile: StyleProfile,
  existing?: DotxTemplateEntry
): DotxTemplateEntry {
  return {
    id: profile.id,
    name: profile.name,
    description: profile.description,
    category: profile.category || "custom",
    shellHash: existing?.shellHash ?? "",
    sourceKind: existing?.sourceKind ?? "builtin_seed",
    profile: cloneStyleProfile(profile),
    roleMap: existing?.roleMap ?? {},
    fonts: existing?.fonts ?? [],
    warnings: existing?.warnings ?? [],
    ...(existing?.doubleNumbering
      ? { doubleNumbering: existing.doubleNumbering }
      : {}),
    ...(existing?.slotMeta ? { slotMeta: existing.slotMeta } : {}),
    ...(existing?.fields ? { fields: existing.fields } : {}),
    ...(existing?.diagnostics ? { diagnostics: existing.diagnostics } : {}),
    ...(existing?.skeleton ? { skeleton: existing.skeleton } : {}),
    ...(existing?.snippets ? { snippets: existing.snippets } : {}),
  };
}

function upsertDotxEntry(
  list: readonly DotxTemplateEntry[],
  entry: DotxTemplateEntry
): DotxTemplateEntry[] {
  return list.some((d) => d.id === entry.id)
    ? list.map((d) => (d.id === entry.id ? entry : d))
    : [...list, entry];
}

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

    const existingDotx = get().dotxTemplates;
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

    const existingEntry = existingDotx.find((d) => d.id === candidate.id);
    if (existingEntry?.sourceKind === "multibody_master") {
      get().showToast("error", "多正文模板仅支持新建文档、导出和删除。");
      return null;
    }
    if (existingEntry?.sourceKind === "direct_master" ||
        (isWritingSnapshot(get().activeNativeTemplate) && get().activeNativeTemplate?.id === candidate.id)) {
      get().showToast("error", "请在模板工作室中编辑可写模板，以保留初始内容。");
      return null;
    }
    const contentIssue = templateContentIssue(candidate, {}, existingEntry);
    if (contentIssue) {
      get().showToast("error", `模板保存失败：${contentIssue}`);
      return null;
    }
    let savedEntry: DotxTemplateEntry;
    if (isTauriRuntime()) {
      try {
        savedEntry = await saveDocumentAsDotxTemplate({
          name: candidate.name,
          description: candidate.description,
          category: candidate.category || "custom",
          styleProfile: candidate,
          ...(existingEntry
            ? {
                sourceNativeTemplateId: existingEntry.id,
                sourceNativeShellHash: existingEntry.shellHash,
                ...(existingEntry.skeleton
                  ? { includeSkeletonBlocks: existingEntry.skeleton.blocks }
                  : {}),
                ...(existingEntry.snippets
                  ? { includeSnippets: existingEntry.snippets }
                  : {}),
              }
            : {}),
        });
      } catch (e) {
        get().showToast("error", `保存本机模板失败: ${String(e)}`);
        return null;
      }
    } else {
      savedEntry = makeInMemoryDotxEntry(candidate, existingEntry);
    }

    const savedProfile = savedEntry.profile;
    const nextDotx = upsertDotxEntry(existingDotx, savedEntry);

    const state = get();
    if (state.activeFileKind === "od") {
      if (state.templateSnapshot.id === savedProfile.id && !isWritingSnapshot(state.activeNativeTemplate)) {
        const hasOverrides = Object.keys(state.docOverrides).length > 0;
        const issue = documentLayoutIssue(state.document.blocks, savedProfile);
        if (!hasOverrides && !issue) {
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
            dotxTemplates: nextDotx,
            activeNativeTemplate:
              state.activeNativeTemplate?.id === savedEntry.id
                ? savedEntry
                : state.activeNativeTemplate,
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
            `已保存模板「${savedProfile.name}」并同步更新当前文档`
          );
          return savedProfile;
        }
        const conflicts = detectTemplateUpgradeConflicts(
          state.templateSnapshot,
          savedProfile,
          state.docOverrides
        );
        set({
          dotxTemplates: nextDotx,
          templateUpgradeBanner: {
            templateId: savedProfile.id,
            templateName: savedProfile.name,
            conflicts,
            dotxEntry: savedEntry,
          },
        });
        get().showToast(
          "info",
          !hasOverrides && issue
            ? `本机模板已保存，当前文档保留原快照：${issue}`
            : `已更新模板「${savedProfile.name}」；当前文档存在局部微调，可在顶部横幅决定是否同步升级`
        );
        return savedProfile;
      }

      set({ dotxTemplates: nextDotx });
      get().showToast("success", `已保存本机模板「${savedProfile.name}」`);
      return savedProfile;
    }

    if (isNonSemanticDocument(state.activeFileKind, state.activeFileName)) {
      set({ dotxTemplates: nextDotx });
      get().showToast("success", `已保存本机模板「${savedProfile.name}」`);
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
      dotxTemplates: nextDotx,
      activeStyleId: savedProfile.id,
      activeNativeTemplate:
        savedEntry.sourceKind === "external_dotx" ? savedEntry : null,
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
    get().showToast("success", `已保存本机模板「${savedProfile.name}」`);
    return savedProfile;
  },

  installEmbeddedTemplate: async () => {
    const initialState = get();
    if (isWritingSnapshot(initialState.activeNativeTemplate) ||
        initialState.dotxTemplates.some(d => d.id === initialState.templateSnapshot.id && isProjectionMaster(d))) {
      initialState.showToast("error", "文档内的写作快照不能替换模板库中的原模板。");
      return null;
    }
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
        refreshedDotxList = upsertDotxEntry(refreshedDotxList, installedNative);
      }
      const curState = get();
      const baseAll = mergeLibraryStyles(refreshedDotxList);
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
        `已将文档内嵌母版「${installedNative.name}」安装到本机模板库`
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

    const existingDotx = get().dotxTemplates;
    const existingEntry = existingDotx.find((d) => d.id === snap.id);
    let savedEntry: DotxTemplateEntry;
    if (isTauriRuntime()) {
      try {
        savedEntry = await saveDocumentAsDotxTemplate({
          name: snap.name,
          description: snap.description,
          category: snap.category || "custom",
          styleProfile: snap,
        });
      } catch (e) {
        get().showToast("error", `安装内嵌模板失败: ${String(e)}`);
        return null;
      }
    } else {
      savedEntry = makeInMemoryDotxEntry(snap, existingEntry);
    }

    const saved = savedEntry.profile;
    const nextDotx = upsertDotxEntry(existingDotx, savedEntry);
    const allStyles = mergeLibraryStyles(nextDotx);
    const banner =
      get().activeFileKind === "od"
        ? computeTemplateUpgradeBanner(
            get().templateSnapshot,
            get().docOverrides,
            allStyles,
            nextDotx,
            get().activeNativeTemplate
          )
        : null;

    set({
      dotxTemplates: nextDotx,
      templateUpgradeBanner: banner,
    });
    get().showToast("success", `已将文档内嵌模板「${saved.name}」安装到本机模板库`);
    return saved;
  },

  importDotxTemplateDialog: async (explicitPath) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中导入模板 (.odtpl/.dotx/.docx/.doc/.dot)");
      return null;
    }
    try {
      const sourcePath = explicitPath ?? (await pickImportDotxFile());
      if (!sourcePath) return null;
      const entry = await importDotxTemplate(sourcePath);
      let list: DotxTemplateEntry[] = [];
      try {
        list = await listDotxTemplates();
      } catch {
        list = upsertDotxEntry(get().dotxTemplates, entry);
      }
      const state = get();
      const allStyles = mergeLibraryStyles(list);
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
      const shouldSyncSameHash = canRefreshLegacyShell(state.activeNativeTemplate, entry);
      const importKey = `${entry.id}:${entry.shellHash}`;
      const nextResolvedKeys = { ...state.resolvedDoubleNumberingKeys };
      const reviewNumbering = !isProjectionMaster(entry) && entry.doubleNumbering?.hasNativeHeadingNumbering;
      if (reviewNumbering) {
        delete nextResolvedKeys[importKey];
      }
      set({
        dotxTemplates: list,
        templateUpgradeBanner: banner,
        resolvedDoubleNumberingKeys: nextResolvedKeys,
        ...(shouldSyncSameHash
          ? {
              activeNativeTemplate: entry,
              styleVersion: state.styleVersion + 1,
            }
          : {}),
        ...(reviewNumbering
          ? { pendingDoubleNumbering: entry }
          : {}),
      });
      const importedCopy = entry.warnings.some(warning => warning.includes("[ODTPL_IMPORTED_COPY]"));
      get().showToast("success", importedCopy
        ? `模板标识已存在，已将「${entry.name}」作为副本导入，原模板保持不变。`
        : `已导入模板「${entry.name}」到本机模板库`);
      return entry;
    } catch (e) {
      get().showToast("error", `导入模板失败: ${String(e)}`);
      return null;
    }
  },

  deleteDotxTemplateItem: async ({ templateId, expectedRevision }) => {
    const matchesRevision = () => get().dotxTemplates.some(
      entry => entry.id === templateId && entry.templateRevision === expectedRevision
    );
    if (!expectedRevision?.trim() || !matchesRevision()) {
      get().showToast("error", "模板版本缺失或已变化，请刷新后重新确认删除。");
      return false;
    }
    if (isTauriRuntime()) {
      try {
        if (!await deleteDotxTemplate({ templateId, expectedRevision })) {
          get().showToast("error", "未删除模板，请刷新模板库后重试。");
          return false;
        }
      } catch (e) {
        get().showToast("error", `删除模板失败: ${String(e)}`);
        return false;
      }
    }
    // Another import or refresh may have installed a newer row under the same id.
    if (!matchesRevision()) return false;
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
        ? "已从本机模板库删除该模板（当前文档仍保留内嵌样式快照，排版与导出不受影响）"
        : "已从本机模板库删除该模板"
    );
    return true;
  },

  resolveDoubleNumberingChoice: async (templateId, mode) => {
    if (get().dotxTemplates.some(entry => entry.id === templateId && entry.sourceKind === "multibody_master")) {
      get().showToast("error", "多正文模板的编号随模板保存，不能单独修改。");
      return;
    }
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
        const shouldSyncSameHash = canRefreshLegacyShell(state.activeNativeTemplate, updated);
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
        const resolvedKey = `${updated!.id}:${updated!.shellHash}`;
        return {
          dotxTemplates: nextList,
          activeNativeTemplate: nextActiveNative,
          templateUpgradeBanner: banner,
          resolvedDoubleNumberingKeys: {
            ...state.resolvedDoubleNumberingKeys,
            [resolvedKey]: mode,
          },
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
