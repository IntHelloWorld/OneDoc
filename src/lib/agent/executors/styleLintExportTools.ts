import { cloneStyleProfile } from "../../../presets/stylePresets";
import { sessionFor, stillActive } from "../../../store/services/multiBodySession";
import { useAppStore } from "../../../store/useAppStore";
import { autoFixLintIssues, lintDocument } from "../../docLinter";
import {
  FIXED_STYLE_ERROR, isMultiBodyWriting, isProjectionMaster, isProtectedWriting, isWritingSnapshot,
  STALE_WRITING_ERROR, writingChangeIssue, writingRevision,
} from "../../writingPolicy";
import { findReferencesToChangedNumbers } from "../../numbering";
import { buildChangedReferenceSummary } from "../../odxml/index";
import { checkInstalledFonts, isTauriRuntime } from "../../tauri";
import type { DocBlock, FontCheckResult } from "../../../types/document";
import {
  checkEditableDocumentOwnership,
  collectStyleFontList,
  toolErr,
  toolOk,
  type AgentStoreState,
  type ToolExecutionOutcome,
} from "./shared";

// Never forward diagnostics from a rejected writing snapshot to either model.
function checkLive(store: AgentStoreState): ToolExecutionOutcome | undefined {
  const current = useAppStore.getState();
  if (!stillActive(current, store) || current.styleStudioOpen) {
    return toolErr({ error: STALE_WRITING_ERROR });
  }
  try {
    const { recovery, recoveryIssue } = sessionFor(current);
    if (recovery || recoveryIssue) return toolErr({ error: "[OD_PROTECTED] 请先处理恢复草稿。" });
  } catch {
    return toolErr({ error: STALE_WRITING_ERROR });
  }
}

export function executeInspectStyleProfile(
  _args: Record<string, unknown>,
  store: AgentStoreState
): ToolExecutionOutcome {
  if (isMultiBodyWriting(store)) {
    const issue = checkLive(store);
    if (issue) return issue;
    const { page, typography, table, numbering } = store.effectiveStyle;
    const { enabled, h1Pattern, h2Pattern, h3Pattern, h4Pattern } = numbering;
    // Only formatting used for writing. Library entries, source metadata,
    // header text, examples and authoring layouts are not tool context.
    return toolOk({
      readOnly: true, availableStyles: [],
      activeStyle: { page, typography, table, numbering: { enabled, h1Pattern, h2Pattern, h3Pattern, h4Pattern } },
    });
  }
  const active = store.getActiveStyle();
  if (store.styleStudioOpen || isProjectionMaster(store.activeNativeTemplate)) return toolErr({error:STALE_WRITING_ERROR});
  if (isProtectedWriting(store) || isWritingSnapshot(store.activeNativeTemplate)) {
    const issue = checkEditableDocumentOwnership();
    if (issue) return toolErr({error:issue});
    const { id,name,category,page,typography,table,numbering } = active;
    return toolOk({readOnly:isProtectedWriting(store),activeStyle:{id,name,category,page,typography,table,numbering},
      availableStyles:[],note:"可复用表格和写作目标请查看 od_tree 的 writing。"});
  }
  // A direct master is available only in the creation picker. Never advertise
  // its title as an Agent style option, even beside a detached snapshot.
  const masters = new Set(store.dotxTemplates.filter(isProjectionMaster).map(entry => entry.id));
  const all = store.getAllStyles().filter(style => !masters.has(style.id)).map((s) => ({
    id: s.id,
    name: s.name,
    category: s.category,
  }));
  return toolOk({ activeStyle: active, availableStyles: all });
}

export function executeUpdateStyleProfile(
  args: Record<string, unknown>,
  store: AgentStoreState
): ToolExecutionOutcome {
  if (isProtectedWriting(store) || store.pendingDiff?.writingBatch || store.styleStudioOpen ||
      store.dotxTemplates.some(t => isProjectionMaster(t) && t.id === args.styleId)) return toolErr({ error: FIXED_STYLE_ERROR });
  if (args.styleId) {
    const target = store
      .getAllStyles()
      .find((s) => s.id === String(args.styleId));
    if (!target) {
      return toolErr({ error:"未找到可用的样式。" });
    }
    if (!store.switchDocumentTemplate(target.id)) {
      return toolErr({ error: "无法切换模板，请检查目标模板能否保留当前文档引用的标题版式和级别。" });
    }
  }

  const hasTweaks =
    args.bodyFontZh !== undefined ||
    args.bodySizePt !== undefined ||
    args.bodyLineSpacingValue !== undefined ||
    args.bodyFirstLineIndentChars !== undefined ||
    args.tableStyle !== undefined ||
    args.numberingEnabled !== undefined;

  if (hasTweaks) {
    const next = cloneStyleProfile(useAppStore.getState().getActiveStyle());
    if (args.bodyFontZh) next.typography.body.fontZh = String(args.bodyFontZh);
    if (args.bodySizePt) next.typography.body.sizePt = Number(args.bodySizePt);
    if (args.bodyLineSpacingValue) {
      next.typography.body.lineSpacingValue = Number(args.bodyLineSpacingValue);
    }
    if (args.bodyFirstLineIndentChars !== undefined) {
      next.typography.body.firstLineIndentChars = Number(
        args.bodyFirstLineIndentChars
      );
    }
    if (args.tableStyle) next.table.style = String(args.tableStyle);
    if (args.numberingEnabled !== undefined) {
      next.numbering.enabled = Boolean(args.numberingEnabled);
    }
    const ok = useAppStore.getState().applyStyleToCurrentDoc(next);
    if (!ok) {
      return toolErr({
        error: "文档级样式覆写校验未通过，请检查标题版式引用、字号、行距和缩进。",
      });
    }
  }

  const latest = useAppStore.getState();
  return toolOk({
    ok: true,
    activeStyleId: latest.activeStyleId,
    overrideCount: Object.keys(latest.docOverrides).length,
  });
}

export async function executeLintDocument(
  args: Record<string, unknown>,
  store: AgentStoreState
): Promise<ToolExecutionOutcome> {
  const checkFonts = Boolean(args.checkFonts);
  const autoFix = Boolean(args.autoFix);
  const multiBody = isMultiBodyWriting(store);
  if (multiBody) {
    if (autoFix) return toolErr({ error: "[OD_PROTECTED] 多正文文档只支持检查，请按可写区域提交修改建议。" });
    const issue = checkLive(store);
    if (issue) return issue;
    if (checkFonts && !isTauriRuntime()) return toolErr({ error: "[OD_PROTECTED] 请在桌面端检查已安装的字体。" });
  } else {
    const ownershipErr = checkEditableDocumentOwnership();
    if (ownershipErr) return toolErr({ error: ownershipErr });
  }
  let fontChecks: FontCheckResult[] | undefined;
  if (checkFonts && isTauriRuntime()) {
    try {
      fontChecks = await checkInstalledFonts(collectStyleFontList());
    } catch {
      if (multiBody) return toolErr({ error: "[OD_PROTECTED] 字体检查未完成，请重试。" });
      fontChecks = undefined;
    }
  }

  if (multiBody) {
    if (checkFonts) {
      const issue = checkLive(store);
      if (issue) return issue;
    }
    const report = lintDocument(store.document, store.effectiveStyle, { fontChecks });
    // Report committed content only. Do not replace the user's lint state or
    // offer repairs that would operate across fixed and writable content.
    const issues = report.issues.map(({ suggestion: _omit, ...item }) => ({ ...item, autoFixable: false }));
    return toolOk({ ok: true, readOnly: true, autoFixed: false, fixedCount: 0, report: { ...report, issues } });
  }
  const current = useAppStore.getState();
  if (isMultiBodyWriting(current) || current.activeFilePath !== store.activeFilePath ||
      current.document.id !== store.document.id || current.editRevision !== store.editRevision ||
      current.styleVersion !== store.styleVersion || writingRevision(store) !== writingRevision(current)) {
    return toolErr({ error: STALE_WRITING_ERROR });
  }
  const curDoc = current.document;
  const curStyle = current.getActiveStyle();
  const activeNative = current.activeNativeTemplate;
  const nativeTemplate =
    activeNative && activeNative.id === curStyle.id ? activeNative : null;
  let fixedCount = 0;
  let targetDoc = curDoc;
  let staleReferences: { blockId: string; referenceText: string; message: string }[] = [];

  if (autoFix) {
    const fixed = autoFixLintIssues(curDoc, curStyle, undefined, {
      nativeTemplate,
    });
    fixedCount = fixed.fixedCount;
    if (fixedCount > 0) {
      targetDoc = fixed.doc;
      if (curStyle.numbering.enabled) {
        const refSummary = buildChangedReferenceSummary(
          curDoc.blocks,
          targetDoc.blocks,
          curStyle.numbering
        );
        staleReferences = refSummary.staleReferences.map((h) => ({
          blockId: h.blockId,
          referenceText: h.referenceText,
          message: h.message,
        }));
      } else {
        const prevHeadings = new Map<string, Extract<DocBlock, { type: "heading" }>>();
        for (const b of curDoc.blocks) {
          if (b.type === "heading") prevHeadings.set(b.id, b);
        }
        const changes = targetDoc.blocks
          .filter(
            (b): b is Extract<DocBlock, { type: "heading" }> => b.type === "heading"
          )
          .flatMap((b) => {
            const prev = prevHeadings.get(b.id);
            if (!prev || (prev.numPrefix ?? "") === (b.numPrefix ?? "")) return [];
            return [
              {
                blockId: b.id,
                level: b.level,
                oldPrefix: prev.numPrefix ?? "",
                newPrefix: b.numPrefix ?? "",
                text: b.text,
              },
            ];
          });
        if (changes.length > 0) {
          staleReferences = findReferencesToChangedNumbers(
            targetDoc.blocks,
            changes
          ).map((h) => ({
            blockId: h.blockId,
            referenceText: h.referenceText,
            message: h.message,
          }));
        }
      }
      const issue = writingChangeIssue(useAppStore.getState(), targetDoc);
      if (issue) return toolErr({ error: issue });
      if (!store.updateDocument(targetDoc, true)) return toolErr({ error: "文档修改校验未通过。" });
    }
  }

  const report = lintDocument(targetDoc, curStyle, {
    fontChecks,
    nativeTemplate,
  });
  useAppStore.setState({ lintReport: report });
  return toolOk({
    ok: true,
    autoFixed: autoFix,
    fixedCount,
    ...(staleReferences.length > 0 ? { staleReferences } : {}),
    report,
  });
}

async function exportFile(
  format: "docx" | "pdf", args: Record<string, unknown>, store: AgentStoreState
): Promise<ToolExecutionOutcome> {
  const multiBody = isMultiBodyWriting(store);
  if (multiBody) {
    const issue = checkLive(store);
    if (issue) return issue;
    if (!isTauriRuntime() || store.activeNativeTemplate?.multiBody?.pending) {
      return toolErr({ error: "[OD_PROTECTED] 请在桌面端完成审阅后再导出。" });
    }
  }
  if (args.filename !== undefined && (typeof args.filename !== "string" || !args.filename.trim())) {
    return toolErr({ ok: false, code: "EXPORT_FAILED", error: "输出文件名无效。" });
  }
  const failed = () => toolErr({ ok: false, code: "EXPORT_FAILED", error: "导出取消或未确认生成文件。" });
  try {
    const result = format === "docx"
      ? { ok: true, outputPath: await store.exportActiveDocx(args.filename) }
      : await store.exportActivePdf(args.filename);
    if (multiBody || isMultiBodyWriting(useAppStore.getState())) {
      if (!multiBody) return toolErr({ error: STALE_WRITING_ERROR });
      const issue = checkLive(store);
      if (issue) return issue;
    }
    if (result && "fallbackPrint" in result && result.fallbackPrint) {
      return toolErr({ ok: false, code: "PRINT_PENDING", fallbackPrint: true, error: "已转交打印，尚未确认保存 PDF 文件。" });
    }
    if (result?.ok !== true || typeof result.outputPath !== "string" || !result.outputPath.trim()) return failed();
    return toolOk(multiBody ? { ok: true, outputPath: result.outputPath } : result);
  } catch {
    return failed();
  }
}

export const executeExportDocx = (args: Record<string, unknown>, store: AgentStoreState) =>
  exportFile("docx", args, store);

export const executeExportPdf = (args: Record<string, unknown>, store: AgentStoreState) =>
  exportFile("pdf", args, store);
