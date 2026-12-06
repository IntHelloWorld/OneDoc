import {
  extractDocxText,
  extractOdText,
  extractPdfText,
  isTauriRuntime,
  readTextFile,
  searchWorkspace,
} from "../../tauri";
import {
  flattenTree,
  resolveWorkspacePath,
  toolErr,
  toolOk,
  type AgentStoreState,
  type ToolExecutionOutcome,
} from "./shared";

export function executeListWorkspaceFiles(
  _args: Record<string, unknown>,
  store: AgentStoreState
): ToolExecutionOutcome {
  return toolOk({
    workspacePath: store.workspacePath,
    files: flattenTree(store.fileTree),
  });
}

export async function executeReadWorkspaceFile(
  args: Record<string, unknown>,
  _store: AgentStoreState
): Promise<ToolExecutionOutcome> {
  const inputPath = String(args.path ?? "");
  const resolved = resolveWorkspacePath(inputPath);
  if (!isTauriRuntime()) {
    return toolErr({
      error: "当前处于纯浏览器预览模式，无法读取本地文件系统",
    });
  }
  try {
    const lower = resolved.toLowerCase();
    const text = lower.endsWith(".od")
      ? await extractOdText(resolved)
      : lower.endsWith(".docx") || lower.endsWith(".doc")
      ? await extractDocxText(resolved)
      : lower.endsWith(".pdf")
      ? await extractPdfText(resolved)
      : await readTextFile(resolved);
    const offset = Math.max(0, Math.floor(Number(args.offset ?? 0) || 0));
    const limit = Math.min(
      50000,
      Math.max(100, Math.floor(Number(args.limit ?? 12000) || 12000))
    );
    const content = text.slice(offset, offset + limit);
    const hasMore = offset + content.length < text.length;
    return toolOk({
      path: resolved,
      totalLength: text.length,
      offset,
      limit,
      content,
      hasMore,
      truncated: hasMore,
    });
  } catch (e) {
    return toolErr({ error: String(e) });
  }
}

export async function executeSearchWorkspace(
  args: Record<string, unknown>,
  store: AgentStoreState
): Promise<ToolExecutionOutcome> {
  const query = String(args.query ?? "").trim();
  if (!query) {
    return toolErr({ error: "搜索关键词 query 不能为空" });
  }
  if (!isTauriRuntime()) {
    return toolErr({
      error: "当前处于纯浏览器预览模式，无法搜索本地工作区",
    });
  }
  if (!store.workspacePath) {
    return toolErr({ error: "尚未打开本地工作区目录" });
  }
  try {
    const maxResults =
      args.maxResults !== undefined ? Number(args.maxResults) : 30;
    const hits = await searchWorkspace(store.workspacePath, query, maxResults);
    return toolOk({ query, totalHits: hits.length, hits });
  } catch (e) {
    return toolErr({ error: String(e) });
  }
}
