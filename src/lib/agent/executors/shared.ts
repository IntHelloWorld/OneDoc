import { useAppStore } from "../../../store/useAppStore";
import {
  serializeBlocksWithLineMap,
  type CanonicalOdXmlState,
} from "../../odxml/index";
import type { DocBlock } from "../../../types/document";
import type { FileTreeNode } from "../../../types/workspace";

export type AgentStoreState = ReturnType<typeof useAppStore.getState>;

export interface ToolExecutionOutcome {
  result: string;
  isError: boolean;
}

export type ToolExecutor = (
  args: Record<string, unknown>,
  store: AgentStoreState
) => Promise<ToolExecutionOutcome> | ToolExecutionOutcome;

export function toolOk(payload: unknown): ToolExecutionOutcome {
  return { result: JSON.stringify(payload), isError: false };
}

export function toolErr(payload: unknown): ToolExecutionOutcome {
  return { result: JSON.stringify(payload), isError: true };
}

export function isPlainJsonActive(): boolean {
  const { activeFileKind, activeFileName } = useAppStore.getState();
  return (
    activeFileKind === "txt" &&
    Boolean(activeFileName?.toLowerCase().endsWith(".json"))
  );
}

export function checkEditableDocumentOwnership(): string | null {
  const { activeFileKind, activeFileName, activeFilePath } = useAppStore.getState();
  const pathHint = activeFilePath ? `（路径: ${activeFilePath}）` : "";
  if (activeFileKind === "docx") {
    return `当前打开的「${activeFileName}」${pathHint}是外部只读 .docx 文件，严禁通过 od_tree / od_read / od_search / od_edit / od_write 读取或改写其内容。如需查看或无损修订原 .docx，请调用 inspect_docx_structure + patch_existing_docx（或 read_workspace_file）；如需使用 OneDoc 模板深度重编，请提示用户先在界面中将其转换为 .od 文档。`;
  }
  if (activeFileKind === "pdf") {
    return `当前打开的「${activeFileName}」${pathHint}是只读 .pdf 文件，不支持通过 od_* 工具读取或编辑改写；请调用 read_workspace_file 读取其提取文本，或提示用户先在界面中将其导入为 .od 文档。`;
  }
  if (isPlainJsonActive()) {
    return `当前打开的「${activeFileName}」${pathHint}是普通 .json 纯文本文件（非 .od 语义文档），应使用 read_workspace_file 直接阅读并向用户说明，不能按 .od XML 读取、检索或改写。`;
  }
  return null;
}

/**
 * Collect the complete set of baseline block IDs (including all blocks in
 * `document.blocks`, any active `pendingDiff.baseBlocks`, and `pendingDiff.proposedBlocks`)
 * so `odXmlToBlocks` never recycles a deleted block's ID and confuses `docDiff`.
 */
export function collectBaselineBlockIds(): Set<string> {
  const state = useAppStore.getState();
  const ids = new Set<string>();
  for (const b of state.document.blocks) {
    if (b.id) ids.add(b.id);
  }
  if (state.pendingDiff) {
    for (const b of state.pendingDiff.baseBlocks) {
      if (b.id) ids.add(b.id);
    }
    for (const b of state.pendingDiff.proposedBlocks) {
      if (b.id) ids.add(b.id);
    }
  }
  return ids;
}

export function getWorkingDocumentBlocks(): DocBlock[] {
  const state = useAppStore.getState();
  return state.pendingDiff
    ? state.pendingDiff.proposedBlocks
    : state.document.blocks;
}


export function getCanonicalCurrentOdXml(): CanonicalOdXmlState {
  const state = useAppStore.getState();
  const activeStyle = state.getActiveStyle();
  const blocks = getWorkingDocumentBlocks();
  if (state.odCorruptError && !state.pendingDiff) {
    return {
      xml: state.odDocXml,
      lineMap: new Map(),
      blocks,
      corruptError: state.odCorruptError,
    };
  }
  const { xml, lineMap } = serializeBlocksWithLineMap(blocks, {
    profile: activeStyle,
  });
  return { xml, lineMap, blocks, corruptError: null };
}

export function flattenTree(
  nodes: FileTreeNode[]
): { path: string; relativePath: string; kind: string }[] {
  const out: { path: string; relativePath: string; kind: string }[] = [];
  for (const n of nodes) {
    if (n.isDir && n.children) {
      out.push(...flattenTree(n.children));
    } else if (!n.isDir) {
      out.push({ path: n.path, relativePath: n.relativePath, kind: n.kind });
    }
  }
  return out;
}

export function normalizePathSlashes(p: string): string {
  return p.replace(/\\/g, "/");
}

export function resolveWorkspacePath(inputPath: string): string {
  const store = useAppStore.getState();
  const flat = flattenTree(store.fileTree);
  const normInput = normalizePathSlashes(inputPath.trim());
  const matched =
    flat.find(
      (f) =>
        f.path === inputPath ||
        f.relativePath === inputPath ||
        normalizePathSlashes(f.path) === normInput ||
        normalizePathSlashes(f.relativePath) === normInput
    ) ?? null;
  if (matched) return matched.path;

  const isAbs = /^[a-zA-Z]:[\\/]|^\\\\|^\//.test(inputPath);
  if (!isAbs && store.workspacePath) {
    const sep = store.workspacePath.includes("/") && !store.workspacePath.includes("\\") ? "/" : "\\";
    return `${store.workspacePath.replace(/[\\/]+$/, "")}${sep}${inputPath.replace(/^[\\/]+/, "")}`;
  }
  return inputPath;
}

export function collectStyleFontList(): string[] {
  const style = useAppStore.getState().getActiveStyle();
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
  return fonts;
}
