import { useEffect, type RefObject } from "react";
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  FileDown,
  FileText,
  GitCompareArrows,
  Palette,
  Settings,
  ShieldCheck,
} from "lucide-react";
import { isWorkspaceTrackedPath } from "../../lib/pathUtils";
import type {
  WorkspaceScanError,
  WorkspaceWatchDegraded,
} from "../../lib/workspace";
import type { StyleProfile } from "../../types/style";
import { ToggleSwitch } from "../common/FormControls";

export function resolveAutoSavePausedReason(params: {
  activeFilePath: string | null;
  activeFileDeletedOnDisk: boolean;
  activeFileSyncUncertain: boolean;
  workspaceScanError: WorkspaceScanError | null;
  workspaceWatchDegraded: WorkspaceWatchDegraded | null;
}): string | null {
  const {
    activeFilePath,
    activeFileDeletedOnDisk,
    activeFileSyncUncertain,
    workspaceScanError,
    workspaceWatchDegraded,
  } = params;
  const scanBlocksActive =
    Boolean(workspaceScanError) &&
    activeFilePath !== null &&
    isWorkspaceTrackedPath(activeFilePath, workspaceScanError!.workspacePath);
  const watchBlocksActive =
    Boolean(workspaceWatchDegraded) &&
    activeFilePath !== null &&
    isWorkspaceTrackedPath(activeFilePath, workspaceWatchDegraded!.workspacePath);

  if (activeFileDeletedOnDisk) {
    return "当前文件已在磁盘上被外部删除，自动保存已暂停（手动保存可恢复）";
  }
  if (scanBlocksActive) {
    return "工作区扫描异常，自动保存已暂停以保护当前内容";
  }
  if (watchBlocksActive) {
    return "文件监听已降级，自动保存已暂停以防误覆写";
  }
  if (activeFileSyncUncertain) {
    return "当前文件磁盘状态尚未重新核实，自动保存已暂停（手动保存或重新扫描原工作区可恢复）";
  }
  return null;
}

/**
 * Dismisses an anchored TitleBar popover on outside pointerdown or capture-phase Escape,
 * restoring focus to the trigger control on keyboard dismissal.
 */
export function useTitleBarPopoverDismiss(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  triggerRef: RefObject<HTMLElement | null>,
  onClose: () => void
) {
  useEffect(() => {
    if (!open || typeof window === "undefined" || typeof document === "undefined") {
      return;
    }

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (containerRef.current?.contains(target)) return;
      onClose();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        triggerRef.current?.focus();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open, containerRef, triggerRef, onClose]);
}

export interface ExportMenuPopoverProps {
  open: boolean;
  isReadOnlyExternal: boolean;
  hasPendingDiff: boolean;
  onExportDocx: () => void;
  onExportPdf: () => void;
  onExportRedlineDocx: () => void;
  onClose: () => void;
}

/**
 * Dropdown menu housed under the Luminous Cobalt split Export CTA (`导出 ▾`).
 */
export function ExportMenuPopover({
  open,
  isReadOnlyExternal,
  hasPendingDiff,
  onExportDocx,
  onExportPdf,
  onExportRedlineDocx,
  onClose,
}: ExportMenuPopoverProps) {
  if (!open) return null;

  return (
    <div
      role="menu"
      aria-label="导出格式菜单"
      data-tauri-drag-region="false"
      className="animate-float-in absolute right-0 top-full mt-1.5 w-64 rounded-xl bg-white border border-[rgba(15,23,42,0.08)] onedoc-lens-elevation p-1.5 z-40"
    >
      <button
        type="button"
        role="menuitem"
        disabled={isReadOnlyExternal}
        onClick={() => {
          onClose();
          onExportDocx();
        }}
        className="w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left hover:bg-[#EEF1F5] disabled:opacity-40 disabled:pointer-events-none transition-colors duration-150 cursor-pointer"
      >
        <FileDown className="w-4 h-4 text-[#2563EB] mt-0.5 shrink-0" strokeWidth={1.5} />
        <div className="min-w-0">
          <div className="text-xs font-medium text-[#0F172A]">导出 .docx</div>
          <div className="text-[11px] text-[#64748B] mt-0.5">
            按当前样式规范编译导出 Word 文档
          </div>
        </div>
      </button>

      <button
        type="button"
        role="menuitem"
        disabled={isReadOnlyExternal}
        onClick={() => {
          onClose();
          onExportPdf();
        }}
        className="w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left hover:bg-[#EEF1F5] disabled:opacity-40 disabled:pointer-events-none transition-colors duration-150 cursor-pointer"
      >
        <FileText className="w-4 h-4 text-[#64748B] mt-0.5 shrink-0" strokeWidth={1.5} />
        <div className="min-w-0">
          <div className="text-xs font-medium text-[#0F172A]">导出 PDF</div>
          <div className="text-[11px] text-[#64748B] mt-0.5">
            按当前样式规范导出排版定稿 PDF
          </div>
        </div>
      </button>

      {hasPendingDiff && !isReadOnlyExternal && (
        <>
          <div className="my-1 border-t border-[rgba(15,23,42,0.06)]" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onClose();
              onExportRedlineDocx();
            }}
            className="w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left bg-[#EFF6FF]/75 hover:bg-[#EFF6FF] transition-colors duration-150 cursor-pointer"
          >
            <GitCompareArrows
              className="w-4 h-4 text-[#2563EB] mt-0.5 shrink-0"
              strokeWidth={1.5}
            />
            <div className="min-w-0">
              <div className="text-xs font-medium text-[#1D4ED8]">
                导出修订红线 (.docx)
              </div>
              <div className="text-[11px] text-[#475569] mt-0.5">
                包含 Word 修订追踪标记 (Track Changes)
              </div>
            </div>
          </button>
        </>
      )}
    </div>
  );
}

export interface StylePresetPopoverProps {
  open: boolean;
  allStyles: StyleProfile[];
  templateSnapshot: StyleProfile;
  hasEmbeddedOnlyStyle: boolean;
  selectedStyleValue: string;
  overrideCount: number;
  onSelectTemplate: (styleId: string) => void;
  onOpenStyleStudio: () => void;
  onSaveAsTemplate?: () => void;
  onClose: () => void;
}

/**
 * Quick template-preset selector attached to the unified style pill chevron.
 */
export function StylePresetPopover({
  open,
  allStyles,
  templateSnapshot,
  hasEmbeddedOnlyStyle,
  selectedStyleValue,
  overrideCount,
  onSelectTemplate,
  onOpenStyleStudio,
  onSaveAsTemplate,
  onClose,
}: StylePresetPopoverProps) {
  if (!open) return null;

  return (
    <div
      role="menu"
      aria-label="切换样式模板"
      data-tauri-drag-region="false"
      className="animate-float-in absolute right-0 top-full mt-1.5 w-60 rounded-xl bg-white border border-[rgba(15,23,42,0.08)] onedoc-lens-elevation p-1.5 z-40"
    >
      <div className="px-2.5 py-1 text-[10.5px] font-medium text-[#94A3B8]">
        快速切换样式模板
      </div>

      <div className="max-h-60 overflow-y-auto space-y-0.5">
        {hasEmbeddedOnlyStyle && (
          <button
            type="button"
            role="menuitemradio"
            aria-checked={selectedStyleValue === templateSnapshot.id}
            onClick={() => onClose()}
            className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left bg-[#EEF1F5] text-[#0F172A] font-medium cursor-pointer"
          >
            <span className="flex items-center gap-2 min-w-0">
              <span
                className="w-2 h-2 rounded-full shrink-0 border border-black/10"
                style={{
                  backgroundColor: templateSnapshot.colors?.primary || "#2563EB",
                }}
              />
              <span className="truncate">{templateSnapshot.name} (内嵌)</span>
            </span>
            <Check className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.75} />
          </button>
        )}

        {allStyles.map((st) => {
          const active = selectedStyleValue === st.id;
          return (
            <button
              key={st.id}
              type="button"
              role="menuitemradio"
              aria-checked={active}
              onClick={() => {
                onSelectTemplate(st.id);
                onClose();
              }}
              className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors duration-150 cursor-pointer ${
                active
                  ? "bg-[#EEF1F5] text-[#0F172A] font-medium"
                  : "text-[#475569] hover:bg-[#EEF1F5]/75 hover:text-[#0F172A]"
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span
                  className="w-2 h-2 rounded-full shrink-0 border border-black/10"
                  style={{
                    backgroundColor: st.colors?.primary || "#2563EB",
                  }}
                />
                <span className="truncate">{st.name}</span>
              </span>
              {active && (
                <Check
                  className="w-3.5 h-3.5 text-[#2563EB] shrink-0"
                  strokeWidth={1.75}
                />
              )}
            </button>
          );
        })}
      </div>

      <div className="my-1 border-t border-[rgba(15,23,42,0.06)]" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose();
          onOpenStyleStudio();
        }}
        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-[#1D4ED8] hover:bg-[#EFF6FF] transition-colors duration-150 cursor-pointer"
      >
        <span className="flex items-center gap-2">
          <Palette className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
          <span>打开样式工作室...</span>
        </span>
        {overrideCount > 0 && (
          <span className="px-1.5 py-px rounded-full bg-[#EFF6FF] text-[#2563EB] text-[10px] font-mono tabular-nums">
            {overrideCount}
          </span>
        )}
      </button>
      {onSaveAsTemplate && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            onSaveAsTemplate();
          }}
          className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
        >
          <BookmarkPlus className="w-3.5 h-3.5 text-[#64748B] shrink-0" strokeWidth={1.5} />
          <span>另存为模板...</span>
        </button>
      )}
    </div>
  );
}

export interface TitleBarOverflowMenuProps {
  open: boolean;
  isReadOnlyExternal: boolean;
  isPlainTextJson: boolean;
  autoSaveEnabled: boolean;
  isPaused: boolean;
  autoSavePausedReason: string | null;
  lastSavedAt: string | null;
  lintRunning: boolean;
  lintIssueCount: number;
  lintErrors: number;
  lintWarnings: number;
  onToggleAutoSave: () => void;
  onRunLint: () => void;
  onOpenStyleStudio: () => void;
  onOpenSettings: () => void;
  onClose: () => void;
}

/**
 * TitleBar `⋯` overflow menu consolidating Auto-save toggle/warnings,
 * manual compliance lint shortcut, Style Studio entry, and Settings.
 */
export function TitleBarOverflowMenu({
  open,
  isReadOnlyExternal,
  isPlainTextJson,
  autoSaveEnabled,
  isPaused,
  autoSavePausedReason,
  lastSavedAt,
  lintRunning,
  lintIssueCount,
  lintErrors,
  lintWarnings,
  onToggleAutoSave,
  onRunLint,
  onOpenStyleStudio,
  onOpenSettings,
  onClose,
}: TitleBarOverflowMenuProps) {
  if (!open) return null;

  const autoSaveDesc = isPaused
    ? "监听或磁盘状态异常，已暂停自动写盘"
    : autoSaveEnabled
    ? lastSavedAt
      ? `最近保存 ${new Date(lastSavedAt).toLocaleTimeString("zh-CN", {
          hour12: false,
        })}`
      : "编辑停顿后自动保存"
    : "已关闭，需手动保存 (Ctrl+S)";

  const lintBadgeCls =
    lintErrors > 0
      ? "bg-[#FDECEE] text-[#C2253A]"
      : lintWarnings > 0
      ? "bg-[#FEF3C7] text-[#B45309]"
      : "bg-[#EFF6FF] text-[#2563EB]";

  return (
    <div
      role="menu"
      aria-label="更多工作台操作"
      data-tauri-drag-region="false"
      className="animate-float-in absolute right-0 top-full mt-1.5 w-72 rounded-xl bg-white border border-[rgba(15,23,42,0.08)] onedoc-lens-elevation p-1.5 z-40"
    >
      {!isReadOnlyExternal && (
        <div className="px-2.5 py-2 rounded-lg bg-[#FAFBFC] border border-[rgba(15,23,42,0.06)] space-y-2 mb-1">
          <ToggleSwitch
            id="titlebar-autosave-switch"
            checked={autoSaveEnabled}
            onChange={() => onToggleAutoSave()}
            label="自动保存"
            description={autoSaveDesc}
          />
          {isPaused && autoSavePausedReason && (
            <div
              role="status"
              className="flex items-start gap-1.5 px-2 py-1.5 rounded-lg bg-[#FEF3C7]/85 text-[#B45309] text-[11px] leading-snug"
            >
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.5} />
              <span>{autoSavePausedReason}</span>
            </div>
          )}
        </div>
      )}

      <button
        type="button"
        role="menuitem"
        disabled={isReadOnlyExternal || isPlainTextJson}
        onClick={() => {
          onClose();
          onRunLint();
        }}
        className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-40 disabled:pointer-events-none transition-colors duration-150 cursor-pointer"
      >
        <span className="flex items-center gap-2 min-w-0">
          <ShieldCheck
            className={`w-4 h-4 shrink-0 ${
              lintRunning ? "animate-pulse text-[#2563EB]" : "text-[#64748B]"
            }`}
            strokeWidth={1.5}
          />
          <span>{lintRunning ? "正在运行合规定检..." : "运行排版合规定检"}</span>
        </span>
        {lintIssueCount > 0 && (
          <span
            className={`px-1.5 py-px rounded-full text-[10px] font-mono font-semibold tabular-nums ${lintBadgeCls}`}
          >
            {lintIssueCount}
          </span>
        )}
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose();
          onOpenStyleStudio();
        }}
        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
      >
        <Palette className="w-4 h-4 text-[#64748B] shrink-0" strokeWidth={1.5} />
        <span>样式工作室</span>
      </button>

      <div className="my-1 border-t border-[rgba(15,23,42,0.06)]" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose();
          onOpenSettings();
        }}
        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
      >
        <Settings className="w-4 h-4 text-[#64748B] shrink-0" strokeWidth={1.5} />
        <span>模型接口与 Agent 设置</span>
      </button>
    </div>
  );
}
