import { useMemo } from "react";
import { Check } from "lucide-react";
import { computeHeadingDisplay } from "../../lib/numbering";
import { getHeadingDisplayPrefix } from "../../lib/style";
import type { BlockDiffEntry, DocBlock, PendingDiff } from "../../types/document";
import type { HeadingNumbering } from "../../types/style";

export interface PendingDiffStripProps {
  pendingDiff: PendingDiff;
  numbering?: HeadingNumbering;
  onJumpToBlock?: (blockId: string) => void;
  onRejectAll: () => void;
  onAcceptAll: () => void;
}

interface RevisionSummaryItem {
  key: string;
  kind: BlockDiffEntry["kind"];
  targetBlockId?: string;
  sectionLabel: string;
  kindLabel: string;
  snippet: string;
}

function getBlockSnippet(block: DocBlock | undefined): string {
  if (!block) return "";
  switch (block.type) {
    case "title":
    case "subtitle":
    case "heading":
      return block.text.trim();
    case "paragraph":
      return block.runs
        .map((r) => r.text)
        .join("")
        .trim();
    case "quote":
      return (block.title ? `${block.title} · ` : "") + block.text.trim();
    case "list":
      return block.items
        .map((runs) => runs.map((r) => r.text).join(""))
        .join(" ")
        .trim();
    case "code_block":
      return block.code.trim();
    case "table":
      return block.caption?.trim() || `表格 (${block.headers.join(" / ")})`;
    case "image":
      return block.caption?.trim() || block.alt?.trim() || "插图";
    case "toc":
      return block.title?.trim() || "目录";
    case "section_break":
      return block.label?.trim() || "分节符";
    case "divider":
      return "分割线";
    case "page_break":
      return "分页符";
  }
}

function resolveSectionLabel(
  blockId: string | undefined,
  blocks: DocBlock[],
  numbering: HeadingNumbering | undefined,
  fallbackLabel: string
): string {
  if (!blockId) return fallbackLabel;
  const displayMap = numbering
    ? computeHeadingDisplay(blocks, numbering)
    : undefined;
  let lastHeading: Extract<DocBlock, { type: "heading" }> | null = null;

  for (const b of blocks) {
    if (b.type === "heading") {
      lastHeading = b;
    }
    if (b.id === blockId) {
      if (b.type === "heading") {
        const prefix = numbering
          ? getHeadingDisplayPrefix(b, displayMap, numbering).trim()
          : b.numPrefix?.trim() ?? "";
        const cleanPrefix = prefix.replace(/[、.]+$/, "");
        return cleanPrefix ? `§${cleanPrefix}` : `§${b.text.trim().slice(0, 8) || "标题"}`;
      }
      if (b.type === "title" || b.type === "subtitle") {
        return "§标题";
      }
      if (lastHeading) {
        const prefix = numbering
          ? getHeadingDisplayPrefix(lastHeading, displayMap, numbering).trim()
          : lastHeading.numPrefix?.trim() ?? "";
        const cleanPrefix = prefix.replace(/[、.]+$/, "");
        return cleanPrefix
          ? `§${cleanPrefix}`
          : `§${lastHeading.text.trim().slice(0, 8) || "节"}`;
      }
      return fallbackLabel;
    }
  }
  return fallbackLabel;
}

export function PendingDiffStrip({
  pendingDiff,
  numbering,
  onJumpToBlock,
  onRejectAll,
  onAcceptAll,
}: PendingDiffStripProps) {
  const revisionItems = useMemo<RevisionSummaryItem[]>(() => {
    const items: RevisionSummaryItem[] = [];
    for (const entry of pendingDiff.entries) {
      if (entry.kind === "unchanged") continue;
      if (entry.kind === "numbering_batch") {
        const count = entry.numberingFolded?.count ?? 0;
        const firstId = entry.numberingFolded?.changes?.[0]?.blockId;
        items.push({
          key: entry.key,
          kind: entry.kind,
          targetBlockId: firstId,
          sectionLabel: "§编号",
          kindLabel: `编号重排 (${count})`,
          snippet: `标题编号确定性重排 · 共 ${count} 处变更`,
        });
        continue;
      }

      const block = entry.newBlock ?? entry.oldBlock;
      const targetBlockId = block?.id;
      const sourceBlocks =
        entry.kind === "deleted"
          ? pendingDiff.baseBlocks
          : pendingDiff.proposedBlocks;
      const sectionLabel = resolveSectionLabel(
        targetBlockId,
        sourceBlocks,
        numbering,
        "§正文"
      );
      const kindLabel =
        entry.kind === "added"
          ? "新增内容"
          : entry.kind === "deleted"
          ? "建议删除"
          : "内容修订";
      const snippet =
        getBlockSnippet(entry.newBlock) ||
        getBlockSnippet(entry.oldBlock) ||
        pendingDiff.summary ||
        "待审阅修订";

      items.push({
        key: entry.key,
        kind: entry.kind,
        targetBlockId,
        sectionLabel,
        kindLabel,
        snippet,
      });
    }
    return items;
  }, [pendingDiff, numbering]);

  return (
    <div className="px-4 py-3 border-t border-[var(--border-hairline)] shrink-0 space-y-2.5 bg-[var(--surface-shell)]">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[#0F172A] tabular-nums">
          {pendingDiff.writingBatch ? "一组待审阅建议 · 整批决定" : revisionItems.length + " 处待审阅修订"}
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onRejectAll}
            className="px-2 py-1 rounded-md text-[11px] font-medium text-[#475569] hover:text-[#C2253A] hover:bg-[#FDECEE] transition-colors duration-150 cursor-pointer"
          >
            全部拒绝
          </button>
          <button
            type="button"
            onClick={onAcceptAll}
            className="onedoc-cobalt-cta inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer"
          >
            <Check className="w-3 h-3" strokeWidth={1.75} />
            <span>全部接受</span>
          </button>
        </div>
      </div>

      {revisionItems.length > 0 && (
        <div className="max-h-40 overflow-y-auto space-y-1.5 pr-0.5">
          {revisionItems.map((item) => (
            <div
              key={item.key}
              className="bg-white rounded-xl p-2.5 space-y-1 border border-[rgba(15,23,42,0.05)]"
            >
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={!item.targetBlockId || !onJumpToBlock}
                  onClick={() =>
                    item.targetBlockId && onJumpToBlock?.(item.targetBlockId)
                  }
                  title="定位至对应修订段落"
                  className="px-1.5 py-0.5 rounded bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#2563EB] font-mono text-[11px] font-medium transition-colors duration-150 cursor-pointer disabled:cursor-default disabled:hover:bg-[#EFF6FF]"
                >
                  {item.sectionLabel}
                </button>
                <span
                  className={`text-[11px] font-medium ${
                    item.kind === "added"
                      ? "text-[#0E7A5F]"
                      : item.kind === "deleted"
                      ? "text-[#C2253A]"
                      : item.kind === "numbering_batch"
                      ? "text-[#2563EB]"
                      : "text-[#94A3B8]"
                  }`}
                >
                  {item.kindLabel}
                </span>
              </div>
              <p className="text-xs text-[#475569] leading-relaxed line-clamp-2">
                {item.snippet}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
