import {
  BUILTIN_STYLE_PRESETS,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import { astToMarkdown } from "../../lib/markdownCodec";
import {
  normalizeBlocksAgainstProfile,
  reconcileBlockIds,
  serializeBlocksWithLineMap,
} from "../../lib/odXmlCodec";
import { getBaseName, getParentDir, joinFsPath, pathsEqual } from "../../lib/pathUtils";
import {
  isTauriRuntime,
  writeOdFile,
  writeTextFile,
} from "../../lib/tauriBridge";
import type { DocBlock, DocDocument, OdSaveResult } from "../../types/document";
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
} from "./documentHelpers";
import { cancelOdRecoveryTimer } from "./odRecoveryStorage";
import { storeEvents } from "./storeEvents";
import { normalizeProfileSchema } from "./styleHelpers";

export type FileCreationActions = Pick<
  AppState,
  "createNewDocumentFile" | "writeManagedOdFile" | "importPdfAsEditableOd"
>;

const PDF_PAGE_MARKER_RE = /^---\s*第\s*(\d+)\s*页\s*---\s*$/;

function pdfTextToDocument(
  rawText: string,
  fileName: string,
  styleProfileId: string
): DocDocument {
  const baseName = fileName.replace(/\.pdf$/i, "") || "导入PDF文档";
  const normalized = rawText.replace(/\r\n/g, "\n");
  const pages: string[] = [];
  if (normalized.trim()) {
    const lines = normalized.split("\n");
    let buffer: string[] = [];
    let sawMarker = false;
    for (const line of lines) {
      if (PDF_PAGE_MARKER_RE.test(line.trim())) {
        if (sawMarker || buffer.some((l) => l.trim().length > 0)) {
          pages.push(buffer.join("\n").trim());
        }
        sawMarker = true;
        buffer = [];
      } else {
        buffer.push(line);
      }
    }
    if (sawMarker || buffer.some((l) => l.trim().length > 0)) {
      pages.push(buffer.join("\n").trim());
    }
  }

  const blocks: DocBlock[] = [
    {
      type: "title",
      id: `pdf-title-${Date.now().toString(36)}`,
      text: baseName,
    },
  ];

  let pSeq = 0;
  for (const pageText of pages) {
    const rawParas = pageText
      .split(/\n{2,}/)
      .map((chunk) => chunk.replace(/\s*\n\s*/g, " ").trim())
      .filter((chunk) => chunk.length > 0);
    const paragraphs =
      rawParas.length > 0
        ? rawParas
        : pageText
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean);
    for (const para of paragraphs) {
      pSeq += 1;
      blocks.push({
        type: "paragraph",
        id: `pdf-p-${pSeq}`,
        runs: [{ text: para }],
      });
    }
  }

  if (blocks.length === 1) {
    blocks.push({
      type: "paragraph",
      id: "pdf-p-empty",
      runs: [{ text: rawText.trim() || "（未能从 PDF 提取到文本段落）" }],
    });
  }

  return {
    id: createUniqueDocId("doc-pdf"),
    title: baseName,
    styleProfileId,
    updatedAt: new Date().toISOString(),
    blocks,
  };
}

export function createFileCreationActions(
  set: StoreSet,
  get: StoreGet,
  ctx: WorkspaceRuntimeContext
): FileCreationActions {
  return {
  createNewDocumentFile: async (rawName, kind = "od") => {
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
    const ws = before.workspacePath;
    const willWriteToDisk = Boolean(ws && isTauriRuntime());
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
      const cleanSatisfied =
        !latest.isDirty &&
        !latest.odCorruptError &&
        !ctx.fileSaveCoordinator.hasPendingOrRunning(latest.activeFilePath);
      if (!sameSeq || !sameDoc || !samePath || !sameRev || !cleanSatisfied) {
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
    const baseStyle =
      allStyles.find((s) => s.id === before.activeStyleId) ??
      before.templateSnapshot ??
      BUILTIN_STYLE_PRESETS[0];
    const templateSnap = cloneStyleProfile(normalizeProfileSchema(baseStyle));
    const docTitle = cleanBase.replace(/\.(od|md|txt|json)$/i, "");

    const rawNewDoc: DocDocument = {
      id: createUniqueDocId("doc"),
      title: docTitle,
      styleProfileId: templateSnap.id,
      updatedAt: new Date().toISOString(),
      blocks: [
        {
          type: "title",
          id: "ttl1",
          text: docTitle,
        },
        {
          type: "heading",
          id: "s1",
          level: 1,
          text: "引言",
        },
        {
          type: "paragraph",
          id: "p1",
          runs: [
            {
              text: "在此开始撰写正文内容，或使用右侧 AI Agent 快速生成大纲与全文。",
            },
          ],
        },
      ],
    };
    const normNew = normalizeBlocksAgainstProfile(
      rawNewDoc.blocks,
      templateSnap,
      { migrateLegacyNum: true }
    );
    const newDoc: DocDocument = { ...rawNewDoc, blocks: normNew.blocks };
    const canonicalNewXml = serializeBlocksWithLineMap(newDoc.blocks, {
      profile: templateSnap,
    }).xml;

    if (kind === "od") {
      if (ws && isTauriRuntime()) {
        const fullPath = joinFsPath(ws, fileName);
        try {
          const saved = await ctx.fileSaveCoordinator.enqueue<OdSaveResult>({
            targetPath: fullPath,
            docId: newDoc.id,
            revision: 0,
            intent: "manual",
            forceWrite: true,
            coalescable: false,
            execute: () =>
              writeOdFile(fullPath, newDoc, templateSnap, {}, ws, null, null, {
                createNew: true,
              }),
          });
          await get().refreshFileTree();
          if (!verifyReadyToActivateCreatedFile(fileName, true)) {
            return;
          }
          const savedNorm = normalizeBlocksAgainstProfile(
            saved.document.blocks,
            templateSnap,
            { migrateLegacyNum: true }
          );
          const reconciled = reconcileBlockIds(
            newDoc.blocks,
            savedNorm.blocks
          );
          const finalSavedDoc: DocDocument = {
            ...saved.document,
            blocks: reconciled,
          };
          const finalSavedXml = serializeBlocksWithLineMap(reconciled, {
            profile: templateSnap,
          }).xml;
          const historyPatch = ctx.historyManager.clear();
          set((state) => ({
            activeFilePath: saved.path,
            activeFileName: fileName,
            activeFileKind: "od",
            activeFileDeletedOnDisk: false,
            activeFileSyncUncertain: false,
            document: finalSavedDoc,
            rawText: "",
            activeStyleId: templateSnap.id,
            templateSnapshot: templateSnap,
            docOverrides: {},
            effectiveStyle: templateSnap,
            odManifest: saved.manifest,
            odDocXml: finalSavedXml,
            odAssets: transitionOdAssets(state.odAssets, saved.assets),
            odCorruptError: null,
            pendingOdRecoveryDraft: null,
            templateUpgradeBanner: null,
            lastRenumberRefHits: [],
            pendingDiff: null,
            pendingSwitchNode: null,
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
          get().showToast("success", `已创建文档 ${fileName}`);
        } catch (e) {
          get().showToast("error", `创建 .od 文档失败: ${String(e)}`);
        }
      } else {
        if (!verifyReadyToActivateCreatedFile(fileName, false)) {
          return;
        }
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
          docOverrides: {},
          effectiveStyle: templateSnap,
          odManifest: null,
          odDocXml: canonicalNewXml,
          odAssets: transitionOdAssets(state.odAssets, null),
          odCorruptError: null,
          pendingOdRecoveryDraft: null,
          templateUpgradeBanner: null,
          lastRenumberRefHits: [],
          pendingDiff: null,
          pendingSwitchNode: null,
          selectedBlockIds: [],
          undoStack: historyPatch.undoStack,
          redoStack: historyPatch.redoStack,
          lintReport: null,
          docContentVersion: state.docContentVersion + 1,
          styleVersion: state.styleVersion + 1,
          editRevision: state.editRevision + 1,
          isDirty: false,
        }));
      }
      return;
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
          return;
        }
        const historyPatch = ctx.historyManager.clear();
        set((state) => ({
          activeFilePath: fullPath,
          activeFileName: fileName,
          activeFileKind: kind,
          activeFileDeletedOnDisk: false,
          activeFileSyncUncertain: false,
          document: fileDoc,
          rawText: raw,
          viewMode: kind === "txt" ? "source" : state.viewMode,
          activeStyleId: templateSnap.id,
          templateSnapshot: templateSnap,
          docOverrides: {},
          effectiveStyle: templateSnap,
          odManifest: null,
          odDocXml: fileOdXml,
          odAssets: transitionOdAssets(state.odAssets, null),
          odCorruptError: null,
          pendingOdRecoveryDraft: null,
          templateUpgradeBanner: null,
          lastRenumberRefHits: [],
          pendingDiff: null,
          pendingSwitchNode: null,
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
      } catch (e) {
        get().showToast("error", `创建文件失败: ${String(e)}`);
      }
    } else {
      if (!verifyReadyToActivateCreatedFile(fileName, false)) {
        return;
      }
      const historyPatch = ctx.historyManager.clear();
      set((state) => ({
        activeFilePath: null,
        activeFileName: fileName,
        activeFileKind: kind,
        activeFileDeletedOnDisk: false,
        activeFileSyncUncertain: false,
        document: fileDoc,
        rawText: raw,
        viewMode: kind === "txt" ? "source" : state.viewMode,
        activeStyleId: templateSnap.id,
        templateSnapshot: templateSnap,
        docOverrides: {},
        effectiveStyle: templateSnap,
        odManifest: null,
        odDocXml: fileOdXml,
        odAssets: transitionOdAssets(state.odAssets, null),
        odCorruptError: null,
        pendingOdRecoveryDraft: null,
        templateUpgradeBanner: null,
        lastRenumberRefHits: [],
        pendingDiff: null,
        pendingSwitchNode: null,
        selectedBlockIds: [],
        undoStack: historyPatch.undoStack,
        redoStack: historyPatch.redoStack,
        lintReport: null,
        docContentVersion: state.docContentVersion + 1,
        styleVersion: state.styleVersion + 1,
        editRevision: state.editRevision + 1,
        isDirty: false,
      }));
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
      const activeStyle = state.effectiveStyle;
      const rawDoc = pdfTextToDocument(rawText, fileName, activeStyle.id);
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
          templateSnapshot: state.templateSnapshot,
          docOverrides: state.docOverrides,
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
      const canonicalXml = serializeBlocksWithLineMap(nextDoc.blocks, {
        profile: activeStyle,
      }).xml;
      const historyPatch = ctx.historyManager.clear();
      set((prev) => ({
        activeFilePath: null,
        activeFileName: targetName,
        activeFileKind: "od",
        activeFileDeletedOnDisk: false,
        activeFileSyncUncertain: false,
        document: nextDoc,
        rawText: "",
        odManifest: null,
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
