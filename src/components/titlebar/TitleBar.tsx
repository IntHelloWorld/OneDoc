import { useMemo } from "react";
import {
  ChevronDown,
  FileDown,
  FileText,
  FolderOpen,
  GitCompareArrows,
  ListOrdered,
  Palette,
  Redo2,
  Save,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Undo2,
} from "lucide-react";
import { isWorkspaceTrackedPath } from "../../lib/pathUtils";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { useActiveStyle, useAppStore } from "../../store/useAppStore";
import type { ViewMode } from "../../types/workspace";

export function TitleBar() {
  const workspacePath = useAppStore((s) => s.workspacePath);
  const workspaceScanError = useAppStore((s) => s.workspaceScanError);
  const workspaceWatchDegraded = useAppStore((s) => s.workspaceWatchDegraded);
  const activeFilePath = useAppStore((s) => s.activeFilePath);
  const activeFileName = useAppStore((s) => s.activeFileName);
  const activeFileKind = useAppStore((s) => s.activeFileKind);
  const activeFileDeletedOnDisk = useAppStore((s) => s.activeFileDeletedOnDisk);
  const activeFileSyncUncertain = useAppStore((s) => s.activeFileSyncUncertain);
  const isDirty = useAppStore((s) => s.isDirty);
  const viewMode = useAppStore((s) => s.viewMode);
  const activeStyleId = useAppStore((s) => s.activeStyleId);
  const customStyles = useAppStore((s) => s.customStyles);
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const docOverrides = useAppStore((s) => s.docOverrides);
  const odCorruptError = useAppStore((s) => s.odCorruptError);
  const pendingDiff = useAppStore((s) => s.pendingDiff);
  const undoCount = useAppStore((s) => s.undoStack.length);
  const redoCount = useAppStore((s) => s.redoStack.length);
  const autoSaveEnabled = useAppStore((s) => s.autoSaveEnabled);
  const lastSavedAt = useAppStore((s) => s.lastSavedAt);
  const lintReport = useAppStore((s) => s.lintReport);
  const lintRunning = useAppStore((s) => s.lintRunning);
  const sidebarTab = useAppStore((s) => s.sidebarTab);

  const activeStyle = useActiveStyle();
  const switchDocumentTemplate = useAppStore((s) => s.switchDocumentTemplate);
  const renumberCurrentDocument = useAppStore((s) => s.renumberCurrentDocument);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const setStyleStudioOpen = useAppStore((s) => s.setStyleStudioOpen);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const setAutoSaveEnabled = useAppStore((s) => s.setAutoSaveEnabled);
  const setSidebarTab = useAppStore((s) => s.setSidebarTab);
  const setFindReplaceOpen = useAppStore((s) => s.setFindReplaceOpen);
  const runDocumentLint = useAppStore((s) => s.runDocumentLint);
  const openWorkspaceDialog = useAppStore((s) => s.openWorkspaceDialog);
  const saveActiveFile = useAppStore((s) => s.saveActiveFile);
  const exportActiveDocx = useAppStore((s) => s.exportActiveDocx);
  const exportActivePdf = useAppStore((s) => s.exportActivePdf);
  const exportActiveRedlineDocx = useAppStore(
    (s) => s.exportActiveRedlineDocx
  );
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);

  const allStyles = useMemo(
    () => [...BUILTIN_STYLE_PRESETS, ...customStyles],
    [customStyles]
  );

  const isReadOnlyExternal =
    activeFileKind === "docx" || activeFileKind === "pdf";
  const isRichSemanticDoc =
    activeFileKind === "od" || activeFileKind === "welcome";
  const isPlainTextJson =
    activeFileKind === "txt" &&
    activeFileName.trim().toLowerCase().endsWith(".json");

  const overrideCount = Object.keys(docOverrides).length;
  const hasEmbeddedOnlyStyle =
    !isReadOnlyExternal &&
    !allStyles.some((st) => st.id === templateSnapshot.id);
  const selectedStyleValue = hasEmbeddedOnlyStyle
    ? templateSnapshot.id
    : allStyles.some((st) => st.id === activeStyleId)
    ? activeStyleId
    : templateSnapshot.id;

  const folderName = workspacePath
    ? workspacePath.split(/[\\/]/).filter(Boolean).pop() || workspacePath
    : "打开工作区";

  const modes: { id: ViewMode; label: string }[] = isPlainTextJson
    ? [{ id: "source", label: "源码" }]
    : isRichSemanticDoc
    ? [
        { id: "preview", label: "编辑" },
        { id: "docx_preview", label: "页面" },
        { id: "split", label: "分屏" },
        { id: "source", label: "源码" },
      ]
    : [
        { id: "preview", label: "排版预览" },
        { id: "split", label: "分屏" },
        { id: "source", label: "源码" },
      ];

  const effectiveViewMode: ViewMode = isPlainTextJson
    ? "source"
    : !isRichSemanticDoc && viewMode === "docx_preview"
    ? "preview"
    : viewMode;

  const lintIssueCount = lintReport?.issues.length ?? 0;
  const lintBadgeCls = !lintReport
    ? ""
    : lintReport.summary.errors > 0
    ? "bg-rose-100 text-rose-700"
    : lintReport.summary.warnings > 0
    ? "bg-amber-100 text-amber-700"
    : lintIssueCount > 0
    ? "bg-indigo-100 text-indigo-700"
    : "bg-emerald-100 text-emerald-700";

  return (
    <header className="h-12 shrink-0 bg-white/95 backdrop-blur-xs border-b border-zinc-200/75 px-3 flex items-center justify-between gap-2 select-none">
      {/* Left: Brand + Workspace + Unified Style Contract Control */}
      <div className="flex items-center gap-1.5 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-6 h-6 rounded-[7px] bg-gradient-to-br from-zinc-900 via-indigo-950 to-indigo-600 flex items-center justify-center text-white shadow-[0_1px_2px_rgba(15,23,42,0.16)] ring-1 ring-inset ring-white/15">
            <Sparkles className="w-3.5 h-3.5 text-indigo-200" />
          </div>
          <span className="font-semibold text-[13.5px] tracking-[-0.02em] text-zinc-900">
            OneDoc
          </span>
        </div>

        <div className="h-4 w-px bg-zinc-200/80 shrink-0 mx-0.5" />

        <button
          type="button"
          onClick={openWorkspaceDialog}
          title={
            workspacePath
              ? `${workspacePath}（点击切换工作区）`
              : "打开本地工作区文件夹"
          }
          className="group flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100/90 transition-colors max-w-[132px] xl:max-w-[168px] truncate cursor-pointer"
        >
          <FolderOpen className="w-3.5 h-3.5 text-zinc-400 group-hover:text-zinc-600 transition-colors shrink-0" />
          <span className="truncate">{folderName}</span>
        </button>

        {/* Unified style selector + Style Studio trigger */}
        <div
          className={`flex items-center rounded-lg border border-zinc-200/80 bg-[#FAFAFB] transition-colors shrink-0 ${
            isReadOnlyExternal ? "opacity-75" : "hover:border-zinc-300/80"
          }`}
        >
          <div className="relative flex items-center">
            <select
              value={selectedStyleValue}
              disabled={isReadOnlyExternal}
              onChange={(e) => {
                const nextId = e.target.value;
                if (
                  hasEmbeddedOnlyStyle &&
                  nextId === templateSnapshot.id
                ) {
                  return;
                }
                switchDocumentTemplate(nextId);
              }}
              aria-label="切换样式"
              title={
                isReadOnlyExternal
                  ? "外部只读文件不可切换样式模板，请先转为 .od 文档"
                  : overrideCount > 0
                  ? `当前模板：${templateSnapshot.name}（已自定义微调 ${overrideCount} 项）`
                  : `当前模板：${templateSnapshot.name}`
              }
              className="appearance-none text-xs font-medium text-zinc-800 bg-transparent pl-2.5 pr-6 py-1 outline-none cursor-pointer disabled:cursor-not-allowed disabled:text-zinc-400 max-w-[126px] xl:max-w-[164px] truncate"
            >
              {hasEmbeddedOnlyStyle && (
                <option value={templateSnapshot.id}>
                  {templateSnapshot.name} (文档内嵌)
                </option>
              )}
              {allStyles.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.name}
                </option>
              ))}
            </select>
            <ChevronDown className="w-3 h-3 text-zinc-400 pointer-events-none absolute right-2" />
          </div>

          {!isReadOnlyExternal && overrideCount > 0 && (
            <button
              type="button"
              onClick={() => setStyleStudioOpen(true)}
              title={`已自定义微调 ${overrideCount} 项，点击在样式工作室查看或还原`}
              className="inline-flex items-center gap-1 mr-1 px-1.5 py-0.5 rounded-full bg-indigo-50 hover:bg-indigo-100/85 text-indigo-700 border border-indigo-200/75 text-[10px] font-medium tabular-nums transition-colors cursor-pointer shrink-0"
            >
              <span
                className="w-1.5 h-1.5 rounded-full bg-indigo-500 shrink-0"
                aria-hidden="true"
              />
              <span className="hidden 2xl:inline">微调</span>
              <span>{overrideCount}</span>
            </button>
          )}

          <div className="h-3.5 w-px bg-zinc-200/85 shrink-0" />

          <button
            type="button"
            onClick={() => setStyleStudioOpen(true)}
            title="打开样式工作室，精细微调或从范文提取样式"
            className="flex items-center gap-1 px-2 py-1 rounded-r-[7px] text-xs font-medium text-zinc-600 hover:text-indigo-700 hover:bg-indigo-50/70 transition-colors cursor-pointer shrink-0"
          >
            <Palette className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">样式工作室</span>
          </button>
        </div>
      </div>

      {/* Center: Segmented view mode switcher + active filename & unsaved dot */}
      <div className="flex items-center gap-2 min-w-0 shrink-0">
        {!isReadOnlyExternal && (
          <div
            role="tablist"
            aria-label="文档视图模式"
            className="inline-flex items-center bg-zinc-100/90 p-0.5 rounded-lg border border-zinc-200/60"
          >
            {modes.map((m) => {
              const active = effectiveViewMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setViewMode(m.id)}
                  className={`px-2 py-1 rounded-[6px] text-xs font-medium transition-all cursor-pointer whitespace-nowrap ${
                    active
                      ? "bg-white text-zinc-900 shadow-[0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-zinc-900/[0.04]"
                      : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>
        )}

        <div
          className={`${
            isReadOnlyExternal
              ? "inline-flex bg-zinc-100/80 border border-zinc-200/60 px-2.5 py-1 rounded-full"
              : "hidden 2xl:inline-flex"
          } items-center gap-1.5 text-xs text-zinc-500 max-w-[170px] truncate`}
          title={
            activeFileDeletedOnDisk
              ? `${activeFileName}（已在磁盘上被外部删除或移动）`
              : activeFileName
          }
        >
          <span
            className={`truncate font-normal ${
              activeFileDeletedOnDisk
                ? "line-through text-rose-600 decoration-rose-500/80"
                : ""
            }`}
          >
            {activeFileName}
          </span>
          {isDirty && !isReadOnlyExternal && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-amber-500 ring-2 ring-amber-500/20 shrink-0"
              title="有未保存修改"
            />
          )}
        </div>
      </div>

      {/* Right: History, Find, Renumber, Lint, Auto-save, Save, Exports, Settings */}
      <div className="flex items-center gap-1.5 shrink-0">
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={undo}
            disabled={isReadOnlyExternal || undoCount === 0}
            title={
              undoCount > 0
                ? `撤销文档更改 (${undoCount}) · Ctrl+Z`
                : "暂无可撤销操作 (Ctrl+Z)"
            }
            aria-label="撤销"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={isReadOnlyExternal || redoCount === 0}
            title={
              redoCount > 0
                ? `重做文档更改 (${redoCount}) · Ctrl+Y / Ctrl+Shift+Z`
                : "暂无可重做操作 (Ctrl+Y / Ctrl+Shift+Z)"
            }
            aria-label="重做"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
          >
            <Redo2 className="w-4 h-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => setFindReplaceOpen(true, "find")}
          disabled={isReadOnlyExternal}
          title="在当前文档中查找 / 替换 (Ctrl+F / Ctrl+H)"
          aria-label="查找"
          className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
        >
          <Search className="w-4 h-4" />
        </button>

        {isRichSemanticDoc && !activeStyle.numbering.enabled && (
          <button
            type="button"
            onClick={() => renumberCurrentDocument()}
            disabled={Boolean(odCorruptError)}
            title={
              odCorruptError
                ? "请先修复 doc.xml 语法错误后再重排编号"
                : "按当前模板规范确定性重排全部标题编号"
            }
            aria-label="重排编号"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium bg-[#FAFAFB] text-zinc-600 hover:text-indigo-700 hover:bg-indigo-50/75 border border-zinc-200/80 hover:border-indigo-200/80 disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer shrink-0"
          >
            <ListOrdered className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden xl:inline">重排编号</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            setSidebarTab("lint");
            void runDocumentLint();
          }}
          disabled={isReadOnlyExternal || isPlainTextJson}
          title="运行排版合规定检并切换至合规面板"
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none ${
            sidebarTab === "lint"
              ? "bg-indigo-50/90 text-indigo-700 border-indigo-200/80"
              : "bg-[#FAFAFB] text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 border-zinc-200/80"
          }`}
        >
          <ShieldCheck
            className={`w-3.5 h-3.5 shrink-0 ${
              lintRunning ? "animate-pulse text-indigo-600" : ""
            }`}
          />
          <span className="hidden xl:inline">合规定检</span>
          <span className="xl:hidden">合规</span>
          {lintReport && (
            <span
              className={`px-1.5 py-[1px] rounded-full text-[10px] font-semibold tabular-nums leading-tight ${lintBadgeCls}`}
            >
              {lintIssueCount}
            </span>
          )}
        </button>

        <div className="h-4 w-px bg-zinc-200/80 shrink-0 hidden sm:block" />

        {!isReadOnlyExternal && (() => {
          const scanBlocksActive =
            Boolean(workspaceScanError) &&
            activeFilePath !== null &&
            isWorkspaceTrackedPath(
              activeFilePath,
              workspaceScanError!.workspacePath
            );
          const watchBlocksActive =
            Boolean(workspaceWatchDegraded) &&
            activeFilePath !== null &&
            isWorkspaceTrackedPath(
              activeFilePath,
              workspaceWatchDegraded!.workspacePath
            );
          const autoSavePausedReason = activeFileDeletedOnDisk
            ? "当前文件已在磁盘上被外部删除，自动保存已暂停（手动保存可恢复）"
            : scanBlocksActive
            ? "工作区扫描异常，自动保存已暂停以保护当前内容"
            : watchBlocksActive
            ? "文件监听已降级，自动保存已暂停以防误覆写"
            : activeFileSyncUncertain
            ? "当前文件磁盘状态尚未重新核实，自动保存已暂停（手动保存或重新扫描原工作区可恢复）"
            : null;
          const isPaused = autoSaveEnabled && Boolean(autoSavePausedReason);
          return (
            <button
              type="button"
              onClick={() => setAutoSaveEnabled(!autoSaveEnabled)}
              aria-pressed={autoSaveEnabled}
              title={
                isPaused
                  ? `${autoSavePausedReason}（点击关闭自动保存）`
                  : autoSaveEnabled
                  ? `自动保存已开启${
                      lastSavedAt
                        ? `（最近保存 ${new Date(lastSavedAt).toLocaleTimeString(
                            "zh-CN",
                            { hour12: false }
                          )}）`
                        : ""
                    }，点击暂停`
                  : "自动保存已关闭，点击开启"
              }
              className={`hidden md:inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                isPaused
                  ? "bg-amber-50/80 text-amber-700 border-amber-200/80 hover:bg-amber-100/75"
                  : autoSaveEnabled
                  ? "bg-emerald-50/75 text-emerald-700 border-emerald-200/75 hover:bg-emerald-100/70"
                  : "bg-zinc-100/80 text-zinc-500 border-zinc-200/80 hover:bg-zinc-200/60 hover:text-zinc-700"
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  isPaused
                    ? "bg-amber-500"
                    : autoSaveEnabled
                    ? "bg-emerald-500"
                    : "bg-zinc-400"
                }`}
              />
              <span>{isPaused ? "自动保存已暂停" : "自动保存"}</span>
            </button>
          );
        })()}

        <button
          type="button"
          onClick={() => void saveActiveFile()}
          disabled={isReadOnlyExternal}
          title={
            isReadOnlyExternal
              ? "外部只读文件不支持覆盖保存，请先转为 .od 文档"
              : "保存当前文件 (Ctrl+S)"
          }
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-700 bg-white hover:bg-zinc-100/80 border border-zinc-200/90 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
        >
          <Save className="w-3.5 h-3.5 text-zinc-500" />
          <span>保存</span>
          {isDirty && !isReadOnlyExternal && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0"
              aria-hidden="true"
            />
          )}
        </button>

        {pendingDiff && !isReadOnlyExternal && (
          <button
            type="button"
            onClick={() => void exportActiveRedlineDocx()}
            title="导出包含 Word 修订追踪标记 (Track Changes) 的红线对比文档"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-indigo-700 bg-indigo-50/85 hover:bg-indigo-100/85 border border-indigo-200/80 transition-colors cursor-pointer shrink-0"
          >
            <GitCompareArrows className="w-3.5 h-3.5 shrink-0" />
            <span>导出修订红线 (.docx)</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => void exportActivePdf()}
          disabled={isReadOnlyExternal}
          title={
            isReadOnlyExternal
              ? "外部只读文件不支持此导出，请先转为 .od 文档"
              : "按当前样式规范导出 PDF 文档"
          }
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-700 bg-white hover:bg-zinc-100/80 border border-zinc-200/90 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer shrink-0"
        >
          <FileText className="w-3.5 h-3.5 text-zinc-500" />
          <span>导出 PDF</span>
        </button>

        <button
          type="button"
          onClick={() => void exportActiveDocx()}
          disabled={isReadOnlyExternal}
          title={
            isReadOnlyExternal
              ? "外部只读文件不支持此导出，请先转为 .od 文档"
              : "按当前样式规范编译导出 Word (.docx)"
          }
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-white bg-zinc-900 hover:bg-zinc-800 disabled:opacity-40 disabled:pointer-events-none transition-colors shadow-[0_1px_2px_rgba(15,23,42,0.12)] cursor-pointer"
        >
          <FileDown className="w-3.5 h-3.5" />
          <span>导出 .docx</span>
        </button>

        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          title="模型接口与 Agent 设置"
          aria-label="设置"
          className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
}
