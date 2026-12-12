import { FileUp } from "lucide-react";
import type { DocDocument } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { TemplateStudioPreviewPane } from "./TemplateStudioPreviewPane";
import type { useStudioTruthPreview } from "./useStudioTruthPreview";

export interface StudioEmptyExemplarPaneProps {
  compactViewport: boolean;
  emptyExemplarSide: "a" | "b";
  onChangeSide: (side: "a" | "b") => void;
  onPickCompareSource: () => void;
  styleOnlyOnImport?: boolean;
  onChangeStyleOnlyOnImport?: (next: boolean) => void;
  previewDoc: DocDocument;
  draft: StyleProfile;
  docIdentityKey: string;
  preview: ReturnType<typeof useStudioTruthPreview>;
  specimenWatermark: string | null;
  highlightedBlockId: string | null;
  microSampleBlockIds: string[];
}

export function StudioEmptyExemplarPane({
  compactViewport,
  emptyExemplarSide,
  onChangeSide,
  onPickCompareSource,
  styleOnlyOnImport = false,
  onChangeStyleOnlyOnImport,
  previewDoc,
  draft,
  docIdentityKey,
  preview,
  specimenWatermark,
  highlightedBlockId,
  microSampleBlockIds,
}: StudioEmptyExemplarPaneProps) {
  return (
    <div
      data-testid="studio-empty-exemplar-pane"
      className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#F4F6F9]"
    >
      {compactViewport ? (
        <div className="px-3 pt-2.5 flex items-center justify-between gap-2 shrink-0">
          <span className="text-[11px] text-slate-500">
            窄屏切换视图 (视口小于 1280px)
          </span>
          <div
            data-testid="studio-empty-exemplar-toggle-btn"
            className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5"
          >
            <button
              type="button"
              onClick={() => onChangeSide("a")}
              aria-pressed={emptyExemplarSide === "a"}
              className={`h-7 px-2.5 rounded-md text-[11px] font-medium cursor-pointer ${
                emptyExemplarSide === "a"
                  ? "bg-blue-600 text-white"
                  : "text-slate-600"
              }`}
            >
              A 参考范文
            </button>
            <button
              type="button"
              onClick={() => onChangeSide("b")}
              aria-pressed={emptyExemplarSide === "b"}
              className={`h-7 px-2.5 rounded-md text-[11px] font-medium cursor-pointer ${
                emptyExemplarSide === "b"
                  ? "bg-blue-600 text-white"
                  : "text-slate-600"
              }`}
            >
              B 模板预览
            </button>
          </div>
        </div>
      ) : null}

      <div className="flex-1 min-h-0 flex gap-3 p-3">
        {!compactViewport || emptyExemplarSide === "a" ? (
          <div
            data-testid="studio-exemplar-empty-a"
            className="flex-1 min-w-0 rounded-xl border border-slate-200/90 bg-white flex flex-col items-center justify-center p-6 text-center"
          >
            <div className="w-11 h-11 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center mb-3">
              <FileUp className="w-5 h-5" strokeWidth={1.5} />
            </div>
            <h3 className="text-[14px] font-semibold text-slate-900">
              导入参考 Word 范文 (.docx)
            </h3>
            <p className="text-[12px] text-slate-500 max-w-xs mt-1.5 leading-relaxed">
              选择一份参考 Word 范文作为对照基准，自动识别标题、正文与版式结构
            </p>
            {onChangeStyleOnlyOnImport ? (
              <label className="mt-3 inline-flex items-center gap-1.5 text-[11.5px] text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  data-testid="studio-import-style-only-checkbox"
                  checked={styleOnlyOnImport}
                  onChange={(e) => onChangeStyleOnlyOnImport(e.target.checked)}
                  className="rounded border-slate-300 text-[#2563EB] cursor-pointer"
                />
                <span>导入后仅提取样式 (StyleOnly，空白正文槽)</span>
              </label>
            ) : null}
            <button
              type="button"
              onClick={onPickCompareSource}
              data-testid="studio-empty-exemplar-pick-btn"
              className="mt-4 inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-[#2563EB] text-white text-[12.5px] font-medium hover:bg-[#1D4ED8] transition-colors cursor-pointer"
            >
              <FileUp className="w-4 h-4" strokeWidth={1.5} />
              <span>选择参考 Word 范文</span>
            </button>
          </div>
        ) : null}

        {!compactViewport || emptyExemplarSide === "b" ? (
          <div className="flex-1 min-w-0 flex flex-col rounded-xl border border-slate-200/90 overflow-hidden bg-white">
            <TemplateStudioPreviewPane
              previewDoc={previewDoc}
              draft={draft}
              docIdentityKey={docIdentityKey}
              preview={preview}
              specimenWatermark={specimenWatermark}
              highlightedBlockId={highlightedBlockId}
              microSampleBlockIds={microSampleBlockIds}
              hideDualCompareButton={true}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
