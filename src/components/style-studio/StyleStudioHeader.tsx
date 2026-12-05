import {
  CopyPlus,
  Download,
  FileUp,
  FolderInput,
  Layers,
  Loader2,
  X,
} from "lucide-react";
import {
  UI_BTN_SECONDARY_CLS,
  UI_BTN_SOFT_COBALT_CLS,
} from "../common/FormControls";
import type { StatusBadgeMeta } from "./styleStudioHelpers";

export interface StyleStudioHeaderProps {
  statusBadge: StatusBadgeMeta;
  overrideCount: number;
  overrideTooltip: string;
  isPreviewingDifferentTemplate: boolean;
  importingOds: boolean;
  importingDotx: boolean;
  exportingOds: boolean;
  analyzingDocx: boolean;
  onImportOds: () => void;
  onImportDotx: () => void;
  onExportOds: () => void;
  onAnalyzeDocx: () => void;
  onCreateBlankCustom: () => void;
  onClose: () => void;
}

export function StyleStudioHeader({
  statusBadge,
  overrideCount,
  overrideTooltip,
  isPreviewingDifferentTemplate,
  importingOds,
  importingDotx,
  exportingOds,
  analyzingDocx,
  onImportOds,
  onImportDotx,
  onExportOds,
  onAnalyzeDocx,
  onCreateBlankCustom,
  onClose,
}: StyleStudioHeaderProps) {
  return (
    <div className="px-5 py-3.5 border-b border-[rgba(15,23,42,0.06)] flex items-center justify-between gap-3 shrink-0 bg-white">
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-8 h-8 rounded-lg bg-[#EFF6FF] text-[#2563EB] flex items-center justify-center shrink-0">
          <Layers className="w-[18px] h-[18px]" strokeWidth={1.5} />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h2
              id="style-studio-modal-title"
              className="text-[15px] font-semibold tracking-[-0.01em] text-[#0F172A]"
            >
              样式工作室
            </h2>
            <span
              className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${statusBadge.className}`}
            >
              {statusBadge.label}
            </span>
            {overrideCount > 0 && (
              <span
                title={overrideTooltip}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE] tabular-nums"
              >
                已微调 {overrideCount} 项
              </span>
            )}
            {isPreviewingDifferentTemplate && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#EEF1F5] text-[#475569] border border-[rgba(15,23,42,0.08)]">
                预览切换 · 未应用
              </span>
            )}
          </div>
          <p className="text-xs text-[#475569] truncate mt-0.5">
            精确控制 Word (.docx) 版心、中西文字体、行距、自动编号与表格规范；点击取消不改动主文档
          </p>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
        <button
          type="button"
          disabled={importingOds}
          onClick={onImportOds}
          title="导入本地 .ods 样式模板到本机模板库"
          className={`${UI_BTN_SECONDARY_CLS} px-2.5`}
        >
          {importingOds ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#64748B]" strokeWidth={1.5} />
          ) : (
            <FolderInput className="w-3.5 h-3.5 text-[#64748B]" strokeWidth={1.5} />
          )}
          <span>导入 .ods</span>
        </button>
        <button
          type="button"
          disabled={importingDotx}
          onClick={onImportDotx}
          title="导入 Word 原生模板 (.dotx) 作为原生出版母版壳体"
          className={`${UI_BTN_SECONDARY_CLS} px-2.5`}
        >
          {importingDotx ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#64748B]" strokeWidth={1.5} />
          ) : (
            <FolderInput className="w-3.5 h-3.5 text-[#2563EB]" strokeWidth={1.5} />
          )}
          <span>导入 .dotx 母版</span>
        </button>
        <button
          type="button"
          disabled={exportingOds}
          onClick={onExportOds}
          title="将当前草稿样式导出为 .ods 文件"
          className={`${UI_BTN_SECONDARY_CLS} px-2.5`}
        >
          {exportingOds ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#64748B]" strokeWidth={1.5} />
          ) : (
            <Download className="w-3.5 h-3.5 text-[#64748B]" strokeWidth={1.5} />
          )}
          <span>导出 .ods</span>
        </button>
        <button
          type="button"
          onClick={onAnalyzeDocx}
          disabled={analyzingDocx}
          title="选择任意外部 .docx 范文，通过统计聚类与人工角色映射提取为 .ods 模板"
          className={`${UI_BTN_SOFT_COBALT_CLS} px-2.5`}
        >
          {analyzingDocx ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
          ) : (
            <FileUp className="w-3.5 h-3.5" strokeWidth={1.5} />
          )}
          <span>{analyzingDocx ? "正在分析范文..." : "从 .docx 范文提取"}</span>
        </button>
        <button
          type="button"
          onClick={onCreateBlankCustom}
          title="以当前参数为基础创建一份全新的自定义样式草稿"
          className={`${UI_BTN_SECONDARY_CLS} px-2.5`}
        >
          <CopyPlus className="w-3.5 h-3.5 text-[#64748B]" strokeWidth={1.5} />
          <span>复制新建</span>
        </button>
        <div className="w-px h-4 bg-[rgba(15,23,42,0.08)] mx-0.5" />
        <button
          type="button"
          onClick={onClose}
          title="关闭 (Esc)"
          aria-label="关闭样式工作室"
          className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
        >
          <X className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}
