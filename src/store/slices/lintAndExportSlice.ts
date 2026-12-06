import { autoFixLintIssues, lintDocument } from "../../lib/docLinter";
import {
  collectStyleFontList,
  extractHeadingRenumberChanges,
} from "../../lib/docUtils";
import {
  collectMissingRequiredFields,
  normalizeDocumentFields,
} from "../../lib/templateFields";
import { findReferencesToChangedNumbers } from "../../lib/numbering";
import {
  checkInstalledFonts,
  exportDocx,
  exportDocxRedline,
  exportPdf,
  isTauriRuntime,
  pickSaveDocxPath,
  pickSavePdfPath,
} from "../../lib/tauri";
import type {
  DocDocument,
  FontCheckResult,
  PdfExportResult,
} from "../../types/document";
import type { AppState, StoreGet, StoreSet } from "../types";
import { resolveExportOutputPath } from "../services/documentHelpers";

export type LintAndExportSlice = Pick<
  AppState,
  | "lintReport"
  | "lintRunning"
  | "runDocumentLint"
  | "applyLintAutoFix"
  | "exportActiveDocx"
  | "exportActivePdf"
  | "exportActiveRedlineDocx"
>;

function getMatchedNativeTemplate(get: StoreGet, styleId: string) {
  const activeNative = get().activeNativeTemplate;
  return activeNative && activeNative.id === styleId ? activeNative : null;
}

function buildMissingRequiredFieldsExportWarning(
  get: StoreGet,
  styleId: string,
  fields?: Record<string, string>
): string | null {
  const activeNative = getMatchedNativeTemplate(get, styleId);
  const missing = collectMissingRequiredFields(activeNative?.fields, fields);
  if (missing.length === 0) return null;
  const preview = missing
    .slice(0, 3)
    .map((f) => f.label || f.key)
    .join("、");
  const suffix = missing.length > 3 ? ` 等 ${missing.length} 项` : "";
  return `文档仍有未填必填文档字段（${preview}${suffix}），固定区已保留原模板占位文本`;
}

function buildNativeExportOpts(
  get: StoreGet,
  styleId: string
):
  | {
      nativeTemplateId?: string;
      nativeShellHash?: string;
      headingNumberingMode?: string;
    }
  | undefined {
  const activeNative = get().activeNativeTemplate;
  if (!activeNative || activeNative.id !== styleId) return undefined;
  const hnChoice = activeNative.doubleNumbering?.recommendedChoice;
  return {
    nativeTemplateId: activeNative.id,
    nativeShellHash: activeNative.shellHash,
    ...(hnChoice === "native" || hnChoice === "suppress"
      ? { headingNumberingMode: hnChoice }
      : {}),
  };
}

export function createLintAndExportSlice(
  set: StoreSet,
  get: StoreGet
): LintAndExportSlice {
  return {
    lintReport: null,
    lintRunning: false,

  runDocumentLint: async () => {
    set({ lintRunning: true });
    try {
      const doc = get().document;
      const style = get().getActiveStyle();
      let fontChecks: FontCheckResult[] | undefined;

      if (isTauriRuntime()) {
        const fonts = collectStyleFontList(style);
        try {
          fontChecks = await checkInstalledFonts(fonts);
        } catch {
          fontChecks = undefined;
        }
      }

      const nativeTemplate = getMatchedNativeTemplate(get, style.id);
      const report = lintDocument(doc, style, { fontChecks, nativeTemplate });
      set({ lintReport: report, lintRunning: false });
      return report;
    } catch (e) {
      set({ lintRunning: false });
      const fallbackStyle = get().getActiveStyle();
      const fallback = lintDocument(get().document, fallbackStyle, {
        nativeTemplate: getMatchedNativeTemplate(get, fallbackStyle.id),
      });
      set({ lintReport: fallback });
      get().showToast("error", `规范检查异常: ${String(e)}`);
      return fallback;
    }
  },

  applyLintAutoFix: (issueIds) => {
    const curDoc = get().document;
    const curStyle = get().getActiveStyle();
    const nativeTemplate = getMatchedNativeTemplate(get, curStyle.id);
    const { doc: fixedDoc, fixedCount } = autoFixLintIssues(
      curDoc,
      curStyle,
      issueIds,
      { nativeTemplate }
    );
    if (fixedCount > 0) {
      const headingChanges = extractHeadingRenumberChanges(
        curDoc.blocks,
        fixedDoc.blocks
      );
      const refHits =
        headingChanges.length > 0
          ? findReferencesToChangedNumbers(fixedDoc.blocks, headingChanges)
          : [];
      get().updateDocument(fixedDoc, true);
      const nextReport = lintDocument(fixedDoc, curStyle, { nativeTemplate });
      set({ lintReport: nextReport, lastRenumberRefHits: refHits });
      if (refHits.length > 0) {
        get().showToast(
          "info",
          `已自动修复 ${fixedCount} 项问题；注意检测到 ${refHits.length} 处正文交叉引用可能因编号重排已过期（如“${refHits[0].referenceText}”）`
        );
      } else {
        get().showToast("success", `已自动修复 ${fixedCount} 项排版规范问题`);
      }
    } else {
      get().showToast("info", "当前没有可自动修复的问题");
    }
    return fixedCount;
  },

  exportActiveDocx: async (explicitPath) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中执行原生 .docx 编译导出");
      return null;
    }
    const { document, workspacePath, activeFileKind, activeFilePath } = get();
    const style = get().getActiveStyle();

    const candidate = resolveExportOutputPath(
      explicitPath,
      workspacePath,
      `${document.title || "OneDoc导出"}.docx`
    );
    const outputPath = candidate.isExplicit
      ? candidate.path
      : await pickSaveDocxPath(candidate.path);

    if (!outputPath) return null;
    try {
      const odPath = activeFileKind === "od" ? activeFilePath : null;
      const exportOpts = buildNativeExportOpts(get, style.id);
      const written = await exportDocx(
        document,
        style,
        outputPath,
        workspacePath,
        odPath,
        ...(exportOpts ? [exportOpts] : [])
      );
      await get().refreshFileTree();
      const missingNotice = buildMissingRequiredFieldsExportWarning(
        get,
        style.id,
        document.fields
      );
      if (missingNotice) {
        get().showToast(
          "info",
          `已编译导出规范 Word 文档：${written}（${missingNotice}）`
        );
      } else {
        get().showToast("success", `已编译导出规范 Word 文档：${written}`);
      }
      return written;
    } catch (e) {
      get().showToast("error", `导出 .docx 失败: ${String(e)}`);
      return null;
    }
  },

  exportActivePdf: async (explicitPath) => {
    if (!isTauriRuntime()) {
      get().triggerPrintFallback();
      const res: PdfExportResult = {
        ok: false,
        fallbackPrint: true,
        message: "当前处于浏览器预览模式，已触发系统打印导出 PDF",
      };
      get().showToast("info", res.message);
      return res;
    }
    const { document, workspacePath, activeFileKind, activeFilePath } = get();
    const style = get().getActiveStyle();

    const candidate = resolveExportOutputPath(
      explicitPath,
      workspacePath,
      `${document.title || "OneDoc导出"}.pdf`
    );
    const outputPath = candidate.isExplicit
      ? candidate.path
      : await pickSavePdfPath(candidate.path);

    if (!outputPath) return null;
    try {
      const odPath = activeFileKind === "od" ? activeFilePath : null;
      const exportOpts = buildNativeExportOpts(get, style.id);
      const res = await exportPdf(
        document,
        style,
        outputPath,
        workspacePath,
        null,
        odPath,
        ...(exportOpts ? [exportOpts] : [])
      );
      if (res.ok) {
        await get().refreshFileTree();
        const missingNotice = buildMissingRequiredFieldsExportWarning(
          get,
          style.id,
          document.fields
        );
        if (missingNotice) {
          get().showToast(
            "info",
            `${res.message || `已导出 PDF 文档：${res.outputPath}`}（${missingNotice}）`
          );
        } else {
          get().showToast("success", res.message || `已导出 PDF 文档：${res.outputPath}`);
        }
      } else if (res.fallbackPrint) {
        get().triggerPrintFallback();
        if (typeof window !== "undefined" && typeof window.print === "function") {
          window.setTimeout(() => window.print(), 60);
        }
        get().showToast("info", res.message);
      } else {
        get().showToast("error", res.message || "导出 PDF 失败");
      }
      return res;
    } catch (e) {
      get().showToast("error", `导出 PDF 失败: ${String(e)}`);
      return {
        ok: false,
        message: String(e),
      };
    }
  },

  exportActiveRedlineDocx: async (explicitPath) => {
    const diff = get().pendingDiff;
    if (!diff) {
      get().showToast("info", "当前没有待审核的修订对比 (Diff)");
      return null;
    }
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中导出带修订痕迹的 .docx 文档");
      return null;
    }
    const { document, workspacePath, activeFileKind, activeFilePath } = get();
    const style = get().getActiveStyle();

    const candidate = resolveExportOutputPath(
      explicitPath,
      workspacePath,
      `${document.title || "OneDoc导出"}_修订对比.docx`
    );
    const outputPath = candidate.isExplicit
      ? candidate.path
      : await pickSaveDocxPath(candidate.path);

    if (!outputPath) return null;
    try {
      const baseDoc: DocDocument = { ...document, blocks: diff.baseBlocks };
      const nextFields =
        diff.proposedFields !== undefined
          ? normalizeDocumentFields(diff.proposedFields)
          : normalizeDocumentFields(document.fields);
      const { fields: _dropFields, ...docWithoutFields } = document;
      const proposedDoc: DocDocument = {
        ...docWithoutFields,
        blocks: diff.proposedBlocks,
        ...(nextFields ? { fields: nextFields } : {}),
      };
      const odPath = activeFileKind === "od" ? activeFilePath : null;
      const exportOpts = buildNativeExportOpts(get, style.id);
      const written = await exportDocxRedline(
        baseDoc,
        proposedDoc,
        style,
        outputPath,
        "OneDoc AI",
        odPath,
        ...(exportOpts ? [exportOpts] : [])
      );
      await get().refreshFileTree();
      const missingNotice = buildMissingRequiredFieldsExportWarning(
        get,
        style.id,
        nextFields
      );
      if (missingNotice) {
        get().showToast(
          "info",
          `已导出修订对比 Word 文档：${written}（${missingNotice}）`
        );
      } else {
        get().showToast("success", `已导出修订对比 Word 文档：${written}`);
      }
      return written;
    } catch (e) {
      get().showToast("error", `导出修订对比 .docx 失败: ${String(e)}`);
      return null;
    }
  },
  };
}
