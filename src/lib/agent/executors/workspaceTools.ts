import { stillActive } from "../../../store/services/multiBodySession";
import { useAppStore } from "../../../store/useAppStore";
import { isWorkspaceTrackedPath, normalizeFsPath, pathsEqual } from "../../pathUtils";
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
  resolveWorkspacePath,
  toolErr,
  toolOk,
  type AgentStoreState,
  type ToolExecutionOutcome,
} from "./shared";

const REFERENCE_ERROR = "[OD_PROTECTED] 仅可读取工作区内列出的参考文件，当前多正文请用 od_tree、od_read 或 od_search。";

function workspaceError(store: AgentStoreState, message: string) {
  return toolErr({ error: isMultiBodyWriting(store) ? "[OD_PROTECTED] " + message : message });
}

function visibleFiles(store: AgentStoreState) {
  const files = flattenTree(store.fileTree);
  if (!isMultiBodyWriting(store)) return files;
  const root = store.workspacePath;
  return root ? files.filter(f => isWorkspaceTrackedPath(f.path, root)) : [];
}

// A workspace lookup is never an alternate reader for the active package.
// Match against the scanned paths before dispatch, including for text files.
function referenceFiles(store: AgentStoreState) {
  return new Map(visibleFiles(store)
    .filter(f => !pathsEqual(f.path, store.activeFilePath))
    .map(file => [normalizeFsPath(file.path), file]));
}

function switched(store: AgentStoreState): boolean {
  const now = useAppStore.getState();
  return (isMultiBodyWriting(store) || isMultiBodyWriting(now)) &&
    (!stillActive(now, store) || now.workspacePath !== store.workspacePath);
}

export function executeListWorkspaceFiles(
  _args: Record<string, unknown>,
  store: AgentStoreState
): ToolExecutionOutcome {
  return toolOk({
    workspacePath: store.workspacePath,
    files: visibleFiles(store),
  });
}

export async function executeReadWorkspaceFile(
  args: Record<string, unknown>,
  store: AgentStoreState
): Promise<ToolExecutionOutcome> {
  const multiBody = isMultiBodyWriting(store);
  if (multiBody && typeof args.path !== "string") return toolErr({ error: REFERENCE_ERROR });
  const requested = resolveWorkspacePath(String(args.path ?? ""));
  const resolved = multiBody ? referenceFiles(store).get(normalizeFsPath(requested))?.path : requested;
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
      : await readTextFile(resolved);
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
  } catch (e) {
    if (switched(store)) return toolErr({ error: STALE_WRITING_ERROR });
    return toolErr({ error: multiBody ? REFERENCE_ERROR : String(e) });
  }
}

export async function executeSearchWorkspace(
  args: Record<string, unknown>,
  store: AgentStoreState
): Promise<ToolExecutionOutcome> {
  if (isMultiBodyWriting(store) && typeof args.query !== "string") {
    return workspaceError(store, "搜索关键词 query 必须是字符串");
  }
  const query = String(args.query ?? "").trim();
  if (!query) {
    return workspaceError(store, "搜索关键词 query 不能为空");
  }
  if (!isTauriRuntime()) {
    return workspaceError(store, "当前处于纯浏览器预览模式，无法搜索本地工作区");
  }
  if (!store.workspacePath) {
    return workspaceError(store, "尚未打开本地工作区目录");
  }
  try {
    const maxResults =
      args.maxResults !== undefined ? Number(args.maxResults) : 30;
    const hits = await searchWorkspace(store.workspacePath, query, maxResults);
    if (switched(store)) return toolErr({ error: STALE_WRITING_ERROR });
    if (isMultiBodyWriting(store)) {
      const visible = referenceFiles(store);
      const matches = hits.flatMap(({ path, lineNumber, snippet, matchCount }) => {
        const file = visible.get(normalizeFsPath(path));
        return file ? [{ ...file, lineNumber, snippet, matchCount }] : [];
      });
      return toolOk({ totalHits: matches.length, hits: matches });
    }
    return toolOk({ query, totalHits: hits.length, hits });
  } catch (e) {
    if (switched(store)) return toolErr({ error: STALE_WRITING_ERROR });
    return toolErr({ error: isMultiBodyWriting(store) ? REFERENCE_ERROR : String(e) });
  }
}
