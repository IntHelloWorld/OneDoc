import { FIXED_STYLE_ERROR, isMultiBodyWriting, isProjectionMaster, isProtectedWriting, isWritingSnapshot, protectedSource } from "../../lib/writingPolicy";
import { insertions } from "./multiBodyCommands";
import { tableGridIssue } from "../../lib/tableGrid";
import { cloneStyleProfile } from "../../presets/stylePresets";
import {
  isEditableDocumentKind,
  isNonSemanticDocument,
} from "../../lib/docUtils";
import { normalizeBlocksAgainstProfile } from "../../lib/odxml";
import { runTypographyIssue } from "../../lib/odxml/runTypography";
import { documentLayoutIssue, textFileLayoutIssue } from "../../lib/style/paragraphLayouts";
import { pathsEqual } from "../../lib/pathUtils";
import {
  applyStyleOverrides,
  detectTemplateUpgradeConflicts,
  diffStyleToOverrides,
  mergeLibraryStyles,
  validateStyleProfile,
} from "../../lib/style";
import {
  cloneBlocksWithFreshIds,
  validateBlocksForTemplatePayload,
  templateContentIssue,
} from "../../lib/templatePayload";
import {
  auditDotxTemplateLeak,
  cancelDotxEditCopy,
  commitDotxUpgrade,
  exportDotxEditCopy,
  exportOdtplTemplate,
  isTauriRuntime,
  pickSaveOdtplPath,
  reloadDotxEditCopy,
  saveDocumentAsDotxTemplate,
  saveStudioTemplate,
  updateDotxTemplatePayload,
} from "../../lib/tauri";
import type {
  DotxTemplateEntry,
  SaveAsTemplateRequest,
  StudioTemplateSaveResult,
  TemplateEditCopySessionInfo,
  TemplateReloadDiff,
  TemplateSkeleton,
  TemplateSnippet,
} from "../../types/style";
import type {
  AppState,
  StoreGet,
  StoreSet,
  WorkspaceRuntimeContext,
} from "../types";
import { scheduleAutoSaveIfNeeded } from "./autoSaveController";
import { deriveDocumentRepresentations, sameStudioTarget } from "./documentHelpers";
import {
  IDENTITY_OVERRIDE_POINTERS,
  buildSyntheticLeakAuditReport,
  buildSyntheticStudioSaveResult,
  canRefreshLegacyShell,
  computeTemplateUpgradeBanner,
  deriveEffectiveStyle,
  filterDocumentOverrides,
  normalizeProfileSchema,
} from "./styleHelpers";

export type TemplateEditActions = Pick<
  AppState,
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
>;

function canPublishEntry(before: AppState, latest: AppState, entry: DotxTemplateEntry) {
  const previous = before.dotxTemplates.find(d => d.id === entry.id);
  const current = latest.dotxTemplates.find(d => d.id === entry.id);
  const matches = (other: DotxTemplateEntry | undefined) =>
    current === other || (current && other && current.templateRevision === other.templateRevision &&
      current.shellHash === other.shellHash);
  return matches(previous) || matches(entry);
}

function planEditCopyUpgrade(
  state: AppState,
  entry: DotxTemplateEntry,
  resolutions?: Record<string, "override" | "template">
) {
  const nextSnap = cloneStyleProfile(
    normalizeProfileSchema(entry.profile)
  );
  const conflicts = detectTemplateUpgradeConflicts(
    state.templateSnapshot,
    nextSnap,
    state.docOverrides
  );
  const candidateOverrides = { ...state.docOverrides };
  for (const c of conflicts) {
    const choice = resolutions?.[c.pointer] ?? "override";
    if (choice === "template") {
      delete candidateOverrides[c.pointer];
    }
  }
  const probe = applyStyleOverrides(nextSnap, candidateOverrides);
  const orphanSet = new Set(probe.orphanPointers);
  const pruned: typeof candidateOverrides = {};
  for (const [k, v] of Object.entries(candidateOverrides)) {
    if (!orphanSet.has(k) && !IDENTITY_OVERRIDE_POINTERS.has(k)) {
      pruned[k] = v;
    }
  }
  const { effective: nextEffective, validationError } = applyStyleOverrides(nextSnap, pruned);
  const minimalOverrides = filterDocumentOverrides(diffStyleToOverrides(nextSnap, nextEffective));
  const issue = validationError ?? documentLayoutIssue(state.document.blocks, nextEffective);
  return { nextSnap, minimalOverrides, nextEffective, issue };
}

export function createTemplateEditActions(
  set: StoreSet,
  get: StoreGet,
  ctx: WorkspaceRuntimeContext
): TemplateEditActions {
  return {
    setSaveAsTemplateModalOpen: (open) => set({ saveAsTemplateModalOpen: open }),

    startEditDotxInWord: async (explicitTemplateId) => {
      if (!isTauriRuntime()) {
        get().showToast("info", "请在 Tauri 桌面端中使用 Word/WPS 编辑固定区");
        return null;
      }
      const state = get();
      const targetId =
        explicitTemplateId?.trim() ||
        state.activeNativeTemplate?.id ||
        state.activeStyleId;
      const matched =
        (state.activeNativeTemplate?.id === targetId
          ? state.activeNativeTemplate
          : null) ??
        state.dotxTemplates.find((d) => d.id === targetId) ??
        null;
      if (!matched) {
        get().showToast(
          "error",
          "请先绑定或安装 Word 原生母版 (.dotx) 后再编辑固定区"
        );
        return null;
      }
      if (isProjectionMaster(matched) || isWritingSnapshot(matched)) {
        state.showToast("info", "可写模板没有可在 Word 中另行编辑的固定区。");
        return null;
      }
      const odPath =
        state.activeFileKind === "od" &&
        state.activeNativeTemplate?.id === targetId
          ? state.activeFilePath
          : null;
      try {
        const info: TemplateEditCopySessionInfo = await exportDotxEditCopy(
          targetId,
          {
            odPath,
            expectedShellHash: matched.shellHash,
            openExternally: true,
          }
        );
        set({ activeEditCopySession: info, pendingTemplateReloadDiff: null });
        get().showToast(
          "info",
          "已导出可编辑副本并在外部应用中打开；修改保存并关闭后，请返回点击「重新读取」"
        );
        return info;
      } catch (err) {
        get().showToast("error", `导出模板编辑副本失败: ${String(err)}`);
        return null;
      }
    },

    reloadDotxEditCopySession: async () => {
      if (!isTauriRuntime()) {
        get().showToast("info", "请在 Tauri 桌面端中重新读取编辑副本");
        return null;
      }
      const before = get();
      const switchSeq = ctx.openSwitchSeq;
      const session = before.activeEditCopySession;
      if (!session) {
        get().showToast("info", "当前没有进行中的模板编辑副本会话");
        return null;
      }
      try {
        const diff: TemplateReloadDiff = await reloadDotxEditCopy(
          session.sessionId,
          before.document.fields
        );
        const latest = get();
        if (ctx.openSwitchSeq !== switchSeq || !sameStudioTarget(before, latest) ||
            latest.activeEditCopySession !== session ||
            latest.pendingTemplateReloadDiff !== before.pendingTemplateReloadDiff) {
          return null;
        }
        set({ pendingTemplateReloadDiff: diff });
        return diff;
      } catch (err) {
        get().showToast("error", `重新读取编辑副本失败: ${String(err)}`);
        return null;
      }
    },

    confirmDotxUpgradeDiff: async (resolutions) => {
      const stateBefore = get();
      const diff = stateBefore.pendingTemplateReloadDiff;
      const session = stateBefore.activeEditCopySession;
      if (!diff || session?.sessionId !== diff.sessionId || session.templateId !== diff.templateId) return null;
      if (isProjectionMaster(diff.candidateEntry) ||
          (stateBefore.activeNativeTemplate?.id === diff.templateId &&
            isWritingSnapshot(stateBefore.activeNativeTemplate))) return null;
      const switchSeq = ctx.openSwitchSeq;

      if (stateBefore.templateSnapshot.id === diff.templateId ||
          stateBefore.activeNativeTemplate?.id === diff.templateId) {
        const { issue } = planEditCopyUpgrade(stateBefore, diff.candidateEntry, resolutions);
        if (issue) {
          stateBefore.showToast("error", `无法升级模板：${issue}`);
          return null;
        }
      }

      try {
        const upgraded: DotxTemplateEntry = await commitDotxUpgrade(
          diff.sessionId,
          diff.candidateToken,
          diff.baseShellHash,
          true
        );

        const latest = get();
        if (!canPublishEntry(stateBefore, latest, upgraded)) {
          latest.showToast("info", "模板库版本已再次变更，请刷新后核对升级结果。");
          return null;
        }
        const nextDotxTemplates = [
          ...latest.dotxTemplates.filter((d) => d.id !== upgraded.id),
          upgraded,
        ].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));

        if (ctx.openSwitchSeq !== switchSeq || !sameStudioTarget(stateBefore, latest) ||
            latest.activeEditCopySession !== session || latest.pendingTemplateReloadDiff !== diff) {
          set({ dotxTemplates: nextDotxTemplates, styleVersion: latest.styleVersion + 1 });
          latest.showToast("info", "本机模板库已升级，当前文档或编辑会话已变化，未应用到编辑器。");
          return null;
        }

        if (latest.templateSnapshot.id !== upgraded.id && latest.activeNativeTemplate?.id !== upgraded.id) {
          set({
            dotxTemplates: nextDotxTemplates,
            activeEditCopySession: null,
            pendingTemplateReloadDiff: null,
            styleVersion: latest.styleVersion + 1,
          });
          get().showToast(
            "success",
            `已确认升级本机母版「${upgraded.name}」（其他文档保持原快照直至手动同步）`
          );
          return upgraded;
        }

        const { nextSnap, minimalOverrides, nextEffective, issue } =
          planEditCopyUpgrade(latest, upgraded, resolutions);
        if (issue) {
          set({
            dotxTemplates: nextDotxTemplates,
            activeEditCopySession: null,
            pendingTemplateReloadDiff: null,
            styleVersion: latest.styleVersion + 1,
          });
          latest.showToast("error", `模板库已升级，当前文档保留原快照：${issue}`);
          return null;
        }

        const kind = latest.activeFileKind;
        const skipDocMutation = isNonSemanticDocument(kind, latest.activeFileName);
        // Preserve 100% of customer blocks and filled fields on upgrade.
        const repr = skipDocMutation
          ? { rawText: latest.rawText, odDocXml: latest.odDocXml }
          : deriveDocumentRepresentations({
              doc: latest.document,
              kind,
              fileName: latest.activeFileName,
              activeStyle: nextEffective,
              prevRawText: latest.rawText,
              overrideRawText: latest.rawText,
            });

        set({
          dotxTemplates: nextDotxTemplates,
          templateSnapshot: nextSnap,
          activeNativeTemplate: upgraded,
          activeStyleId: upgraded.id,
          docOverrides: minimalOverrides,
          effectiveStyle: nextEffective,
          odDocXml: repr.odDocXml,
          rawText: repr.rawText,
          templateUpgradeBanner: null,
          activeEditCopySession: null,
          pendingTemplateReloadDiff: null,
          styleVersion: latest.styleVersion + 1,
          ...(!skipDocMutation ? { editRevision: latest.editRevision + 1 } : {}),
          isDirty:
            !skipDocMutation && isEditableDocumentKind(kind)
              ? true
              : latest.isDirty,
        });
        if (!skipDocMutation) {
          scheduleAutoSaveIfNeeded(get);
        }
        get().showToast(
          "success",
          `已确认升级母版「${upgraded.name}」，正文内容与已填写字段已完整保留`
        );
        return upgraded;
      } catch (err) {
        get().showToast("error", `提交母版升级失败: ${String(err)}`);
        return null;
      }
    },

    cancelPendingTemplateReload: async () => {
      const sessionId =
        get().pendingTemplateReloadDiff?.sessionId ??
        get().activeEditCopySession?.sessionId ??
        null;
      set({ pendingTemplateReloadDiff: null, activeEditCopySession: null });
      if (sessionId && isTauriRuntime()) {
        try {
          await cancelDotxEditCopy(sessionId);
        } catch {
          // ignore cleanup failures
        }
      }
      get().showToast("info", "已取消本次母版升级，原版本快照保持不变");
    },

    cancelActiveEditCopySession: async () => {
      const sessionId = get().activeEditCopySession?.sessionId ?? null;
      set({ pendingTemplateReloadDiff: null, activeEditCopySession: null });
      if (sessionId && isTauriRuntime()) {
        try {
          await cancelDotxEditCopy(sessionId);
        } catch {
          // ignore cleanup failures
        }
      }
    },

    updateDotxPayload: async (params: {
      templateId: string;
      skeleton?: TemplateSkeleton;
      clearSkeleton?: boolean;
      snippets?: TemplateSnippet[];
      clearSnippets?: boolean;
    }) => {
      const entry = get().dotxTemplates.find(item => item.id === params.templateId);
      const err = templateContentIssue(entry?.profile, params, entry);
      if (err) {
        get().showToast("error", err);
        return null;
      }
      if (!isTauriRuntime()) {
        get().showToast("info", "请在 Tauri 桌面端中保存模板扩展内容");
        return null;
      }
      try {
        const updated = await updateDotxTemplatePayload(params);
        const latest = get();
        const nextList = [
          ...latest.dotxTemplates.filter((d) => d.id !== updated.id),
          updated,
        ].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
        const shouldSyncSameHash = canRefreshLegacyShell(latest.activeNativeTemplate, updated);
        const nextActiveNative = shouldSyncSameHash
          ? updated
          : latest.activeNativeTemplate;
        const nextBanner =
          latest.activeFileKind === "od"
            ? computeTemplateUpgradeBanner(
                latest.templateSnapshot,
                latest.docOverrides,
                latest.getAllStyles(),
                nextList,
                nextActiveNative,
                latest.document.fields
              )
            : latest.templateUpgradeBanner;
        set({
          dotxTemplates: nextList,
          activeNativeTemplate: nextActiveNative,
          templateUpgradeBanner: nextBanner,
          styleVersion: latest.styleVersion + 1,
        });
        get().showToast("success", `已保存模板「${updated.name}」的复用内容`);
        return updated;
      } catch (err) {
        get().showToast("error", `保存模板复用内容失败: ${String(err)}`);
        return null;
      }
    },

    saveCurrentDocAsDotxTemplate: async (request: SaveAsTemplateRequest) => {
      if (isProtectedWriting(get())) {
        get().showToast("error", FIXED_STYLE_ERROR);
        return null;
      }
      const err = validateStyleProfile(request.styleProfile) ?? templateContentIssue(request.styleProfile, {
        skeleton: request.includeSkeletonBlocks && { blocks: request.includeSkeletonBlocks },
        snippets: request.includeSnippets,
      });
      if (err) {
        get().showToast("error", err);
        return null;
      }
      if (!isTauriRuntime()) {
        get().showToast("info", "请在 Tauri 桌面端中另存为 .dotx 模板");
        return null;
      }
      try {
        const created = await saveDocumentAsDotxTemplate(request);
        const latest = get();
        const nextList = [
          ...latest.dotxTemplates.filter((d) => d.id !== created.id),
          created,
        ].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
        set({
          dotxTemplates: nextList,
          saveAsTemplateModalOpen: false,
          styleVersion: latest.styleVersion + 1,
        });
        get().showToast(
          "success",
          `已将当前文档结构另存为模板「${created.name}」`
        );
        return created;
      } catch (err) {
        get().showToast("error", `另存为文档模板失败: ${String(err)}`);
        return null;
      }
    },

    auditStudioTemplateLeak: async (request) => {
      const hasDiskOrLibraryTarget = Boolean(
        request.sessionId?.trim() ||
          request.templateId?.trim() ||
          request.sourceOdPath?.trim() ||
          request.sourceFilePath?.trim()
      );
      if (!isTauriRuntime() || !hasDiskOrLibraryTarget) {
        return buildSyntheticLeakAuditReport(request);
      }
      try {
        return await auditDotxTemplateLeak(request);
      } catch (err) {
        get().showToast("error", `模板泄露审查失败: ${String(err)}`);
        return null;
      }
    },

    commitStudioTemplateSave: async (request) => {
      if (!request.applyToLibrary && !request.upgradeCurrentDocument) {
        return {
          result: null,
          error: "请至少选择「更新本机模板库」或「同时升级当前文档」之一",
        };
      }
      if (!request.name.trim()) {
        return { result: null, error: "模板名称不能为空" };
      }
      const profileErr = validateStyleProfile(request.effectiveProfile);
      if (profileErr) {
        return { result: null, error: profileErr };
      }
      const before = get();
      const existing = before.dotxTemplates.find(item => item.id === request.templateId);
      const count = request.directChanges?.sourceRegionCount;
      const nativeRegions = count !== undefined;
      if (nativeRegions && (!request.directChanges?.sourceRange || !Number.isSafeInteger(count) ||
          count < 2 || count > 256)) {
        return { result: null, error: "多处可写区尚未核对，请返回原稿重新选择。" };
      }
      const rangeChange = nativeRegions || !!request.directChanges?.operations.some(o => o.type === "applyRange");
      const fromMulti = before.dotxTemplates.some(item => item.sourceKind === "multibody_master" &&
        (item.id === request.effectiveProfile.id || item.id === request.sourceNativeTemplateId));
      if (existing?.sourceKind === "multibody_master" ||
          ((rangeChange || fromMulti) && (!request.directAuthoring || request.templateId || request.expectedRevision))) {
        return { result: null, error: "涉及中间固定范围的修改须另存为新模板。" };
      }
      if (request.directAuthoring && (!isTauriRuntime() || !request.sessionId ||
          !request.applyToLibrary || request.upgradeCurrentDocument)) {
        return { result: null, error: "可写模板需要已打开的桌面草稿，且只能保存到模板库。" };
      }
      if ((existing?.sourceKind === "direct_master" && !request.directAuthoring) ||
          (request.upgradeCurrentDocument && isWritingSnapshot(before.activeNativeTemplate))) {
        return { result: null, error: "无法用制模内容替换文档的写作快照。" };
      }
      const contentIssue = templateContentIssue(request.effectiveProfile, request, existing);
      if (contentIssue) return { result: null, error: contentIssue };
      const switchSeq = ctx.openSwitchSeq;
      if (request.upgradeCurrentDocument &&
          (before.activeFileKind !== "od" || !pathsEqual(before.activeFilePath, request.activeOdPath))) {
        return { result: null, error: "目标文档已切换，请重新确认要升级的文档。" };
      }
      if (request.upgradeCurrentDocument) {
        const { effective, validationError } = applyStyleOverrides(
          request.effectiveProfile, filterDocumentOverrides(request.nextDocOverrides ?? {})
        );
        const issue = validationError ?? documentLayoutIssue(before.document.blocks, effective);
        if (issue) return { result: null, error: `无法升级当前文档：${issue}` };
      }

      let res: StudioTemplateSaveResult;
      if (isTauriRuntime()) {
        try {
          res = await saveStudioTemplate(request.activeOdPath && before.odDiskRevision
            ? { ...request, expectedDiskRevision: before.odDiskRevision } : request);
        } catch (err) {
          const msg = String(err);
          if (
            !msg.includes("[SHARED_STYLE_CONFLICT]") &&
            !msg.includes("[TEMPLATE_CAS_CONFLICT]") &&
            !msg.includes("[BUILTIN_READONLY]")
          ) {
            get().showToast("error", `保存模板失败: ${msg}`);
          }
          return { result: null, error: msg };
        }
      } else {
        const synth = buildSyntheticStudioSaveResult(request, get().dotxTemplates);
        if (synth.result === null) {
          return synth;
        }
        res = synth.result;
      }

      const latest = get();
      // A successful native write may outlive its originating Studio or document.
      // Only the library update can follow the caller into another session.
      const sameTarget = switchSeq === ctx.openSwitchSeq && sameStudioTarget(before, latest);
      if (Boolean(request.directAuthoring) !== isProjectionMaster(res.entry) ||
          (nativeRegions && (res.entry.sourceKind !== "multibody_master" || res.entry.slotMeta?.kind !== "bodyTag")) ||
          (res.entry.sourceKind === "multibody_master" && !(fromMulti || rangeChange)) ||
          (fromMulti && !rangeChange && res.entry.sourceKind !== "multibody_master") ||
          ((rangeChange || fromMulti) && before.dotxTemplates.some(item => item.id === res.entry.id)) ||
          (request.directAuthoring && (res.upgradedCurrentDocument || !res.appliedToLibrary))) {
        return { result: null, error: "保存结果与所选模板用途不一致，已保留当前文档。" };
      }
      if (res.appliedToLibrary && !canPublishEntry(before, latest, res.entry)) {
        return { result: null, error: "模板库版本已再次变更，请刷新后核对保存结果。" };
      }
      const nextDotxTemplates = res.appliedToLibrary
        ? [
            ...latest.dotxTemplates.filter((d) => d.id !== res.entry.id),
            res.entry,
          ].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
        : latest.dotxTemplates;

      const resolvedPatch =
        res.appliedToLibrary && (request.headingNumberingMode === "native" ||
          request.headingNumberingMode === "suppress")
          ? {
              resolvedDoubleNumberingKeys: {
                ...latest.resolvedDoubleNumberingKeys,
                [`${res.entry.id}:${res.entry.shellHash}`]:
                  request.headingNumberingMode,
              },
            }
          : {};

      if (res.upgradedCurrentDocument && sameTarget) {
        const nextSnap = cloneStyleProfile(normalizeProfileSchema(res.entry.profile));
        const nextOverrides = filterDocumentOverrides(
          request.nextDocOverrides ?? {}
        );
        const nextEffective = deriveEffectiveStyle(nextSnap, nextOverrides);
        const kind = latest.activeFileKind;
        const skipDocMutation = isNonSemanticDocument(kind, latest.activeFileName);
        const curDoc = latest.document;
        const norm = skipDocMutation
          ? { blocks: curDoc.blocks, legacyNumMismatches: 0 }
          : normalizeBlocksAgainstProfile(curDoc.blocks, nextEffective, {
              migrateLegacyNum: true,
            });
        const issue = documentLayoutIssue(norm.blocks, nextEffective);
        if (issue) {
          if (res.appliedToLibrary) {
            set({ dotxTemplates: nextDotxTemplates, styleVersion: latest.styleVersion + 1 });
          }
          return { result: null, error: `模板保存结果与当前文档不兼容，编辑器保留原快照：${issue}` };
        }
        const blocksChanged = norm.blocks !== curDoc.blocks;
        const nextDoc = skipDocMutation
          ? curDoc
          : {
              ...curDoc,
              styleProfileId: nextSnap.id,
              blocks: norm.blocks,
              updatedAt: blocksChanged
                ? new Date().toISOString()
                : curDoc.updatedAt,
            };
        const repr = skipDocMutation
          ? { rawText: latest.rawText, odDocXml: latest.odDocXml }
          : deriveDocumentRepresentations({
              doc: nextDoc,
              kind,
              fileName: latest.activeFileName,
              activeStyle: nextEffective,
              prevRawText: latest.rawText,
              overrideRawText: blocksChanged ? undefined : latest.rawText,
            });
        const markDirtyForDoc =
          !skipDocMutation &&
          isEditableDocumentKind(kind) &&
          (blocksChanged || !request.activeOdPath || !isTauriRuntime());

        set({
          dotxTemplates: nextDotxTemplates,
          templateSnapshot: nextSnap,
          activeNativeTemplate: res.entry,
          odDiskRevision: res.diskRevision,
          activeStyleId: res.entry.id,
          pendingClearDotxOnSave: false,
          docOverrides: nextOverrides,
          effectiveStyle: nextEffective,
          document: nextDoc,
          odDocXml: repr.odDocXml,
          rawText: repr.rawText,
          templateUpgradeBanner: null,
          ...resolvedPatch,
          styleVersion: latest.styleVersion + 1,
          ...(blocksChanged
            ? { docContentVersion: latest.docContentVersion + 1 }
            : {}),
          ...(!skipDocMutation ? { editRevision: latest.editRevision + 1 } : {}),
          isDirty: markDirtyForDoc ? true : latest.isDirty,
        });
        if (blocksChanged && !skipDocMutation) {
          scheduleAutoSaveIfNeeded(get);
        }
      } else if (res.appliedToLibrary) {
        const referencesUpdatedTemplate =
          latest.activeFileKind === "od" &&
          (latest.templateSnapshot.id === res.entry.id ||
            latest.activeNativeTemplate?.id === res.entry.id);
        const nextBanner = referencesUpdatedTemplate
          ? computeTemplateUpgradeBanner(
              latest.templateSnapshot,
              latest.docOverrides,
              mergeLibraryStyles(nextDotxTemplates),
              nextDotxTemplates,
              latest.activeNativeTemplate,
              latest.document.fields
            )
          : latest.templateUpgradeBanner;
        set({
          dotxTemplates: nextDotxTemplates,
          templateUpgradeBanner: nextBanner,
          ...resolvedPatch,
          styleVersion: latest.styleVersion + 1,
        });
      } else if (Object.keys(resolvedPatch).length > 0) {
        set(resolvedPatch);
      }

      if (!sameTarget) {
        const error = res.upgradedCurrentDocument
          ? "原文档已在磁盘升级，当前文档或工作室已变化，未应用到编辑器。请核对原文档。"
          : "模板已保存到本机模板库，当前文档或工作室已变化，未继续切换。";
        latest.showToast("info", error);
        return { result: null, error };
      }
      return { result: res };
    },

    exportStudioOdtplTemplate: async (params) => {
      if (!isTauriRuntime()) {
        get().showToast("info", "请在 Tauri 桌面端中导出 .odtpl 模板包");
        return null;
      }
      try {
        const lookup = () => get().dotxTemplates.find(entry => entry.id === params.templateId);
        const master = lookup()?.sourceKind === "multibody_master";
        const checkExport = () => {
          const entry = lookup();
          if (!master && entry?.sourceKind !== "multibody_master") return;
          if (!params.expectedRevision?.trim() || entry?.sourceKind !== "multibody_master" ||
              entry.templateRevision !== params.expectedRevision || !entry.shellHash ||
              params.profileOverride !== undefined || params.headingNumberingMode !== undefined || params.stripMetadata) {
            throw new Error("请重新选择已保存的多正文模板，按原版导出。");
          }
        };
        checkExport();
        const outputPath = params.explicitOutputPath ?? (await pickSaveOdtplPath(params.defaultName));
        if (!outputPath) return null;
        checkExport();
        const savedPath = await exportOdtplTemplate({
          templateId: params.templateId,
          outputPath,
          ...(params.expectedRevision !== undefined
            ? { expectedRevision: params.expectedRevision }
            : {}),
          ...(params.profileOverride !== undefined
            ? { profileOverride: params.profileOverride }
            : {}),
          ...(params.headingNumberingMode !== undefined
            ? { headingNumberingMode: params.headingNumberingMode }
            : {}),
          ...(params.stripMetadata !== undefined
            ? { stripMetadata: params.stripMetadata }
            : {}),
        });
        if (master && !pathsEqual(savedPath, outputPath)) throw new Error("导出路径不一致，无法确认模板已保存。");
        get().showToast("success", `已导出 .odtpl 模板包：${savedPath}`);
        return savedPath;
      } catch (err) {
        get().showToast("error", `导出 .odtpl 模板失败: ${String(err)}`);
        return null;
      }
    },

    insertMultiBodySnippet: async (key, gap, snippet) => {
      const state = get();
      const issue = validateBlocksForTemplatePayload(snippet.blocks, "常用内容", state.effectiveStyle);
      if (issue || !snippet.blocks.length) {
        state.showToast("error", issue ?? "常用内容为空。");
        return false;
      }
      return state.editMultiBody(key, insertions(gap, snippet.blocks.map(block => ({ ...block, id: "" }))));
    },

    insertTemplateSnippet: (snippet) => {
      if (isMultiBodyWriting(get())) {
        get().showToast("error", "请先选择常用内容的插入区域和位置。");
        return false;
      }
      const err = validateBlocksForTemplatePayload(
        snippet.blocks,
        `常用内容「${snippet.title}」`,
        get().effectiveStyle
      ) ?? textFileLayoutIssue(get().activeFileKind, snippet.blocks)
        ?? tableGridIssue(get().activeFileKind, snippet.blocks) ?? runTypographyIssue(get().activeFileKind, snippet.blocks);
      if (err) {
        get().showToast("error", err);
        return false;
      }
      const cloned = cloneBlocksWithFreshIds(snippet.blocks, "snip");
      if (cloned.length === 0) {
        get().showToast("info", `常用内容「${snippet.title}」为空`);
        return false;
      }
      const curDoc = get().document;
      const selected = get().selectedBlockIds;
      let insertIdx = curDoc.blocks.length - (protectedSource(get())?.policy.suffixIds.length ?? 0);
      if (selected.length > 0) {
        const lastSelected = selected[selected.length - 1];
        const foundIdx = curDoc.blocks.findIndex((b) => b.id === lastSelected);
        if (foundIdx >= 0) {
          insertIdx = foundIdx + 1;
        }
      }
      const nextBlocks = [...curDoc.blocks];
      nextBlocks.splice(insertIdx, 0, ...cloned);
      if (!get().updateDocument({ ...curDoc, blocks: nextBlocks }, true)) return false;
      set({ selectedBlockIds: [cloned[0].id] });
      get().showToast("success", `已插入常用内容「${snippet.title}」`);
      return true;
    },
  };
}
