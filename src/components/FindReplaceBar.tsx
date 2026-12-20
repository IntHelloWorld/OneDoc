import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Replace, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { PictureLayoutError } from "../lib/odxml/pictureLayout";
import {
  applySingleMatchReplace,
  collectDocumentMatches,
  type FindMatch,
} from "../lib/docSearch";

interface FindReplaceBarProps {
  caseSensitive: boolean;
  onCaseSensitiveChange: (next: boolean) => void;
  onActiveBlockChange?: (blockId: string | null) => void;
}

export function FindReplaceBar(props: FindReplaceBarProps) {
  const open = useAppStore((s) => s.findReplaceOpen);
  if (!open) return null;
  return <FindReplaceBarContent {...props} />;
}

function FindReplaceBarContent({
  caseSensitive,
  onCaseSensitiveChange,
  onActiveBlockChange,
}: FindReplaceBarProps) {
  const mode = useAppStore((s) => s.findReplaceMode);
  const findQuery = useAppStore((s) => s.findQuery);
  const replaceQuery = useAppStore((s) => s.replaceQuery);
  const doc = useAppStore((s) => s.document);

  const setFindReplaceOpen = useAppStore((s) => s.setFindReplaceOpen);
  const setFindQuery = useAppStore((s) => s.setFindQuery);
  const setReplaceQuery = useAppStore((s) => s.setReplaceQuery);
  const replaceAllInDocument = useAppStore((s) => s.replaceAllInDocument);
  const updateDocument = useAppStore((s) => s.updateDocument);
  const requestScrollToBlock = useAppStore((s) => s.requestScrollToBlock);
  const toggleBlockSelection = useAppStore((s) => s.toggleBlockSelection);

  const findInputRef = useRef<HTMLInputElement | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const matches = useMemo(
    () => collectDocumentMatches(doc, findQuery, caseSensitive),
    [doc, findQuery, caseSensitive]
  );

  const safeIndex =
    matches.length > 0
      ? ((activeIndex % matches.length) + matches.length) % matches.length
      : 0;

  useEffect(() => {
    const rafId = requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
    return () => {
      cancelAnimationFrame(rafId);
      onActiveBlockChange?.(null);
    };
  }, [onActiveBlockChange]);

  const focusMatchBlock = useCallback(
    (match: FindMatch | undefined) => {
      if (!match) {
        onActiveBlockChange?.(null);
        return;
      }
      onActiveBlockChange?.(match.blockId);
      requestScrollToBlock(match.blockId);
      const selected = useAppStore.getState().selectedBlockIds;
      if (!(selected.length === 1 && selected[0] === match.blockId)) {
        toggleBlockSelection(match.blockId, false);
      }
    },
    [onActiveBlockChange, requestScrollToBlock, toggleBlockSelection]
  );

  // Sync active block highlight when query/caseSensitive changes
  useEffect(() => {
    setActiveIndex(0);
    if (findQuery.trim() && matches.length > 0) {
      onActiveBlockChange?.(matches[0].blockId);
      requestScrollToBlock(matches[0].blockId);
    } else {
      onActiveBlockChange?.(null);
    }
    // Intentionally react to query/case changes rather than document edits
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findQuery, caseSensitive]);

  const goToIndex = (nextIdx: number) => {
    if (matches.length === 0) return;
    const wrapped = ((nextIdx % matches.length) + matches.length) % matches.length;
    setActiveIndex(wrapped);
    focusMatchBlock(matches[wrapped]);
  };

  const handleReplaceCurrent = () => {
    const current = matches[safeIndex];
    if (!current) return;
    let nextDoc;
    try {
      nextDoc = applySingleMatchReplace(doc, current, replaceQuery);
    } catch (error) {
      if (!(error instanceof PictureLayoutError)) throw error;
      useAppStore.getState().showToast("error", error.message);
      return;
    }
    if (!updateDocument(nextDoc, true)) return;
    const nextMatches = collectDocumentMatches(nextDoc, findQuery, caseSensitive);
    if (nextMatches.length > 0) {
      const nextIdx = safeIndex % nextMatches.length;
      setActiveIndex(nextIdx);
      focusMatchBlock(nextMatches[nextIdx]);
    } else {
      setActiveIndex(0);
      onActiveBlockChange?.(null);
    }
  };

  const handleReplaceAll = () => {
    if (!findQuery) return;
    replaceAllInDocument(findQuery, replaceQuery, caseSensitive);
    setActiveIndex(0);
    onActiveBlockChange?.(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setFindReplaceOpen(false);
    }
  };

  return (
    <div
      onKeyDown={handleKeyDown}
      className="no-print relative z-30 h-0 w-full shrink-0 overflow-visible"
    >
      <div
        role="region"
        aria-label="查找与替换"
        className="animate-float-in absolute top-3 right-4 w-[372px] max-w-[calc(100%-2rem)] bg-white rounded-xl onedoc-lens-elevation p-2 flex flex-col gap-1.5"
      >
        {/* Find row */}
        <div className="flex items-center gap-1">
          <div className="flex-1 min-w-0 flex items-center gap-1.5 bg-[#FAFBFC] rounded-lg px-2.5 py-1 border border-[rgba(15,23,42,0.08)] focus-within:bg-white focus-within:border-[#2563EB] focus-within:ring-2 focus-within:ring-[#2563EB]/12 transition-all duration-150">
            <span className="text-[11px] font-medium text-[#94A3B8] shrink-0 select-none">
              查找:
            </span>
            <input
              ref={findInputRef}
              type="text"
              aria-label="查找"
              value={findQuery}
              onChange={(e) => setFindQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  goToIndex(e.shiftKey ? safeIndex - 1 : safeIndex + 1);
                }
              }}
              placeholder="查找文档内容..."
              className="flex-1 min-w-0 bg-transparent text-xs text-[#0F172A] placeholder:text-[#94A3B8] outline-none select-text"
            />
            {findQuery.trim() && (
              <span
                className={`font-mono text-[10.5px] font-medium tabular-nums px-1.5 py-0.5 rounded shrink-0 ${
                  matches.length > 0
                    ? "text-[#1D4ED8] bg-[#EFF6FF]"
                    : "text-[#C2253A] bg-[#FDECEE]"
                }`}
              >
                {matches.length > 0 ? `${safeIndex + 1}/${matches.length}` : "0/0"}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => onCaseSensitiveChange(!caseSensitive)}
            aria-pressed={caseSensitive}
            aria-label="区分大小写"
            title="区分大小写"
            className={`px-1.5 py-1 rounded-md font-mono text-[11px] font-medium transition-colors duration-150 cursor-pointer shrink-0 ${
              caseSensitive
                ? "bg-[#EFF6FF] text-[#1D4ED8] ring-1 ring-[#BFDBFE]"
                : "text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5]"
            }`}
          >
            Aa
          </button>

          <button
            type="button"
            onClick={() => goToIndex(safeIndex - 1)}
            disabled={matches.length === 0}
            aria-label="上一个匹配"
            title="上一个匹配 (Shift+Enter)"
            className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-35 disabled:pointer-events-none transition-colors duration-150 cursor-pointer shrink-0"
          >
            <ChevronUp className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={() => goToIndex(safeIndex + 1)}
            disabled={matches.length === 0}
            aria-label="下一个匹配"
            title="下一个匹配 (Enter)"
            className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-35 disabled:pointer-events-none transition-colors duration-150 cursor-pointer shrink-0"
          >
            <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>

          <button
            type="button"
            onClick={() =>
              setFindReplaceOpen(true, mode === "find" ? "replace" : "find")
            }
            aria-expanded={mode === "replace"}
            aria-label="切换替换栏"
            title={mode === "replace" ? "收起替换栏" : "展开替换栏"}
            className={`p-1 rounded-md transition-colors duration-150 cursor-pointer shrink-0 ${
              mode === "replace"
                ? "bg-[#EFF6FF] text-[#1D4ED8]"
                : "text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5]"
            }`}
          >
            <Replace className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>

          <button
            type="button"
            onClick={() => setFindReplaceOpen(false)}
            aria-label="关闭查找"
            title="关闭查找 (Esc)"
            className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        </div>

        {/* Replace row */}
        {mode === "replace" && (
          <div className="flex items-center gap-1">
            <div className="flex-1 min-w-0 flex items-center gap-1.5 bg-[#FAFBFC] rounded-lg px-2.5 py-1 border border-[rgba(15,23,42,0.08)] focus-within:bg-white focus-within:border-[#2563EB] focus-within:ring-2 focus-within:ring-[#2563EB]/12 transition-all duration-150">
              <span className="text-[11px] font-medium text-[#94A3B8] shrink-0 select-none">
                替换:
              </span>
              <input
                type="text"
                aria-label="替换为"
                value={replaceQuery}
                onChange={(e) => setReplaceQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleReplaceCurrent();
                  }
                }}
                placeholder="替换为..."
                className="flex-1 min-w-0 bg-transparent text-xs text-[#0F172A] placeholder:text-[#94A3B8] outline-none select-text"
              />
            </div>

            <button
              type="button"
              onClick={handleReplaceCurrent}
              disabled={matches.length === 0}
              className="px-2 py-1 rounded-md text-[11px] font-medium text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-40 disabled:pointer-events-none transition-colors duration-150 cursor-pointer shrink-0"
            >
              替换
            </button>
            <button
              type="button"
              onClick={handleReplaceAll}
              disabled={!findQuery.trim()}
              className="px-2 py-1 rounded-md text-[11px] font-medium text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] disabled:opacity-40 disabled:pointer-events-none transition-colors duration-150 cursor-pointer shrink-0"
            >
              全部替换
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
