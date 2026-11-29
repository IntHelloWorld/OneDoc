import {
  BUILTIN_STYLE_PRESETS,
  CURRENT_STYLE_SCHEMA_VERSION,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import {
  computeHeadingNumbers,
  findReferencesToChangedNumbers,
  type ChangedNumberReferenceHit,
} from "../../lib/headingNumbering";
import { normalizeBlocksAgainstProfile } from "../../lib/odXmlCodec";
import {
  getBaseName,
  getParentDir,
  isAbsoluteFsPath,
  joinFsPath,
  pathsEqual,
} from "../../lib/pathUtils";
import {
  sanitizeStyleId,
  validateStyleProfile,
} from "../../lib/styleOverrides";
import {
  analyzeDocxStyles,
  applyRoleMappingToProfile,
  extractDocxStyleProfile,
  importDocxToAstWithMapping,
  isTauriRuntime,
  pickDocxFile,
  saveInstalledStyle,
  writeOdFile,
} from "../../lib/tauriBridge";
import type { DocDocument, OdSaveResult } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import type {
  AppState,
  StoreGet,
  StoreSet,
  WorkspaceRuntimeContext,
} from "../types";
import { normalizeProfileSchema } from "./styleHelpers";

export type DocxImportSliceActions = Pick<
  AppState,
  | "extractStyleFromDocxDialog"
  | "startAnalyzeDocxForStyle"
  | "startAnalyzeDocxForConvert"
  | "clearPendingStyleAnalysis"
  | "confirmExtractStyleWithMapping"
  | "convertDocxToOd"
>;

export function createDocxImportActions(
  set: StoreSet,
  get: StoreGet,
  ctx: WorkspaceRuntimeContext
): DocxImportSliceActions {
  return {
  extractStyleFromDocxDialog: async (explicitPath) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中使用 .docx 范文样式提取");
      return null;
    }
    const filePath = explicitPath ?? (await pickDocxFile());
    if (!filePath) return null;
    try {
      const base = cloneStyleProfile(get().getActiveStyle());
      const res = await extractDocxStyleProfile(filePath, base);
      const saved = await get().saveStyleProfile(res.profile);
      if (!saved) return null;
      get().showToast(
        "success",
        `已从范文提取样式：${res.summary.slice(0, 2).join("；")}`
      );
      return saved;
    } catch (e) {
      get().showToast("error", `提取样式失败: ${String(e)}`);
      return null;
    }
  },

  startAnalyzeDocxForStyle: async (docxPath) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中执行 .docx 样式聚类分析");
      return null;
    }
    const filePath = docxPath ?? (await pickDocxFile());
    if (!filePath) return null;
    try {
      const base = cloneStyleProfile(get().getActiveStyle());
      const analysis = await analyzeDocxStyles(filePath, base);
      set({
        pendingStyleAnalysis: {
          sourcePath: filePath,
          mode: "extract",
          analysis,
        },
      });
      return analysis;
    } catch (e) {
      get().showToast("error", `分析 .docx 样式失败: ${String(e)}`);
      return null;
    }
  },

  startAnalyzeDocxForConvert: async (docxPath) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中执行 .docx 转换分析");
      return null;
    }
    try {
      const base = cloneStyleProfile(get().getActiveStyle());
      const analysis = await analyzeDocxStyles(docxPath, base);
      set({
        pendingStyleAnalysis: {
          sourcePath: docxPath,
          mode: "convert",
          analysis,
        },
      });
      return analysis;
    } catch (e) {
      get().showToast("error", `分析 .docx 结构失败: ${String(e)}`);
      return null;
    }
  },

  clearPendingStyleAnalysis: () =>
    set({ pendingStyleAnalysis: null, pendingConvertOutputHint: null }),

  confirmExtractStyleWithMapping: async (profileName, mapping) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中安装提取的样式模板");
      return null;
    }
    const pending = get().pendingStyleAnalysis;
    if (!pending) return null;
    try {
      const mapped = await applyRoleMappingToProfile(pending.analysis, mapping);
      const isBuiltin = BUILTIN_STYLE_PRESETS.some((b) => b.id === mapped.id);
      const finalProfile: StyleProfile = {
        ...cloneStyleProfile(mapped),
        schemaVersion: CURRENT_STYLE_SCHEMA_VERSION,
        id:
          isBuiltin || !mapped.id
            ? `custom-${Date.now().toString(36)}`
            : sanitizeStyleId(mapped.id),
        name: profileName.trim() || mapped.name || "提取样式模板",
        category: "custom",
      };

      const validationErr = validateStyleProfile(finalProfile);
      if (validationErr) {
        get().showToast("error", `提取样式校验失败：${validationErr}`);
        return null;
      }

      const saved = await saveInstalledStyle(finalProfile);
      const existing = get().customStyles;
      const next = existing.some((s) => s.id === saved.id)
        ? existing.map((s) => (s.id === saved.id ? saved : s))
        : [...existing, saved];

      set({
        customStyles: next,
        pendingStyleAnalysis: null,
      });
      get().showToast("success", `已提取并安装本机样式模板「${saved.name}」(.ods)`);
      return saved;
    } catch (e) {
      get().showToast("error", `应用角色映射并安装模板失败: ${String(e)}`);
      return null;
    }
  },

  convertDocxToOd: async (docxPath, targetStyle, roleOverrides, outputName) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中将 .docx 转换为 .od 文档");
      return null;
    }
    try {
      const targetSnap = cloneStyleProfile(normalizeProfileSchema(targetStyle));
      const imported = await importDocxToAstWithMapping(
        docxPath,
        targetSnap.id,
        roleOverrides ?? null
      );

      const prevNumbers = new Map<string, string>();
      for (const b of imported.blocks) {
        if (b.type === "heading" && b.numPrefix) {
          prevNumbers.set(b.id, b.numPrefix);
        }
      }

      const norm = normalizeBlocksAgainstProfile(imported.blocks, targetSnap, {
        migrateLegacyNum: true,
      });
      const finalBlocks = norm.blocks;

      let refHits: ChangedNumberReferenceHit[] = [];
      if (targetSnap.numbering.enabled && prevNumbers.size > 0) {
        const nextNumbers = computeHeadingNumbers(
          finalBlocks,
          targetSnap.numbering
        );
        refHits = findReferencesToChangedNumbers(
          finalBlocks,
          prevNumbers,
          nextNumbers
        );
      }

      const finalDoc: DocDocument = {
        ...imported,
        styleProfileId: targetSnap.id,
        blocks: finalBlocks,
        updatedAt: new Date().toISOString(),
      };

      const ws = get().workspacePath;
      const stem =
        getBaseName(docxPath).replace(/\.docx$/i, "") || "转换文档";
      const rawOut = (outputName?.trim() || stem).replace(/\.docx$/i, "");
      const isAbsOut = isAbsoluteFsPath(rawOut);

      let targetOdPath: string;
      if (isAbsOut) {
        targetOdPath = rawOut.toLowerCase().endsWith(".od")
          ? rawOut
          : `${rawOut}.od`;
      } else {
        const cleanFile = rawOut.replace(/[\\/:*?"<>|]/g, "_") || stem;
        const fileWithExt = cleanFile.toLowerCase().endsWith(".od")
          ? cleanFile
          : `${cleanFile}.od`;
        const baseDir = ws || getParentDir(docxPath);
        targetOdPath = baseDir ? joinFsPath(baseDir, fileWithExt) : fileWithExt;
      }

      // Guard: NEVER overwrite source .docx
      if (pathsEqual(targetOdPath, docxPath)) {
        targetOdPath = `${docxPath}.od`;
      }

      const saved = await ctx.fileSaveCoordinator.enqueue<OdSaveResult>({
        targetPath: targetOdPath,
        docId: finalDoc.id,
        revision: 0,
        intent: "manual",
        forceWrite: true,
        coalescable: false,
        execute: () =>
          writeOdFile(targetOdPath, finalDoc, targetSnap, {}, ws, null),
      });

      set({ pendingStyleAnalysis: null });
      await get().refreshFileTree();

      const outName = getBaseName(saved.path);
      await get().openFileNode({
        name: outName,
        path: saved.path,
        relativePath: outName,
        isDir: false,
        kind: "od",
      });

      set({ lastRenumberRefHits: refHits });

      if (refHits.length > 0) {
        get().showToast(
          "info",
          `已转换为 ${outName}（已按模板统一编号，注意有 ${refHits.length} 处正文交叉引用可能已过期）`
        );
      } else if (norm.legacyNumMismatches > 0) {
        get().showToast(
          "success",
          `已转换为 ${outName}（已按模板自动编号规则统一 ${norm.legacyNumMismatches} 处原标题编号）`
        );
      } else {
        get().showToast("success", `已将 .docx 转换为 OneDoc 文档：${outName}`);
      }
      return saved.path;
    } catch (e) {
      get().showToast("error", `转换 .docx 为 .od 失败: ${String(e)}`);
      return null;
    }
  },
  };
}
