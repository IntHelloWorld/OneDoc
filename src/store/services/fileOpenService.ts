import { FIXED_SOURCE_ERROR, isMultiBodyWriting, isProjectionMaster, isProtectedWriting, isWritingSnapshot, writingContextIssue } from "../../lib/writingPolicy";
import { openMultiBody } from "./multiBodySession";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../presets/stylePresets";
import { markdownToAst } from "../../lib/markdown";
import {
  normalizeBlocksAgainstProfile,
  odXmlToBlocks,
  reconcileBlockIds,
  serializeBlocksWithLineMap,
} from "../../lib/odxml";
import { pathsEqual } from "../../lib/pathUtils";
import { normalizeDocumentFields } from "../../lib/templateFields";
import {
  isTauriRuntime,
  readOdFile,
  readWorkspaceFile,
} from "../../lib/tauri";
import type { DocBlock, DocDocument } from "../../types/document";
import type {
  AppState,
  OdRecoveryDraft,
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
import {
  cancelOdRecoveryTimer,
  clearOdRecoveryDraft,
  readOdRecoveryDraft,
} from "./odRecoveryStorage";
import { storeEvents } from "./storeEvents";
import {
  computeTemplateUpgradeBanner,
  deriveEffectiveStyle,
  filterDocumentOverrides,
  normalizeProfileSchema,
} from "./styleHelpers";

export type FileOpenActions = Pick<AppState, "openFileNode">;

export function canLeaveCurrentDocument(state: AppState) {
  if (!state.activeNativeTemplate?.multiBody?.pending) return true;
  state.showToast("info", "请先处理当前文档的审阅建议，再切换文件。");
  return false;
}

export function createFileOpenActions(
  set: StoreSet,
  get: StoreGet,
  ctx: WorkspaceRuntimeContext
): FileOpenActions {
  return {
  openFileNode: async (node, opts) => {
    if (node.isDir || !isTauriRuntime()) return;
    if (!canLeaveCurrentDocument(get())) return;
    const mySeq = ++ctx.openSwitchSeq;
    const startState = get();
    const expectedSource = opts?.expectedSource ?? {
      docId: startState.document.id,
      path: startState.activeFilePath,
      editRevision: startState.editRevision,
    };
    const requireCleanSource = Boolean(opts?.requireCleanSource);

    const verifyReadyToCommit = (): boolean => {
      if (mySeq !== ctx.openSwitchSeq) {
        return false;
      }
      const latest = get();
      if (!canLeaveCurrentDocument(latest)) return false;
      const sameDoc = latest.document.id === expectedSource.docId;
      const samePath =
        expectedSource.path === null
          ? latest.activeFilePath === null
          : pathsEqual(latest.activeFilePath, expectedSource.path);
      const sameRev = latest.editRevision === expectedSource.editRevision;
      const cleanSatisfied =
        !requireCleanSource ||
        (!latest.isDirty &&
          !latest.odCorruptError &&
          !ctx.fileSaveCoordinator.hasPendingOrRunning(latest.activeFilePath));
      if (!sameDoc || !samePath || !sameRev || !cleanSatisfied) {
        get().showToast(
          "info",
          "当前文档在切换期间产生了新的未保存编辑，已中止切换以保留修改"
        );
        return false;
      }
      cancelAutoSaveTimer();
      cancelOdRecoveryTimer();
      ctx.lastCommittedSave = null;
      return true;
    };

    try {
      // Pure-source OneDoc .od container
      if (node.kind === "od" || node.path.toLowerCase().endsWith(".od")) {
        const payload = await readOdFile(node.path);
        const embedded = payload.nativeTemplate;
        if (payload.multiBody !== undefined || isMultiBodyWriting({
          activeFileKind: "od", odManifest: payload.manifest, activeNativeTemplate: embedded ?? null,
        })) {
          openMultiBody(set, get, ctx, payload, node.path, verifyReadyToCommit);
          return;
        }
        if (isProjectionMaster(embedded) ||
            (isWritingSnapshot(embedded) && (!embedded.templateRevision || !embedded.shellHash ||
              !payload.diskRevision || embedded.id !== payload.templateSnapshot.id ||
              embedded.id !== payload.document.styleProfileId || embedded.id !== embedded.profile.id))) {
          throw new Error("文档内嵌模板不是有效的写作快照，已停止打开。");
        }
        const invalid = writingContextIssue({
          activeFileKind: "od", odManifest: payload.manifest, activeNativeTemplate: embedded ?? null,
          odDiskRevision: payload.diskRevision, document: payload.document,
          templateSnapshot: payload.templateSnapshot, docOverrides: payload.docOverrides,
        });
        if (invalid) throw new Error(invalid);
        const templateSnapshot = normalizeProfileSchema(payload.templateSnapshot);
        const docOverrides = filterDocumentOverrides(payload.docOverrides ?? {});
        const effectiveStyle = deriveEffectiveStyle(
          templateSnapshot,
          docOverrides
        );

        let loadedDoc = payload.document;
        let loadedXml = payload.docXml;
        const corruptError: string | null = payload.error ?? null;
        let legacyNumMismatches = 0;

        if (embedded?.writingPolicy) {
          if (corruptError || payload.warnings.length) throw new Error(FIXED_SOURCE_ERROR);
          // Rust verified the package and restored fixed and field host IDs. Do not infer them from duplicate text.
          loadedXml = serializeBlocksWithLineMap(loadedDoc.blocks, {
            profile: effectiveStyle, includeIds: true, fields: loadedDoc.fields,
          }).xml;
        } else if (!corruptError) {
          const existingIds = new Set(payload.document.blocks.map((b) => b.id));
          const parsed = odXmlToBlocks(payload.docXml, {
            numbering: effectiveStyle.numbering,
            profile: effectiveStyle,
            existingIds,
          });
          if (!parsed.error) {
            const norm = normalizeBlocksAgainstProfile(
              parsed.blocks,
              effectiveStyle,
              { migrateLegacyNum: true }
            );
            const reconciled = reconcileBlockIds(
              payload.document.blocks,
              norm.blocks
            );
            const fields = normalizeDocumentFields(
              parsed.fields ?? payload.document.fields
            );
            const { fields: _dropFields, ...restPayloadDoc } = payload.document;
            legacyNumMismatches = norm.legacyNumMismatches;
            loadedDoc = {
              ...restPayloadDoc,
              blocks: reconciled,
              ...(fields ? { fields } : {}),
            };
            loadedXml = serializeBlocksWithLineMap(reconciled, {
              profile: effectiveStyle,
              ...(fields ? { fields } : {}),
            }).xml;
          } else {
            const norm = normalizeBlocksAgainstProfile(
              payload.document.blocks,
              effectiveStyle,
              { migrateLegacyNum: true }
            );
            const fields = normalizeDocumentFields(payload.document.fields);
            const { fields: _dropFields, ...restPayloadDoc } = payload.document;
            legacyNumMismatches = norm.legacyNumMismatches;
            loadedDoc = {
              ...restPayloadDoc,
              blocks: norm.blocks,
              ...(fields ? { fields } : {}),
            };
            loadedXml = serializeBlocksWithLineMap(norm.blocks, {
              profile: effectiveStyle,
              ...(fields ? { fields } : {}),
            }).xml;
          }
        }

        if (!verifyReadyToCommit()) {
          return;
        }

        // Check whether a newer unsaved source-mode recovery draft exists for this .od file
        const existingDraft = await readOdRecoveryDraft(
          payload.path,
          payload.manifest.docId
        );
        if (!verifyReadyToCommit()) {
          return;
        }
        let pendingDraft: OdRecoveryDraft | null = null;
        if (existingDraft) {
          const diskTs = Date.parse(payload.manifest.updatedAt || "");
          const draftTs = Date.parse(existingDraft.savedAt || "");
          const isNewer =
            existingDraft.xml !== payload.docXml &&
            (Number.isNaN(diskTs) || (!Number.isNaN(draftTs) && draftTs > diskTs));
          if (isNewer || (existingDraft.xml !== payload.docXml &&
              existingDraft.diskRevision !== payload.diskRevision)) {
            pendingDraft = existingDraft;
          } else {
            void clearOdRecoveryDraft(payload.path, payload.manifest.docId);
          }
        }

        const matchedLocalDotx =
          get().dotxTemplates.find((d) => d.id === templateSnapshot.id && !isProjectionMaster(d) && !isWritingSnapshot(d)) ?? null;
        const effectiveNative = payload.nativeTemplate ?? matchedLocalDotx;
        const banner = computeTemplateUpgradeBanner(
          templateSnapshot,
          docOverrides,
          get().getAllStyles(),
          get().dotxTemplates,
          effectiveNative,
          loadedDoc.fields
        );

        const historyPatch = ctx.historyManager.clear();
        set((state) => ({
          activeFilePath: payload.path,
          activeFileName: node.name,
          activeFileKind: "od",
          activeFileDeletedOnDisk: false,
          activeFileSyncUncertain: false,
          document: loadedDoc,
          rawText: "",
          activeStyleId: templateSnapshot.id,
          templateSnapshot,
          activeNativeTemplate: effectiveNative,
          pendingClearDotxOnSave: false,
          docOverrides,
          effectiveStyle,
          odManifest: payload.manifest,
          odDiskRevision: payload.diskRevision,
          odDocXml: loadedXml,
          odAssets: transitionOdAssets(state.odAssets, payload.assets),
          odCorruptError: corruptError,
          pendingOdRecoveryDraft: pendingDraft,
          templateUpgradeBanner: banner,
          lastRenumberRefHits: [],
          viewMode: corruptError ? "source" : state.viewMode,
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
        storeEvents.emit("document:switched", { docKey: payload.path });

        if (pendingDraft) {
          get().showToast(
            "info",
            corruptError
              ? "检测到上次未修复完成的 doc.xml 源码恢复草稿（比磁盘文件更新），可选择恢复草稿继续修复"
              : "检测到更新的 doc.xml 本地恢复草稿，可选择恢复草稿或丢弃"
          );
        } else if (corruptError) {
          get().showToast(
            "error",
            `doc.xml 存在语法错误，已自动切换至源码模式供修复：${corruptError}`
          );
        } else if (legacyNumMismatches > 0) {
          get().showToast(
            "info",
            `已打开 ${node.name}，并按当前自动编号规则统一 ${legacyNumMismatches} 处旧版标题编号`
          );
        } else if (payload.warnings.length > 0) {
          get().showToast(
            "info",
            `打开 ${node.name} 存在 ${payload.warnings.length} 条提示：${payload.warnings[0]}`
          );
        }
        return;
      }

      const res = await readWorkspaceFile(node.path);
      // A protected shell belongs to one exact document. Never carry it into text editing or conversion.
      const detachedStyle = isProtectedWriting(get()) ? cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]) : undefined;
      const detached = detachedStyle ? {
        activeNativeTemplate: null, activeStyleId: detachedStyle.id, templateSnapshot: detachedStyle,
        effectiveStyle: detachedStyle, docOverrides: {}, pendingClearDotxOnSave: false,
        styleVersion: get().styleVersion + 1,
      } : {};
      if (res.kind === "docx") {
        if (!verifyReadyToCommit()) {
          return;
        }
        const historyPatch = ctx.historyManager.clear();
        set((state) => ({
          activeFilePath: res.path,
          activeFileName: res.name,
          activeFileKind: "docx",
          activeFileDeletedOnDisk: false,
          activeFileSyncUncertain: false,
          document: createEmptyExternalDoc("docx", res.name, detachedStyle?.id ?? state.activeStyleId),
          rawText: "",
          docOverrides: {},
          effectiveStyle: state.templateSnapshot,
          ...detached,
          odManifest: null,
          odDiskRevision: undefined,
          odDocXml: "",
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
          editRevision: state.editRevision + 1,
          isDirty: false,
        }));
        storeEvents.emit("document:switched", { docKey: res.path });
        return;
      }

      if (res.kind === "pdf") {
        if (!verifyReadyToCommit()) {
          return;
        }
        const historyPatch = ctx.historyManager.clear();
        set((state) => ({
          activeFilePath: res.path,
          activeFileName: res.name,
          activeFileKind: "pdf",
          activeFileDeletedOnDisk: false,
          activeFileSyncUncertain: false,
          document: createEmptyExternalDoc("pdf", res.name, detachedStyle?.id ?? state.activeStyleId),
          rawText: res.content,
          docOverrides: {},
          effectiveStyle: state.templateSnapshot,
          ...detached,
          odManifest: null,
          odDiskRevision: undefined,
          odDocXml: "",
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
          editRevision: state.editRevision + 1,
          isDirty: false,
        }));
        storeEvents.emit("document:switched", { docKey: res.path });
        return;
      }

      if (res.kind === "txt") {
        const isJson = res.name.toLowerCase().endsWith(".json");
        const activeStyle = detachedStyle ?? get().getActiveStyle();
        let doc: DocDocument;
        let nextOdXml = "";
        if (isJson) {
          doc = createEmptyExternalDoc("json", res.name, activeStyle.id);
        } else {
          const lines = res.content.replace(/\r\n/g, "\n").split("\n");
          const rawBlocks: DocBlock[] = lines
            .filter((l) => l.trim().length > 0)
            .map((l, idx) => ({
              type: "paragraph",
              id: `txt-${idx}`,
              runs: [{ text: l }],
              indent: false,
            }));
          const norm = normalizeBlocksAgainstProfile(rawBlocks, activeStyle, {
            migrateLegacyNum: true,
          });
          doc = {
            id: createUniqueDocId("txt"),
            title: res.name.replace(/\.txt$/i, ""),
            styleProfileId: activeStyle.id,
            updatedAt: new Date().toISOString(),
            blocks: norm.blocks,
          };
        }
        if (!verifyReadyToCommit()) {
          return;
        }
        const historyPatch = ctx.historyManager.clear();
        set((state) => ({
          activeFilePath: res.path,
          activeFileName: res.name,
          activeFileKind: "txt",
          ...detached,
          activeFileDeletedOnDisk: false,
          activeFileSyncUncertain: false,
          document: doc,
          rawText: res.content,
          viewMode: "source",
          odManifest: null,
          odDiskRevision: undefined,
          odDocXml: nextOdXml,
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
          editRevision: state.editRevision + 1,
          isDirty: false,
        }));
        storeEvents.emit("document:switched", { docKey: res.path });
        return;
      }

      // Markdown
      const activeStyle = detachedStyle ?? get().getActiveStyle();
      const parsedMd = markdownToAst(
        res.content,
        res.name.replace(/\.(md|markdown)$/i, ""),
        activeStyle.id
      );
      const normMd = normalizeBlocksAgainstProfile(parsedMd.blocks, activeStyle, {
        migrateLegacyNum: true,
      });
      const doc: DocDocument = { ...parsedMd, blocks: normMd.blocks };
      if (!verifyReadyToCommit()) {
        return;
      }
      const historyPatch = ctx.historyManager.clear();
      set((state) => ({
        activeFilePath: res.path,
        activeFileName: res.name,
        activeFileKind: "md",
        ...detached,
        activeFileDeletedOnDisk: false,
        activeFileSyncUncertain: false,
        document: doc,
        rawText: res.content,
        odManifest: null,
        odDiskRevision: undefined,
        odDocXml: "",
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
        editRevision: state.editRevision + 1,
        isDirty: false,
      }));
      storeEvents.emit("document:switched", { docKey: res.path });
    } catch (e) {
      if (mySeq === ctx.openSwitchSeq) {
        get().showToast("error", `读取文件失败: ${String(e)}`);
        void get().refreshFileTree();
      }
    }
  },
  };
}
