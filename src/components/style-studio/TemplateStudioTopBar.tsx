import {
  ArrowLeft,
  Check,
  CopyPlus,
  Download,
  FileUp,
  FolderInput,
  Layers,
  Loader2,
  PanelLeft,
  PanelRight,
  ShieldCheck,
} from "lucide-react";
import type { TemplateStudioMode } from "../../store/types";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_GHOST_CLS,
  UI_BTN_SECONDARY_CLS,
  UI_BTN_SOFT_COBALT_CLS,
} from "../common/FormControls";
import type { StatusBadgeMeta } from "./styleStudioHelpers";

export interface TemplateStudioTopBarProps {
  studioMode: TemplateStudioMode;
  statusBadge: StatusBadgeMeta;
  isDirtyDraft: boolean;
  isTuningActiveDocTemplate: boolean;
  hasStructuralChanges: boolean;
  isBuiltinDraft: boolean;
  hasFixedZoneLinkage: boolean;
  validationError: string | null;
  savingTemplate: boolean;
  importingDotx: boolean;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  onReturnToWorkspace: () => void;
  onToggleSidebar: () => void;
  onToggleInspector: () => void;
  onImportDotx: () => void;
  onOpenWordExtractTab: () => void;
  onDuplicateDraft: () => void;
  onOpenLeakAuditInspect: () => void;
  onExportOdtpl: () => void;
  onApplyToCurrentDoc: () => void;
  onOpenSaveWorkflow: (
    postSaveAction?: "save_only" | "save_and_create_od"
  ) => void;
}

const MODE_LABELS: Record<TemplateStudioMode, string> = {
  create_from_word: "从 Word 制作模板",
  edit_library: "编辑模板库",
  tune_active_doc: "调优当前文档",
};

export const STRUCTURAL_LOCK_TOOLTIP =
  "存在结构性修改（初始大纲/常用内容/模板名称或跨模板切换），请使用「保存模板变更...」进行拆分确认";

export function TemplateStudioTopBar({
  studioMode,
  statusBadge,
  isDirtyDraft,
  isTuningActiveDocTemplate,
  hasStructuralChanges,
  isBuiltinDraft,
  hasFixedZoneLinkage,
  validationError,
  savingTemplate,
  importingDotx,
  sidebarOpen,
  inspectorOpen,
  onReturnToWorkspace,
  onToggleSidebar,
  onToggleInspector,
  onImportDotx,
  onOpenWordExtractTab,
  onDuplicateDraft,
  onOpenLeakAuditInspect,
  onExportOdtpl,
  onApplyToCurrentDoc,
  onOpenSaveWorkflow,
}: TemplateStudioTopBarProps) {
  const showTuneActiveActions =
    studioMode === "tune_active_doc" && isTuningActiveDocTemplate;

  return (
    <header className="h-12 px-3 border-b border-[rgba(15,23,42,0.08)] bg-white flex items-center justify-between gap-2 shrink-0 select-none">
      {/* Left: Return to workspace, Title, Status badges */}
      <div className="flex items-center gap-2 min-w-0 overflow-hidden">
        <button
          type="button"
          onClick={onReturnToWorkspace}
          className={`${UI_BTN_SECONDARY_CLS} px-2.5 py-1.5 shrink-0`}
        >
          <ArrowLeft className="w-3.5 h-3.5 text-[#475569]" strokeWidth={1.5} />
          <span>返回工作区</span>
        </button>

        <div className="w-px h-4 bg-[rgba(15,23,42,0.08)] shrink-0" />

        <div className="w-7 h-7 rounded-lg bg-[#EFF6FF] text-[#2563EB] flex items-center justify-center shrink-0">
          <Layers className="w-4 h-4" strokeWidth={1.5} />
        </div>

        <h1
          id="template-studio-title"
          className="text-[14px] font-semibold tracking-[-0.01em] text-[#0F172A] whitespace-nowrap"
        >
          模板工作室
        </h1>

        <span
          className={`text-[11px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap shrink-0 ${statusBadge.className}`}
        >
          {statusBadge.label}
        </span>

        <span className="hidden lg:inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE] whitespace-nowrap shrink-0">
          {MODE_LABELS[studioMode]}
        </span>

        {hasFixedZoneLinkage && (
          <span className="hidden xl:inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#FEF3C7] text-[#B45309] border border-[#FDE68A] whitespace-nowrap shrink-0">
            含原生固定区
          </span>
        )}

        {isDirtyDraft && (
          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#FEF3C7] text-[#B45309] border border-[#FDE68A] whitespace-nowrap shrink-0">
            已修改
          </span>
        )}
      </div>

      {/* Right: Rails toggles, template tools, and context-aware CTAs */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label="切换模板列表"
          aria-pressed={sidebarOpen}
          title={sidebarOpen ? "收起左侧模板列表" : "展开左侧模板列表"}
          className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
            sidebarOpen
              ? "bg-[#EFF6FF] text-[#1D4ED8]"
              : "text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5]"
          }`}
        >
          <PanelLeft className="w-4 h-4" strokeWidth={1.5} />
        </button>

        <button
          type="button"
          disabled={importingDotx}
          onClick={onImportDotx}
          title="导入模板 (.odtpl/.dotx/.docx/.doc/.dot)"
          className={`${UI_BTN_GHOST_CLS} px-2 py-1.5`}
        >
          {importingDotx ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
          ) : (
            <FolderInput className="w-3.5 h-3.5 text-[#2563EB]" strokeWidth={1.5} />
          )}
          <span className="hidden xl:inline">导入模板</span>
        </button>

        <button
          type="button"
          onClick={onOpenWordExtractTab}
          title="从 Word 范文提取版式与角色映射"
          className={`${UI_BTN_SOFT_COBALT_CLS} px-2.5 py-1.5`}
        >
          <FileUp className="w-3.5 h-3.5" strokeWidth={1.5} />
          <span className="hidden lg:inline">从 Word 范文提取</span>
        </button>

        <button
          type="button"
          onClick={onDuplicateDraft}
          title="基于当前参数复制新建自定义模板"
          className={`${UI_BTN_GHOST_CLS} px-2 py-1.5`}
        >
          <CopyPlus className="w-3.5 h-3.5 text-[#64748B]" strokeWidth={1.5} />
          <span className="hidden xl:inline">复制新建</span>
        </button>

        <button
          type="button"
          onClick={onOpenLeakAuditInspect}
          title="保存或导出前检查固定区文本、大纲、图片与自定义属性"
          className={`${UI_BTN_SECONDARY_CLS} px-2.5 py-1.5`}
        >
          <ShieldCheck className="w-3.5 h-3.5 text-[#0E7A5F]" strokeWidth={1.5} />
          <span className="hidden md:inline">泄露检查</span>
        </button>

        <button
          type="button"
          onClick={onExportOdtpl}
          title="检查隐私并导出独立 .odtpl 模板包"
          className={`${UI_BTN_SECONDARY_CLS} px-2.5 py-1.5`}
        >
          <Download className="w-3.5 h-3.5 text-[#475569]" strokeWidth={1.5} />
          <span className="hidden lg:inline">导出 .odtpl</span>
        </button>

        <button
          type="button"
          onClick={onToggleInspector}
          aria-label="切换属性配置面板"
          aria-pressed={inspectorOpen}
          title={inspectorOpen ? "收起右侧配置检查器" : "展开右侧配置检查器"}
          className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
            inspectorOpen
              ? "bg-[#EFF6FF] text-[#1D4ED8]"
              : "text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5]"
          }`}
        >
          <PanelRight className="w-4 h-4" strokeWidth={1.5} />
        </button>

        <div className="w-px h-4 bg-[rgba(15,23,42,0.08)] mx-0.5 shrink-0" />

        {showTuneActiveActions ? (
          <>
            {!hasStructuralChanges && (
              <button
                type="button"
                disabled={savingTemplate || validationError !== null}
                onClick={() => onOpenSaveWorkflow("save_only")}
                className={`${UI_BTN_SECONDARY_CLS} px-3 py-1.5`}
              >
                <span>保存到模板库...</span>
              </button>
            )}
            <button
              type="button"
              disabled={
                savingTemplate ||
                validationError !== null ||
                hasStructuralChanges
              }
              title={
                hasStructuralChanges
                  ? STRUCTURAL_LOCK_TOOLTIP
                  : "仅将局部样式调整应用到当前文档"
              }
              onClick={onApplyToCurrentDoc}
              className={`${
                hasStructuralChanges ? UI_BTN_SECONDARY_CLS : UI_BTN_COBALT_CLS
              } px-3.5 py-1.5`}
            >
              <Check className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>应用到当前文档</span>
            </button>
            {hasStructuralChanges && (
              <button
                type="button"
                disabled={savingTemplate || validationError !== null}
                onClick={() => onOpenSaveWorkflow("save_only")}
                className={`${UI_BTN_COBALT_CLS} px-3.5 py-1.5`}
              >
                {savingTemplate && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                )}
                <span>保存模板变更...</span>
              </button>
            )}
          </>
        ) : (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={savingTemplate || validationError !== null}
              onClick={() => onOpenSaveWorkflow("save_only")}
              className={`${UI_BTN_SECONDARY_CLS} px-3 py-1.5`}
            >
              <span>{isBuiltinDraft ? "另存为新模板" : "仅保存模板"}</span>
            </button>
            <button
              type="button"
              disabled={savingTemplate || validationError !== null}
              onClick={() => onOpenSaveWorkflow("save_and_create_od")}
              className={`${UI_BTN_COBALT_CLS} px-4 py-1.5`}
            >
              {savingTemplate ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
              ) : (
                <Check className="w-3.5 h-3.5" strokeWidth={1.75} />
              )}
              <span>保存模板并新建文档</span>
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
