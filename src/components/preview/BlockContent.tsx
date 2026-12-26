import { memo } from "react";
import { SeparatorHorizontal } from "lucide-react";
import { assertNever } from "../../lib/assertNever";
import { headingRunsForDisplay } from "../../lib/headingRuns";
import { paragraphLayoutCss } from "../../lib/style/cssMapper";
import { resolveParagraphLayout } from "../../lib/style/paragraphLayouts";
import {
  buildFontFamily,
  getHeadingDisplayPrefix,
  getHeadingDisplayText,
  specToCss,
  type HeadingDisplayMap,
} from "../../lib/style";
import type { DocBlock } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { renderHighlightedText, renderRuns } from "./InlineRenderers";
import { ArtworkMarker } from "./ParagraphArtworkEditor";
import { LocalImageView } from "./LocalImageView";
import { TableContent } from "./TableContent";
import {
  getInlineDiffStyle,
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
        <div style={getInlineDiffStyle(block, style)}>
          {block.runs ? (
            renderRuns(headingRunsForDisplay(block, headingBody, headingPrefix), highlight)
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
        <p style={getInlineDiffStyle(block, style)}>
          {block.artwork && <ArtworkMarker artwork={block.artwork} />}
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
          <div data-writer-newline={block.title ? "" : undefined} className="whitespace-pre-wrap">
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
            <div data-writer-decoration="" className="text-[8pt] uppercase tracking-wider text-[#94A3B8] mb-1.5 select-none">
              {block.language}
            </div>
          )}
          <code>{renderHighlightedText(block.code, highlight)}</code>
        </pre>
      );

    case "table":
      return <TableContent block={block} style={style} highlight={highlight} />;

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
            <span data-writer-decoration={block.title ? undefined : ""}>{block.title || "目录"}</span>
            <span className="no-print text-[10px] font-normal text-[#94A3B8]">
              1–{maxLevel} 级标题 · 点击跳转
            </span>
          </div>

          {entries.length === 0 ? (
            <p data-writer-decoration="" className="text-xs text-[#94A3B8] italic py-2">
              暂无标题区块，添加 H1–H{maxLevel} 标题后将自动填充目录。
            </p>
          ) : (
            <ul data-writer-decoration="" className="space-y-1">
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
        <div data-writer-decoration="" className="my-2 px-3 py-1.5 rounded-lg border border-[#BFDBFE] bg-[#EFF6FF]/65 text-xs text-[#1D4ED8] flex items-center gap-2">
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

    case "page_break": {
      const layout = resolveParagraphLayout(block.layoutRef, style.paragraphLayouts);
      return (
        <div data-writer-decoration="" className="my-6 flex items-center gap-3 select-none"
          style={layout && paragraphLayoutCss(layout, true)}>
          <div className="flex-1 border-t border-dashed border-[#CBD5E1]" />
          <span className="text-[10px] font-medium tracking-wide text-[#64748B] px-2.5 py-0.5 bg-[#F2F4F7] border border-[rgba(15,23,42,0.08)] rounded-full">
            分页符{layout && ` · ${layout.name}`}
          </span>
          <div className="flex-1 border-t border-dashed border-[#CBD5E1]" />
        </div>
      );
    }

    default:
      return assertNever(block);
  }
}

export const BlockContent = memo(BlockContentImpl);
