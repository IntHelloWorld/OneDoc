import { autoFixLintIssues, lintDocument } from "../../lib/docLinter";
import { extractHeadingRenumberChanges } from "../../lib/docUtils";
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
        const seen = new Set<string>();
        const fonts: string[] = [];
        for (const spec of Object.values(style.typography)) {
          for (const f of [spec.fontZh, spec.fontEn]) {
            const clean = f?.trim();
            if (clean && !seen.has(clean)) {
              seen.add(clean);
              fonts.push(clean);
            }
          }
        }
        try {
          fontChecks = await checkInstalledFonts(fonts);
        } catch {
          fontChecks = undefined;
        }
      }

      const report = lintDocument(doc, style, { fontChecks });
      set({ lintReport: report, lintRunning: false });
      return report;
    } catch (e) {
      set({ lintRunning: false });
      const fallback = lintDocument(get().document, get().getActiveStyle());
      set({ lintReport: fallback });
      get().showToast("error", `规范检查异常: ${String(e)}`);
      return fallback;
    }
  },

  applyLintAutoFix: (issueIds) => {
    const curDoc = get().document;
    const curStyle = get().getActiveStyle();
    const { doc: fixedDoc, fixedCount } = autoFixLintIssues(
      curDoc,
      curStyle,
      issueIds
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
      const nextReport = lintDocument(fixedDoc, curStyle);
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
      const written = await exportDocx(
        document,
        style,
        outputPath,
        workspacePath,
        odPath
      );
      await get().refreshFileTree();
      get().showToast("success", `已编译导出规范 Word 文档：${written}`);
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
      const res = await exportPdf(
        document,
        style,
        outputPath,
        workspacePath,
        null,
        odPath
      );
      if (res.ok) {
        await get().refreshFileTree();
        get().showToast("success", res.message || `已导出 PDF 文档：${res.outputPath}`);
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
      const proposedDoc: DocDocument = { ...document, blocks: diff.proposedBlocks };
      const odPath = activeFileKind === "od" ? activeFilePath : null;
      const written = await exportDocxRedline(
        baseDoc,
        proposedDoc,
        style,
        outputPath,
        "OneDoc AI",
        odPath
      );
      await get().refreshFileTree();
      get().showToast("success", `已导出修订对比 Word 文档：${written}`);
      return written;
    } catch (e) {
      get().showToast("error", `导出修订对比 .docx 失败: ${String(e)}`);
      return null;
    }
  },
  };
}
