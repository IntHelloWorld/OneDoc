import { stillActive } from "../../../store/services/multiBodySession";
import { useAppStore } from "../../../store/useAppStore";
import {
  getBaseName, isPrivateReferencePath, isWorkspaceTrackedPath, normalizeFsPath, pathsEqual, resolveWorkspacePath,
} from "../../pathUtils";
import { isMultiBodyWriting, STALE_WRITING_ERROR } from "../../writingPolicy";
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
  toolErr,
  toolOk,
  type AgentStoreState,
  type ToolExecutionOutcome,
} from "./shared";

const REFERENCE_ERROR = "[OD_PROTECTED] 无法读取参考资料。请选择工作区中可用的文件，当前文档请使用 od_tree、od_read 或 od_search。";

function publicReference(path: string) {
  return /\.(od|docx?|pdf|md|markdown|txt|json)$/i.test(path) &&
    !path.split(/[\\/]/).includes("..") && !isPrivateReferencePath(path);
}

export function referenceAttachments(store: AgentStoreState) {
  return isMultiBodyWriting(store) ? [] : store.attachedFiles.filter(file => publicReference(file.path));
}

function workspaceError(store: AgentStoreState, message: string) {
  return toolErr({ error: isMultiBodyWriting(store) ? "[OD_PROTECTED] " + message : message });
}

function visibleFiles(store: AgentStoreState) {
  const root = store.workspacePath;
  return root ? flattenTree(store.fileTree).filter(f => isWorkspaceTrackedPath(f.path, root)) : [];
}

// A workspace lookup is never an alternate reader for an active multi-body package.
function referenceFiles(store: AgentStoreState) {
  const excludeActive = isMultiBodyWriting(store);
  return new Map(visibleFiles(store)
    .filter(f => !excludeActive || !pathsEqual(f.path, store.activeFilePath))
    .map(file => [normalizeFsPath(file.path), file]));
}

function referencePath(store: AgentStoreState, path: string) {
  const files = referenceFiles(store);
  const requested = resolveWorkspacePath(path, store.workspacePath, [...files.values()]);
  const scanned = files.get(normalizeFsPath(requested));
  if (scanned || isMultiBodyWriting(store)) return scanned?.path;
  // Preserve explicit references selected by the user outside a workspace.
  const attached = referenceAttachments(store).find(file => pathsEqual(file.path, requested));
  if (attached) return attached.path;
  const active = store.activeFilePath;
  if (active && pathsEqual(active, requested) && publicReference(active) &&
      (store.activeFileKind === "docx" || store.activeFileKind === "pdf" || /\.json$/i.test(active))) {
    return active;
  }
}

function switched(store: AgentStoreState): boolean {
  const now = useAppStore.getState();
  if (now.workspacePath !== store.workspacePath || now.activeFilePath !== store.activeFilePath ||
      now.document.id !== store.document.id || now.fileTree !== store.fileTree ||
      now.attachedFiles !== store.attachedFiles) return true;
  return (isMultiBodyWriting(store) || isMultiBodyWriting(now)) && !stillActive(now, store);
}

export function executeListWorkspaceFiles(
  _args: Record<string, unknown>,
  store: AgentStoreState
): ToolExecutionOutcome {
  if (store.workspacePath && isPrivateReferencePath(store.workspacePath)) return toolErr({ error: REFERENCE_ERROR });
  return toolOk({
    workspacePath: store.workspacePath,
    files: visibleFiles(store),
  });
}

export async function executeReadWorkspaceFile(
  args: Record<string, unknown>,
  store: AgentStoreState
): Promise<ToolExecutionOutcome> {
  if (typeof args.path !== "string" || !args.path.trim()) return toolErr({ error: REFERENCE_ERROR });
  const resolved = referencePath(store, args.path);
  if (resolved === undefined) return toolErr({ error: REFERENCE_ERROR });
  if (!isTauriRuntime()) {
    return workspaceError(store, "当前处于纯浏览器预览模式，无法读取本地文件系统");
  }
  try {
    const lower = resolved.toLowerCase();
    const text = lower.endsWith(".od")
      ? await extractOdText(resolved)
      : lower.endsWith(".docx") || lower.endsWith(".doc")
      ? await extractDocxText(resolved)
      : lower.endsWith(".pdf")
      ? await extractPdfText(resolved)
      : await readTextFile(resolved, { reference: true });
    if (switched(store)) return toolErr({ error: STALE_WRITING_ERROR });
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
  } catch {
    if (switched(store)) return toolErr({ error: STALE_WRITING_ERROR });
    return toolErr({ error: REFERENCE_ERROR });
  }
}

export async function executeSearchWorkspace(
  args: Record<string, unknown>,
  store: AgentStoreState
): Promise<ToolExecutionOutcome> {
  if (typeof args.query !== "string") {
    return workspaceError(store, "搜索关键词 query 必须是字符串");
  }
  const query = args.query.trim();
  if (!query) {
    return workspaceError(store, "搜索关键词 query 不能为空");
  }
  if (!isTauriRuntime()) {
    return workspaceError(store, "当前处于纯浏览器预览模式，无法搜索本地工作区");
  }
  if (!store.workspacePath) {
    return workspaceError(store, "尚未打开本地工作区目录");
  }
  if (isPrivateReferencePath(store.workspacePath)) return toolErr({ error: REFERENCE_ERROR });
  try {
    const maxResults =
      args.maxResults !== undefined ? Number(args.maxResults) : 30;
    const hits = await searchWorkspace(store.workspacePath, query, maxResults);
    if (switched(store)) return toolErr({ error: STALE_WRITING_ERROR });
    const visible = referenceFiles(store);
    const matches = hits.flatMap(({ path, lineNumber, snippet, matchCount }) => {
      const file = visible.get(normalizeFsPath(path));
      return file ? [{ ...file, name: getBaseName(file.path), lineNumber, snippet, matchCount }] : [];
    });
    return toolOk({ ...(isMultiBodyWriting(store) ? {} : { query }), totalHits: matches.length, hits: matches });
  } catch {
    if (switched(store)) return toolErr({ error: STALE_WRITING_ERROR });
    return toolErr({ error: REFERENCE_ERROR });
  }
}
