import { memo, type CSSProperties } from "react";
import { SeparatorHorizontal } from "lucide-react";
import { assertNever } from "../../lib/assertNever";
import { headingRunsForDisplay } from "../../lib/headingRuns";
import { parseLegacyCellRuns } from "../../lib/markdown/inlineRuns";
import {
  buildFontFamily,
  getHeadingDisplayPrefix,
  getHeadingDisplayText,
  specToCss,
  type HeadingDisplayMap,
} from "../../lib/style";
import type { DocBlock } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { headingLayoutCss } from "../../lib/style/cssMapper";
import { resolveHeadingLayout } from "../../lib/style/headingLayouts";
import { renderHeadingRuns, renderHighlightedText, renderRuns } from "./InlineRenderers";
import { LocalImageView } from "./LocalImageView";
import {
  pageNumberStyleLabel,
  type HeadingBlock,
  type HighlightConfig,
} from "./previewHelpers";

export interface BlockContentProps {
  block: DocBlock;
  style: StyleProfile;
  odAssets: Record<string, string>;
  allHeadings: HeadingBlock[];
  onJumpToHeading: (id: string) => void;
  highlight?: HighlightConfig;
  headingDisplayMap?: HeadingDisplayMap;
}

function BlockContentImpl({
  block,
  style,
  odAssets,
  allHeadings,
  onJumpToHeading,
  highlight,
  headingDisplayMap,
}: BlockContentProps) {
  switch (block.type) {
    case "title":
      return (
        <div style={specToCss(style.typography.title)}>
          {renderHighlightedText(block.text, highlight)}
        </div>
      );

    case "subtitle":
      return (
        <div style={specToCss(style.typography.subtitle)}>
          {renderHighlightedText(block.text, highlight)}
        </div>
      );

    case "heading": {
      const spec =
        block.level === 1
          ? style.typography.h1
          : block.level === 2
          ? style.typography.h2
          : block.level === 3
          ? style.typography.h3
          : style.typography.h4;
      const headingPrefix = getHeadingDisplayPrefix(
        block,
        headingDisplayMap,
        style.numbering
      );
      const displayText = getHeadingDisplayText(
        block,
        headingDisplayMap,
        style.numbering
      );
      const headingBody =
        headingPrefix && displayText.startsWith(headingPrefix)
          ? displayText.slice(headingPrefix.length)
          : displayText;
      return (
        <div style={{ ...specToCss(spec), ...headingLayoutCss(resolveHeadingLayout(block, style.headingLayouts)) }}>
          {block.runs ? (
            renderHeadingRuns(headingRunsForDisplay(block, headingBody, headingPrefix), highlight)
          ) : highlight ? (
            renderHighlightedText(displayText, highlight)
          ) : (
            <>
              {headingPrefix && <span>{headingPrefix}</span>}
              {headingBody}
            </>
          )}
        </div>
      );
    }

    case "paragraph":
      return (
        <p style={specToCss(style.typography.body, block.indent, block.align)}>
          {renderRuns(block.runs, highlight)}
        </p>
      );

    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      return (
        <Tag
          className={
            block.ordered
              ? "list-decimal pl-7 space-y-1 my-1.5"
              : "list-disc pl-7 space-y-1 my-1.5"
          }
          style={{
            ...specToCss(style.typography.body, false),
            textIndent: 0,
            marginBottom: "6pt",
          }}
        >
          {block.items.map((itemRuns, i) => (
            <li key={i}>{renderRuns(itemRuns, highlight)}</li>
          ))}
        </Tag>
      );
    }

    case "quote": {
      const bg =
        style.typography.quote.backgroundColor &&
        style.typography.quote.backgroundColor !== "transparent"
          ? style.typography.quote.backgroundColor
          : style.colors.calloutBg;
      return (
        <div
          className="px-4 py-2.5 rounded-r-lg my-2"
          style={{
            backgroundColor: bg,
            borderLeft: `4px solid ${style.colors.primary}`,
            ...specToCss(style.typography.quote, false),
            textIndent: 0,
          }}
        >
          {block.title && (
            <div
              className="font-bold mb-1"
              style={{ color: style.colors.primary }}
            >
              {renderHighlightedText(block.title, highlight)}
            </div>
          )}
          <div className="whitespace-pre-wrap">
            {renderHighlightedText(block.text, highlight)}
          </div>
        </div>
      );
    }

    case "code_block":
      return (
        <pre
          className="my-2 px-3.5 py-2.5 rounded-lg border border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] text-[#0F172A] text-[9.5pt] leading-relaxed overflow-x-auto"
          style={{
            fontFamily:
              '"JetBrains Mono", "Cascadia Code", "Fira Code", Consolas, monospace',
          }}
        >
          {block.language && (
            <div className="text-[8pt] uppercase tracking-wider text-[#94A3B8] mb-1.5 select-none">
              {block.language}
            </div>
          )}
          <code>{renderHighlightedText(block.code, highlight)}</code>
        </pre>
      );

    case "table": {
      const mode = style.table.style;
      const borderColor = style.table.borderColor || "#CBD5E1";
      const padV = `${Math.max(3, style.table.cellPaddingPt)}pt`;
      const padH = `${Math.max(6, style.table.cellPaddingPt * 1.4)}pt`;

      const colCount = Math.max(
        block.headers.length,
        ...block.rows.map((r) => r.length),
        block.colWidths?.length ?? 0,
        1
      );
      const hasWeights = Boolean(block.colWidths && block.colWidths.length > 0);
      const weights = hasWeights
        ? Array.from({ length: colCount }, (_, ci) => {
            const raw = block.colWidths?.[ci] ?? 1;
            return Number.isFinite(raw) && raw > 0 ? raw : 1;
          })
        : [];
      const weightSum = weights.reduce((a, b) => a + b, 0);

      const tableStyle: CSSProperties = {
        width: "100%",
        borderCollapse: "collapse",
        tableLayout: hasWeights && weightSum > 0 ? "fixed" : undefined,
        marginTop: "6pt",
        marginBottom: "10pt",
        borderTop:
          mode === "three_line"
            ? `1.5pt solid ${borderColor}`
            : `0.75pt solid ${borderColor}`,
        borderBottom:
          mode === "three_line"
            ? `1.5pt solid ${borderColor}`
            : `0.75pt solid ${borderColor}`,
        borderLeft: mode === "grid" ? `0.75pt solid ${borderColor}` : "none",
        borderRight: mode === "grid" ? `0.75pt solid ${borderColor}` : "none",
      };

      const headerBg =
        mode === "three_line" ||
        !style.table.headerBg ||
        style.table.headerBg === "transparent"
          ? "transparent"
          : style.table.headerBg;

      const headerColor =
        mode === "three_line" || headerBg === "transparent"
          ? style.typography.tableHeader.color
          : style.table.headerTextColor || "#FFFFFF";

      return (
        <div className="my-2">
          {block.caption && (
            <div style={specToCss(style.typography.caption, false)}>
              {renderHighlightedText(block.caption, highlight)}
            </div>
          )}
          <table style={tableStyle}>
            {hasWeights && weightSum > 0 && (
              <colgroup>
                {weights.map((w, ci) => (
                  <col
                    key={ci}
                    style={{ width: `${((w / weightSum) * 100).toFixed(2)}%` }}
                  />
                ))}
              </colgroup>
            )}
            {block.headers.length > 0 && (
              <thead>
                <tr
                  style={{
                    backgroundColor: headerBg,
                    borderBottom: `0.75pt solid ${borderColor}`,
                  }}
                >
                  {block.headers.map((h, ci) => {
                    const runs =
                      block.headerRuns?.[ci] && block.headerRuns[ci].length > 0
                        ? block.headerRuns[ci]
                        : parseLegacyCellRuns(h);
                    const align =
                      block.colAligns?.[ci] ??
                      (style.typography.tableHeader
                        .align as CSSProperties["textAlign"]);
                    return (
                      <th
                        key={ci}
                        style={{
                          fontFamily: buildFontFamily(
                            style.typography.tableHeader
                          ),
                          fontSize: `${style.typography.tableHeader.sizePt}pt`,
                          fontWeight: style.typography.tableHeader.bold
                            ? 700
                            : 400,
                          color: headerColor,
                          textAlign: align,
                          padding: `${padV} ${padH}`,
                          borderLeft:
                            mode === "grid"
                              ? `0.75pt solid ${borderColor}`
                              : "none",
                          borderRight:
                            mode === "grid"
                              ? `0.75pt solid ${borderColor}`
                              : "none",
                        }}
                      >
                        {renderRuns(runs, highlight)}
                      </th>
                    );
                  })}
                </tr>
              </thead>
            )}
            <tbody>
              {block.rows.map((row, ri) => {
                const zebraBg =
                  mode === "zebra" &&
                  ri % 2 === 1 &&
                  style.table.zebraBg &&
                  style.table.zebraBg !== "transparent"
                    ? style.table.zebraBg
                    : "transparent";
                return (
                  <tr
                    key={ri}
                    style={{
                      backgroundColor: zebraBg,
                      borderBottom:
                        mode === "three_line"
                          ? "none"
                          : `0.5pt solid ${borderColor}`,
                    }}
                  >
                    {row.map((cell, ci) => {
                      const runs =
                        block.rowRuns?.[ri]?.[ci] &&
                        block.rowRuns[ri][ci].length > 0
                          ? block.rowRuns[ri][ci]
                          : parseLegacyCellRuns(cell);
                      const align =
                        block.colAligns?.[ci] ??
                        (style.typography.tableCell
                          .align as CSSProperties["textAlign"]);
                      return (
                        <td
                          key={ci}
                          style={{
                            fontFamily: buildFontFamily(
                              style.typography.tableCell
                            ),
                            fontSize: `${style.typography.tableCell.sizePt}pt`,
                            color: style.typography.tableCell.color,
                            textAlign: align,
                            padding: `${padV} ${padH}`,
                            borderLeft:
                              mode === "grid"
                                ? `0.75pt solid ${borderColor}`
                                : "none",
                            borderRight:
                              mode === "grid"
                                ? `0.75pt solid ${borderColor}`
                                : "none",
                          }}
                        >
                          {renderRuns(runs, highlight)}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );
    }

    case "image":
      return (
        <LocalImageView
          block={block}
          style={style}
          odAssets={odAssets}
          hl={highlight}
        />
      );

    case "toc": {
      const maxLevel = block.maxLevel ?? 3;
      const entries = allHeadings.filter((h) => h.level <= maxLevel);
      return (
        <div
          className="my-3 px-4 py-3.5 rounded-lg border border-[rgba(15,23,42,0.08)] bg-[#FAFBFC]"
          style={{ fontFamily: buildFontFamily(style.typography.body) }}
        >
          <div
            className="font-semibold pb-2 mb-2 border-b border-[rgba(15,23,42,0.08)] flex items-center justify-between gap-2"
            style={{
              fontSize: `${Math.max(12, style.typography.h2.sizePt)}pt`,
              color: style.colors.primary,
            }}
          >
            <span>{block.title || "目录"}</span>
            <span className="no-print text-[10px] font-normal text-[#94A3B8]">
              1–{maxLevel} 级标题 · 点击跳转
            </span>
          </div>

          {entries.length === 0 ? (
            <p className="text-xs text-[#94A3B8] italic py-2">
              暂无标题区块，添加 H1–H{maxLevel} 标题后将自动填充目录。
            </p>
          ) : (
            <ul className="space-y-1">
              {entries.map((h) => {
                const label = getHeadingDisplayText(
                  h,
                  headingDisplayMap,
                  style.numbering
                );
                return (
                  <li key={h.id}>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onJumpToHeading(h.id);
                      }}
                      style={{
                        paddingLeft: `${(h.level - 1) * 14}px`,
                      }}
                      className="w-full flex items-baseline gap-2 py-0.5 text-left text-[10.5pt] text-[#475569] hover:text-[#2563EB] transition-colors cursor-pointer group/toc"
                    >
                      <span
                        className={`shrink-0 group-hover/toc:underline ${
                          h.level === 1 ? "font-semibold text-[#0F172A]" : ""
                        }`}
                      >
                        {label}
                      </span>
                      <span className="flex-1 border-b border-dotted border-[#CBD5E1] translate-y-[-3px]" />
                      <span className="text-[10px] text-[#94A3B8] tabular-nums shrink-0">
                        H{h.level}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      );
    }

    case "section_break":
      return (
        <div className="my-2 px-3 py-1.5 rounded-lg border border-[#BFDBFE] bg-[#EFF6FF]/65 text-xs text-[#1D4ED8] flex items-center gap-2">
          <SeparatorHorizontal className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.5} />
          <span>
            分节{block.label ? ` · ${block.label}` : ""} ·{" "}
            {block.orientation === "landscape" ? "横向" : "纵向"} ·{" "}
            {pageNumberStyleLabel(block.pageNumberStyle)}
          </span>
        </div>
      );

    case "divider":
      if (block.style === "double_red") {
        return (
          <div className="my-3 space-y-[2px]">
            <div className="h-[2.5px] bg-[#CC0000] w-full" />
            <div className="h-[1px] bg-[#CC0000] w-full" />
          </div>
        );
      }
      return (
        <hr
          className="my-3 border-0 border-t"
          style={{ borderColor: style.colors.border }}
        />
      );

    case "page_break":
      return (
        <div className="my-6 flex items-center gap-3 select-none">
          <div className="flex-1 border-t border-dashed border-[#CBD5E1]" />
          <span className="text-[10px] font-medium tracking-wide text-[#64748B] px-2.5 py-0.5 bg-[#F2F4F7] border border-[rgba(15,23,42,0.08)] rounded-full">
            分页符
          </span>
          <div className="flex-1 border-t border-dashed border-[#CBD5E1]" />
        </div>
      );

    default:
      return assertNever(block);
  }
}

export const BlockContent = memo(BlockContentImpl);
