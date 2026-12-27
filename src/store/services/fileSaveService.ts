import { buildAssetsCacheKey } from "../../lib/odPreviewController";
import { deepEqual } from "../../lib/style/pointer";
import {
  FIXED_STYLE_ERROR, isMultiBodyWriting, isNativeSlot, isProjectionMaster, isProtectedWriting, isWritingSnapshot,
  STALE_WRITING_ERROR, writingChangeIssue, writingContextIssue,
} from "../../lib/writingPolicy";
import {
  normalizeBlocksAgainstProfile,
  reconcileBlockIds,
  serializeBlocksWithLineMap,
} from "../../lib/odxml";
import { getBaseName, pathsEqual, resolveExportOutputPath } from "../../lib/pathUtils";
import { normalizeDocumentFields } from "../../lib/templateFields";
import { documentLayoutIssue } from "../../lib/style/paragraphLayouts";
import {
  isTauriRuntime,
  pickSaveOdPath,
  writeOdFile,
  writeTextFile,
} from "../../lib/tauri";
import {
  canExecuteQueuedAutoSave,
  evaluateSaveCommit,
  type SaveWriteIntent,
} from "../../lib/workspace";
import type { DocDocument, OdSaveResult } from "../../types/document";
import type {
  AppState,
  StoreGet,
  StoreSet,
  WorkspaceRuntimeContext,
} from "../types";
import {
  collectLiveDocumentBlockLists,
  reconcileSavedOdAssets,
} from "./assetManager";
import {
  cancelAutoSaveTimer,
  scheduleAutoSaveIfNeeded,
} from "./autoSaveController";
import {
  cancelOdRecoveryTimer,
  clearOdRecoveryDraft,
  updateOdRecoveryTimerPath,
} from "./odRecoveryStorage";
import { storeEvents } from "./storeEvents";
import { saveMultiBody } from "./multiBodySession";

export type FileSaveActions = Pick<AppState, "saveActiveFile">;

function savedRevisionPatch(
  saved: OdSaveResult,
  written: AppState,
  latest: AppState
): Pick<AppState, "odDiskRevision"> & Partial<Pick<AppState, "activeNativeTemplate">> {
  const current = latest.activeNativeTemplate;
  const projected = saved.writingTemplate;
  const source = written.activeNativeTemplate;
  const invalid = writingContextIssue({
    ...written, document: saved.document, odManifest: saved.manifest,
    activeNativeTemplate: projected ?? null, odDiskRevision: saved.diskRevision,
  }) ?? writingChangeIssue(written, saved.document);
  if (invalid) throw new Error(invalid);
  if (isWritingSnapshot(source) && source.id === written.templateSnapshot.id) {
    if (projected?.sourceKind !== source.sourceKind || projected.id !== source.id ||
        projected.profile.id !== source.id || !projected.templateRevision ||
        !projected.shellHash || !saved.diskRevision) {
      throw Error("保存结果缺少文档对应的写作快照，请重新打开文档。");
    }
    if ((source.writingPolicy || isNativeSlot(source)) && (!deepEqual(source.writingPolicy, projected.writingPolicy) ||
        !deepEqual(source.slotMeta, projected.slotMeta) ||
        projected.templateRevision !== source.templateRevision || projected.shellHash !== source.shellHash)) {
      throw new Error(STALE_WRITING_ERROR);
    }
    if (current?.sourceKind === source.sourceKind && current.id === source.id &&
        current.templateRevision === source.templateRevision) {
      return {
        odDiskRevision: saved.diskRevision,
        activeNativeTemplate: current === source ? projected : {
          ...current, templateRevision: projected.templateRevision, shellHash: projected.shellHash,
        },
      };
    }
  }
  return { odDiskRevision: saved.diskRevision };
}

function nativeSaveOptions(
  state: AppState,
  templateId: string
): Parameters<typeof writeOdFile>[7] {
  // Saves may adopt a newer revision while queued. Check the actual revision being written.
  const issue = writingContextIssue(state) ?? documentLayoutIssue(state.document.blocks, state.effectiveStyle);
  if (issue) throw new Error(issue);
  if (isProtectedWriting(state) && (state.activeFileDeletedOnDisk || !state.activeFilePath)) {
    throw new Error("[OD_PROTECTED] 找不到已核验的源文件，请先恢复原文件后再保存。");
  }
  if (isProtectedWriting(state) && (state.pendingClearDotxOnSave || !deepEqual(state.effectiveStyle, state.templateSnapshot))) {
    throw new Error(FIXED_STYLE_ERROR);
  }
  const expectedDiskRevision = state.activeFilePath && !state.activeFileDeletedOnDisk
    ? state.odDiskRevision : undefined;
  const active = state.activeNativeTemplate;
  if (active?.id !== templateId) {
    if (!state.pendingClearDotxOnSave && !expectedDiskRevision) return undefined;
    return {
      ...(expectedDiskRevision ? { expectedDiskRevision } : {}),
      ...(state.pendingClearDotxOnSave ? { nativeTemplateId: "" } : {}),
    };
  }
  if (isProjectionMaster(active) ||
      (isWritingSnapshot(active) && !active.templateRevision)) {
    throw new Error("缺少已核验的文档模板快照，请重新打开文档。");
  }
  const choice = active.writingPolicy ? undefined : active.doubleNumbering?.recommendedChoice;
  return {
    nativeTemplateId: active.id,
    nativeShellHash: active.shellHash,
    ...(expectedDiskRevision ? { expectedDiskRevision } : {}),
    ...(isWritingSnapshot(active) ? { nativeTemplateRevision: active.templateRevision } : {}),
    ...(choice === "native" || choice === "suppress"
      ? { nativeHeadingNumberingMode: choice }
      : {}),
  };
}

export function createFileSaveActions(
  set: StoreSet,
  get: StoreGet,
  ctx: WorkspaceRuntimeContext
): FileSaveActions {
  return {
  saveActiveFile: async (opts) => {
    cancelAutoSaveTimer();
    const silent = Boolean(opts?.silent);
    const intent: SaveWriteIntent = opts?.intent ?? "manual";
    const stateAtStart = get();
    if (isMultiBodyWriting(stateAtStart)) {
      return saveMultiBody(set, get, ctx, intent, Boolean(opts?.saveAs));
    }
    if (opts?.saveAs) return false;
    const wasDeletedOnDisk = stateAtStart.activeFileDeletedOnDisk;
    const saveRevision = stateAtStart.editRevision;
    const {
      activeFilePath,
      activeFileKind,
      document,
      rawText,
      templateSnapshot,
      docOverrides,
      workspacePath,
      odCorruptError,
      odAssets,
    } = stateAtStart;

    if (activeFileKind === "od" && odCorruptError) {
      get().flushOdRecoveryDraft();
      if (!silent) {
        get().showToast(
          "info",
          "doc.xml 尚有语法错误，暂无法写入 .od；已将当前源码保存为本地恢复草稿，修复语法后即可正式保存"
        );
      }
      return false;
    }

    if (activeFileKind === "od") {
      const issue = documentLayoutIssue(document.blocks, stateAtStart.effectiveStyle);
      if (issue) {
        if (!silent) get().showToast("error", `无法保存：${issue}`);
        return false;
      }
    }

    if (!isTauriRuntime()) {
      if (!silent) {
        await get().exportActiveDocx();
      }
      return false;
    }

    if (!activeFilePath) {
      if (silent || intent === "auto") return false;
      if (activeFileKind === "od") {
        const candidate = resolveExportOutputPath(
          undefined,
          workspacePath,
          `${document.title || "未命名文档"}.od`
        );
        const savePath = await pickSaveOdPath(candidate.path);
        if (!savePath) return false;

        // Re-check document identity & corrupt state after modal picker resolves
        const afterPick = get();
        if (
          afterPick.document.id !== document.id ||
          afterPick.activeFilePath !== null ||
          afterPick.activeFileKind !== "od"
        ) {
          return false;
        }
        if (afterPick.odCorruptError) {
          get().flushOdRecoveryDraft();
          get().showToast(
            "info",
            "doc.xml 尚有语法错误，暂无法写入 .od；已将当前源码保存为本地恢复草稿，修复语法后即可正式保存"
          );
          return false;
        }

        const initialDoc = afterPick.document;
        const initialRev = afterPick.editRevision;
        const initialTemplate = afterPick.templateSnapshot;
        const initialOverrides = afterPick.docOverrides;
        const initialWs = afterPick.workspacePath;
        const initialAssets = afterPick.odAssets;

        const res = await ctx.fileSaveCoordinator.enqueue<{
          ok: boolean;
          fileName?: string;
        }>({
          targetPath: savePath,
          docId: initialDoc.id,
          revision: initialRev,
          intent: "manual",
          forceWrite: true,
          execute: async () => {
            const beforeWrite = get();
            const canUpgrade =
              beforeWrite.activeFilePath === null &&
              beforeWrite.activeFileKind === "od" &&
              beforeWrite.document.id === initialDoc.id &&
              !beforeWrite.odCorruptError &&
              beforeWrite.editRevision >= initialRev;

            const writeDoc = canUpgrade ? beforeWrite.document : initialDoc;
            const writeRev = canUpgrade ? beforeWrite.editRevision : initialRev;
            const writeTemplate = canUpgrade
              ? beforeWrite.templateSnapshot
              : initialTemplate;
            const writeOverrides = canUpgrade
              ? beforeWrite.docOverrides
              : initialOverrides;
            const writeWs = canUpgrade ? beforeWrite.workspacePath : initialWs;
            const writeAssets = canUpgrade ? beforeWrite.odAssets : initialAssets;

            try {
              const written = canUpgrade ? beforeWrite : afterPick;
              const writeOpts = nativeSaveOptions(written, writeTemplate.id);
              const saved = await writeOdFile(
                savePath,
                writeDoc,
                writeTemplate,
                writeOverrides,
                writeWs,
                null,
                writeAssets,
                ...(writeOpts ? [writeOpts] : [])
              );
              const fileName = getBaseName(saved.path);
              const latest = get();
              const revisionPatch = savedRevisionPatch(saved, written, latest);
              const commit = evaluateSaveCommit(
                {
                  targetPath: saved.path,
                  docId: writeDoc.id,
                  editRevision: writeRev,
                  isSaveAs: true,
                },
                {
                  activeFilePath: latest.activeFilePath,
                  activeFileKind: latest.activeFileKind,
                  docId: latest.document.id,
                  editRevision: latest.editRevision,
                  odCorruptError: latest.odCorruptError,
                }
              );

              if (commit.canClearRecoveryDraft) {
                cancelOdRecoveryTimer();
                void clearOdRecoveryDraft(null, writeDoc.id);
                void clearOdRecoveryDraft(saved.path, saved.document.id);
              }

              if (commit.canBindSaveAsPath) {
                if (commit.canClearDirtyAndDeleted) {
                  const activeStyle = latest.getActiveStyle();
                  const norm = normalizeBlocksAgainstProfile(
                    saved.document.blocks,
                    activeStyle,
                    { migrateLegacyNum: true }
                  );
                  const reconciled = reconcileBlockIds(
                    writeDoc.blocks,
                    norm.blocks
                  );
                  const fields = normalizeDocumentFields(
                    saved.document.fields ?? writeDoc.fields
                  );
                  const { fields: _dropFields, ...restSavedDoc } = saved.document;
                  const nextDoc: DocDocument = {
                    ...restSavedDoc,
                    blocks: reconciled,
                    ...(fields ? { fields } : {}),
                  };
                  const nextXml = serializeBlocksWithLineMap(reconciled, {
                    profile: activeStyle,
                    ...(fields ? { fields } : {}),
                  }).xml;

                  set((state) => ({
                    activeFilePath: saved.path,
                    activeFileName: fileName,
                    activeFileDeletedOnDisk: false,
                    activeFileSyncUncertain: false,
                    document: nextDoc,
                    odManifest: saved.manifest,
                    ...revisionPatch,
                    odDocXml: nextXml,
                    odAssets: reconcileSavedOdAssets(
                      state.odAssets,
                      saved.assets,
                      false,
                      collectLiveDocumentBlockLists(state, nextDoc.blocks)
                    ),
                    odCorruptError: null,
                    pendingOdRecoveryDraft: null,
                    pendingClearDotxOnSave: false,
                    docContentVersion: state.docContentVersion + 1,
                    isDirty: false,
                    lastSavedAt: new Date().toISOString(),
                  }));
                  ctx.lastCommittedSave = {
                    docId: writeDoc.id,
                    path: saved.path,
                    revision: writeRev,
                  };
                } else {
                  // Same document continued editing while Save As was in flight:
                  // bind path and EXPLICITLY mark isDirty: true (committed revision < latest editRevision),
                  // keeping corrupt state & recovery timer/drafts intact (retargeted to new path).
                  updateOdRecoveryTimerPath(writeDoc.id, saved.path);
                  set({
                    activeFilePath: saved.path,
                    activeFileName: fileName,
                    activeFileDeletedOnDisk: false,
                    activeFileSyncUncertain: false,
                    odManifest: saved.manifest,
                    ...revisionPatch,
                    odAssets: reconcileSavedOdAssets(
                      latest.odAssets,
                      saved.assets,
                      true
                    ),
                    isDirty: true,
                    lastSavedAt: new Date().toISOString(),
                  });
                  scheduleAutoSaveIfNeeded(get);
                }
                storeEvents.emit("document:switched", { docKey: saved.path });
              }

              return { ok: true, fileName };
            } catch (e) {
              get().showToast("error", `保存 .od 失败: ${String(e)}`);
              return { ok: false };
            }
          },
        });

        if (!res.ok) return false;
        await get().refreshFileTree();
        get().showToast("success", `已保存 ${res.fileName ?? ""}`);
        return true;
      }
      const exported = await get().exportActiveDocx();
      return Boolean(exported);
    }

    if (activeFileKind === "docx" || activeFileKind === "pdf") {
      if (!silent) {
        get().showToast("info", "只读文件不支持覆盖保存，请使用导出或转换为 .od 功能");
      }
      return false;
    }

    if (
      intent === "auto" &&
      !canExecuteQueuedAutoSave(
        {
          ...stateAtStart,
          docId: document.id,
          isTauri: isTauriRuntime(),
        },
        {
          targetPath: activeFilePath,
          docId: document.id,
          kind: activeFileKind,
        }
      )
    ) {
      return false;
    }

    if (activeFileKind === "od") {
      const targetPath = activeFilePath;
      const initialDoc = document;
      const initialRev = saveRevision;
      const initialTemplate = templateSnapshot;
      const initialOverrides = docOverrides;
      const initialWs = workspacePath;
      const initialAssets = odAssets;
      const initialDeleted = wasDeletedOnDisk;

      const res = await ctx.fileSaveCoordinator.enqueue<{
        ok: boolean;
        warnings?: string[];
        shouldRefreshTree?: boolean;
      }>({
        targetPath,
        docId: initialDoc.id,
        revision: initialRev,
        intent,
        forceWrite: intent === "manual" && initialDeleted,
        beforeExecute:
          intent === "auto"
            ? () => {
                const now = get();
                const allowed = canExecuteQueuedAutoSave(
                  {
                    ...now,
                    docId: now.document.id,
                    isTauri: isTauriRuntime(),
                  },
                  {
                    targetPath,
                    docId: initialDoc.id,
                    kind: "od",
                  }
                );
                return allowed
                  ? { allow: true }
                  : { allow: false, result: { ok: false } };
              }
            : undefined,
        execute: async () => {
          const beforeWrite = get();
          const canUpgrade =
            beforeWrite.activeFilePath !== null &&
            pathsEqual(beforeWrite.activeFilePath, targetPath) &&
            beforeWrite.activeFileKind === "od" &&
            beforeWrite.document.id === initialDoc.id &&
            !beforeWrite.odCorruptError &&
            beforeWrite.editRevision >= initialRev;

          const writeDoc = canUpgrade ? beforeWrite.document : initialDoc;
          const writeRev = canUpgrade ? beforeWrite.editRevision : initialRev;
          const writeTemplate = canUpgrade
            ? beforeWrite.templateSnapshot
            : initialTemplate;
          const writeOverrides = canUpgrade
            ? beforeWrite.docOverrides
            : initialOverrides;
          const writeWs = canUpgrade ? beforeWrite.workspacePath : initialWs;
          const writeAssets = canUpgrade ? beforeWrite.odAssets : initialAssets;
          const writeWasDeleted =
            initialDeleted || (canUpgrade && beforeWrite.activeFileDeletedOnDisk);

          try {
            if (isProtectedWriting(stateAtStart) && (!canUpgrade ||
                stateAtStart.activeNativeTemplate?.templateRevision !== beforeWrite.activeNativeTemplate?.templateRevision)) {
              throw new Error(STALE_WRITING_ERROR);
            }
            const written = canUpgrade ? beforeWrite : stateAtStart;
            const writeOpts = nativeSaveOptions(written, writeTemplate.id);
            const saved = await writeOdFile(
              targetPath,
              writeDoc,
              writeTemplate,
              writeOverrides,
              writeWs,
              written.activeFileDeletedOnDisk ? null : targetPath,
              writeAssets,
              ...(writeOpts ? [writeOpts] : [])
            );

            const latest = get();
            const revisionPatch = savedRevisionPatch(saved, written, latest);
            const commit = evaluateSaveCommit(
              {
                targetPath,
                docId: writeDoc.id,
                editRevision: writeRev,
              },
              {
                activeFilePath: latest.activeFilePath,
                activeFileKind: latest.activeFileKind,
                docId: latest.document.id,
                editRevision: latest.editRevision,
                odCorruptError: latest.odCorruptError,
              }
            );
            const autoBlockedDuringWrite =
              intent === "auto" &&
              (latest.activeFileDeletedOnDisk ||
                latest.activeFileSyncUncertain);

            if (commit.canClearRecoveryDraft && !autoBlockedDuringWrite) {
              cancelOdRecoveryTimer();
              void clearOdRecoveryDraft(targetPath, writeDoc.id);
            }

            if (commit.canClearDirtyAndDeleted && !autoBlockedDuringWrite) {
              const assetsUnchanged =
                (saved.assetsWritten === 0 && saved.assetsRemoved === 0) ||
                buildAssetsCacheKey(saved.assets) ===
                  buildAssetsCacheKey(latest.odAssets);
              if (saved.docXml === latest.odDocXml && assetsUnchanged) {
                set({
                  odManifest: saved.manifest,
                  ...revisionPatch,
                  odCorruptError: null,
                  pendingOdRecoveryDraft: null,
                  activeFileDeletedOnDisk: false,
                  activeFileSyncUncertain: false,
                  pendingClearDotxOnSave: false,
                  isDirty: false,
                  lastSavedAt: new Date().toISOString(),
                });
              } else {
                const latestStyle = latest.getActiveStyle();
                const norm = normalizeBlocksAgainstProfile(
                  saved.document.blocks,
                  latestStyle,
                  { migrateLegacyNum: true, writingPolicy: saved.writingTemplate?.writingPolicy }
                );
                const reconciled = saved.writingTemplate?.writingPolicy ? norm.blocks : reconcileBlockIds(
                  latest.document.blocks,
                  norm.blocks
                );
                const fields = normalizeDocumentFields(saved.document.fields);
                const { fields: _dropFields, ...restSavedDoc } = saved.document;
                const nextXml =
                  saved.docXml === latest.odDocXml
                    ? latest.odDocXml
                    : serializeBlocksWithLineMap(reconciled, {
                        includeIds: Boolean(saved.writingTemplate?.writingPolicy),
                        profile: latestStyle,
                        ...(fields ? { fields } : {}),
                      }).xml;
                const nextDoc: DocDocument =
                  saved.docXml === latest.odDocXml
                    ? latest.document
                    : {
                        ...restSavedDoc,
                        blocks: reconciled,
                        ...(fields ? { fields } : {}),
                      };
                const nextAssets = reconcileSavedOdAssets(
                  latest.odAssets,
                  saved.assets,
                  false,
                  collectLiveDocumentBlockLists(latest, nextDoc.blocks)
                );
                const contentChanged =
                  nextXml !== latest.odDocXml || nextAssets !== latest.odAssets;
                set({
                  document: nextDoc,
                  odManifest: saved.manifest,
                  ...revisionPatch,
                  odDocXml: nextXml,
                  odAssets: nextAssets,
                  odCorruptError: null,
                  pendingOdRecoveryDraft: null,
                  activeFileDeletedOnDisk: false,
                  activeFileSyncUncertain: false,
                  pendingClearDotxOnSave: false,
                  isDirty: false,
                  lastSavedAt: new Date().toISOString(),
                  ...(contentChanged
                    ? { docContentVersion: latest.docContentVersion + 1 }
                    : {}),
                });
              }
              ctx.lastCommittedSave = {
                docId: writeDoc.id,
                path: targetPath,
                revision: writeRev,
              };
            } else if (commit.sameDocument && commit.sameActiveFile) {
              // User continued editing the same document while save was in flight
              // (or deletion/uncertainty tripped during an auto-save):
              // preserve isDirty: true, activeFileDeletedOnDisk, activeFileSyncUncertain,
              // pendingOdRecoveryDraft & active recovery timer/drafts!
              set({
                odManifest: saved.manifest,
                ...revisionPatch,
                odAssets: reconcileSavedOdAssets(
                  latest.odAssets,
                  saved.assets,
                  true
                ),
                isDirty: true,
                lastSavedAt: new Date().toISOString(),
              });
              scheduleAutoSaveIfNeeded(get);
            }

            return {
              ok: true,
              warnings: saved.warnings,
              shouldRefreshTree:
                writeWasDeleted &&
                ((commit.canClearDirtyAndDeleted && !autoBlockedDuringWrite) ||
                  !commit.sameActiveFile),
            };
          } catch (e) {
            get().showToast("error", `保存 .od 失败: ${String(e)}`);
            return { ok: false };
          }
        },
      });

      if (!res.ok) return false;
      if (res.shouldRefreshTree) {
        await get().refreshFileTree();
      }
      if (!silent) {
        if (res.warnings && res.warnings.length > 0) {
          get().showToast(
            "info",
            `已保存 ${get().activeFileName}（提示：${res.warnings[0]}）`
          );
        } else {
          get().showToast("success", `已保存 ${get().activeFileName}`);
        }
      }
      return true;
    }

    const targetPath = activeFilePath;
    const initialDocId = document.id;
    const initialKind = activeFileKind;
    const initialRev = saveRevision;
    const initialRawText = rawText;
    const initialDeleted = wasDeletedOnDisk;

    const textRes = await ctx.fileSaveCoordinator.enqueue<{
      ok: boolean;
      shouldRefreshTree?: boolean;
    }>({
      targetPath,
      docId: initialDocId,
      revision: initialRev,
      intent,
      forceWrite: intent === "manual" && initialDeleted,
      beforeExecute:
        intent === "auto"
          ? () => {
              const now = get();
              const allowed = canExecuteQueuedAutoSave(
                {
                  ...now,
                  docId: now.document.id,
                  isTauri: isTauriRuntime(),
                },
                {
                  targetPath,
                  docId: initialDocId,
                  kind: initialKind,
                }
              );
              return allowed
                ? { allow: true }
                : { allow: false, result: { ok: false } };
            }
          : undefined,
      execute: async () => {
        const beforeWrite = get();
        const canUpgrade =
          beforeWrite.activeFilePath !== null &&
          pathsEqual(beforeWrite.activeFilePath, targetPath) &&
          beforeWrite.activeFileKind === initialKind &&
          beforeWrite.document.id === initialDocId &&
          beforeWrite.editRevision >= initialRev;

        const writeRawText = canUpgrade ? beforeWrite.rawText : initialRawText;
        const writeRev = canUpgrade ? beforeWrite.editRevision : initialRev;
        const writeWasDeleted =
          initialDeleted || (canUpgrade && beforeWrite.activeFileDeletedOnDisk);

        try {
          await writeTextFile(targetPath, writeRawText);
          const latest = get();
          const commit = evaluateSaveCommit(
            {
              targetPath,
              docId: initialDocId,
              editRevision: writeRev,
            },
            {
              activeFilePath: latest.activeFilePath,
              activeFileKind: latest.activeFileKind,
              docId: latest.document.id,
              editRevision: latest.editRevision,
              odCorruptError: latest.odCorruptError,
            }
          );
          const autoBlockedDuringWrite =
            intent === "auto" &&
            (latest.activeFileDeletedOnDisk || latest.activeFileSyncUncertain);

          if (commit.canClearDirtyAndDeleted && !autoBlockedDuringWrite) {
            set({
              isDirty: false,
              activeFileDeletedOnDisk: false,
              activeFileSyncUncertain: false,
              lastSavedAt: new Date().toISOString(),
            });
            ctx.lastCommittedSave = {
              docId: initialDocId,
              path: targetPath,
              revision: writeRev,
            };
          } else if (commit.sameDocument && commit.sameActiveFile) {
            set({
              isDirty: true,
              lastSavedAt: new Date().toISOString(),
            });
            scheduleAutoSaveIfNeeded(get);
          }
          return {
            ok: true,
            shouldRefreshTree:
              writeWasDeleted &&
              ((commit.canClearDirtyAndDeleted && !autoBlockedDuringWrite) ||
                !commit.sameActiveFile),
          };
        } catch (e) {
          get().showToast("error", `保存失败: ${String(e)}`);
          return { ok: false };
        }
      },
    });

    if (!textRes.ok) return false;
    if (textRes.shouldRefreshTree) {
      await get().refreshFileTree();
    }
    if (!silent) {
      get().showToast("success", `已保存 ${get().activeFileName}`);
    }
    return true;
  },
  };
}
