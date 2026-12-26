import type { OneDocToolName } from "@onedoc/agent-protocol";
import { useAppStore } from "../../store/useAppStore";
import { writingTool } from "./executors/multiBodyTools";
import {
  executeOdEdit,
  executeOdRead,
  executeOdSearch,
  executeOdTree,
  executeOdWrite,
} from "./executors/odTools";
import {
  toolErr,
  type ToolExecutionOutcome,
  type ToolExecutor,
} from "./executors/shared";
import {
  executeExportDocx,
  executeExportPdf,
  executeInspectStyleProfile,
  executeLintDocument,
  executeUpdateStyleProfile,
} from "./executors/styleLintExportTools";
import {
  executeListWorkspaceFiles,
  executeReadWorkspaceFile,
  executeSearchWorkspace,
} from "./executors/workspaceTools";

export type { ToolExecutionOutcome, ToolExecutor };

/**
 * Compile-time exhaustiveness lock: every tool declared in
 * `ONEDOC_TOOL_DEFINITIONS` (`@onedoc/agent-protocol`) MUST have an executor here.
 */
export const TOOL_EXECUTORS: Record<OneDocToolName, ToolExecutor> = {
  od_tree: writingTool("od_tree", executeOdTree),
  od_read: writingTool("od_read", executeOdRead),
  od_search: writingTool("od_search", executeOdSearch),
  od_edit: writingTool("od_edit", executeOdEdit),
  od_write: writingTool("od_write", executeOdWrite),
  inspect_style_profile: executeInspectStyleProfile,
  list_workspace_files: executeListWorkspaceFiles,
  read_workspace_file: executeReadWorkspaceFile,
  search_workspace: executeSearchWorkspace,
  update_style_profile: executeUpdateStyleProfile,
  lint_document: executeLintDocument,
  export_docx: executeExportDocx,
  export_pdf: executeExportPdf,
};

export async function executeTool(
  name: string,
  argsRaw: string
): Promise<ToolExecutionOutcome> {
  const store = useAppStore.getState();
  let args: Record<string, unknown> = {};
  try {
    args = argsRaw.trim() ? JSON.parse(argsRaw) : {};
  } catch {
    return toolErr({ error: "工具参数 JSON 解析失败" });
  }
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    return toolErr({ error: "工具参数必须为 JSON 对象" });
  }

  if (!Object.prototype.hasOwnProperty.call(TOOL_EXECUTORS, name)) {
    return toolErr({ error: `未知工具: ${name}` });
  }

  const executor = TOOL_EXECUTORS[name as OneDocToolName];
  return await executor(args, store);
}
