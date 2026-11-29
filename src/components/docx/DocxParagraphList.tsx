import { Loader2, Search } from "lucide-react";
import type {
  DocxParagraphInfo,
  DocxPatchOperation,
} from "../../types/document";

export type DocxPatchOpKind = DocxPatchOperation["op"];

export interface DocxParagraphListProps {
  paragraphs: DocxParagraphInfo[];
  filteredParagraphs: DocxParagraphInfo[];
  paraSearch: string;
  onParaSearchChange: (next: string) => void;
  loadingParagraphs: boolean;
  inspectError: string | null;
  selectedIndex: number;
  activeOpKind: DocxPatchOpKind;
  onSelectParagraphForOp: (
    paragraph: DocxParagraphInfo,
    nextOp: DocxPatchOpKind
  ) => void;
}

export function DocxParagraphList({
  paragraphs,
  filteredParagraphs,
  paraSearch,
  onParaSearchChange,
  loadingParagraphs,
  inspectError,
  selectedIndex,
  activeOpKind,
  onSelectParagraphForOp,
}: DocxParagraphListProps) {
  return (
    <div className="w-1/2 border-r border-zinc-200/80 flex flex-col min-w-0 bg-[#FAFAFB]/50">
      <div className="p-3 border-b border-zinc-200/70 flex items-center gap-2">
        <div className="flex-1 flex items-center gap-1.5 bg-white border border-zinc-200/90 rounded-lg px-2.5 py-1.5 focus-within:border-indigo-400">
          <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          <input
            type="text"
            value={paraSearch}
            onChange={(e) => onParaSearchChange(e.target.value)}
            placeholder="筛选段落文本、样式名或段落编号..."
            className="flex-1 min-w-0 bg-transparent text-xs text-zinc-900 placeholder:text-zinc-400 outline-none"
          />
        </div>
        <span className="text-[11px] text-zinc-500 tabular-nums shrink-0">
          {filteredParagraphs.length} / {paragraphs.length} 段
        </span>
      </div>

      <div className="flex-1 min-h-0 overflow-auto p-3 space-y-2">
        {loadingParagraphs ? (
          <div className="py-16 flex items-center justify-center gap-2 text-xs text-zinc-500">
            <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
            <span>正在解析 word/document.xml 段落索引...</span>
          </div>
        ) : inspectError ? (
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 leading-relaxed">
            {inspectError}
          </div>
        ) : filteredParagraphs.length === 0 ? (
          <div className="py-12 text-center text-xs text-zinc-400">
            没有匹配的段落
          </div>
        ) : (
          filteredParagraphs.map((p) => {
            const isSel = selectedIndex === p.index;
            return (
              <div
                key={p.index}
                onClick={() => onSelectParagraphForOp(p, activeOpKind)}
                className={`p-2.5 rounded-xl border transition-all cursor-pointer ${
                  isSel
                    ? "bg-indigo-50/60 border-indigo-300 ring-1 ring-indigo-500/15"
                    : "bg-white border-zinc-200/80 hover:border-zinc-300"
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[10.5px] font-semibold px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-700 tabular-nums">
                      #{p.index}
                    </span>
                    {p.styleId && (
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200/60">
                        {p.styleId}
                      </span>
                    )}
                    {p.inTable && (
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200/60">
                        表格内
                      </span>
                    )}
                    {p.hasDrawing && (
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200/60">
                        含图片
                      </span>
                    )}
                  </div>

                  <div
                    className="flex items-center gap-1 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        onSelectParagraphForOp(p, "replace_paragraph")
                      }
                      className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-zinc-100 hover:bg-indigo-100 text-zinc-700 hover:text-indigo-700 transition-colors cursor-pointer"
                    >
                      修订
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectParagraphForOp(p, "add_comment")}
                      className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-zinc-100 hover:bg-amber-100 text-zinc-700 hover:text-amber-800 transition-colors cursor-pointer"
                    >
                      批注
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectParagraphForOp(p, "insert_after")}
                      className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-zinc-100 hover:bg-emerald-100 text-zinc-700 hover:text-emerald-800 transition-colors cursor-pointer"
                    >
                      后插
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onSelectParagraphForOp(p, "delete_paragraph")
                      }
                      className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-zinc-100 hover:bg-rose-100 text-zinc-700 hover:text-rose-700 transition-colors cursor-pointer"
                    >
                      删除
                    </button>
                  </div>
                </div>

                <p className="text-xs text-zinc-800 leading-relaxed break-words line-clamp-3">
                  {p.text.trim() ? (
                    p.text
                  ) : (
                    <span className="text-zinc-400 italic">（空段落）</span>
                  )}
                </p>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
