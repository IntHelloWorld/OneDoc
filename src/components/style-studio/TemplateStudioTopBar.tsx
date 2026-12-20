import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import type { useStudioHistory } from "./useStudioHistory";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  BookmarkPlus,
  Columns2,
  Copy,
  Download,
  ExternalLink,
  FileUp,
  FolderCog,
  GitCompare,
  Lock,
  MoreHorizontal,
  PanelRight,
  Save,
  ShieldCheck,
  Undo2,
  Redo2,
  Upload,
} from "lucide-react";
import type { StudioEntryIntent } from "../../store/types";
import type { DotxTemplateEntry, StyleProfile } from "../../types/style";
import { UI_BTN_PRIMARY_CLS } from "../common/FormControls";
import { resolveTopBarObjectLabel } from "./studioDraftInit";
import { STRUCTURAL_LOCK_TOOLTIP } from "./styleStudioHelpers";
import {
  TemplateSwitcherPopover,
  type SwitcherProfileOptions,
} from "./TemplateSwitcherPopover";

export { STRUCTURAL_LOCK_TOOLTIP } from "./styleStudioHelpers";

export interface TemplateStudioTopBarProps {
  directAuthoring?: boolean;
  directMaster?: boolean;
  directWriting?: boolean;
  history?: Pick<ReturnType<typeof useStudioHistory>, "undo" | "redo" | "canUndo" | "canRedo">;
  baseId?: string;
  onChooseBase?: (profile: StyleProfile) => void;
  entryIntent: StudioEntryIntent;
  draftName: string;
  isNewDraft: boolean;
  isDirtyDraft: boolean;
  hasStructuralChanges: boolean;
  isBuiltinDraft: boolean;
  isNativeMaster: boolean;
  hasFixedZoneLinkage?: boolean;
  hasZoningReport?: boolean;
  styleOnly?: boolean;
  validationError: string | null;
  savingTemplate: boolean;
  importingDotx: boolean;
  compareBeforeActive: boolean;
  inspectorOpen: boolean;
  inspectorTrigger?: React.Ref<HTMLButtonElement>;
  sourceDocxPath?: string;
  customTemplates: readonly DotxTemplateEntry[];
  activeTemplateId: string;
  canSelectCurrentDoc: boolean;
  currentDocTitle?: string;
  hasEmbeddedSnapshotOnly: boolean;
  embeddedSnapshotProfile: StyleProfile;
  onReturnToWorkspace: () => void;
  onSelectCurrentDoc: () => void;
  onSelectProfile: (profile: StyleProfile, options?: SwitcherProfileOptions) => void;
  onOpenLibraryManager: () => void;
  onToggleCompareBefore: () => void;
  onSwitchToMaster: () => void;
  onPickExemplar: () => void;
  onToggleStyleOnly?: () => void;
  onToggleInspector: () => void;
  onImportDotx: () => void;
  onDuplicateDraft: () => void;
  onOpenLeakAuditInspect: () => void;
  onExportOdtpl: () => void;
  onEditFixedZonesInWord?: () => void;
  onApplyToCurrentDoc: () => void;
  onOpenSaveWorkflow: (postAction?: "save_only" | "save_and_create_od") => void;
  onPrimarySaveTemplate: () => void;
}

export function TemplateStudioTopBar({
  directAuthoring, directMaster, directWriting,
  history, baseId, onChooseBase,
  entryIntent,
  draftName,
  isNewDraft,
  isDirtyDraft,
  hasStructuralChanges,
  isBuiltinDraft,
  isNativeMaster,
  hasFixedZoneLinkage = false,
  hasZoningReport = false,
  styleOnly = false,
  validationError,
  savingTemplate,
  importingDotx,
  compareBeforeActive,
  inspectorOpen,
  inspectorTrigger,
  sourceDocxPath,
  customTemplates,
  activeTemplateId,
  canSelectCurrentDoc,
  currentDocTitle,
  hasEmbeddedSnapshotOnly,
  embeddedSnapshotProfile,
  onReturnToWorkspace,
  onSelectCurrentDoc,
  onSelectProfile,
  onOpenLibraryManager,
  onToggleCompareBefore,
  onSwitchToMaster,
  onPickExemplar,
  onToggleStyleOnly,
  onToggleInspector,
  onImportDotx,
  onDuplicateDraft,
  onOpenLeakAuditInspect,
  onExportOdtpl,
  onEditFixedZonesInWord,
  onApplyToCurrentDoc,
  onOpenSaveWorkflow,
  onPrimarySaveTemplate,
}: TemplateStudioTopBarProps) {
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const moreTriggerRef = useRef<HTMLButtonElement | null>(null);

  const objectIdentityLabel = resolveTopBarObjectLabel(
    entryIntent,
    draftName,
    isNewDraft
  );
  const switcherCurrentLabel =
    entryIntent === "tune_active_doc"
      ? "当前文档"
      : isNewDraft
        ? "新建草稿"
        : draftName.trim() || "未命名模板";

  const applyDisabled =
    savingTemplate || Boolean(validationError) || hasStructuralChanges;
  const primarySaveDisabled = savingTemplate || Boolean(validationError);

  useEffect(() => {
    if (
      !moreMenuOpen ||
      typeof document === "undefined" ||
      typeof window === "undefined"
    ) {
      return;
    }
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target || moreMenuContainerRef.current?.contains(target)) return;
      setMoreMenuOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMoreMenuOpen(false);
        moreTriggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [moreMenuOpen]);

  const runMoreAction = (fn: () => void) => {
    setMoreMenuOpen(false);
    fn();
  };

  const exemplarBtnLabel =
    entryIntent === "from_exemplar" || entryIntent === "attach_exemplar"
      ? sourceDocxPath?.trim()
        ? "更换参考范文"
        : "选择参考范文"
      : "挂接参考范文";

  const primarySaveLabel =
    entryIntent === "browse_builtin"
      ? "另存为我的模板"
      : isNewDraft
        ? "保存为新模板"
        : "保存模板";

  return (
    <header className="relative z-20 h-14 shrink-0 bg-white border-b border-[rgba(15,23,42,0.08)] px-3 flex items-center justify-between gap-3">
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <button
          type="button"
          onClick={onReturnToWorkspace}
          aria-label="返回工作区"
          data-testid="studio-return-btn"
          className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[12px] font-medium text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors cursor-pointer shrink-0"
        >
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={1.5} />
          <span className="font-semibold text-[15px] text-slate-900">OneDoc</span>
        </button>

        <div className="h-4 w-px bg-[rgba(15,23,42,0.08)] shrink-0" />

        {hasZoningReport && onToggleStyleOnly && (
          <select aria-label="制作目标" data-testid="studio-topbar-style-only-btn"
            value={styleOnly ? "style" : "full"} onChange={onToggleStyleOnly}
            className="text-[13px] text-slate-800 font-medium shrink-0 bg-transparent cursor-pointer">
            <option value="full">制作完整模板</option>
            <option value="style">仅提取样式</option>
          </select>
        )}
        <TemplateSwitcherPopover
          currentLabel={switcherCurrentLabel}
          customTemplates={customTemplates}
          activeTemplateId={activeTemplateId}
          entryIntent={entryIntent}
          canSelectCurrentDoc={canSelectCurrentDoc}
          currentDocTitle={currentDocTitle}
          hasEmbeddedSnapshotOnly={hasEmbeddedSnapshotOnly}
          embeddedSnapshotProfile={embeddedSnapshotProfile}
          isDirtyDraft={isDirtyDraft}
          onSelectCurrentDoc={onSelectCurrentDoc}
          onSelectProfile={onSelectProfile}
          onOpenLibraryManager={onOpenLibraryManager}
        />

        <span
          id="template-studio-title"
          data-testid="studio-object-identity-pill"
          className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md bg-slate-100 text-[11.5px] font-medium text-slate-700 truncate max-w-[240px]"
        >
          {isNativeMaster && entryIntent !== "tune_active_doc" ? (
            <Lock
              className="w-3 h-3 text-amber-600 shrink-0"
              aria-label="Word 原生母版壳体"
            />
          ) : null}
          <span className="truncate" title={objectIdentityLabel}>{isNewDraft && sourceDocxPath
            ? sourceDocxPath.split(/[\\/]/).pop()?.replace(/\.(docx?|dotx?)$/i, "") : objectIdentityLabel}</span>
        </span>

        {isDirtyDraft ? (
          <span
            data-testid="studio-dirty-badge"
            className="inline-flex items-center h-6 px-2 rounded-full bg-amber-50 border border-amber-200 text-[10.5px] font-medium text-amber-800 shrink-0"
          >
            已修改
          </span>
        ) : null}

        {history && (
          <div className="flex gap-1 items-center shrink-0 border-l pl-2 border-slate-200">
            <button type="button" aria-label="撤销" title="撤销 (Ctrl+Z)" disabled={!history.canUndo}
              className="p-2 hover:bg-slate-100 text-slate-600 rounded-lg disabled:text-slate-300" onClick={history.undo}>
              <Undo2 size={17} />
            </button>
            <button type="button" aria-label="重做" title="重做 (Ctrl+Y)" disabled={!history.canRedo}
              className="p-2 hover:bg-slate-100 text-slate-600 rounded-lg disabled:text-slate-300" onClick={history.redo}>
              <Redo2 size={17} />
            </button>
          </div>
        )}
        {hasFixedZoneLinkage ? (
          <span
            data-testid="style-studio-fixed-zone-linkage-notice"
            className="inline-flex items-center h-6 px-2 rounded-full bg-blue-50 border border-blue-200 text-[10.5px] font-medium text-blue-800 shrink-0 whitespace-nowrap"
          >
            已联动 Word 原生固定区 共享样式
          </span>
        ) : null}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {entryIntent === "tune_active_doc" ? (
          <>
            <button
              type="button"
              onClick={onToggleCompareBefore}
              aria-pressed={compareBeforeActive}
              data-testid="studio-compare-before-btn"
              className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                compareBeforeActive
                  ? "bg-blue-50 border-blue-200 text-blue-700"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              <GitCompare className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>对比修改前</span>
            </button>

            <button
              type="button"
              onClick={onSwitchToMaster}
              disabled={directWriting && !customTemplates.some(t => t.id === activeTemplateId && t.sourceKind === "direct_master")}
              data-testid="studio-switch-to-master-btn"
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-[12px] font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5 text-slate-500" strokeWidth={1.5} />
              <span>转入编辑模板母版</span>
            </button>
          </>
        ) : directMaster ? (
          <span className="text-xs text-blue-700">新建后可编辑全文</span>
        ) : (
          <>
            <button
              type="button"
              onClick={onPickExemplar}
              data-testid="studio-attach-exemplar-btn"
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-[12px] font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <FileUp className="w-3.5 h-3.5 text-slate-500" strokeWidth={1.5} />
              <span className="max-[1260px]:sr-only">{exemplarBtnLabel}</span>
            </button>
          </>
        )}

        <div ref={moreMenuContainerRef} className="relative">
          <button
            ref={moreTriggerRef}
            type="button"
            onClick={() => setMoreMenuOpen((prev) => !prev)}
            aria-haspopup="menu"
            aria-expanded={moreMenuOpen}
            aria-label="更多操作"
            data-testid="studio-more-actions-btn"
            className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-[12px] font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            <span className="max-[1260px]:sr-only">更多</span>
            <MoreHorizontal className="w-3.5 h-3.5 text-slate-500" strokeWidth={1.5} />
          </button>

          {moreMenuOpen ? (
            <div
              role="menu"
              aria-label="更多模板操作"
              data-testid="studio-more-actions-menu"
              className="absolute right-0 top-full mt-1.5 z-[70] w-[210px] rounded-xl border border-slate-200/90 bg-white shadow-[0_18px_40px_-10px_rgba(15,23,42,0.22)] py-1.5 flex flex-col"
            >
              {entryIntent === "from_exemplar" && onChooseBase && (
                <label className="flex flex-col px-3 py-2 gap-1 text-xs text-slate-600">
                  基础样式
                  <select value={baseId} aria-label="基础样式" className="border border-slate-200 rounded-md p-2"
                    onChange={e => {
                      const profile = BUILTIN_STYLE_PRESETS.find(p => p.id === e.target.value);
                      if (profile) runMoreAction(() => onChooseBase(profile));
                    }}>
                    {!BUILTIN_STYLE_PRESETS.some(p => p.id === baseId) && <option value={baseId}>当前模板</option>}
                    {BUILTIN_STYLE_PRESETS.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
              )}
              {entryIntent === "tune_active_doc" ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={directWriting || primarySaveDisabled}
                    title={directWriting ? "请转入编辑模板母版来更新模板库。" : undefined}
                    onClick={() => runMoreAction(() => onOpenSaveWorkflow())}
                    data-testid="studio-more-save-to-library"
                    className="w-full px-3 py-2 text-left text-[12px] text-slate-700 hover:bg-slate-50 flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                  >
                    <BookmarkPlus className="w-3.5 h-3.5 text-slate-500" />
                    <span>保存到模板库...</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => runMoreAction(onOpenLibraryManager)}
                    data-testid="studio-more-library-manager"
                    className="w-full px-3 py-2 text-left text-[12px] text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                  >
                    <FolderCog className="w-3.5 h-3.5 text-slate-500" />
                    <span>管理模板库</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={directWriting || Boolean(validationError)}
                    title={directWriting ? "此文档没有固定区，请在分享前核对全文。" : validationError ?? undefined}
                    onClick={() => runMoreAction(onOpenLeakAuditInspect)}
                    data-testid="studio-more-leak-audit"
                    className="w-full px-3 py-2 text-left text-[12px] text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-slate-500" />
                    <span>泄露检查</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => runMoreAction(onExportOdtpl)}
                    data-testid="studio-more-export-odtpl"
                    className="w-full px-3 py-2 text-left text-[12px] text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5 text-slate-500" />
                    <span>导出已保存版本 .odtpl</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={importingDotx}
                    onClick={() => runMoreAction(onImportDotx)}
                    data-testid="studio-more-import-dotx"
                    className="w-full px-3 py-2 text-left text-[12px] text-slate-700 hover:bg-slate-50 flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5 text-slate-500" />
                    <span>{importingDotx ? "正在导入..." : "导入模板"}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={primarySaveDisabled}
                    title={validationError ?? undefined}
                    onClick={() => runMoreAction(onDuplicateDraft)}
                    data-testid="studio-more-duplicate-draft"
                    className="w-full px-3 py-2 text-left text-[12px] text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5 text-slate-500" />
                    <span>复制新建</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => runMoreAction(onOpenLibraryManager)}
                    data-testid="studio-more-library-manager"
                    className="w-full px-3 py-2 text-left text-[12px] text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                  >
                    <FolderCog className="w-3.5 h-3.5 text-slate-500" />
                    <span>管理模板库</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={directAuthoring || Boolean(validationError)}
                    title={directAuthoring ? "可写模板保留全部内容，请在分享前核对全文。" : validationError ?? undefined}
                    onClick={() => runMoreAction(onOpenLeakAuditInspect)}
                    data-testid="studio-more-leak-audit"
                    className="w-full px-3 py-2 text-left text-[12px] text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-slate-500" />
                    <span>泄露检查</span>
                  </button>
                  {entryIntent !== "browse_builtin" ? (
                    <button
                      type="button"
                      role="menuitem"
                      title={
                        isBuiltinDraft || isNewDraft
                          ? "请先保存至本机模板库后再导出 .odtpl 文件"
                          : "导出 .odtpl 模板包"
                      }
                      onClick={() => runMoreAction(onExportOdtpl)}
                      data-testid="studio-more-export-odtpl"
                      className="w-full px-3 py-2 text-left text-[12px] text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-slate-500" />
                      <span>导出已保存版本 .odtpl</span>
                    </button>
                  ) : null}
                  {isNativeMaster && onEditFixedZonesInWord ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => runMoreAction(onEditFixedZonesInWord)}
                      data-testid="studio-more-edit-word-zones"
                      title={
                        hasFixedZoneLinkage
                          ? "Word 原生模板的固定区已锁定，可在 Word 中编辑"
                          : "在 Word 中编辑页眉页脚与固定区"
                      }
                      className="w-full px-3 py-2 text-left text-[12px] text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                    >
                      <Columns2 className="w-3.5 h-3.5 text-slate-500" />
                      <span>在 Word 中编辑固定区</span>
                    </button>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </div>

        {entryIntent === "tune_active_doc" ? (
          <>
            <button
              type="button"
              disabled={primarySaveDisabled}
              onClick={() => onOpenSaveWorkflow()}
              data-testid="studio-save-template-changes-btn"
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-[12px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <BookmarkPlus className="w-3.5 h-3.5 text-slate-500" strokeWidth={1.5} />
              <span>保存模板变更...</span>
            </button>

            <button
              type="button"
              disabled={applyDisabled}
              onClick={onApplyToCurrentDoc}
              title={
                hasStructuralChanges
                  ? STRUCTURAL_LOCK_TOOLTIP
                  : validationError ?? undefined
              }
              data-testid="studio-apply-doc-btn"
              className={`${UI_BTN_PRIMARY_CLS} h-8 px-3 text-[12px] whitespace-nowrap`}
            >
              <Save className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>仅应用到本文档</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={primarySaveDisabled}
            onClick={onPrimarySaveTemplate}
            title={validationError ?? undefined}
            data-testid="studio-primary-save-btn"
            className={`${UI_BTN_PRIMARY_CLS} h-8 px-3 text-[12px] whitespace-nowrap`}
          >
            <Save className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{primarySaveLabel}</span>
          </button>
        )}

        <button
          type="button"
          ref={inspectorTrigger}
          onClick={onToggleInspector}
          aria-pressed={inspectorOpen}
          aria-label={inspectorOpen ? "收起样式检视器" : "展开样式检视器"}
          data-testid="studio-toggle-inspector-btn"
          className={`p-1.5 rounded-lg border transition-colors cursor-pointer shrink-0 ${
            inspectorOpen
              ? "bg-slate-100 border-slate-200 text-slate-800"
              : "bg-white border-transparent text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          }`}
        >
          <PanelRight className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>
    </header>
  );
}
