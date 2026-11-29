import {
  inspectDocxParagraphs,
  isTauriRuntime,
  patchDocx,
} from "../../tauriBridge";
import type { DocxPatchOperation } from "../../../types/document";
import {
  resolveWorkspacePath,
  toolErr,
  toolOk,
  type AgentStoreState,
  type ToolExecutionOutcome,
} from "./shared";

export function normalizePatchOperations(rawOps: unknown[]): DocxPatchOperation[] {
  const ops: DocxPatchOperation[] = [];
  for (const item of rawOps) {
    const r = (item ?? {}) as Record<string, unknown>;
    const op = String(r.op ?? r.type ?? "");
    const paragraphIndex = Number(r.paragraphIndex ?? r.paragraph_index ?? 0);
    const asTrackChange =
      r.asTrackChange !== undefined
        ? Boolean(r.asTrackChange)
        : r.as_track_change !== undefined
        ? Boolean(r.as_track_change)
        : undefined;

    switch (op) {
      case "replace_paragraph":
        ops.push({
          op: "replace_paragraph",
          paragraphIndex,
          newText: String(r.newText ?? r.new_text ?? ""),
          ...(asTrackChange !== undefined ? { asTrackChange } : {}),
        });
        break;
      case "find_replace":
        ops.push({
          op: "find_replace",
          find: String(r.find ?? ""),
          replace: String(r.replace ?? ""),
          ...(r.occurrence !== undefined ? { occurrence: Number(r.occurrence) } : {}),
          ...(asTrackChange !== undefined ? { asTrackChange } : {}),
        });
        break;
      case "insert_after":
        ops.push({
          op: "insert_after",
          paragraphIndex,
          text: String(r.text ?? ""),
          ...(r.styleId ?? r.style_id
            ? { styleId: String(r.styleId ?? r.style_id) }
            : {}),
          ...(asTrackChange !== undefined ? { asTrackChange } : {}),
        });
        break;
      case "delete_paragraph":
        ops.push({
          op: "delete_paragraph",
          paragraphIndex,
          ...(asTrackChange !== undefined ? { asTrackChange } : {}),
        });
        break;
      case "add_comment":
        ops.push({
          op: "add_comment",
          paragraphIndex,
          ...(r.targetText ?? r.target_text
            ? { targetText: String(r.targetText ?? r.target_text) }
            : {}),
          comment: String(r.comment ?? ""),
          ...(r.author ? { author: String(r.author) } : {}),
        });
        break;
    }
  }
  return ops;
}

export async function executeInspectDocxStructure(
  args: Record<string, unknown>,
  _store: AgentStoreState
): Promise<ToolExecutionOutcome> {
  if (!isTauriRuntime()) {
    return toolErr({
      error: "当前处于纯浏览器预览模式，无法解析本地 .docx 文件",
    });
  }
  const inputPath = String(args.path ?? "");
  if (!inputPath.trim()) {
    return toolErr({ error: "缺少 .docx 文件路径 path" });
  }
  const resolved = resolveWorkspacePath(inputPath);
  try {
    const all = await inspectDocxParagraphs(resolved);
    const startIndex = Math.max(
      0,
      Math.floor(Number(args.startIndex ?? 0) || 0)
    );
    const limit = Math.min(
      200,
      Math.max(1, Math.floor(Number(args.limit ?? 80) || 80))
    );
    const paragraphs = all.slice(startIndex, startIndex + limit);
    return toolOk({
      path: resolved,
      totalParagraphs: all.length,
      startIndex,
      paragraphs,
      hasMore: startIndex + paragraphs.length < all.length,
    });
  } catch (e) {
    return toolErr({ error: String(e) });
  }
}

export async function executePatchExistingDocx(
  args: Record<string, unknown>,
  store: AgentStoreState
): Promise<ToolExecutionOutcome> {
  if (!isTauriRuntime()) {
    return toolErr({
      error: "当前处于纯浏览器预览模式，无法修补本地 .docx 文件",
    });
  }
  const sourceRaw = String(args.sourcePath ?? "");
  if (!sourceRaw.trim()) {
    return toolErr({ error: "缺少源 .docx 文件路径 sourcePath" });
  }
  const resolvedSource = resolveWorkspacePath(sourceRaw);
  const outputRaw = args.outputPath ? String(args.outputPath).trim() : "";
  const resolvedOutput = outputRaw
    ? resolveWorkspacePath(outputRaw)
    : resolvedSource.toLowerCase().endsWith(".docx")
    ? resolvedSource.replace(/\.docx$/i, "_patched.docx")
    : `${resolvedSource}_patched.docx`;
  const rawOps = Array.isArray(args.operations) ? args.operations : [];
  const ops = normalizePatchOperations(rawOps);
  if (ops.length === 0) {
    return toolErr({ error: "缺少有效的修补操作 operations" });
  }
  const author = args.author ? String(args.author) : "OneDoc AI";
  try {
    const result = await patchDocx(resolvedSource, resolvedOutput, ops, author);
    await store.refreshFileTree();
    return toolOk({ ok: true, ...result });
  } catch (e) {
    return toolErr({ error: String(e) });
  }
}
