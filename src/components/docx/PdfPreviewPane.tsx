import { useEffect, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  FileOutput,
  FileText,
  Loader2,
  Maximize2,
  Paperclip,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  clampPdfZoom,
  MAX_PDF_ZOOM,
  MIN_PDF_ZOOM,
  PDF_ZOOM_STEP,
} from "../../lib/renderDisplay";
import { useAppStore } from "../../store/useAppStore";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_SOFT_COBALT_CLS,
} from "../common/FormControls";
import {
  PdfJsSurface,
  type PdfFindSummary,
  type PdfSurfaceLoadState,
  type PdfZoomMode,
} from "../pdf/PdfJsSurface";

interface PdfPreviewPaneProps {
  filePath: string;
  fileName: string;
}

const EMPTY_FIND_SUMMARY: PdfFindSummary = {
  current: 0,
  total: 0,
  pending: false,
  notFound: false,
};

export function PdfPreviewPane({ filePath, fileName }: PdfPreviewPaneProps) {
  const rawText = useAppStore((s) => s.rawText);
  const attachedFiles = useAppStore((s) => s.attachedFiles);
  const attachContextFile = useAppStore((s) => s.attachContextFile);
  const detachContextFile = useAppStore((s) => s.detachContextFile);
  const importPdfAsEditableOd = useAppStore((s) => s.importPdfAsEditableOd);
  const showToast = useAppStore((s) => s.showToast);

  const [query, setQuery] = useState("");
  const [searchNonce, setSearchNonce] = useState(0);
  const [searchBackward, setSearchBackward] = useState(false);
  const [findSummary, setFindSummary] =
    useState<PdfFindSummary>(EMPTY_FIND_SUMMARY);

  const [zoomMode, setZoomMode] = useState<PdfZoomMode>("page-width");
  const [measuredScale, setMeasuredScale] = useState(1);
  const [fitWidthNonce, setFitWidthNonce] = useState(0);
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [loadState, setLoadState] = useState<PdfSurfaceLoadState>({
    loading: true,
    updating: false,
    error: null,
  });
  const [importing, setImporting] = useState(false);

  const isAttached = attachedFiles.some((f) => f.path === filePath);
  const trimmedQuery = query.trim();

  useEffect(() => {
    setQuery("");
    setSearchNonce(0);
    setSearchBackward(false);
    setFindSummary(EMPTY_FIND_SUMMARY);
    setZoomMode("page-width");
    setMeasuredScale(1);
    setPageCount(0);
    setCurrentPage(1);
    setLoadState({ loading: true, updating: false, error: null });
  }, [filePath]);

  const stepSearch = (backward: boolean) => {
    if (!trimmedQuery) return;
    setSearchBackward(backward);
    setSearchNonce((n) => n + 1);
  };

  const handleToggleAttach = () => {
    if (isAttached) {
      detachContextFile(filePath);
      showToast("info", `已取消引用「${fileName}」`);
    } else {
      attachContextFile({ path: filePath, name: fileName, kind: "pdf" });
      showToast("success", `已将「${fileName}」引用为 AI 参考资料`);
    }
  };

  const handleImportEditable = async () => {
    setImporting(true);
    try {
      await importPdfAsEditableOd({ filePath, fileName, rawText });
    } finally {
      setImporting(false);
    }
  };

  const findCounterText = !trimmedQuery
    ? ""
    : findSummary.pending
    ? "..."
    : findSummary.notFound || findSummary.total === 0
    ? "0/0"
    : `${findSummary.current}/${findSummary.total}`;

  return (
    <main className="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-[#F2F4F7]">
      <div className="no-print @container w-full h-11 shrink-0 bg-[#FAFBFC] border-b border-[rgba(15,23,42,0.06)] px-3.5 flex items-center justify-between gap-2 overflow-hidden">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md bg-[#FFF1F2] text-[#E11D48] border border-[#FECDD3] shrink-0">
            <FileText className="w-3 h-3" strokeWidth={1.5} />
            <span>
              PDF<span className="hidden @min-[740px]:inline"> 阅读</span>
            </span>
          </span>
          <span
            className="text-xs font-medium text-[#0F172A] truncate min-w-0 hidden @min-[960px]:inline"
            title={fileName}
          >
            {fileName}
          </span>
          {pageCount > 0 && (
            <span className="text-[11px] font-medium text-[#475569] tabular-nums bg-[#EEF1F5] border border-[rgba(15,23,42,0.06)] rounded-md px-2 py-0.5 shrink-0">
              {currentPage > 0 ? `${currentPage} / ${pageCount}` : `共 ${pageCount} 页`}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <div className="hidden @min-[700px]:flex items-center gap-0.5 bg-white border border-[rgba(15,23,42,0.08)] rounded-lg px-1 py-0.5">
            <button
              type="button"
              onClick={() =>
                setZoomMode(clampPdfZoom(measuredScale - PDF_ZOOM_STEP))
              }
              disabled={measuredScale <= MIN_PDF_ZOOM + 0.01}
              title="缩小"
              className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-35 transition-colors cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={() => setZoomMode(1)}
              title="恢复 100% 缩放"
              className="px-1.5 text-[11px] font-medium text-[#475569] hover:text-[#0F172A] tabular-nums cursor-pointer"
            >
              {Math.round(measuredScale * 100)}%
            </button>
            <button
              type="button"
              onClick={() =>
                setZoomMode(clampPdfZoom(measuredScale + PDF_ZOOM_STEP))
              }
              disabled={measuredScale >= MAX_PDF_ZOOM - 0.01}
              title="放大"
              className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-35 transition-colors cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={() => {
                setZoomMode("page-width");
                setFitWidthNonce((n) => n + 1);
              }}
              title="适应宽度"
              className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors cursor-pointer"
            >
              <Maximize2 className="w-3 h-3" strokeWidth={1.5} />
            </button>
          </div>

          <div className="flex items-center gap-1 bg-white border border-[rgba(15,23,42,0.10)] rounded-lg px-2 py-1 focus-within:border-[#2563EB] focus-within:ring-2 focus-within:ring-[#2563EB]/12 transition-all w-56 @min-[820px]:w-64 @min-[960px]:w-72">
            <Search className="w-3 h-3 text-[#94A3B8] shrink-0" strokeWidth={1.5} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  stepSearch(e.shiftKey);
                } else if (e.key === "Escape") {
                  setQuery("");
                }
              }}
              placeholder="搜索 PDF 内容..."
              className="flex-1 min-w-0 pr-1 bg-transparent text-[11px] text-[#0F172A] placeholder:text-[#94A3B8] outline-none"
            />
            {trimmedQuery && (
              <>
                <span className="text-[10px] text-[#475569] tabular-nums shrink-0 pl-1.5 border-l border-[rgba(15,23,42,0.08)]">
                  {findCounterText}
                </span>
                <button
                  type="button"
                  onClick={() => stepSearch(true)}
                  disabled={findSummary.total === 0}
                  title="上一匹配"
                  className="p-0.5 text-[#64748B] hover:text-[#0F172A] disabled:opacity-35 cursor-pointer"
                >
                  <ChevronUp className="w-3 h-3" strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  onClick={() => stepSearch(false)}
                  disabled={findSummary.total === 0}
                  title="下一匹配"
                  className="p-0.5 text-[#64748B] hover:text-[#0F172A] disabled:opacity-35 cursor-pointer"
                >
                  <ChevronDown className="w-3 h-3" strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  title="清除搜索"
                  className="p-0.5 text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                >
                  <X className="w-3 h-3" strokeWidth={1.5} />
                </button>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={handleToggleAttach}
            title="将此 PDF 引用为右侧 AI Agent 的参考资料"
            className={
              isAttached
                ? "inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#E3F6EF] border border-[#A7F3D0] text-[#0E7A5F] hover:bg-[#D1FAE5] transition-colors duration-150 cursor-pointer shrink-0"
                : `${UI_BTN_SOFT_COBALT_CLS} px-2.5 shrink-0`
            }
          >
            {isAttached ? (
              <Check className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
            ) : (
              <Paperclip className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            )}
            <span className="hidden @min-[820px]:inline">
              {isAttached ? "已引用为参考资料" : "@引用为参考资料"}
            </span>
            <span className="@min-[820px]:hidden">
              {isAttached ? "已引用" : "@引用"}
            </span>
          </button>

          <button
            type="button"
            disabled={importing}
            onClick={() => void handleImportEditable()}
            title="将 PDF 提取文本导入为可编辑的 OneDoc 文档"
            className={`${UI_BTN_COBALT_CLS} px-2.5 @min-[760px]:px-3 shrink-0`}
          >
            <FileOutput className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            <span className="hidden @min-[760px]:inline">导入为可编辑文档</span>
            <span className="@min-[760px]:hidden">导入编辑</span>
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 relative overflow-hidden">
        {(loadState.loading || loadState.updating) &&
          pageCount === 0 &&
          !loadState.error && (
            <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-[#F2F4F7]/90 text-xs font-medium text-[#475569]">
              <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" strokeWidth={1.5} />
              <span>正在加载 PDF 页面...</span>
            </div>
          )}

        {loadState.error && (
          <div className="absolute inset-x-0 top-6 z-20 px-6 pointer-events-none">
            <div className="max-w-lg mx-auto p-4 rounded-xl bg-[#FDECEE] border border-[#F5C2C8] text-xs text-[#C2253A] leading-relaxed pointer-events-auto">
              {loadState.error}
            </div>
          </div>
        )}

        <PdfJsSurface
          pdfPath={filePath}
          resetKey={filePath}
          scaleMode={zoomMode}
          fitWidthNonce={fitWidthNonce}
          searchQuery={query}
          searchNonce={searchNonce}
          searchBackward={searchBackward}
          onScaleChange={setMeasuredScale}
          onPagesCountChange={setPageCount}
          onCurrentPageChange={setCurrentPage}
          onFindStateChange={setFindSummary}
          onLoadStateChange={setLoadState}
        />
      </div>
    </main>
  );
}
