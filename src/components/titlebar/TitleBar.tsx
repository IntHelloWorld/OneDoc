import { useCallback, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  MoreHorizontal,
  PanelRight,
  Redo2,
  Search,
  Undo2,
} from "lucide-react";
import { mergeLibraryStyles } from "../../lib/style";
import { isTauriRuntime } from "../../lib/tauri/runtime";
import { isMultiBodyWriting } from "../../lib/writingPolicy";
import { useAppStore } from "../../store/useAppStore";
import type { ViewMode } from "../../types/workspace";
import { OneDocBrandLogo } from "../common/BrandIcons";
import {
  ExportMenuPopover,
  resolveAutoSavePausedReason,
  StylePresetPopover,
  TitleBarOverflowMenu,
  useTitleBarPopoverDismiss,
} from "./TitleBarPopovers";
import { WindowControls } from "./WindowControls";

export interface TitleBarProps {
  agentPanelOpen?: boolean;
  onToggleAgentPanel?: () => void;
}

type ActiveTitleBarMenu = "export" | "style" | "overflow" | null;

export function TitleBar({
  agentPanelOpen = true,
  onToggleAgentPanel,
}: TitleBarProps = {}) {
  const workspacePath = useAppStore((s) => s.workspacePath);
  const multiBody = useAppStore(isMultiBodyWriting);
  const awaitingDraft = useAppStore(s => {
    const session = s.activeNativeTemplate?.multiBody;
    return Boolean(session?.recovery || session?.recoveryIssue || session?.pending);
  });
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
  const dotxTemplates = useAppStore((s) => s.dotxTemplates);
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const docOverrides = useAppStore((s) => s.docOverrides);
  const pendingDiff = useAppStore((s) => s.pendingDiff);
  const undoCount = useAppStore((s) => s.undoStack.length);
  const redoCount = useAppStore((s) => s.redoStack.length);
  const nativeUndo = useAppStore(s => s.activeNativeTemplate?.multiBody?.canUndo);
  const nativeRedo = useAppStore(s => s.activeNativeTemplate?.multiBody?.canRedo);
  const canUndo = multiBody ? nativeUndo && !awaitingDraft : undoCount > 0;
  const canRedo = multiBody ? nativeRedo && !awaitingDraft : redoCount > 0;
  const autoSaveEnabled = useAppStore((s) => s.autoSaveEnabled);
  const lastSavedAt = useAppStore((s) => s.lastSavedAt);
  const lintReport = useAppStore((s) => s.lintReport);
  const lintRunning = useAppStore((s) => s.lintRunning);

  const switchDocumentTemplate = useAppStore((s) => s.switchDocumentTemplate);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const openTemplateStudio = useAppStore((s) => s.openTemplateStudio);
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

  const [activeMenu, setActiveMenu] = useState<ActiveTitleBarMenu>(null);
  const exportContainerRef = useRef<HTMLDivElement | null>(null);
  const exportTriggerRef = useRef<HTMLButtonElement | null>(null);
  const styleContainerRef = useRef<HTMLDivElement | null>(null);
  const styleTriggerRef = useRef<HTMLButtonElement | null>(null);
  const overflowContainerRef = useRef<HTMLDivElement | null>(null);
  const overflowTriggerRef = useRef<HTMLButtonElement | null>(null);

  const closeMenu = useCallback(() => setActiveMenu(null), []);
  const toggleMenu = useCallback((menu: Exclude<ActiveTitleBarMenu, null>) => {
    setActiveMenu((prev) => (prev === menu ? null : menu));
  }, []);

  const activeContainerRef =
    activeMenu === "export"
      ? exportContainerRef
      : activeMenu === "style"
      ? styleContainerRef
      : overflowContainerRef;
  const activeTriggerRef =
    activeMenu === "export"
      ? exportTriggerRef
      : activeMenu === "style"
      ? styleTriggerRef
      : overflowTriggerRef;
  useTitleBarPopoverDismiss(
    activeMenu !== null,
    activeContainerRef,
    activeTriggerRef,
    closeMenu
  );

  const allStyles = useMemo(
    () => mergeLibraryStyles(dotxTemplates),
    [dotxTemplates]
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

  const autoSavePausedReason = resolveAutoSavePausedReason({
    activeFilePath,
    activeFileDeletedOnDisk,
    activeFileSyncUncertain,
    workspaceScanError,
    workspaceWatchDegraded,
  });
  const isPaused =
    !isReadOnlyExternal && autoSaveEnabled && Boolean(autoSavePausedReason);

  const lintIssueCount = lintReport?.issues.length ?? 0;
  const lintErrors = lintReport?.summary.errors ?? 0;
  const lintWarnings = lintReport?.summary.warnings ?? 0;
  const stylePillLabel =
    !isReadOnlyExternal && overrideCount > 0
      ? `${templateSnapshot.name} · ${overrideCount} 项微调`
      : templateSnapshot.name;
  const needsSaveAttention =
    isDirty || activeFileDeletedOnDisk || activeFileSyncUncertain;
  const desktopMode = isTauriRuntime();

  return (
    <header
      data-tauri-drag-region="deep"
      className={`no-print h-11 shrink-0 bg-[var(--surface-shell)] border-b border-[var(--border-hairline)] ${
        desktopMode ? "pl-3 pr-0" : "px-3"
      } flex items-center justify-between gap-2 select-none relative z-30`}
    >
      {/* Cluster 1 & 2: Brand Emblem + Breadcrumb + Undo/Redo */}
      <div className="flex items-center gap-2 min-w-0 overflow-hidden">
        <div className="flex items-center gap-2 min-w-0 overflow-hidden">
          <OneDocBrandLogo size={24} title="OneDoc" />
          <nav
            aria-label="当前工作区与文档"
            className="flex items-center gap-1.5 text-xs min-w-0 overflow-hidden"
          >
            <button
              type="button"
              onClick={() => void openWorkspaceDialog()}
              title={
                workspacePath
                  ? `${workspacePath}（点击切换工作区）`
                  : "打开本地工作区文件夹"
              }
              className="text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] px-1.5 py-0.5 rounded-md font-medium transition-colors duration-150 min-w-0 max-w-[88px] xl:max-w-[136px] truncate cursor-pointer"
            >
              {folderName}
            </button>
            <span className="text-[#94A3B8] shrink-0" aria-hidden="true">
              ›
            </span>
            <span
              className={`truncate font-semibold text-[13px] tracking-[-0.01em] min-w-0 max-w-[108px] xl:max-w-[180px] ${
                activeFileDeletedOnDisk
                  ? "line-through text-[#C2253A] decoration-[#C2253A]/80"
                  : "text-[#0F172A]"
              }`}
              title={
                activeFileDeletedOnDisk
                  ? `${activeFileName}（已在磁盘上被外部删除或移动）`
                  : activeFileName
              }
            >
              {activeFileName}
            </span>
            {isDirty && !isReadOnlyExternal && (
              <span
                className="w-1.5 h-1.5 rounded-full bg-[#D97706] ring-2 ring-[#FEF3C7] shrink-0"
                title="有未保存修改"
                aria-label="有未保存修改"
              />
            )}
          </nav>
        </div>

        {/* Cluster 2: Compact 1.5px Ghost Undo / Redo */}
        <div className="flex items-center gap-0.5 pl-2 border-l border-[rgba(15,23,42,0.06)] shrink-0">
          <button
            type="button"
            onClick={undo}
            disabled={isReadOnlyExternal || !canUndo}
            title={
              canUndo
                ? multiBody ? "撤销文档更改 · Ctrl+Z" : `撤销文档更改 (${undoCount}) · Ctrl+Z`
                : "暂无可撤销操作 (Ctrl+Z)"
            }
            aria-label="撤销"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-35 disabled:pointer-events-none transition-colors duration-150 cursor-pointer"
          >
            <Undo2 className="w-[15px] h-[15px]" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={isReadOnlyExternal || !canRedo}
            title={
              canRedo
                ? multiBody ? "重做文档更改 · Ctrl+Y / Ctrl+Shift+Z" : `重做文档更改 (${redoCount}) · Ctrl+Y / Ctrl+Shift+Z`
                : "暂无可重做操作 (Ctrl+Y / Ctrl+Shift+Z)"
            }
            aria-label="重做"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-35 disabled:pointer-events-none transition-colors duration-150 cursor-pointer"
          >
            <Redo2 className="w-[15px] h-[15px]" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {/* Cluster 3: Centered Segmented View Switcher */}
      <div className="flex items-center shrink-0">
        {multiBody ? (
          <span className="text-xs text-slate-600">多正文 · {awaitingDraft ? "只读" : "分区编辑"}</span>
        ) : isReadOnlyExternal ? (
          <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-[#EEF1F5] text-[#475569] text-xs font-medium whitespace-nowrap">
            外部只读预览
          </span>
        ) : (
          <div
            role="tablist"
            aria-label="文档视图模式"
            className="inline-flex items-center bg-[#EEF1F5] p-0.5 rounded-lg"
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
                  className={`px-2.5 py-1 rounded-[6px] text-xs transition-all duration-150 cursor-pointer whitespace-nowrap ${
                    active
                      ? "bg-white text-[#0F172A] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.06)]"
                      : "text-[#475569] hover:text-[#0F172A] font-medium"
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Cluster 4, 5 & 6: Search, Style Pill, Save State, Export CTA, AI Toggle & Overflow */}
      <div className="flex items-center gap-1.5 h-full shrink-0">
        {/* Cluster 4: Search Trigger Pill */}
        {!multiBody && <>
        <button
          type="button"
          onClick={() => setFindReplaceOpen(true, "find")}
          disabled={isReadOnlyExternal}
          title="在当前文档中查找 / 替换 (Ctrl+F / Ctrl+H)"
          aria-label="查找"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#EEF1F5]/85 hover:bg-[#E4E8EE] text-[#475569] hover:text-[#0F172A] text-xs font-medium disabled:opacity-35 disabled:pointer-events-none transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0"
        >
          <Search className="w-3.5 h-3.5 text-[#64748B]" strokeWidth={1.5} />
          <span>搜索</span>
          <kbd className="hidden xl:inline font-mono text-[10.5px] text-[#94A3B8] tabular-nums">
            Ctrl+F
          </kbd>
        </button>

        {/* Cluster 5: Unified Style Pill */}
        <div
          ref={styleContainerRef}
          className={`relative inline-flex items-center rounded-lg bg-[#EEF1F5]/85 transition-colors duration-150 shrink-0 ${
            isReadOnlyExternal ? "opacity-55" : "hover:bg-[#E4E8EE]"
          }`}
        >
          <button
            type="button"
            onClick={() => {
              closeMenu();
              openTemplateStudio({
                mode: isReadOnlyExternal ? "edit_library" : "tune_active_doc",
                templateId: templateSnapshot.id,
              });
            }}
            title={
              isReadOnlyExternal
                ? "点击查看或管理模板工作室"
                : overrideCount > 0
                ? `当前模板：${templateSnapshot.name}（已微调 ${overrideCount} 项，点击打开模板工作室）`
                : `当前模板：${templateSnapshot.name}（点击打开模板工作室）`
            }
            className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 text-xs font-medium text-[#0F172A] tabular-nums max-w-[128px] xl:max-w-[184px] cursor-pointer whitespace-nowrap"
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                backgroundColor:
                  templateSnapshot.colors?.primary || "#2563EB",
              }}
              aria-hidden="true"
            />
            <span className="truncate">{stylePillLabel}</span>
          </button>

          <button
            ref={styleTriggerRef}
            type="button"
            disabled={isReadOnlyExternal}
            aria-label="切换样式"
            aria-haspopup="menu"
            aria-expanded={activeMenu === "style"}
            onClick={() => toggleMenu("style")}
            title={
              isReadOnlyExternal
                ? "外部只读文件不可切换样式模板，请先转为 .od 文档"
                : "快速切换样式模板"
            }
            className="pr-1.5 pl-1 py-1 border-l border-[rgba(15,23,42,0.06)] text-[#64748B] hover:text-[#0F172A] disabled:opacity-40 disabled:pointer-events-none cursor-pointer flex items-center justify-center rounded-r-lg"
          >
            <ChevronDown className="w-3 h-3" strokeWidth={1.5} />
          </button>

          <StylePresetPopover
            open={activeMenu === "style"}
            allStyles={allStyles}
            templateSnapshot={templateSnapshot}
            hasEmbeddedOnlyStyle={hasEmbeddedOnlyStyle}
            selectedStyleValue={selectedStyleValue}
            overrideCount={overrideCount}
            onSelectTemplate={(id) => {
              if (hasEmbeddedOnlyStyle && id === templateSnapshot.id) return true;
              return switchDocumentTemplate(id);
            }}
            onOpenStyleStudio={() =>
              openTemplateStudio({
                mode: isReadOnlyExternal ? "edit_library" : "tune_active_doc",
                templateId: templateSnapshot.id,
              })
            }
            onSaveAsTemplate={
              !isReadOnlyExternal && !isPlainTextJson
                ? () => useAppStore.getState().setSaveAsTemplateModalOpen(true)
                : undefined
            }
            onClose={closeMenu}
          />
        </div>

        </>}
        {/* Cluster 6: Quiet Save State + Split Cobalt Export CTA + AI Toggle + Overflow */}
        {!isReadOnlyExternal &&
          (needsSaveAttention ? (
            <button
              type="button"
              onClick={() => void saveActiveFile()}
              disabled={awaitingDraft}
              title="保存当前文件 (Ctrl+S)"
              aria-label="保存"
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs font-medium text-[#0F172A] bg-white hover:bg-[#EEF1F5] border border-[rgba(15,23,42,0.12)] transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0"
            >
              <span
                className="w-1.5 h-1.5 rounded-full bg-[#D97706] shrink-0"
                aria-hidden="true"
              />
              <span>保存</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void saveActiveFile()}
              disabled={awaitingDraft}
              title={
                lastSavedAt
                  ? `已保存 (${new Date(lastSavedAt).toLocaleTimeString(
                      "zh-CN",
                      { hour12: false }
                    )}) · Ctrl+S 手动保存`
                  : "手动保存当前文件 (Ctrl+S)"
              }
              aria-label="保存"
              className="px-1.5 py-1 rounded-lg text-[11.5px] font-medium text-[#94A3B8] hover:text-[#475569] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0"
            >
              已保存
            </button>
          ))}

        {/* Sole Luminous Cobalt Split Primary CTA */}
        <div ref={exportContainerRef} className="relative shrink-0">
          <div
            className={`onedoc-cobalt-cta inline-flex items-center rounded-lg overflow-hidden ${
              isReadOnlyExternal || awaitingDraft ? "opacity-45 pointer-events-none" : ""
            }`}
          >
            <button
              type="button"
              onClick={() => {
                closeMenu();
                void exportActiveDocx();
              }}
              disabled={isReadOnlyExternal || awaitingDraft}
              title={
                isReadOnlyExternal
                  ? "外部只读文件不支持此导出，请先转为 .od 文档"
                  : "按当前样式规范编译导出 Word (.docx)"
              }
              className="px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#1D4ED8]/40 transition-colors duration-150 cursor-pointer whitespace-nowrap"
            >
              导出
            </button>
            <button
              ref={exportTriggerRef}
              type="button"
              disabled={isReadOnlyExternal || awaitingDraft}
              aria-label="更多导出格式"
              aria-haspopup="menu"
              aria-expanded={activeMenu === "export"}
              onClick={() => toggleMenu("export")}
              title="选择导出格式 (.docx / PDF)"
              className="px-1.5 py-1 border-l border-white/20 text-white hover:bg-[#1D4ED8]/40 transition-colors duration-150 cursor-pointer flex items-center justify-center"
            >
              <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          </div>

          <ExportMenuPopover
            open={activeMenu === "export" && !awaitingDraft}
            isReadOnlyExternal={isReadOnlyExternal}
            hasPendingDiff={!multiBody && Boolean(pendingDiff)}
            onExportDocx={() => void exportActiveDocx()}
            onExportPdf={() => void exportActivePdf()}
            onExportRedlineDocx={() => void exportActiveRedlineDocx()}
            onClose={closeMenu}
          />
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {!multiBody && <button
            type="button"
            onClick={() => onToggleAgentPanel?.()}
            aria-label="切换 AI 面板"
            aria-pressed={agentPanelOpen}
            title={agentPanelOpen ? "收起 AI 面板" : "展开 AI 面板"}
            className={`p-1.5 rounded-lg transition-colors duration-150 cursor-pointer ${
              agentPanelOpen
                ? "bg-[#EEF1F5] text-[#0F172A]"
                : "text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5]"
            }`}
          >
            <PanelRight className="w-[15px] h-[15px]" strokeWidth={1.5} />
          </button>}

          <div ref={overflowContainerRef} className="relative">
            <button
              ref={overflowTriggerRef}
              type="button"
              onClick={() => toggleMenu("overflow")}
              aria-label="更多操作"
              aria-haspopup="menu"
              aria-expanded={activeMenu === "overflow"}
              title={
                isPaused && autoSavePausedReason
                  ? `${autoSavePausedReason}（点击查看设置与更多操作）`
                  : "设置、自动保存与更多操作"
              }
              className="relative p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
            >
              <MoreHorizontal className="w-[15px] h-[15px]" strokeWidth={1.5} />
              {isPaused && (
                <span
                  className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-[#D97706]"
                  aria-label="自动保存已暂停"
                />
              )}
            </button>

            <TitleBarOverflowMenu
              open={activeMenu === "overflow"}
              isReadOnlyExternal={isReadOnlyExternal}
              isPlainTextJson={isPlainTextJson}
              autoSaveEnabled={autoSaveEnabled}
              isPaused={isPaused}
              autoSavePausedReason={autoSavePausedReason}
              lastSavedAt={lastSavedAt}
              lintRunning={lintRunning}
              lintIssueCount={lintIssueCount}
              lintErrors={lintErrors}
              lintWarnings={lintWarnings}
              onToggleAutoSave={() => setAutoSaveEnabled(!autoSaveEnabled)}
              onRunLint={() => {
                setSidebarTab("lint");
                void runDocumentLint();
              }}
              onOpenStyleStudio={() =>
                openTemplateStudio({ mode: "edit_library" })
              }
              onOpenSettings={() => setSettingsOpen(true)}
              onClose={closeMenu}
            />
          </div>
        </div>

        {desktopMode && <WindowControls />}
      </div>
    </header>
  );
}
