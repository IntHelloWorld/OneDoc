import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Replace, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import type { DocBlock, DocDocument, TextRun } from "../types/document";

interface FindReplaceBarProps {
  caseSensitive: boolean;
  onCaseSensitiveChange: (next: boolean) => void;
  onActiveBlockChange?: (blockId: string | null) => void;
}

type MatchField =
  | "title"
  | "subtitle"
  | "heading"
  | "paragraph"
  | "quote_title"
  | "quote_text"
  | "list_item"
  | "code"
  | "table_caption"
  | "table_header"
  | "table_cell"
  | "image_caption";

export interface FindMatch {
  id: string;
  blockId: string;
  field: MatchField;
  itemIndex?: number;
  colIndex?: number;
  start: number;
  end: number;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findAllRanges(
  text: string,
  query: string,
  caseSensitive: boolean
): { start: number; end: number }[] {
  if (!text || !query) return [];
  const re = new RegExp(escapeRegExp(query), caseSensitive ? "g" : "gi");
  const ranges: { start: number; end: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) break;
    ranges.push({ start: m.index, end: m.index + m[0].length });
  }
  return ranges;
}

function collectMatches(
  doc: DocDocument,
  query: string,
  caseSensitive: boolean
): FindMatch[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const matches: FindMatch[] = [];
  const pushFromText = (
    text: string | undefined,
    blockId: string,
    field: MatchField,
    itemIndex?: number,
    colIndex?: number
  ) => {
    if (!text) return;
    const ranges = findAllRanges(text, query, caseSensitive);
    ranges.forEach((r, idx) => {
      matches.push({
        id: `${blockId}:${field}:${itemIndex ?? ""}:${colIndex ?? ""}:${idx}`,
        blockId,
        field,
        itemIndex,
        colIndex,
        start: r.start,
        end: r.end,
      });
    });
  };

  for (const b of doc.blocks) {
    switch (b.type) {
      case "title":
        pushFromText(b.text, b.id, "title");
        break;
      case "subtitle":
        pushFromText(b.text, b.id, "subtitle");
        break;
      case "heading":
        pushFromText(b.text, b.id, "heading");
        break;
      case "paragraph":
        pushFromText(
          b.runs.map((r) => r.text).join(""),
          b.id,
          "paragraph"
        );
        break;
      case "quote":
        pushFromText(b.title, b.id, "quote_title");
        pushFromText(b.text, b.id, "quote_text");
        break;
      case "list":
        b.items.forEach((runs, idx) => {
          pushFromText(
            runs.map((r) => r.text).join(""),
            b.id,
            "list_item",
            idx
          );
        });
        break;
      case "code_block":
        pushFromText(b.code, b.id, "code");
        break;
      case "table":
        pushFromText(b.caption, b.id, "table_caption");
        b.headers.forEach((h, ci) => {
          const text = b.headerRuns?.[ci]?.length
            ? b.headerRuns[ci].map((r) => r.text).join("")
            : h;
          pushFromText(text, b.id, "table_header", undefined, ci);
        });
        b.rows.forEach((row, ri) => {
          row.forEach((cell, ci) => {
            const text = b.rowRuns?.[ri]?.[ci]?.length
              ? b.rowRuns[ri][ci].map((r) => r.text).join("")
              : cell;
            pushFromText(text, b.id, "table_cell", ri, ci);
          });
        });
        break;
      case "image":
        pushFromText(b.caption, b.id, "image_caption");
        break;
      default:
        break;
    }
  }

  return matches;
}

function replaceInRuns(
  runs: TextRun[],
  start: number,
  end: number,
  replacement: string
): TextRun[] {
  const next: TextRun[] = [];
  let pos = 0;
  let inserted = false;

  for (const run of runs) {
    const runStart = pos;
    const runEnd = pos + run.text.length;
    pos = runEnd;

    if (runEnd <= start || runStart >= end) {
      next.push(run);
      continue;
    }

    const localStart = Math.max(0, start - runStart);
    const localEnd = Math.min(run.text.length, end - runStart);
    const before = run.text.slice(0, localStart);
    const after = run.text.slice(localEnd);

    if (!inserted) {
      inserted = true;
      const mergedText = `${before}${replacement}${after}`;
      if (mergedText.length > 0 || runs.length === 1) {
        next.push({ ...run, text: mergedText });
      }
    } else {
      const remaining = `${before}${after}`;
      if (remaining.length > 0) {
        next.push({ ...run, text: remaining });
      }
    }
  }

  return next.length > 0 ? next : [{ text: "" }];
}

function applySingleMatchReplace(
  doc: DocDocument,
  match: FindMatch,
  replacement: string
): DocDocument {
  const spliceText = (src: string) =>
    `${src.slice(0, match.start)}${replacement}${src.slice(match.end)}`;

  const nextBlocks: DocBlock[] = doc.blocks.map((b) => {
    if (b.id !== match.blockId) return b;

    switch (b.type) {
      case "title":
      case "subtitle":
      case "heading":
        return { ...b, text: spliceText(b.text) };
      case "paragraph":
        return {
          ...b,
          runs: replaceInRuns(b.runs, match.start, match.end, replacement),
        };
      case "quote":
        if (match.field === "quote_title" && b.title !== undefined) {
          return { ...b, title: spliceText(b.title) };
        }
        return { ...b, text: spliceText(b.text) };
      case "list": {
        const idx = match.itemIndex ?? -1;
        return {
          ...b,
          items: b.items.map((runs, i) =>
            i === idx ? replaceInRuns(runs, match.start, match.end, replacement) : runs
          ),
        };
      }
      case "code_block":
        return { ...b, code: spliceText(b.code) };
      case "table": {
        if (match.field === "table_caption" && b.caption !== undefined) {
          return { ...b, caption: spliceText(b.caption) };
        }
        if (match.field === "table_header" && match.colIndex !== undefined) {
          const ci = match.colIndex;
          const nextHeaderRuns = b.headerRuns
            ? b.headerRuns.map((runs, idx) =>
                idx === ci
                  ? replaceInRuns(runs, match.start, match.end, replacement)
                  : runs
              )
            : undefined;
          const nextHeaders = b.headers.map((h, idx) => {
            if (idx !== ci) return h;
            if (nextHeaderRuns?.[ci]) {
              return nextHeaderRuns[ci].map((r) => r.text).join("");
            }
            return spliceText(h);
          });
          return {
            ...b,
            headers: nextHeaders,
            ...(nextHeaderRuns ? { headerRuns: nextHeaderRuns } : {}),
          };
        }
        if (
          match.field === "table_cell" &&
          match.itemIndex !== undefined &&
          match.colIndex !== undefined
        ) {
          const ri = match.itemIndex;
          const ci = match.colIndex;
          const nextRowRuns = b.rowRuns
            ? b.rowRuns.map((row, rIdx) =>
                rIdx === ri
                  ? row.map((runs, cIdx) =>
                      cIdx === ci
                        ? replaceInRuns(runs, match.start, match.end, replacement)
                        : runs
                    )
                  : row
              )
            : undefined;
          const nextRows = b.rows.map((row, rIdx) =>
            rIdx === ri
              ? row.map((cell, cIdx) => {
                  if (cIdx !== ci) return cell;
                  if (nextRowRuns?.[ri]?.[ci]) {
                    return nextRowRuns[ri][ci].map((r) => r.text).join("");
                  }
                  return spliceText(cell);
                })
              : row
          );
          return {
            ...b,
            rows: nextRows,
            ...(nextRowRuns ? { rowRuns: nextRowRuns } : {}),
          };
        }
        return b;
      }
      case "image":
        if (match.field === "image_caption" && b.caption !== undefined) {
          return { ...b, caption: spliceText(b.caption) };
        }
        return b;
      default:
        return b;
    }
  });

  const titleBlock = nextBlocks.find((b) => b.type === "title");
  return {
    ...doc,
    title: titleBlock && titleBlock.type === "title" ? titleBlock.text : doc.title,
    blocks: nextBlocks,
  };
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
    () => collectMatches(doc, findQuery, caseSensitive),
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
    const nextDoc = applySingleMatchReplace(doc, current, replaceQuery);
    updateDocument(nextDoc, true);
    const nextMatches = collectMatches(nextDoc, findQuery, caseSensitive);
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
