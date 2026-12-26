import { isMultiBodyWriting, isWritingSnapshot, writingChangeIssue, writingRevision, STALE_WRITING_ERROR } from "../../lib/writingPolicy";
import { beginOutput, exportMultiBody } from "../services/multiBodyOutput";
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
import { resolveExportOutputPath } from "../../lib/pathUtils";
import { documentLayoutIssue } from "../../lib/style/paragraphLayouts";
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

export type LintAndExportSlice = Pick<
  AppState,
  | "lintReport"
  | "lintRunning"
  | "runDocumentLint"
  | "applyLintAutoFix"
  | "exportActiveDocx"
  | "multiBodyOutput"
  | "requestMultiBodyOutput"
  | "closeMultiBodyOutput"
  | "exportActivePdf"
  | "exportActiveRedlineDocx"
>;

function getMatchedNativeTemplate(get: StoreGet, styleId: string) {
  const activeNative = get().activeNativeTemplate;
  return activeNative && activeNative.id === styleId ? activeNative : null;
}

function buildMissingRequiredFieldsExportWarning(
  activeNative: AppState["activeNativeTemplate"],
  fields?: Record<string, string>
): string | null {
  const missing = collectMissingRequiredFields(activeNative?.fields, fields);
  if (missing.length === 0) return null;
  const preview = missing
    .slice(0, 3)
    .map((f) => f.label || f.key)
    .join("、");
  const suffix = missing.length > 3 ? ` 等 ${missing.length} 项` : "";
  const blanks = missing.filter(f => fields?.[f.key.trim()] === "").length;
  const notice = blanks > 0 ? `其中 ${blanks} 项已按设置留空` : "请核对固定区内容";
  return `仍有必填字段未填写（${preview}${suffix}），${notice}`;
}

function buildNativeExportOpts(
  activeNative: AppState["activeNativeTemplate"]
):
  | {
      nativeTemplateId?: string;
      nativeShellHash?: string;
      nativeTemplateRevision?: string;
      headingNumberingMode?: string;
    }
  | undefined {
  if (!activeNative) return undefined;
  const hnChoice = activeNative.writingPolicy ? undefined : activeNative.doubleNumbering?.recommendedChoice;
  return {
    nativeTemplateId: activeNative.id,
    nativeShellHash: activeNative.shellHash,
    ...(isWritingSnapshot(activeNative) ? { nativeTemplateRevision: activeNative.templateRevision } : {}),
    ...(hnChoice === "native" || hnChoice === "suppress"
      ? { headingNumberingMode: hnChoice }
      : {}),
  };
}

function canExportLayouts(state: AppState, ...revisions: DocDocument["blocks"][]) {
  if (state.pendingDiff && state.pendingDiff.writingRevision !== writingRevision(state) && revisions.length > 1) {
    state.showToast("error", STALE_WRITING_ERROR);
    return false;
  }
  for (const blocks of revisions) {
    const issue = writingChangeIssue(state, { ...state.document, blocks }) ?? documentLayoutIssue(blocks, state.effectiveStyle);
    if (issue) {
      state.showToast("error", `无法导出：${issue}`);
      return false;
    }
  }
  return true;
}

// Capture one immutable editor revision before a native file picker yields.
function captureExport(state: AppState) {
  const { document, workspacePath, activeFileKind, activeFilePath, activeNativeTemplate } = state;
  const style = state.effectiveStyle;
  const native = activeNativeTemplate?.id === style.id ? activeNativeTemplate : null;
  return {
    document, style, workspacePath, native,
    odPath: activeFileKind === "od" ? activeFilePath : null,
    exportOpts: buildNativeExportOpts(native),
  };
}

export function createLintAndExportSlice(
  set: StoreSet,
  get: StoreGet
): LintAndExportSlice {
  return {
    lintReport: null,
    lintRunning: false,
    multiBodyOutput: null,
    requestMultiBodyOutput: format => { beginOutput(set, get, format); },
    closeMultiBodyOutput: ticket => {
      if (get().multiBodyOutput === ticket) set({ multiBodyOutput: null });
    },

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
      if (!get().updateDocument(fixedDoc, true)) return 0;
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
    const state = get();
    if (isMultiBodyWriting(state)) return exportMultiBody(set, get, "docx", explicitPath);
    if (!canExportLayouts(state, state.document.blocks)) return null;
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中执行原生 .docx 编译导出");
      return null;
    }
    const { document, style, workspacePath, native, odPath, exportOpts } = captureExport(state);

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
      const written = await exportDocx(
        document,
        style,
        outputPath,
        workspacePath,
        odPath,
        ...(exportOpts ? [exportOpts] : [])
      );
      await get().refreshFileTree();
      const missingNotice = buildMissingRequiredFieldsExportWarning(native, document.fields);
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
    if (isMultiBodyWriting(get())) {
      const path = await exportMultiBody(set, get, "pdf", explicitPath);
      return path ? { ok: true, outputPath: path, message: "已导出 PDF 文档：" + path } : null;
    }
    // A live review can display proposed values. Only the checked, captured
    // version may be used to print a document with inline references.
    const rejectLivePrint = () => {
      const message = "含填写项的 PDF 需要桌面版的 Word 或 LibreOffice 导出引擎，无法直接打印当前窗口。";
      get().showToast("error", message);
      return { ok: false, message };
    };
    const state = get();
    if (!canExportLayouts(state, state.document.blocks)) return null;
    if (!isTauriRuntime()) {
      if (state.activeNativeTemplate?.writingPolicy?.form) return rejectLivePrint();
      if (state.document.blocks.some(block => block.type === "paragraph" && block.artwork)) {
        state.showToast("error", "含静态绘图的 PDF 需要桌面版的 Word 或 LibreOffice 导出引擎");
        return null;
      }
      get().triggerPrintFallback();
      const res: PdfExportResult = {
        ok: false,
        fallbackPrint: true,
        message: "当前处于浏览器预览模式，已触发系统打印导出 PDF",
      };
      get().showToast("info", res.message);
      return res;
    }
    const { document, style, workspacePath, native, odPath, exportOpts } = captureExport(state);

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
        const missingNotice = buildMissingRequiredFieldsExportWarning(native, document.fields);
        if (missingNotice) {
          get().showToast(
            "info",
            `${res.message || `已导出 PDF 文档：${res.outputPath}`}（${missingNotice}）`
          );
        } else {
          get().showToast("success", res.message || `已导出 PDF 文档：${res.outputPath}`);
        }
      } else if (res.fallbackPrint) {
        if (isMultiBodyWriting(get())) return null;
        if (native?.writingPolicy?.form || get().activeNativeTemplate?.writingPolicy?.form) {
          return rejectLivePrint();
        }
        get().triggerPrintFallback();
        if (typeof window !== "undefined" && typeof window.print === "function") {
          window.setTimeout(() => {
            if (!isMultiBodyWriting(get()) && !get().activeNativeTemplate?.writingPolicy?.form) window.print();
          }, 60);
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
    const state = get();
    if (isMultiBodyWriting(state)) {
      state.showToast("error", "多正文文档不支持导出 Word 修订痕迹。");
      return null;
    }
    const diff = state.pendingDiff;
    if (!diff) {
      get().showToast("info", "当前没有待审核的修订对比 (Diff)");
      return null;
    }
    if (!canExportLayouts(state, diff.baseBlocks, diff.proposedBlocks)) return null;
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中导出带修订痕迹的 .docx 文档");
      return null;
    }
    const { document, style, workspacePath, native, odPath, exportOpts } = captureExport(state);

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
      const missingNotice = buildMissingRequiredFieldsExportWarning(native, nextFields);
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
