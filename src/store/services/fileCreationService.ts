import { isNativeSlot, isProjectionMaster, isProtectedWriting, isWritingSnapshot, STALE_WRITING_ERROR, writingContextIssue } from "../../lib/writingPolicy";
import { deepEqual } from "../../lib/style/pointer";
import {
  BUILTIN_STYLE_PRESETS,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import { pdfTextToDocument } from "../../lib/docUtils";
import { astToMarkdown } from "../../lib/markdown";
import {
  normalizeBlocksAgainstProfile,
  reconcileBlockIds,
  serializeBlocksWithLineMap,
} from "../../lib/odxml";
import { getBaseName, getParentDir, joinFsPath, pathsEqual } from "../../lib/pathUtils";
import { normalizeDocumentFields } from "../../lib/templateFields";
import {
  buildTemplateInitialBlocks,
  validateBlocksForTemplatePayload,
} from "../../lib/templatePayload";
import {
  isTauriRuntime,
  readOdFile,
  writeOdFile,
  writeTextFile,
} from "../../lib/tauri";
import type { DocDocument, OdSaveResult } from "../../types/document";
import type {
  AppState,
  StoreGet,
  StoreSet,
  WorkspaceRuntimeContext,
} from "../types";
import { transitionOdAssets } from "./assetManager";
import { cancelAutoSaveTimer } from "./autoSaveController";
import {
  createEmptyExternalDoc,
  createUniqueDocId,
  sameStudioSession,
} from "./documentHelpers";
import { cancelOdRecoveryTimer } from "./odRecoveryStorage";
import { openMultiBody } from "./multiBodySession";
import { storeEvents } from "./storeEvents";
import { normalizeProfileSchema } from "./styleHelpers";

export type FileCreationActions = Pick<
  AppState,
  "createNewDocumentFile" | "writeManagedOdFile" | "importPdfAsEditableOd"
>;

export function createFileCreationActions(
  set: StoreSet,
  get: StoreGet,
  ctx: WorkspaceRuntimeContext
): FileCreationActions {
  return {
  createNewDocumentFile: async (rawName, kind = "od", opts) => {
    const cleanBase = rawName.trim().replace(/[\\/:*?"<>|]/g, "_") || "新文档";
    const isExplicitJson =
      kind === "txt" && cleanBase.toLowerCase().endsWith(".json");
    const ext =
      kind === "od" ? ".od" : kind === "md" ? ".md" : ".txt";
    const fileName =
      isExplicitJson || cleanBase.toLowerCase().endsWith(ext)
        ? cleanBase
        : `${cleanBase}${ext}`;

    const before = get();
    const requestedTplId = opts?.templateId?.trim() || undefined;
    const explicit = opts?.nativeEntry;
    if (explicit && (kind !== "od" || !explicit.id.trim() || explicit.id !== explicit.profile.id ||
        (requestedTplId && requestedTplId !== explicit.id))) {
      before.showToast("error", "所选模板与样式标识不一致，请重新选择模板。");
      return false;
    }
    const ws = opts?.targetDir ?? before.workspacePath;
    const willWriteToDisk = Boolean(ws && isTauriRuntime());
    const requireCleanSource = opts?.requireCleanSource ?? true;
    if (before.activeNativeTemplate?.multiBody?.pending) {
      before.showToast("info", "请先处理当前文档的审阅建议，再新建文档。");
      return false;
    }
    const source = {
      docId: before.document.id,
      path: before.activeFilePath,
      editRevision: before.editRevision,
    };
    const createSwitchSeq = willWriteToDisk ? ++ctx.openSwitchSeq : ctx.openSwitchSeq;

    const verifyReadyToActivateCreatedFile = (
      createdName: string,
      createdOnDisk: boolean
    ): boolean => {
      const latest = get();
      const sameSeq = createSwitchSeq === ctx.openSwitchSeq;
      const sameDoc = latest.document.id === source.docId;
      const samePath =
        source.path === null
          ? latest.activeFilePath === null
          : pathsEqual(latest.activeFilePath, source.path);
      const sameRev = latest.editRevision === source.editRevision;
      const sameSession = (!explicit || sameStudioSession(before, latest)) &&
        before.workspacePath === latest.workspacePath && before.pendingDiff === latest.pendingDiff &&
        before.activeNativeTemplate?.multiBody === latest.activeNativeTemplate?.multiBody;
      const cleanSatisfied =
        !requireCleanSource ||
        (!latest.isDirty &&
          !latest.odCorruptError &&
          !ctx.fileSaveCoordinator.hasPendingOrRunning(latest.activeFilePath));
      if (!sameSeq || !sameDoc || !samePath || !sameRev || !sameSession || !cleanSatisfied) {
        const hasUnsavedOrPending =
          latest.isDirty ||
          Boolean(latest.odCorruptError) ||
          ctx.fileSaveCoordinator.hasPendingOrRunning(latest.activeFilePath);
        get().showToast(
          "info",
          createdOnDisk
            ? hasUnsavedOrPending
              ? `已创建文件 ${createdName}，但当前文档有未保存修改，暂未切换`
              : `已创建文件 ${createdName}，因当前文档状态已变更，暂未切换`
            : hasUnsavedOrPending
            ? "当前文档有未保存修改，请先保存或另存后再新建文档"
            : "当前文档状态已变更，暂未新建文档"
        );
        return false;
      }
      if (!createdOnDisk) {
        ctx.openSwitchSeq += 1;
      }
      cancelAutoSaveTimer();
      cancelOdRecoveryTimer();
      ctx.lastCommittedSave = null;
      return true;
    };

    const allStyles = before.getAllStyles();
    const detachedWriting = !requestedTplId && !explicit && isWritingSnapshot(before.activeNativeTemplate);
    const matchedNativeDotx =
      explicit ??
      (kind === "od" && requestedTplId
        ? before.dotxTemplates.find((d) => d.id === requestedTplId) ?? null
        : kind === "od" && !detachedWriting && before.activeNativeTemplate?.id === before.activeStyleId
        ? before.activeNativeTemplate
        : null);
    const direct = isProjectionMaster(matchedNativeDotx);
    const master = matchedNativeDotx?.sourceKind === "multibody_master" ? matchedNativeDotx : undefined;
    const matchesLibrary = () => {
      const current = get().dotxTemplates.find(entry => entry.id === matchedNativeDotx?.id);
      if (!master) return current?.sourceKind !== "multibody_master";
      return current?.sourceKind === master.sourceKind && current.templateRevision === master.templateRevision &&
        current.shellHash === master.shellHash && master.profile.id === master.id && deepEqual(current.profile, master.profile);
    };
    if (!matchesLibrary() || (requestedTplId && !matchedNativeDotx && !allStyles.some(style => style.id === requestedTplId))) {
      before.showToast("error", "所选模板已移除或变更，请重新选择模板。");
      return false;
    }
    if (direct && (!willWriteToDisk || !matchedNativeDotx.templateRevision?.trim() || !matchedNativeDotx.shellHash?.trim())) {
      before.showToast("error", "请在桌面端打开工作区，并从模板库选择已保存的模板版本。");
      return false;
    }
    if (isWritingSnapshot(matchedNativeDotx)) {
      before.showToast("error", "请从模板库选择原模板，文档内的快照仅供当前文档使用。");
      return false;
    }
    const baseStyle =
      matchedNativeDotx?.profile ??
      (detachedWriting ? BUILTIN_STYLE_PRESETS[0] : undefined) ??
      (requestedTplId ? allStyles.find((s) => s.id === requestedTplId) : undefined) ??
      allStyles.find((s) => s.id === before.activeStyleId) ??
      before.templateSnapshot ??
      BUILTIN_STYLE_PRESETS[0];
    const templateSnap = cloneStyleProfile(master ? master.profile : normalizeProfileSchema(baseStyle));
    const docTitle = cleanBase.replace(/\.(od|md|txt|json)$/i, "");

    const skeletonBlocks = kind === "od" ? matchedNativeDotx?.skeleton?.blocks ?? [] : [];
    const invalidSkeleton = validateBlocksForTemplatePayload(skeletonBlocks, "新建时的初始内容", templateSnap);
    if (invalidSkeleton) {
      get().showToast("error", invalidSkeleton);
      return false;
    }
    const slot = matchedNativeDotx?.slotMeta;
    const newDoc: DocDocument = {
      id: createUniqueDocId("doc"),
      title: docTitle,
      styleProfileId: templateSnap.id,
      updatedAt: new Date().toISOString(),
      // The native creation transaction alone projects direct content and gives
      // each document fresh identities. Never copy a library or preview object.
      blocks: direct ? [] : buildTemplateInitialBlocks({
        title: docTitle,
        profile: templateSnap,
        fullTemplate: kind === "od" && slot !== undefined && slot.kind !== "styleOnly",
        skeletonBlocks,
        purpose: "create",
      }),
    };
    const newDocFields = normalizeDocumentFields(newDoc.fields);

    if (kind === "od") {
      if (ws && isTauriRuntime()) {
        const baseWithoutExt = fileName.replace(/\.od$/i, "");
        const maxAttempts = opts?.autoIncrementOnExists ? 99 : 1;
        const isAlreadyExistsErr = (err: unknown): boolean =>
          /\[ALREADY_EXISTS\]|already exists|文件已存在/i.test(String(err));
        const nativeWriteExtra = matchedNativeDotx
          ? {
              nativeTemplateId: matchedNativeDotx.id,
              nativeShellHash: matchedNativeDotx.shellHash,
              ...(matchedNativeDotx.templateRevision
                ? { nativeTemplateRevision: matchedNativeDotx.templateRevision }
                : {}),
            }
          : {};

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          const candidateName =
            attempt === 1 ? fileName : `${baseWithoutExt} (${attempt}).od`;
          const fullPath = joinFsPath(ws, candidateName);
          let published = false;
          try {
            const saved = await ctx.fileSaveCoordinator.enqueue<OdSaveResult>({
              targetPath: fullPath,
              docId: newDoc.id,
              revision: 0,
              intent: "manual",
              forceWrite: true,
              coalescable: false,
              execute: () => {
                if (master && !matchesLibrary()) throw new Error("模板版本已变更，请重新选择。");
                return writeOdFile(fullPath, newDoc, templateSnap, {}, ws, null, null, {
                  createNew: true,
                  ...(direct ? { directAuthoring: true } : {}),
                  ...nativeWriteExtra,
                });
              },
            });
            published = true;
            await get().refreshFileTree();
            if (master) {
              // Creation has no session. Only a checked read of the file we
              // just published can become the active writing instance.
              const writing = saved.writingTemplate;
              if (!pathsEqual(saved.path, fullPath) || !saved.diskRevision || saved.warnings.length ||
                  writing?.sourceKind !== "multibody_writing" || writing.id !== master.id ||
                  !writing.templateRevision || writing.templateRevision === master.templateRevision ||
                  !deepEqual(writing.profile, templateSnap) || !saved.document.id ||
                  saved.document.id === newDoc.id || saved.document.id === before.document.id) {
                throw new Error("新建结果缺少匹配的独立写作快照。");
              }
              const payload = await readOdFile(saved.path);
              const activated = openMultiBody(set, get, ctx, payload, saved.path, () => {
                if (payload.diskRevision !== saved.diskRevision || payload.docXml !== saved.docXml ||
                    !deepEqual(payload.manifest, saved.manifest) || !deepEqual(payload.document, saved.document) ||
                    !deepEqual(payload.assets, saved.assets) || !deepEqual(payload.nativeTemplate, writing)) {
                  throw new Error("文件已发生变化，请核对新建文档。");
                }
                return verifyReadyToActivateCreatedFile(candidateName, true);
              });
              if (activated) get().showToast("success", `已创建文档 ${candidateName}`);
              return activated;
            }
            if (!verifyReadyToActivateCreatedFile(candidateName, true)) {
              return false;
            }
            const writing = saved.writingTemplate;
            const invalid = writingContextIssue({
              activeFileKind: "od", odManifest: saved.manifest, activeNativeTemplate: writing ?? null,
              odDiskRevision: saved.diskRevision, document: saved.document,
              templateSnapshot: writing?.profile ?? templateSnap, docOverrides: {},
            });
            if (invalid) throw new Error(invalid);
            if (direct && (matchedNativeDotx?.slotMeta?.kind === "bodyTag") !== isNativeSlot(writing)) {
              throw new Error(STALE_WRITING_ERROR);
            }
            if (direct !== Boolean(writing) || (direct && (!isWritingSnapshot(writing) ||
                writing.id !== templateSnap.id || writing.profile.id !== writing.id ||
                !writing.templateRevision || !writing.shellHash || !saved.diskRevision ||
                saved.document.id !== newDoc.id || saved.document.styleProfileId !== writing.id ||
                !saved.document.blocks.length))) {
              throw Error("新建文档缺少匹配的写作快照，未切换当前文档。");
            }
            const activeSnapshot = writing ? cloneStyleProfile(writing.profile) : templateSnap;
            const savedNorm = normalizeBlocksAgainstProfile(
              saved.document.blocks,
              activeSnapshot,
              { migrateLegacyNum: true, writingPolicy: writing?.writingPolicy }
            );
            const reconciled = direct ? savedNorm.blocks : reconcileBlockIds(newDoc.blocks, savedNorm.blocks);
            const savedFields = normalizeDocumentFields(
              saved.document.fields ?? newDoc.fields
            );
            const { fields: _dropFields, ...restSavedDoc } = saved.document;
            const finalSavedDoc: DocDocument = {
              ...restSavedDoc,
              blocks: reconciled,
              ...(savedFields ? { fields: savedFields } : {}),
            };
            const finalSavedXml = serializeBlocksWithLineMap(reconciled, {
              includeIds: Boolean(writing?.writingPolicy),
              profile: activeSnapshot,
              ...(savedFields ? { fields: savedFields } : {}),
            }).xml;
            const historyPatch = ctx.historyManager.clear();
            set((state) => ({
              activeFilePath: saved.path,
              activeFileName: candidateName,
              activeFileKind: "od",
              activeFileDeletedOnDisk: false,
              activeFileSyncUncertain: false,
              document: finalSavedDoc,
              rawText: "",
              activeStyleId: activeSnapshot.id,
              templateSnapshot: activeSnapshot,
              activeNativeTemplate: writing ?? matchedNativeDotx,
              pendingClearDotxOnSave: false,
              docOverrides: {},
              effectiveStyle: activeSnapshot,
              odManifest: saved.manifest,
              odDiskRevision: saved.diskRevision,
              odDocXml: finalSavedXml,
              odAssets: transitionOdAssets(state.odAssets, saved.assets),
              odCorruptError: null,
              pendingOdRecoveryDraft: null,
              templateUpgradeBanner: null,
              lastRenumberRefHits: [],
              pendingDiff: null,
              pendingSwitchNode: null,
              pendingCreateFromTemplate: null,
              selectedBlockIds: [],
              undoStack: historyPatch.undoStack,
              redoStack: historyPatch.redoStack,
              lintReport: null,
              docContentVersion: state.docContentVersion + 1,
              styleVersion: state.styleVersion + 1,
              editRevision: state.editRevision + 1,
              isDirty: false,
            }));
            storeEvents.emit("document:switched", { docKey: saved.path });
            get().showToast("success", `已创建文档 ${candidateName}`);
            return true;
          } catch (e) {
            if (published && master) {
              get().showToast("error", `已创建 ${candidateName}，但未能核对并打开文档：${String(e)}`);
              return false;
            }
            if (!published && attempt < maxAttempts && isAlreadyExistsErr(e)) {
              continue;
            }
            get().showToast("error", `创建 .od 文档失败: ${String(e)}`);
            return false;
          }
        }
        get().showToast("error", "创建 .od 文档失败：同名文档数量超出自动递增上限");
        return false;
      } else {
        if (!verifyReadyToActivateCreatedFile(fileName, false)) {
          return false;
        }
        const canonicalNewXml = serializeBlocksWithLineMap(newDoc.blocks, {
          profile: templateSnap,
          ...(newDocFields ? { fields: newDocFields } : {}),
        }).xml;
        const historyPatch = ctx.historyManager.clear();
        set((state) => ({
          activeFilePath: null,
          activeFileName: fileName,
          activeFileKind: "od",
          activeFileDeletedOnDisk: false,
          activeFileSyncUncertain: false,
          document: newDoc,
          rawText: "",
          activeStyleId: templateSnap.id,
          templateSnapshot: templateSnap,
          activeNativeTemplate: matchedNativeDotx,
          pendingClearDotxOnSave: false,
          docOverrides: {},
          effectiveStyle: templateSnap,
          odManifest: null,
          odDiskRevision: undefined,
          odDocXml: canonicalNewXml,
          odAssets: transitionOdAssets(state.odAssets, null),
          odCorruptError: null,
          pendingOdRecoveryDraft: null,
          templateUpgradeBanner: null,
          lastRenumberRefHits: [],
          pendingDiff: null,
          pendingSwitchNode: null,
          pendingCreateFromTemplate: null,
          selectedBlockIds: [],
          undoStack: historyPatch.undoStack,
          redoStack: historyPatch.redoStack,
          lintReport: null,
          docContentVersion: state.docContentVersion + 1,
          styleVersion: state.styleVersion + 1,
          editRevision: state.editRevision + 1,
          isDirty: false,
        }));
        return true;
      }
    }

    const raw = isExplicitJson
      ? "{}\n"
      : kind === "md"
      ? astToMarkdown(newDoc)
      : `${newDoc.title}\n\n在此开始撰写纯文本内容。\n`;
    const fileDoc = isExplicitJson
      ? createEmptyExternalDoc("json", fileName, templateSnap.id)
      : newDoc;
    const fileOdXml = "";

    if (ws && isTauriRuntime()) {
      const fullPath = joinFsPath(ws, fileName);
      try {
        await ctx.fileSaveCoordinator.enqueue<void>({
          targetPath: fullPath,
          docId: fileDoc.id,
          revision: 0,
          intent: "manual",
          forceWrite: true,
          coalescable: false,
          execute: () => writeTextFile(fullPath, raw, { createNew: true }),
        });
        await get().refreshFileTree();
        if (!verifyReadyToActivateCreatedFile(fileName, true)) {
          return false;
        }
        const historyPatch = ctx.historyManager.clear();
        set((state) => ({
          activeFilePath: fullPath,
          activeFileName: fileName,
          activeFileKind: kind,
          activeFileDeletedOnDisk: false,
          activeFileSyncUncertain: false,
          document: fileDoc,
          ...(detachedWriting ? { activeNativeTemplate: null } : {}),
          rawText: raw,
          viewMode: kind === "txt" ? "source" : state.viewMode,
          activeStyleId: templateSnap.id,
          templateSnapshot: templateSnap,
          docOverrides: {},
          effectiveStyle: templateSnap,
          odManifest: null,
          odDiskRevision: undefined,
          odDocXml: fileOdXml,
          odAssets: transitionOdAssets(state.odAssets, null),
          odCorruptError: null,
          pendingOdRecoveryDraft: null,
          templateUpgradeBanner: null,
          lastRenumberRefHits: [],
          pendingDiff: null,
          pendingSwitchNode: null,
          pendingCreateFromTemplate: null,
          selectedBlockIds: [],
          undoStack: historyPatch.undoStack,
          redoStack: historyPatch.redoStack,
          lintReport: null,
          docContentVersion: state.docContentVersion + 1,
          styleVersion: state.styleVersion + 1,
          editRevision: state.editRevision + 1,
          isDirty: false,
        }));
        storeEvents.emit("document:switched", { docKey: fullPath });
        get().showToast("success", `已创建文件 ${fileName}`);
        return true;
      } catch (e) {
        get().showToast("error", `创建文件失败: ${String(e)}`);
        return false;
      }
    } else {
      if (!verifyReadyToActivateCreatedFile(fileName, false)) {
        return false;
      }
      const historyPatch = ctx.historyManager.clear();
      set((state) => ({
        activeFilePath: null,
        activeFileName: fileName,
        activeFileKind: kind,
        activeFileDeletedOnDisk: false,
        activeFileSyncUncertain: false,
        document: fileDoc,
        ...(detachedWriting ? { activeNativeTemplate: null } : {}),
        rawText: raw,
        viewMode: kind === "txt" ? "source" : state.viewMode,
        activeStyleId: templateSnap.id,
        templateSnapshot: templateSnap,
        docOverrides: {},
        effectiveStyle: templateSnap,
        odManifest: null,
        odDiskRevision: undefined,
        odDocXml: fileOdXml,
        odAssets: transitionOdAssets(state.odAssets, null),
        odCorruptError: null,
        pendingOdRecoveryDraft: null,
        templateUpgradeBanner: null,
        lastRenumberRefHits: [],
        pendingDiff: null,
        pendingSwitchNode: null,
        pendingCreateFromTemplate: null,
        selectedBlockIds: [],
        undoStack: historyPatch.undoStack,
        redoStack: historyPatch.redoStack,
        lintReport: null,
        docContentVersion: state.docContentVersion + 1,
        styleVersion: state.styleVersion + 1,
        editRevision: state.editRevision + 1,
        isDirty: false,
      }));
      return true;
    }
  },

  writeManagedOdFile: async ({
    targetPath,
    doc,
    templateSnapshot,
    docOverrides,
    workspaceRoot,
    createNew,
  }) => {
    const current = get();
    if (isProtectedWriting(current) && current.document.id === doc.id) throw new Error(STALE_WRITING_ERROR);
    return ctx.fileSaveCoordinator.enqueue<OdSaveResult>({
      targetPath,
      docId: doc.id,
      revision: 0,
      intent: "manual",
      forceWrite: true,
      coalescable: false,
      execute: () =>
        writeOdFile(
          targetPath,
          doc,
          templateSnapshot,
          docOverrides ?? {},
          workspaceRoot ?? null,
          null,
          null,
          createNew ? { createNew: true } : undefined
        ),
    });
  },

  importPdfAsEditableOd: async ({ filePath, fileName, rawText }) => {
    try {
      const state = get();
      const detached = isWritingSnapshot(state.activeNativeTemplate);
      const activeStyle = detached ? cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]) : state.effectiveStyle;
      const rawDoc = pdfTextToDocument(
        rawText,
        fileName,
        activeStyle.id,
        createUniqueDocId("doc-pdf")
      );
      const norm = normalizeBlocksAgainstProfile(rawDoc.blocks, activeStyle, {
        migrateLegacyNum: true,
      });
      const nextDoc: DocDocument = {
        ...rawDoc,
        blocks: norm.blocks,
      };
      const baseName = fileName.replace(/\.pdf$/i, "") || "导入PDF文档";
      const targetName = `${baseName}_导入.od`;

      const parentDir = getParentDir(filePath);
      const baseDir = state.workspacePath || parentDir;

      if (baseDir && isTauriRuntime()) {
        const targetPath = joinFsPath(baseDir, targetName);
        const saved = await get().writeManagedOdFile({
          targetPath,
          doc: nextDoc,
          templateSnapshot: detached ? activeStyle : state.templateSnapshot,
          docOverrides: detached ? {} : state.docOverrides,
          workspaceRoot: state.workspacePath,
        });
        await get().refreshFileTree();
        const outName = getBaseName(saved.path) || targetName;
        await get().openFileNode({
          name: outName,
          path: saved.path,
          relativePath: outName,
          isDir: false,
          kind: "od",
        });
        get().showToast("success", `已导入 PDF 为可编辑文档 ${outName}`);
        return true;
      }

      cancelAutoSaveTimer();
      cancelOdRecoveryTimer();
      const nextFields = normalizeDocumentFields(nextDoc.fields);
      const canonicalXml = serializeBlocksWithLineMap(nextDoc.blocks, {
        profile: activeStyle,
        ...(nextFields ? { fields: nextFields } : {}),
      }).xml;
      const historyPatch = ctx.historyManager.clear();
      set((prev) => ({
        activeFilePath: null,
        activeFileName: targetName,
        activeFileKind: "od",
        activeFileDeletedOnDisk: false,
        activeFileSyncUncertain: false,
        document: nextDoc,
        ...(detached ? {
          activeNativeTemplate: null, activeStyleId: activeStyle.id, templateSnapshot: activeStyle,
          effectiveStyle: activeStyle, docOverrides: {}, pendingClearDotxOnSave: false,
        } : {}),
        rawText: "",
        odManifest: null,
        odDiskRevision: undefined,
        odDocXml: canonicalXml,
        odAssets: transitionOdAssets(prev.odAssets, null),
        odCorruptError: null,
        pendingOdRecoveryDraft: null,
        pendingDiff: null,
        undoStack: historyPatch.undoStack,
        redoStack: historyPatch.redoStack,
        docContentVersion: prev.docContentVersion + 1,
        editRevision: prev.editRevision + 1,
        isDirty: true,
      }));
      get().showToast("success", "已将 PDF 文本转换为可编辑文档");
      return true;
    } catch (e) {
      get().showToast("error", `导入 PDF 失败: ${String(e)}`);
      return false;
    }
  },
  };
}
