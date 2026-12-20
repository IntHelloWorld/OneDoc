import { cloneStyleProfile } from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import { autoFixLintIssues, lintDocument } from "../../docLinter";
import {
  FIXED_STYLE_ERROR, isProtectedWriting, STALE_WRITING_ERROR, writingChangeIssue, writingRevision,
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

export function executeInspectStyleProfile(
  _args: Record<string, unknown>,
  store: AgentStoreState
): ToolExecutionOutcome {
  const active = store.getActiveStyle();
  const all = store.getAllStyles().map((s) => ({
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
  if (isProtectedWriting(store)) return toolErr({ error: FIXED_STYLE_ERROR });
  if (args.styleId) {
    const target = store
      .getAllStyles()
      .find((s) => s.id === String(args.styleId));
    if (!target) {
      return toolErr({ error: `未找到样式 ID: ${String(args.styleId)}` });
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
  const ownershipErr = checkEditableDocumentOwnership();
  if (ownershipErr) {
    return toolErr({ error: ownershipErr });
  }
  const checkFonts = Boolean(args.checkFonts);
  const autoFix = Boolean(args.autoFix);
  let fontChecks: FontCheckResult[] | undefined;
  if (checkFonts && isTauriRuntime()) {
    try {
      fontChecks = await checkInstalledFonts(collectStyleFontList());
    } catch {
      fontChecks = undefined;
    }
  }

  if (autoFix && writingRevision(store) !== writingRevision(useAppStore.getState())) {
    return toolErr({ error: STALE_WRITING_ERROR });
  }
  const curDoc = useAppStore.getState().document;
  const curStyle = useAppStore.getState().getActiveStyle();
  const activeNative = useAppStore.getState().activeNativeTemplate;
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

export async function executeExportDocx(
  args: Record<string, unknown>,
  store: AgentStoreState
): Promise<ToolExecutionOutcome> {
  const filename = args.filename ? String(args.filename) : undefined;
  const out = await store.exportActiveDocx(filename);
  return out
    ? toolOk({ ok: true, outputPath: out })
    : toolErr({ ok: false, outputPath: null });
}

export async function executeExportPdf(
  args: Record<string, unknown>,
  store: AgentStoreState
): Promise<ToolExecutionOutcome> {
  const filename = args.filename ? String(args.filename) : undefined;
  const res = await store.exportActivePdf(filename);
  if (!res) {
    return toolErr({ ok: false, message: "用户取消导出或未生成输出路径" });
  }
  return res.ok || res.fallbackPrint ? toolOk(res) : toolErr(res);
}
