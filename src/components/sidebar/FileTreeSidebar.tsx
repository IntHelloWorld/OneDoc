import { isProjectionMaster, isWritingSnapshot } from "../../lib/writingPolicy";
import { useCallback, useMemo, useState } from "react";
import {
  AlertTriangle,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  ListTree,
  PanelLeftClose,
  Paperclip,
  RefreshCw,
  Search,
  ShieldCheck,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import { DEFAULT_LEFT_PANE_WIDTH } from "../../lib/paneLayout";
import { normalizeFsPath } from "../../lib/pathUtils";
import { buildDisplayFileTree } from "../../lib/workspace";
import { useAppStore } from "../../store/useAppStore";
import type { DotxTemplateEntry } from "../../types/style";
import type { FileTreeNode } from "../../types/workspace";
import { UI_BTN_COBALT_CLS, UI_BTN_SOFT_COBALT_CLS } from "../common/FormControls";
import { CollapsedSidebarRail } from "./CollapsedSidebarRail";
import { FileTreeRow, nodeMatchesFilter } from "./FileTreeRow";
import { LintPanel } from "./LintPanel";
import { OutlinePanel } from "./OutlinePanel";

export interface FileTreeSidebarProps {
  width?: number;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
}

export function FileTreeSidebar({
  width,
  collapsed: controlledCollapsed,
  onCollapsedChange,
}: FileTreeSidebarProps = {}) {
  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const collapsed = controlledCollapsed ?? internalCollapsed;
  const setCollapsed = onCollapsedChange ?? setInternalCollapsed;
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState<"od" | "md" | "txt">("od");
  const [newTemplate, setNewTemplate] = useState<DotxTemplateEntry>();
  const [creatingFile, setCreatingFile] = useState(false);
  const [importing, setImporting] = useState(false);
  const busy = importing || creatingFile;

  const workspacePath = useAppStore((s) => s.workspacePath);
  const fileTree = useAppStore((s) => s.fileTree);
  const workspaceScanError = useAppStore((s) => s.workspaceScanError);
  const workspaceWatchDegraded = useAppStore((s) => s.workspaceWatchDegraded);
  const activeFilePath = useAppStore((s) => s.activeFilePath);
  const activeFileName = useAppStore((s) => s.activeFileName);
  const activeFileKind = useAppStore((s) => s.activeFileKind);
  const activeFileDeletedOnDisk = useAppStore((s) => s.activeFileDeletedOnDisk);
  const attachedFiles = useAppStore((s) => s.attachedFiles);
  const sidebarTab = useAppStore((s) => s.sidebarTab);
  const lintReport = useAppStore((s) => s.lintReport);
  const nativeDotxTemplates = useAppStore((s) => s.dotxTemplates);
  const detachedWriting = useAppStore((s) => isWritingSnapshot(s.activeNativeTemplate));
  const selectionChanged = newTemplate && !nativeDotxTemplates.some(t =>
    t.id === newTemplate.id && t.templateRevision === newTemplate.templateRevision &&
    t.shellHash === newTemplate.shellHash && t.sourceKind === newTemplate.sourceKind);

  const displayFileTree = useMemo(
    () =>
      buildDisplayFileTree(
        fileTree,
        workspacePath,
        activeFilePath,
        activeFileName,
        activeFileKind,
        activeFileDeletedOnDisk
      ),
    [fileTree, workspacePath, activeFilePath, activeFileName, activeFileKind, activeFileDeletedOnDisk]
  );

  const setSidebarTab = useAppStore((s) => s.setSidebarTab);
  const openWorkspaceDialog = useAppStore((s) => s.openWorkspaceDialog);
  const refreshFileTree = useAppStore((s) => s.refreshFileTree);
  const retryWorkspaceWatch = useAppStore((s) => s.retryWorkspaceWatch);
  const createDemoWorkspace = useAppStore((s) => s.createDemoWorkspace);
  const createNewDocumentFile = useAppStore((s) => s.createNewDocumentFile);
  const importDotxTemplateDialog = useAppStore((s) => s.importDotxTemplateDialog);
  const openTemplateStudio = useAppStore((s) => s.openTemplateStudio);
  const requestOpenFileNode = useAppStore((s) => s.requestOpenFileNode);
  const attachContextFile = useAppStore((s) => s.attachContextFile);
  const detachContextFile = useAppStore((s) => s.detachContextFile);

  const attachedPathSet = useMemo(
    () => new Set(attachedFiles.map((f) => normalizeFsPath(f.path))),
    [attachedFiles]
  );

  const handleOpenFile = useCallback(
    (node: FileTreeNode) => {
      void requestOpenFileNode(node);
    },
    [requestOpenFileNode]
  );

  const handleImport = async () => {
    const before = useAppStore.getState();
    setImporting(true);
    try {
      const imported = await importDotxTemplateDialog();
      const now = useAppStore.getState();
      if (imported && before.workspacePath === now.workspacePath && before.document.id === now.document.id) {
        setNewTemplate(imported);
      }
    } finally {
      setImporting(false);
    }
  };

  const handleCreate = async () => {
    if (busy || !newName.trim() || selectionChanged) return;
    setCreatingFile(true);
    try {
      const created = await createNewDocumentFile(
        newName.trim(),
        newKind,
        newKind === "od" && newTemplate ? {
          templateId: newTemplate.id,
          ...(isProjectionMaster(newTemplate) ? { nativeEntry: newTemplate } : {}),
        } : undefined
      );
      if (!created) return;
      setNewName("");
      setNewTemplate(undefined);
      setCreating(false);
    } finally {
      setCreatingFile(false);
    }
  };

  const lintIssueCount = lintReport?.issues.length ?? 0;
  const lintErrors = lintReport?.summary.errors ?? 0;

  if (collapsed) {
    return (
      <CollapsedSidebarRail
        sidebarTab={sidebarTab}
        lintIssueCount={lintIssueCount}
        onExpand={() => setCollapsed(false)}
        onSelectTab={(tab) => {
          setSidebarTab(tab);
          setCollapsed(false);
        }}
        onCreateNew={() => {
          setSidebarTab("files");
          setCollapsed(false);
          setCreating(true);
        }}
        onOpenWorkspace={() => void openWorkspaceDialog()}
        onAnalyzeDocxStyle={() => openTemplateStudio({ mode: "create_from_word" })}
        onRefresh={() => void refreshFileTree()}
      />
    );
  }

  return (
    <aside
      style={{ width: width ?? DEFAULT_LEFT_PANE_WIDTH }}
      className="shrink-0 bg-[var(--surface-shell)] border-r border-[var(--border-hairline)] flex flex-col h-full select-none"
    >
      {/* Borderless Top 3-tab Switcher + Collapse Button */}
      <div className="px-2.5 pt-2.5 pb-1.5 flex items-center justify-between gap-1.5 shrink-0">
        <div
          role="tablist"
          aria-label="左侧导航视图"
          className="flex-1 grid grid-cols-3 gap-0.5 bg-[#EEF1F5]/90 p-0.5 rounded-lg"
        >
          {(
            [
              { id: "files", label: "文件", icon: Folder },
              { id: "outline", label: "大纲", icon: ListTree },
              { id: "lint", label: "合规", icon: ShieldCheck },
            ] as const
          ).map((tab) => {
            const active = sidebarTab === tab.id;
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSidebarTab(tab.id)}
                className={`relative py-1.5 px-1 rounded-[6px] text-xs transition-all duration-150 cursor-pointer flex items-center justify-center gap-1 ${
                  active
                    ? "bg-white text-[#0F172A] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.05)]"
                    : "text-[#475569] hover:text-[#0F172A] font-medium"
                }`}
              >
                <Icon
                  className={`w-3.5 h-3.5 shrink-0 ${
                    active ? "text-[#0F172A]" : "text-[#64748B]"
                  }`}
                  strokeWidth={1.5}
                />
                <span>{tab.label}</span>
                {tab.id === "lint" && lintIssueCount > 0 && (
                  <span
                    className={`text-[10px] font-mono font-semibold px-1.5 py-px rounded-full tabular-nums leading-tight ${
                      lintErrors > 0
                        ? "bg-[#FDECEE] text-[#C2253A]"
                        : "bg-[#FEF3C7] text-[#B45309]"
                    }`}
                  >
                    {lintIssueCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setCollapsed(true)}
          title="折叠侧边栏"
          className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer shrink-0"
        >
          <PanelLeftClose className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>
      </div>

      {sidebarTab === "outline" ? (
        <OutlinePanel />
      ) : sidebarTab === "lint" ? (
        <LintPanel />
      ) : (
        <>
          {/* Workspace Files Action Header */}
          <div className="h-8 px-3 flex items-center justify-between gap-2 shrink-0">
            <span className="text-xs font-semibold text-[#475569] tracking-tight">
              工作区
            </span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => setCreating((v) => !v)}
                disabled={busy}
                title="新建文档"
                className={`p-1.5 rounded-lg transition-colors duration-150 cursor-pointer ${
                  creating
                    ? "bg-[#EEF1F5] text-[#0F172A]"
                    : "text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5]"
                }`}
              >
                <FilePlus className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
              <button
                type="button"
                onClick={() => openTemplateStudio({ mode: "create_from_word" })}
                title="制作模板"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#2563EB] hover:bg-[#EFF6FF] transition-colors duration-150 cursor-pointer"
              >
                <Wand2 className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
              <button
                type="button"
                onClick={() => void openWorkspaceDialog()}
                title="打开或切换本地文件夹"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
              <button
                type="button"
                onClick={() => void refreshFileTree()}
                title="刷新文件列表"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            </div>
          </div>

          {/* Inline New Document Popover */}
          {creating && (
            <fieldset disabled={busy} className="min-w-0 mx-2.5 mt-1.5 mb-1 p-2.5 rounded-xl bg-white border border-[rgba(15,23,42,0.08)] onedoc-lens-elevation space-y-2 animate-float-in">
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter") void handleCreate();
                  if (e.key === "Escape") setCreating(false);
                }}
                placeholder="输入文档名称..."
                autoFocus
                className="w-full px-2.5 py-1.5 text-xs text-[#0F172A] bg-[#FAFBFC] border border-[rgba(15,23,42,0.10)] rounded-lg outline-none focus:bg-white focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/12 placeholder:text-[#94A3B8] transition-all"
              />
              <div className="flex items-center justify-between gap-1.5">
                <select
                  value={newKind}
                  onChange={(e) => {
                    const k = e.target.value as "od" | "md" | "txt";
                    setNewKind(k);
                    if (k !== "od") setNewTemplate(undefined);
                  }}
                  className="text-[11px] font-medium text-[#0F172A] border border-[rgba(15,23,42,0.10)] rounded-lg px-2 py-1 bg-[#FAFBFC] outline-none cursor-pointer focus:border-[#2563EB]"
                >
                  <option value="od">.od (OneDoc)</option>
                  <option value="md">.md</option>
                  <option value="txt">.txt</option>
                </select>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setCreating(false)}
                    className="px-2 py-1 rounded-lg text-[11px] font-medium text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={busy || selectionChanged}
                    onClick={() => void handleCreate()}
                    className="onedoc-cobalt-cta px-2.5 py-1 rounded-lg text-[11px] font-semibold text-white cursor-pointer disabled:opacity-50"
                  >
                    {creatingFile ? "创建中…" : "创建"}
                  </button>
                </div>
              </div>
              {newKind === "od" && (nativeDotxTemplates.length > 0 || selectionChanged) && (
                <div>
                  <select
                    aria-label="选择新建模板"
                    value={selectionChanged ? ":changed" : newTemplate?.id ?? ""}
                    onChange={(e) => setNewTemplate(nativeDotxTemplates.find(t => t.id === e.target.value))}
                    className="w-full text-[11px] text-[#334155] border border-[rgba(15,23,42,0.10)] rounded-lg px-2 py-1 bg-[#FAFBFC] outline-none cursor-pointer focus:border-[#2563EB]"
                  >
                    {selectionChanged && <option value=":changed" disabled>模板已变更，请重新选择</option>}
                    <option value="">模板：{detachedWriting ? "默认内置样式" : "跟随当前文档样式"}</option>
                    {nativeDotxTemplates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        模板：{tpl.name}
                        {tpl.sourceKind === "multibody_master" ? "（多正文）" :
                          tpl.sourceKind === "direct_master" ? "（含可编辑全文）" : tpl.skeleton?.blocks.length ? "（含初始内容）" : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {newKind === "od" && (
                <button type="button" onClick={() => void handleImport()}
                  title="导入 .odtpl 或 Word 模板"
                  className="flex items-center gap-1 text-[11px] text-[#2563EB] hover:underline cursor-pointer disabled:opacity-50">
                  <Upload size={12} />{importing ? "正在导入…" : "导入模板"}
                </button>
              )}
            </fieldset>
          )}

          {/* Search filter */}
          <div className="px-2.5 py-1.5 shrink-0">
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                strokeWidth={1.5}
              />
              <input
                type="text"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="搜索工作区文件..."
                className="w-full pl-8 pr-7 py-1.5 text-xs text-[#0F172A] bg-white border border-[rgba(15,23,42,0.08)] rounded-lg outline-none focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/12 placeholder:text-[#94A3B8] transition-all duration-150"
              />
              {filter && (
                <button
                  type="button"
                  onClick={() => setFilter("")}
                  aria-label="清除搜索"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-[#94A3B8] hover:text-[#0F172A] cursor-pointer"
                >
                  <X className="w-3 h-3" strokeWidth={1.5} />
                </button>
              )}
            </div>
          </div>

          {/* Workspace scan error / degraded watch status banner */}
          {workspacePath && workspaceScanError ? (
            <div
              role="alert"
              className="mx-2.5 mb-2 p-2.5 rounded-xl bg-[#FDECEE] border border-[#F5C2C8] text-[#C2253A] text-[11px] space-y-1.5 shrink-0"
              title={workspaceScanError.message}
            >
              <div className="flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-[#C2253A] shrink-0 mt-0.5" strokeWidth={1.5} />
                <div className="min-w-0 flex-1 leading-snug">
                  <div className="font-medium">
                    {workspaceScanError.kind === "not_found"
                      ? "工作区目录不存在或已移除"
                      : workspaceScanError.kind === "not_a_directory"
                      ? "工作区路径不是有效目录"
                      : workspaceScanError.kind === "permission"
                      ? "工作区目录无访问权限"
                      : "工作区目录扫描异常"}
                  </div>
                  <div className="text-[10.5px] opacity-90 mt-0.5">
                    已暂停自动保存，编辑缓冲已保留
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => void refreshFileTree()}
                  className="px-2 py-0.5 rounded-md text-[10.5px] font-medium bg-white hover:bg-[#FAFBFC] text-[#C2253A] border border-[#F5C2C8] transition-colors cursor-pointer"
                >
                  重新扫描
                </button>
              </div>
            </div>
          ) : workspacePath && workspaceWatchDegraded ? (
            <div
              role="status"
              className="mx-2.5 mb-2 p-2.5 rounded-xl bg-[#FEF3C7]/80 border border-[#FDE68A] text-[#B45309] text-[11px] space-y-1.5 shrink-0"
              title={workspaceWatchDegraded.message}
            >
              <div className="flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-[#B45309] shrink-0 mt-0.5" strokeWidth={1.5} />
                <div className="min-w-0 flex-1 leading-snug">
                  <div className="font-medium">文件监听已降级为定时轮询</div>
                  <div className="text-[10.5px] opacity-90 mt-0.5 line-clamp-2">
                    {workspaceWatchDegraded.message}
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => retryWorkspaceWatch()}
                  className="px-2 py-0.5 rounded-md text-[10.5px] font-medium bg-white hover:bg-[#FAFBFC] text-[#B45309] border border-[#FDE68A] transition-colors cursor-pointer"
                >
                  重试监听
                </button>
              </div>
            </div>
          ) : null}

          {/* Tree / Empty states */}
          <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-0.5">
            {!workspacePath ? (
              <div className="mx-0.5 my-2 p-4 rounded-xl bg-white border border-[rgba(15,23,42,0.06)] shadow-[0_1px_2px_rgba(15,23,42,0.03)] text-center space-y-3">
                <div className="w-9 h-9 rounded-xl bg-[#EEF1F5] flex items-center justify-center mx-auto text-[#64748B]">
                  <FolderOpen className="w-4 h-4" strokeWidth={1.5} />
                </div>
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-[#0F172A]">
                    挂载本地工作区
                  </p>
                  <p className="text-[11.5px] text-[#475569] leading-relaxed">
                    统一管理{" "}
                    <code className="text-[10px] font-mono bg-[#EFF6FF] text-[#2563EB] px-1 py-0.5 rounded">
                      .od
                    </code>{" "}
                    <code className="text-[10px] font-mono bg-[#F1F5F9] text-[#334155] px-1 py-0.5 rounded">
                      .docx
                    </code>{" "}
                    <code className="text-[10px] font-mono bg-[#F8FAFC] text-[#475569] px-1 py-0.5 rounded">
                      .md
                    </code>{" "}
                    <code className="text-[10px] font-mono bg-[#F8FAFC] text-[#475569] px-1 py-0.5 rounded">
                      .txt
                    </code>{" "}
                    <code className="text-[10px] font-mono bg-[#FFF1F2] text-[#E11D48] px-1 py-0.5 rounded">
                      .pdf
                    </code>
                    ，随时引用供 AI 撰写。
                  </p>
                </div>
                <div className="space-y-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => void openWorkspaceDialog()}
                    className={`w-full ${UI_BTN_COBALT_CLS}`}
                  >
                    <FolderOpen className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>打开本地文件夹</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void createDemoWorkspace()}
                    className={`w-full ${UI_BTN_SOFT_COBALT_CLS}`}
                  >
                    <FolderPlus className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>一键生成示例工作区</span>
                  </button>
                </div>
              </div>
            ) : displayFileTree.length === 0 ? (
              <div className="mx-1 my-4 p-4 rounded-xl border border-dashed border-[rgba(15,23,42,0.10)] text-center space-y-2">
                <p className="text-xs text-[#94A3B8]">暂无支持的文档文件</p>
                <button
                  type="button"
                  onClick={() => setCreating(true)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] cursor-pointer"
                >
                  <FilePlus className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>新建第一篇文档</span>
                </button>
              </div>
            ) : filter.trim() &&
              !displayFileTree.some((node) =>
                nodeMatchesFilter(node, filter)
              ) ? (
              <div className="px-3 py-8 text-center text-xs text-[#94A3B8] space-y-1.5">
                <p>未找到匹配 “{filter.trim()}” 的文档</p>
                <button
                  type="button"
                  onClick={() => setFilter("")}
                  className="text-[#2563EB] hover:text-[#1D4ED8] font-medium cursor-pointer"
                >
                  清除过滤
                </button>
              </div>
            ) : (
              displayFileTree.map((node) => (
                <FileTreeRow
                  key={node.path}
                  node={node}
                  depth={0}
                  filter={filter}
                  activeFilePath={activeFilePath}
                  attachedPathSet={attachedPathSet}
                  onOpenFile={handleOpenFile}
                  onAttachFile={attachContextFile}
                  onDetachFile={detachContextFile}
                />
              ))
            )}
          </div>

          {/* Quiet Bottom Sidebar Footer */}
          <div className="px-3 py-2 border-t border-[var(--border-hairline)] text-[11px] text-[#64748B] flex items-center justify-between gap-2 shrink-0">
            {attachedFiles.length > 0 ? (
              <span className="inline-flex items-center gap-1.5 text-[#475569]">
                <span className="w-1.5 h-1.5 rounded-full bg-[#2563EB]" />
                <span>{attachedFiles.length} 个已引用资料</span>
              </span>
            ) : (
              <span className="truncate flex items-center gap-1 text-[#94A3B8]">
                <Paperclip className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                <span>悬停点击可 @引用资料</span>
              </span>
            )}
            <span className="font-mono text-[11px] text-[#94A3B8] tabular-nums shrink-0">
              {displayFileTree.length} 项
            </span>
          </div>
        </>
      )}
    </aside>
  );
}
