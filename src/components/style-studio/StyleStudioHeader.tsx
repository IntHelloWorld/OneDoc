import {
  CopyPlus,
  Download,
  FileUp,
  FolderInput,
  Layers,
  Loader2,
  X,
} from "lucide-react";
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
    <div className="px-5 py-3.5 border-b border-zinc-200/75 flex items-center justify-between gap-3 shrink-0 bg-white">
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-8 h-8 rounded-xl bg-zinc-900 text-white flex items-center justify-center shrink-0">
          <Layers className="w-4 h-4" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h2
              id="style-studio-modal-title"
              className="text-[14px] font-semibold tracking-tight text-zinc-900"
            >
              样式工作室
            </h2>
            <span
              className={`text-[10.5px] font-medium px-1.5 py-0.5 rounded-md ${statusBadge.className}`}
            >
              {statusBadge.label}
            </span>
            {overrideCount > 0 && (
              <span
                title={overrideTooltip}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-medium bg-indigo-50 text-indigo-700 border border-indigo-200/70 tabular-nums"
              >
                已微调 {overrideCount} 项
              </span>
            )}
            {isPreviewingDifferentTemplate && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-medium bg-zinc-100 text-zinc-600 border border-zinc-200/70">
                预览切换 · 未应用
              </span>
            )}
          </div>
          <p className="text-[11.5px] text-zinc-500 truncate mt-0.5">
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
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-zinc-100/80 text-zinc-700 border border-zinc-200/90 disabled:opacity-60 transition-colors cursor-pointer"
        >
          {importingOds ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-500" />
          ) : (
            <FolderInput className="w-3.5 h-3.5 text-zinc-500" />
          )}
          <span>导入 .ods</span>
        </button>
        <button
          type="button"
          disabled={importingDotx}
          onClick={onImportDotx}
          title="导入 Word 原生模板 (.dotx) 作为原生出版母版壳体"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-zinc-100/80 text-zinc-700 border border-zinc-200/90 disabled:opacity-60 transition-colors cursor-pointer"
        >
          {importingDotx ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-500" />
          ) : (
            <FolderInput className="w-3.5 h-3.5 text-indigo-500" />
          )}
          <span>导入 .dotx 母版</span>
        </button>
        <button
          type="button"
          disabled={exportingOds}
          onClick={onExportOds}
          title="将当前草稿样式导出为 .ods 文件"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-zinc-100/80 text-zinc-700 border border-zinc-200/90 disabled:opacity-60 transition-colors cursor-pointer"
        >
          {exportingOds ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-500" />
          ) : (
            <Download className="w-3.5 h-3.5 text-zinc-500" />
          )}
          <span>导出 .ods</span>
        </button>
        <button
          type="button"
          onClick={onAnalyzeDocx}
          disabled={analyzingDocx}
          title="选择任意外部 .docx 范文，通过统计聚类与人工角色映射提取为 .ods 模板"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-indigo-50/80 hover:bg-indigo-100/80 text-indigo-700 border border-indigo-200/70 disabled:opacity-60 transition-colors cursor-pointer"
        >
          {analyzingDocx ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <FileUp className="w-3.5 h-3.5" />
          )}
          <span>{analyzingDocx ? "正在分析范文..." : "从 .docx 范文提取"}</span>
        </button>
        <button
          type="button"
          onClick={onCreateBlankCustom}
          title="以当前参数为基础创建一份全新的自定义样式草稿"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-zinc-100/80 text-zinc-700 border border-zinc-200/90 transition-colors cursor-pointer"
        >
          <CopyPlus className="w-3.5 h-3.5 text-zinc-500" />
          <span>复制新建</span>
        </button>
        <div className="w-px h-5 bg-zinc-200/80 mx-0.5" />
        <button
          type="button"
          onClick={onClose}
          title="关闭 (Esc)"
          className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
