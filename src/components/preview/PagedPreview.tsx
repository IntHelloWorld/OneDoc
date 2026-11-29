import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  Bold,
  Check,
  ChevronDown,
  ChevronRight,
  Code,
  Columns2,
  GitCompare,
  Globe,
  Image as ImageIcon,
  ImagePlus,
  Italic,
  ListOrdered,
  ListTree,
  Pencil,
  Pilcrow,
  Plus,
  SeparatorHorizontal,
  ShieldAlert,
  Sparkles,
  Trash2,
  Underline,
  X,
} from "lucide-react";
import {
  computeHeadingDisplay,
  isHeadingLevelManaged,
  NON_NUMBERED_HEADING_RE,
  splitHeadingNumPrefix,
  stripAutoNumberingPrefix,
} from "../../lib/numbering";
import { parseInlineRuns, runsToMarkdown } from "../../lib/markdownCodec";
import {
  buildFontFamily,
  getHeadingDisplayPrefix,
  getHeadingDisplayText,
  getPageSheetStyle,
  specToCss,
  type HeadingDisplayMap,
} from "../../lib/styleCssMapper";
import { readLocalImageDataUri } from "../../lib/tauri/documentApi";
import { isTauriRuntime, pickImageFile } from "../../lib/tauri/runtime";
import { useAppStore } from "../../store/useAppStore";
import type {
  BlockDiffEntry,
  DocBlock,
  InlineDiffSpan,
  TextRun,
} from "../../types/document";
import type { StyleProfile } from "../../types/style";

interface PagedPreviewProps {
  onFocusPromptForBlock?: (blockId: string) => void;
  findCaseSensitive?: boolean;
  activeFindBlockId?: string | null;
}

interface HighlightConfig {
  query: string;
  caseSensitive: boolean;
  isActiveBlock: boolean;
}

type SectionBreakBlock = Extract<DocBlock, { type: "section_break" }>;
type ImageBlock = Extract<DocBlock, { type: "image" }>;
type HeadingBlock = Extract<DocBlock, { type: "heading" }>;

interface SectionGroup<T> {
  key: string;
  breakBlock?: SectionBreakBlock;
  breakItem?: T;
  items: T[];
}

const SAFE_RASTER_DATA_URI_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|bmp|tiff?);base64,[A-Za-z0-9+/=\s]+$/i;
const REMOTE_HTTP_URL_RE = /^https?:\/\/[^\s<>"]+$/i;
const OD_ASSET_PATH_RE = /^assets\/[A-Za-z0-9._-]+$/;

function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isEditableBlock(b: DocBlock): boolean {
  return (
    b.type === "title" ||
    b.type === "subtitle" ||
    b.type === "heading" ||
    b.type === "paragraph" ||
    b.type === "quote" ||
    b.type === "image"
  );
}

function formatTruncatedRemoteUrl(url: string): {
  host: string;
  displayUrl: string;
} {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    host = "";
  }
  const displayUrl = url.length > 64 ? `${url.slice(0, 61)}...` : url;
  return { host, displayUrl };
}

function toRoman(num: number): string {
  if (num <= 0) return String(num);
  const table: [number, string][] = [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ];
  let rem = Math.floor(num);
  let out = "";
  for (const [val, sym] of table) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return out;
}

function formatSectionPageNumber(
  num: number,
  pageNumberStyle: SectionBreakBlock["pageNumberStyle"],
  format: string,
  totalPages: number
): string | null {
  if (pageNumberStyle === "none") return null;
  const base =
    pageNumberStyle === "lowerRoman"
      ? toRoman(num).toLowerCase()
      : pageNumberStyle === "upperRoman"
      ? toRoman(num)
      : String(num);
  if (format === "dash") return `— ${base} —`;
  if (format === "of_total") return `${base} / ${totalPages}`;
  return base;
}

function pageNumberStyleLabel(style?: SectionBreakBlock["pageNumberStyle"]): string {
  switch (style) {
    case "lowerRoman":
      return "小写罗马页码 (i, ii)";
    case "upperRoman":
      return "大写罗马页码 (I, II)";
    case "none":
      return "无页码";
    default:
      return "阿拉伯页码 (1, 2)";
  }
}

function splitIntoSections<T>(
  items: T[],
  getBlock: (item: T) => DocBlock | undefined
): SectionGroup<T>[] {
  const sections: SectionGroup<T>[] = [
    { key: "sec-0", items: [] },
  ];

  for (const item of items) {
    const b = getBlock(item);
    if (b?.type === "section_break") {
      const first = sections[0];
      if (
        sections.length === 1 &&
        first.items.length === 0 &&
        !first.breakBlock
      ) {
        first.breakBlock = b;
        first.breakItem = item;
        first.key = `sec-${b.id}`;
      } else {
        sections.push({
          key: `sec-${b.id}-${sections.length}`,
          breakBlock: b,
          breakItem: item,
          items: [],
        });
      }
    } else {
      sections[sections.length - 1].items.push(item);
    }
  }

  return sections;
}

function renderHighlightedText(text: string, hl?: HighlightConfig) {
  const query = hl?.query.trim();
  if (!query || !text) return text;

  const escaped = escapeRegExp(hl!.query);
  const splitRe = new RegExp(`(${escaped})`, hl!.caseSensitive ? "g" : "gi");
  const exactRe = new RegExp(`^${escaped}$`, hl!.caseSensitive ? "" : "i");
  const parts = text.split(splitRe);
  if (parts.length <= 1) return text;

  return parts.map((part, idx) =>
    exactRe.test(part) ? (
      <mark
        key={idx}
        className={`rounded-[2px] px-[1px] ${
          hl!.isActiveBlock
            ? "bg-amber-300/95 text-zinc-950 ring-1 ring-amber-500/50"
            : "bg-amber-200/80 text-zinc-900"
        }`}
      >
        {part}
      </mark>
    ) : (
      <span key={idx}>{part}</span>
    )
  );
}

function renderRuns(runs: TextRun[], hl?: HighlightConfig) {
  return runs.map((r, idx) => {
    const cls = [
      r.code
        ? "bg-zinc-100/90 text-zinc-800 border border-zinc-200/70 px-1 py-[0.5px] rounded font-mono text-[0.88em]"
        : "",
      r.underline ? "underline" : "",
    ]
      .filter(Boolean)
      .join(" ");
    return (
      <span
        key={idx}
        className={cls}
        style={{
          fontWeight: r.bold ? 700 : undefined,
          fontStyle: r.italic ? "italic" : undefined,
          color: r.color || undefined,
        }}
      >
        {renderHighlightedText(r.text, hl)}
      </span>
    );
  });
}

function LocalImageView({
  block,
  style,
  odAssets,
  hl,
}: {
  block: ImageBlock;
  style: StyleProfile;
  odAssets: Record<string, string>;
  hl?: HighlightConfig;
}) {
  const trimmedSrc = block.src.trim();
  const [remoteApproved, setRemoteApproved] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    setRemoteApproved(false);
    setLoadFailed(false);
  }, [trimmedSrc]);

  const assetDataUri = Object.prototype.hasOwnProperty.call(
    odAssets,
    trimmedSrc
  )
    ? odAssets[trimmedSrc]
    : undefined;
  const isSafeRasterDataUri = SAFE_RASTER_DATA_URI_RE.test(trimmedSrc);
  const isRemoteHttpUrl = REMOTE_HTTP_URL_RE.test(trimmedSrc);
  const isDeclaredOdAsset =
    OD_ASSET_PATH_RE.test(trimmedSrc) &&
    trimmedSrc !== "assets/." &&
    trimmedSrc !== "assets/..";

  const alignCls =
    block.align === "left"
      ? "items-start text-left"
      : block.align === "right"
      ? "items-end text-right"
      : "items-center text-center";

  let imgElementSrc: string | null = null;
  if (assetDataUri && SAFE_RASTER_DATA_URI_RE.test(assetDataUri)) {
    imgElementSrc = assetDataUri;
  } else if (isSafeRasterDataUri) {
    imgElementSrc = trimmedSrc;
  } else if (isRemoteHttpUrl && remoteApproved) {
    imgElementSrc = trimmedSrc;
  }

  const remoteInfo = isRemoteHttpUrl
    ? formatTruncatedRemoteUrl(trimmedSrc)
    : null;

  return (
    <figure className={`my-3 flex flex-col ${alignCls}`}>
      {imgElementSrc && !loadFailed ? (
        <img
          src={imgElementSrc}
          alt={block.alt ?? block.caption ?? "文档图片"}
          referrerPolicy={isRemoteHttpUrl ? "no-referrer" : undefined}
          onError={() => setLoadFailed(true)}
          style={{
            width: block.widthMm ? `${block.widthMm}mm` : undefined,
            maxWidth: "100%",
            height: "auto",
          }}
          className="rounded-sm border border-zinc-200/70 shadow-2xs object-contain"
        />
      ) : isRemoteHttpUrl ? (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            width: block.widthMm ? `${block.widthMm}mm` : "100%",
            maxWidth: "100%",
          }}
          className="px-4 py-4 rounded-lg border border-dashed border-amber-300/90 bg-amber-50/55 text-zinc-700 flex flex-col items-center justify-center gap-1.5 text-xs"
        >
          <div className="flex items-center gap-1.5 font-medium text-amber-900">
            <Globe className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              {loadFailed
                ? "外部网络图片加载失败"
                : "外部网络图片（防自动外联，点击加载）"}
            </span>
          </div>
          {remoteInfo?.host && (
            <span className="text-[11px] font-medium text-amber-700">
              {remoteInfo.host}
            </span>
          )}
          <span
            title={trimmedSrc}
            className="text-[10.5px] font-mono text-zinc-500 break-all max-w-full text-center"
          >
            {remoteInfo?.displayUrl ?? trimmedSrc}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setLoadFailed(false);
              setRemoteApproved(true);
            }}
            className="no-print mt-1 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white hover:bg-amber-50 text-amber-900 border border-amber-300/80 shadow-2xs transition-colors cursor-pointer"
          >
            <ImageIcon className="w-3 h-3" />
            <span>{loadFailed ? "重试加载" : "加载图片"}</span>
          </button>
        </div>
      ) : isDeclaredOdAsset ? (
        <div
          style={{
            width: block.widthMm ? `${block.widthMm}mm` : "100%",
            maxWidth: "100%",
          }}
          className="px-4 py-6 rounded-lg border border-dashed border-zinc-300 bg-zinc-50/80 text-zinc-500 flex flex-col items-center justify-center gap-1.5 text-xs"
        >
          <ImageIcon className="w-5 h-5 text-zinc-400" />
          <span className="font-medium text-zinc-700">
            {block.alt || "内嵌图片资产缺失"}
          </span>
          <span className="text-[11px] font-mono text-zinc-400 break-all max-w-full">
            {trimmedSrc}
          </span>
        </div>
      ) : (
        <div
          style={{
            width: block.widthMm ? `${block.widthMm}mm` : "100%",
            maxWidth: "100%",
          }}
          className="px-4 py-5 rounded-lg border border-dashed border-rose-200/90 bg-rose-50/45 text-zinc-600 flex flex-col items-center justify-center gap-1.5 text-xs"
        >
          <div className="flex items-center gap-1.5 font-medium text-rose-700">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>
              {loadFailed
                ? "图片解码失败"
                : "不支持自动读取本地路径图片（安全策略拦截）"}
            </span>
          </div>
          <span className="text-[11px] text-zinc-500 text-center">
            请通过下方「插入图片」重新选择嵌入为文档安全资产。
          </span>
          {trimmedSrc && (
            <span className="text-[10.5px] font-mono text-zinc-400 break-all max-w-full">
              {trimmedSrc.length > 96
                ? `${trimmedSrc.slice(0, 93)}...`
                : trimmedSrc}
            </span>
          )}
        </div>
      )}

      {block.caption && (
        <figcaption
          className="mt-1.5"
          style={{
            ...specToCss(style.typography.caption, false),
            textAlign:
              block.align === "left"
                ? "left"
                : block.align === "right"
                ? "right"
                : "center",
          }}
        >
          {renderHighlightedText(block.caption, hl)}
        </figcaption>
      )}
    </figure>
  );
}

function BlockContent({
  block,
  style,
  odAssets,
  allHeadings,
  onJumpToHeading,
  highlight,
  headingDisplayMap,
}: {
  block: DocBlock;
  style: StyleProfile;
  odAssets: Record<string, string>;
  allHeadings: HeadingBlock[];
  onJumpToHeading: (id: string) => void;
  highlight?: HighlightConfig;
  headingDisplayMap?: HeadingDisplayMap;
}) {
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
        <div style={specToCss(spec)}>
          {highlight ? (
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
          className="my-2 px-3.5 py-2.5 rounded-lg border border-zinc-200/80 bg-[#FAFAFB] text-zinc-800 text-[9.5pt] leading-relaxed overflow-x-auto"
          style={{
            fontFamily:
              '"JetBrains Mono", "Cascadia Code", "Fira Code", Consolas, monospace',
          }}
        >
          {block.language && (
            <div className="text-[8pt] uppercase tracking-wider text-zinc-400 mb-1.5 select-none">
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
                        : parseInlineRuns(h);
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
                          : parseInlineRuns(cell);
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
          className="my-3 px-4 py-3.5 rounded-lg border border-zinc-200/80 bg-[#FAFAFB]/80"
          style={{ fontFamily: buildFontFamily(style.typography.body) }}
        >
          <div
            className="font-semibold pb-2 mb-2 border-b border-zinc-200/75 flex items-center justify-between gap-2"
            style={{
              fontSize: `${Math.max(12, style.typography.h2.sizePt)}pt`,
              color: style.colors.primary,
            }}
          >
            <span>{block.title || "目录"}</span>
            <span className="no-print text-[10px] font-normal text-zinc-400">
              1–{maxLevel} 级标题 · 点击跳转
            </span>
          </div>

          {entries.length === 0 ? (
            <p className="text-xs text-zinc-400 italic py-2">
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
                      className="w-full flex items-baseline gap-2 py-0.5 text-left text-[10.5pt] text-zinc-700 hover:text-indigo-700 transition-colors cursor-pointer group/toc"
                    >
                      <span
                        className={`shrink-0 group-hover/toc:underline ${
                          h.level === 1 ? "font-semibold text-zinc-900" : ""
                        }`}
                      >
                        {label}
                      </span>
                      <span className="flex-1 border-b border-dotted border-zinc-300/90 translate-y-[-3px]" />
                      <span className="text-[10px] text-zinc-400 tabular-nums shrink-0">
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
        <div className="my-2 px-3 py-1.5 rounded-lg border border-indigo-200/70 bg-indigo-50/50 text-xs text-indigo-800 flex items-center gap-2">
          <SeparatorHorizontal className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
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
          <div className="flex-1 border-t border-dashed border-zinc-300/90" />
          <span className="text-[10px] font-medium tracking-wide text-zinc-400 px-2.5 py-0.5 bg-zinc-100/90 border border-zinc-200/80 rounded-full">
            分页符
          </span>
          <div className="flex-1 border-t border-dashed border-zinc-300/90" />
        </div>
      );
  }
}

function getInlineDiffStyle(
  block: DocBlock | undefined,
  style: StyleProfile
): CSSProperties {
  if (!block) return specToCss(style.typography.body);
  switch (block.type) {
    case "title":
      return specToCss(style.typography.title);
    case "subtitle":
      return specToCss(style.typography.subtitle);
    case "heading": {
      const spec =
        block.level === 1
          ? style.typography.h1
          : block.level === 2
          ? style.typography.h2
          : block.level === 3
          ? style.typography.h3
          : style.typography.h4;
      return specToCss(spec);
    }
    case "quote":
      return specToCss(style.typography.quote, false);
    case "paragraph":
      return specToCss(style.typography.body, block.indent, block.align);
    default:
      return specToCss(style.typography.body);
  }
}

function renderInlineDiffSpans(
  spans: InlineDiffSpan[],
  block: DocBlock | undefined,
  style: StyleProfile,
  headingDisplayMap?: HeadingDisplayMap
) {
  const headingPrefix =
    block?.type === "heading"
      ? getHeadingDisplayPrefix(block, headingDisplayMap, style.numbering)
      : "";
  return (
    <div
      style={getInlineDiffStyle(block, style)}
      className="bg-white/85 border border-indigo-200/60 rounded-lg px-3 py-2 whitespace-pre-wrap break-words"
    >
      {headingPrefix && <span>{headingPrefix}</span>}
      {spans.map((span, idx) => {
        if (span.kind === "del") {
          return (
            <del
              key={idx}
              className="bg-rose-100/90 text-rose-700 line-through decoration-rose-500/80 px-0.5 rounded-xs"
            >
              {span.text}
            </del>
          );
        }
        if (span.kind === "ins") {
          return (
            <ins
              key={idx}
              className="bg-emerald-100/90 text-emerald-800 no-underline font-medium px-0.5 rounded-xs border-b border-emerald-400/70"
            >
              {span.text}
            </ins>
          );
        }
        return <span key={idx}>{span.text}</span>;
      })}
    </div>
  );
}

export function PagedPreview({
  onFocusPromptForBlock,
  findCaseSensitive = false,
  activeFindBlockId = null,
}: PagedPreviewProps) {
  const doc = useAppStore((s) => s.document);
  const activeStyleId = useAppStore((s) => s.activeStyleId);
  const customStyles = useAppStore((s) => s.customStyles);
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const docOverrides = useAppStore((s) => s.docOverrides);
  const odAssets = useAppStore((s) => s.odAssets);
  const getActiveStyle = useAppStore((s) => s.getActiveStyle);
  const zoom = useAppStore((s) => s.zoom);
  const selectedBlockIds = useAppStore((s) => s.selectedBlockIds);
  const pendingDiff = useAppStore((s) => s.pendingDiff);
  const workspacePath = useAppStore((s) => s.workspacePath);
  const scrollToBlockId = useAppStore((s) => s.scrollToBlockId);
  const findReplaceOpen = useAppStore((s) => s.findReplaceOpen);
  const findQuery = useAppStore((s) => s.findQuery);

  const toggleBlockSelection = useAppStore((s) => s.toggleBlockSelection);
  const updateDocument = useAppStore((s) => s.updateDocument);
  const insertBlockAfterSelected = useAppStore(
    (s) => s.insertBlockAfterSelected
  );
  const requestScrollToBlock = useAppStore((s) => s.requestScrollToBlock);
  const acceptDiffEntry = useAppStore((s) => s.acceptDiffEntry);
  const rejectDiffEntry = useAppStore((s) => s.rejectDiffEntry);
  const acceptAllDiffs = useAppStore((s) => s.acceptAllDiffs);
  const rejectAllDiffs = useAppStore((s) => s.rejectAllDiffs);
  const showToast = useAppStore((s) => s.showToast);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [imageDraft, setImageDraft] = useState<{
    alt: string;
    caption: string;
    widthMm: string;
    align: "left" | "center" | "right";
  }>({ alt: "", caption: "", widthMm: "", align: "center" });
  const [manualImageOpen, setManualImageOpen] = useState(false);
  const [manualImageSrc, setManualImageSrc] = useState("");
  const [blockDiffModeIds, setBlockDiffModeIds] = useState<
    Record<string, boolean>
  >({});
  const [expandedNumberingBatches, setExpandedNumberingBatches] = useState<
    Record<string, boolean>
  >({});
  const [pulsedBlockId, setPulsedBlockId] = useState<string | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [naturalSize, setNaturalSize] = useState<{
    width: number;
    height: number;
  }>({ width: 0, height: 0 });

  void activeStyleId;
  void customStyles;
  void templateSnapshot;
  void docOverrides;
  const style = getActiveStyle();

  const measureNaturalSize = useCallback(() => {
    const el = contentRef.current;
    if (!el) return;
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    if (width > 0 && height > 0) {
      setNaturalSize((prev) =>
        Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
          ? prev
          : { width, height }
      );
    }
  }, []);

  useLayoutEffect(() => {
    measureNaturalSize();
  }, [
    measureNaturalSize,
    style.page.widthMm,
    style.page.heightMm,
    doc.blocks,
    pendingDiff,
    editingId,
  ]);

  useEffect(() => {
    const el = contentRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      measureNaturalSize();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [measureNaturalSize]);

  // Outline / Find scroll-to-block handler with brief indigo pulse highlight
  useEffect(() => {
    if (!scrollToBlockId) return;
    const root = scrollContainerRef.current;
    if (!root) return;
    const escaped =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(scrollToBlockId.id)
        : scrollToBlockId.id.replace(/"/g, '\\"');
    const targetEl = root.querySelector<HTMLElement>(
      `[data-block-id="${escaped}"]`
    );
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
      setPulsedBlockId(scrollToBlockId.id);
      const timer = window.setTimeout(() => {
        setPulsedBlockId((cur) => (cur === scrollToBlockId.id ? null : cur));
      }, 1400);
      return () => window.clearTimeout(timer);
    }
  }, [scrollToBlockId]);

  const fallbackWidth = Math.ceil((style.page.widthMm * 96) / 25.4);
  const fallbackHeight = Math.ceil((style.page.heightMm * 96) / 25.4) + 36;
  const naturalWidth =
    naturalSize.width > 0 ? naturalSize.width : fallbackWidth;
  const naturalHeight =
    naturalSize.height > 0 ? naturalSize.height : fallbackHeight;
  const scaledWidth = Math.ceil(naturalWidth * zoom);
  const scaledHeight = Math.ceil(naturalHeight * zoom);

  const baseHeadingDisplayMap = useMemo(
    () => computeHeadingDisplay(doc.blocks, style.numbering),
    [doc.blocks, style.numbering]
  );

  const proposedHeadingDisplayMap = useMemo(
    () =>
      pendingDiff
        ? computeHeadingDisplay(pendingDiff.proposedBlocks, style.numbering)
        : baseHeadingDisplayMap,
    [pendingDiff, baseHeadingDisplayMap, style.numbering]
  );

  const [headingContextMenu, setHeadingContextMenu] = useState<{
    blockId: string;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    if (!headingContextMenu) return;
    const closeMenu = () => setHeadingContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setHeadingContextMenu(null);
    };
    window.addEventListener("click", closeMenu);
    window.addEventListener("contextmenu", closeMenu);
    window.addEventListener("scroll", closeMenu, true);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("contextmenu", closeMenu);
      window.removeEventListener("scroll", closeMenu, true);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [headingContextMenu]);

  const isExcludedByDefaultTitle = useCallback(
    (h: HeadingBlock): boolean => {
      if (h.level !== 1) return false;
      const clean = stripAutoNumberingPrefix(h.text, h.level, style.numbering, {
        allowGenericSafe: true,
      }).text.trim();
      if (!clean) return false;

      if (style.numbering.unnumberedTitles === undefined) {
        return NON_NUMBERED_HEADING_RE.test(clean);
      }
      if (style.numbering.unnumberedTitles.length === 0) {
        return false;
      }

      const normTitle = clean.replace(/\s+/g, " ").toLowerCase();
      const compactTitle = clean.replace(/\s+/g, "").toLowerCase();

      for (const rawEntry of style.numbering.unnumberedTitles) {
        const entry = rawEntry.trim();
        if (!entry) continue;
        const normEntry = entry.replace(/\s+/g, " ").toLowerCase();
        const compactEntry = entry.replace(/\s+/g, "").toLowerCase();

        if (normTitle === normEntry || compactTitle === compactEntry) {
          return true;
        }
        if (
          compactEntry === "摘要" &&
          /^(?:中英文|中文|英文|内容)?摘\s*要$/i.test(clean)
        ) {
          return true;
        }
        if (
          compactEntry === "附录" &&
          /^附\s*录(?:\s*[A-Za-z\d一二三四五六七八九十]+)?(?:\s*[:：].*)?$/i.test(
            clean
          )
        ) {
          return true;
        }
        if (
          compactEntry === "附件" &&
          /^附\s*件(?:\s*\d+)?(?:\s*[:：].*)?$/i.test(clean)
        ) {
          return true;
        }
        if (
          compactEntry === "appendix" &&
          /^appendix(?:\s+[A-Za-z\d]+)?(?:\s*[:：].*)?$/i.test(clean)
        ) {
          return true;
        }
      }

      return false;
    },
    [style.numbering]
  );

  const isHeadingExcludedFromNumbering = useCallback(
    (h: HeadingBlock): boolean => {
      if (h.numbered === false) return true;
      if (
        style.numbering.enabled &&
        isHeadingLevelManaged(h.level, style.numbering) &&
        h.numbered !== true &&
        isExcludedByDefaultTitle(h)
      ) {
        return true;
      }
      return false;
    },
    [style.numbering, isExcludedByDefaultTitle]
  );

  const toggleHeadingNumbered = (blockId: string) => {
    if (pendingDiff) return;
    let nextExcluded = false;
    const nextBlocks = doc.blocks.map((item) => {
      if (item.id !== blockId || item.type !== "heading") return item;
      const currentlyExcluded = isHeadingExcludedFromNumbering(item);
      nextExcluded = !currentlyExcluded;
      const nextHeading: HeadingBlock = { ...item };
      if (currentlyExcluded) {
        if (style.numbering.enabled && isExcludedByDefaultTitle(item)) {
          nextHeading.numbered = true;
        } else {
          delete nextHeading.numbered;
        }
        if (
          style.numbering.enabled &&
          isHeadingLevelManaged(item.level, style.numbering)
        ) {
          delete nextHeading.numPrefix;
        }
      } else {
        nextHeading.numbered = false;
        delete nextHeading.numPrefix;
      }
      return nextHeading;
    });
    updateDocument({ ...doc, blocks: nextBlocks }, true);
    setHeadingContextMenu(null);
    showToast(
      "info",
      nextExcluded ? "已将该标题设为不参与编号" : "已恢复该标题参与自动编号"
    );
  };

  const beginInlineEdit = (b: DocBlock) => {
    if (b.type === "title" || b.type === "subtitle") {
      setEditingId(b.id);
      setEditDraft(b.text);
    } else if (b.type === "heading") {
      setEditingId(b.id);
      if (
        style.numbering.enabled &&
        isHeadingLevelManaged(b.level, style.numbering)
      ) {
        const autoPrefix = getHeadingDisplayPrefix(
          b,
          proposedHeadingDisplayMap,
          style.numbering
        );
        const fullText = getHeadingDisplayText(
          b,
          proposedHeadingDisplayMap,
          style.numbering
        );
        const cleanText =
          autoPrefix && fullText.startsWith(autoPrefix)
            ? fullText.slice(autoPrefix.length)
            : fullText;
        setEditDraft(cleanText);
      } else {
        setEditDraft(
          getHeadingDisplayText(b, proposedHeadingDisplayMap, style.numbering)
        );
      }
    } else if (b.type === "paragraph") {
      setEditingId(b.id);
      setEditDraft(runsToMarkdown(b.runs));
    } else if (b.type === "quote") {
      setEditingId(b.id);
      setEditDraft(b.text);
    } else if (b.type === "image") {
      setEditingId(b.id);
      setImageDraft({
        alt: b.alt ?? "",
        caption: b.caption ?? "",
        widthMm: b.widthMm ? String(b.widthMm) : "",
        align: b.align ?? "center",
      });
    }
  };

  const commitInlineEdit = (b: DocBlock) => {
    let nextTitle = doc.title;
    const nextBlocks = doc.blocks.map((item) => {
      if (item.id !== b.id) return item;
      if (item.type === "title") {
        nextTitle = editDraft;
        return { ...item, text: editDraft };
      }
      if (item.type === "subtitle") {
        return { ...item, text: editDraft };
      }
      if (item.type === "heading") {
        if (
          style.numbering.enabled &&
          isHeadingLevelManaged(item.level, style.numbering)
        ) {
          const nextHeading: HeadingBlock = { ...item, text: editDraft };
          delete nextHeading.numPrefix;
          return nextHeading;
        }
        if (item.numbered === false) {
          const nextHeading: HeadingBlock = { ...item, text: editDraft };
          delete nextHeading.numPrefix;
          return nextHeading;
        }
        const split = splitHeadingNumPrefix(
          editDraft,
          item.level,
          style.numbering
        );
        if (split.matched) {
          return {
            ...item,
            numPrefix: split.numPrefix,
            text: split.text,
          };
        }
        const nextHeading: HeadingBlock = { ...item, text: editDraft };
        delete nextHeading.numPrefix;
        return nextHeading;
      }
      if (item.type === "paragraph") {
        return { ...item, runs: parseInlineRuns(editDraft) };
      }
      if (item.type === "quote") {
        return { ...item, text: editDraft };
      }
      if (item.type === "image") {
        const parsedWidth = imageDraft.widthMm.trim()
          ? Number(imageDraft.widthMm.trim())
          : undefined;
        return {
          ...item,
          alt: imageDraft.alt.trim() || undefined,
          caption: imageDraft.caption.trim() || undefined,
          widthMm:
            parsedWidth && Number.isFinite(parsedWidth) && parsedWidth > 0
              ? parsedWidth
              : undefined,
          align: imageDraft.align,
        };
      }
      return item;
    });
    updateDocument({ ...doc, title: nextTitle, blocks: nextBlocks }, true);
    setEditingId(null);
  };

  const wrapSelectionInEditor = (
    prefix: string,
    suffix: string,
    placeholder: string
  ) => {
    const ta = textareaRef.current;
    if (!ta) {
      setEditDraft((prev) => `${prev}${prefix}${placeholder}${suffix}`);
      return;
    }
    const start = ta.selectionStart ?? editDraft.length;
    const end = ta.selectionEnd ?? editDraft.length;
    const selected = editDraft.slice(start, end);
    const inner = selected || placeholder;
    const nextText =
      editDraft.slice(0, start) + prefix + inner + suffix + editDraft.slice(end);
    setEditDraft(nextText);
    const selStart = start + prefix.length;
    const selEnd = selStart + inner.length;
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(selStart, selEnd);
    });
  };

  const moveBlock = (id: string, delta: -1 | 1) => {
    const idx = doc.blocks.findIndex((b) => b.id === id);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= doc.blocks.length) return;
    const copy = [...doc.blocks];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    updateDocument({ ...doc, blocks: copy }, true);
  };

  const deleteBlock = (id: string) => {
    updateDocument(
      { ...doc, blocks: doc.blocks.filter((b) => b.id !== id) },
      true
    );
  };

  const toggleSectionOrientation = (sb: SectionBreakBlock) => {
    const nextOrientation: "portrait" | "landscape" =
      sb.orientation === "landscape" ? "portrait" : "landscape";
    const nextBlocks = doc.blocks.map((item) =>
      item.id === sb.id && item.type === "section_break"
        ? { ...item, orientation: nextOrientation }
        : item
    );
    updateDocument({ ...doc, blocks: nextBlocks }, true);
  };

  const handleInsertParagraph = () => {
    insertBlockAfterSelected({
      type: "paragraph",
      id: uid("p"),
      runs: [{ text: "在此输入新段落内容..." }],
    });
  };

  const handleInsertImage = async () => {
    if (isTauriRuntime()) {
      const picked = await pickImageFile();
      if (!picked) return;
      try {
        const dataUri = await readLocalImageDataUri(picked, workspacePath);
        const fileName = picked.split(/[\\/]/).pop() ?? "图片";
        insertBlockAfterSelected({
          type: "image",
          id: uid("img"),
          src: dataUri,
          alt: fileName,
          caption: fileName.replace(/\.[^.]+$/, ""),
          widthMm: 120,
          align: "center",
        });
      } catch (e) {
        showToast("error", `读取所选图片失败: ${String(e)}`);
      }
      return;
    }
    setManualImageOpen((v) => !v);
  };

  const handleConfirmManualImage = () => {
    const src = manualImageSrc.trim();
    if (!src) {
      showToast("info", "请输入图片 URL 或 data:image/...;base64,...");
      return;
    }
    const isAllowed =
      SAFE_RASTER_DATA_URI_RE.test(src) ||
      REMOTE_HTTP_URL_RE.test(src) ||
      (OD_ASSET_PATH_RE.test(src) && src !== "assets/." && src !== "assets/..");
    if (!isAllowed) {
      showToast(
        "error",
        "仅支持 https:// 图片链接、光栅 data:image/... 或 assets/ 内嵌资产，禁止写入本机路径"
      );
      return;
    }
    insertBlockAfterSelected({
      type: "image",
      id: uid("img"),
      src,
      alt: "插图",
      widthMm: 120,
      align: "center",
    });
    setManualImageSrc("");
    setManualImageOpen(false);
  };

  const handleInsertToc = () => {
    insertBlockAfterSelected({
      type: "toc",
      id: uid("toc"),
      title: "目录",
      maxLevel: 3,
    });
  };

  const handleInsertSectionBreak = (orientation: "portrait" | "landscape") => {
    insertBlockAfterSelected({
      type: "section_break",
      id: uid("sec"),
      breakType: "nextPage",
      orientation,
      pageNumberStyle: "decimal",
      label: orientation === "landscape" ? "横向宽表节" : "新分节",
    });
  };

  const activeBlocksForMeta = useMemo(
    () =>
      pendingDiff
        ? pendingDiff.entries
            .map((e) => e.newBlock ?? e.oldBlock)
            .filter((b): b is DocBlock => Boolean(b))
        : doc.blocks,
    [pendingDiff, doc.blocks]
  );

  const allHeadings = useMemo(
    () =>
      activeBlocksForMeta.filter(
        (b): b is HeadingBlock => b.type === "heading"
      ),
    [activeBlocksForMeta]
  );

  const hf = style.headerFooter;
  const pageBreakCount = activeBlocksForMeta.filter(
    (b) => b.type === "page_break"
  ).length;
  const estimatedPages = Math.max(1, pageBreakCount + 1);
  const activeFindQuery = findReplaceOpen && findQuery.trim() ? findQuery : "";

  const makeHighlight = (blockId: string): HighlightConfig | undefined =>
    activeFindQuery
      ? {
          query: activeFindQuery,
          caseSensitive: findCaseSensitive,
          isActiveBlock: activeFindBlockId === blockId,
        }
      : undefined;

  const renderSectionDividerPill = (sb: SectionBreakBlock) => {
    const isSelected = selectedBlockIds.includes(sb.id);
    const isPulsed = pulsedBlockId === sb.id;
    const isLandscape = sb.orientation === "landscape";

    return (
      <div
        key={`sb-pill-${sb.id}`}
        data-block-id={sb.id}
        onClick={(e) => {
          e.stopPropagation();
          toggleBlockSelection(sb.id, e.ctrlKey || e.metaKey);
        }}
        className="no-print relative my-4 w-full max-w-xl flex items-center gap-3 select-none group cursor-pointer"
      >
        <div className="flex-1 border-t border-dashed border-indigo-300/80" />
        <div
          className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] font-medium border transition-all ${
            isPulsed
              ? "bg-indigo-100 border-indigo-500 text-indigo-800 ring-2 ring-indigo-500/35 animate-pulse"
              : isSelected
              ? "bg-indigo-50 border-indigo-400 text-indigo-700 ring-2 ring-indigo-500/15"
              : "bg-white/90 border-zinc-200/90 text-zinc-600 hover:border-indigo-300 hover:text-indigo-700 shadow-2xs"
          }`}
        >
          <SeparatorHorizontal className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
          <span>
            分节{sb.label ? ` (${sb.label})` : ""} ·{" "}
            {isLandscape ? "横向" : "纵向"} ·{" "}
            {pageNumberStyleLabel(sb.pageNumberStyle)}
          </span>
        </div>
        <div className="flex-1 border-t border-dashed border-indigo-300/80" />

        {isSelected && !pendingDiff && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="animate-float-in absolute -top-9 right-0 z-20 flex items-center gap-0.5 bg-white/95 backdrop-blur-md text-zinc-700 p-1 rounded-xl border border-zinc-200/85 shadow-[0_6px_20px_-6px_rgba(15,23,42,0.14),0_1px_3px_rgba(15,23,42,0.06)] text-[11px]"
          >
            <button
              type="button"
              onClick={() => toggleSectionOrientation(sb)}
              className="px-2 py-1 rounded-lg bg-indigo-50/85 hover:bg-indigo-100/85 text-indigo-700 font-medium transition-colors cursor-pointer"
            >
              切换为{isLandscape ? "纵向" : "横向"}
            </button>
            <button
              type="button"
              onClick={() => onFocusPromptForBlock?.(sb.id)}
              className="flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-zinc-100 text-zinc-700 font-medium transition-colors cursor-pointer"
            >
              <Sparkles className="w-3 h-3 text-indigo-600" />
              <span>AI 调整</span>
            </button>
            <div className="h-3.5 w-px bg-zinc-200/85 mx-0.5" />
            <button
              type="button"
              onClick={() => moveBlock(sb.id, -1)}
              title="上移分节符"
              className="p-1 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
            >
              <ArrowUp className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => moveBlock(sb.id, 1)}
              title="下移分节符"
              className="p-1 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
            >
              <ArrowDown className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => deleteBlock(sb.id)}
              title="删除分节符"
              className="p-1 rounded-lg text-zinc-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>
    );
  };

  const renderInteractiveBlock = (b: DocBlock) => {
    const isSelected = selectedBlockIds.includes(b.id);
    const isEditing = editingId === b.id;
    const isPulsed = pulsedBlockId === b.id;
    const canInlineEdit = isEditableBlock(b);

    return (
      <div
        key={b.id}
        data-block-id={b.id}
        onClick={(e) => {
          e.stopPropagation();
          toggleBlockSelection(b.id, e.ctrlKey || e.metaKey);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (!pendingDiff && canInlineEdit) beginInlineEdit(b);
        }}
        onContextMenu={(e) => {
          if (b.type === "heading" && !pendingDiff && !isEditing) {
            e.preventDefault();
            e.stopPropagation();
            setHeadingContextMenu({
              blockId: b.id,
              x: e.clientX,
              y: e.clientY,
            });
          }
        }}
        className={`relative group rounded-lg transition-all duration-150 px-2 -mx-2 ${
          isPulsed
            ? "ring-2 ring-indigo-500/80 bg-indigo-50/45 shadow-[0_0_0_4px_rgba(99,102,241,0.12)]"
            : isSelected
            ? "ring-1 ring-indigo-500/60 bg-indigo-50/[0.22] shadow-[0_0_0_3px_rgba(99,102,241,0.06)]"
            : "hover:ring-1 hover:ring-zinc-300/75 hover:bg-zinc-900/[0.015]"
        }`}
      >
        {/* Subtle hover cues when unselected */}
        {!isSelected && !isEditing && !pendingDiff && (
          <div className="no-print opacity-0 group-hover:opacity-100 transition-opacity absolute -top-2.5 right-1 z-10 inline-flex items-center gap-1 select-none">
            {b.type === "heading" && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleHeadingNumbered(b.id);
                }}
                title={
                  isHeadingExcludedFromNumbering(b)
                    ? "恢复此标题参与编号"
                    : "将此标题设为不参与编号"
                }
                className={`inline-flex items-center px-1.5 py-0.5 rounded-md border shadow-2xs text-[10px] font-medium cursor-pointer ${
                  isHeadingExcludedFromNumbering(b)
                    ? "bg-amber-50/95 border-amber-200/85 text-amber-700 hover:bg-amber-100/90"
                    : "bg-white/95 backdrop-blur-xs border-zinc-200/85 text-zinc-600 hover:bg-zinc-100/90 hover:text-zinc-900"
                }`}
              >
                {isHeadingExcludedFromNumbering(b)
                  ? "恢复参与编号"
                  : "此标题不参与编号"}
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleBlockSelection(b.id, false);
                onFocusPromptForBlock?.(b.id);
              }}
              title="让 Agent 改写此区块"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-white/95 backdrop-blur-xs border border-zinc-200/85 shadow-2xs text-[10px] font-medium text-indigo-600 hover:bg-indigo-50/90 hover:border-indigo-200/80 cursor-pointer"
            >
              <Sparkles className="w-2.5 h-2.5" />
              <span>AI</span>
            </button>
          </div>
        )}

        {/* Elevated AI-native floating pill toolbar when selected */}
        {isSelected && !isEditing && !pendingDiff && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="no-print animate-float-in absolute -top-9 right-0 z-20 flex items-center gap-0.5 bg-white/95 backdrop-blur-md text-zinc-700 p-1 rounded-xl border border-zinc-200/85 shadow-[0_6px_20px_-6px_rgba(15,23,42,0.14),0_1px_3px_rgba(15,23,42,0.06)] text-[11px] select-none"
          >
            <button
              type="button"
              onClick={() => onFocusPromptForBlock?.(b.id)}
              className="flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50/85 hover:bg-indigo-100/85 text-indigo-700 font-medium transition-colors cursor-pointer"
            >
              <Sparkles className="w-3 h-3 text-indigo-600" />
              <span>AI 改写</span>
            </button>

            <div className="h-3.5 w-px bg-zinc-200/85 mx-0.5" />

            {b.type === "heading" && (
              <>
                <button
                  type="button"
                  onClick={() => toggleHeadingNumbered(b.id)}
                  title={
                    isHeadingExcludedFromNumbering(b)
                      ? "恢复此标题参与编号"
                      : "将此标题设为不参与编号"
                  }
                  className={`flex items-center gap-1 px-2 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
                    isHeadingExcludedFromNumbering(b)
                      ? "bg-amber-50 text-amber-700 hover:bg-amber-100/80"
                      : "text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100"
                  }`}
                >
                  <span>
                    {isHeadingExcludedFromNumbering(b)
                      ? "恢复参与编号"
                      : "此标题不参与编号"}
                  </span>
                </button>
                <div className="h-3.5 w-px bg-zinc-200/85 mx-0.5" />
              </>
            )}

            {canInlineEdit && (
              <button
                type="button"
                onClick={() => beginInlineEdit(b)}
                title="直接编辑（也可双击区块）"
                className="p-1 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
              >
                <Pencil className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              onClick={() => moveBlock(b.id, -1)}
              title="上移区块"
              className="p-1 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
            >
              <ArrowUp className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => moveBlock(b.id, 1)}
              title="下移区块"
              className="p-1 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
            >
              <ArrowDown className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => deleteBlock(b.id)}
              title="删除区块"
              className="p-1 rounded-lg text-zinc-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        )}

        {isEditing ? (
          b.type === "image" ? (
            <div
              onClick={(e) => e.stopPropagation()}
              className="no-print my-2 p-3 rounded-xl border border-indigo-300/80 bg-white shadow-[0_6px_20px_-6px_rgba(79,70,229,0.14)] ring-2 ring-indigo-500/10 space-y-2.5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-600">
                    图片题注 (Caption)
                  </label>
                  <input
                    type="text"
                    value={imageDraft.caption}
                    onChange={(e) =>
                      setImageDraft((d) => ({ ...d, caption: e.target.value }))
                    }
                    placeholder="例如：图1 系统总体架构"
                    className="w-full px-2.5 py-1.5 text-xs bg-[#FAFAFB] border border-zinc-200/90 rounded-lg outline-none focus:bg-white focus:border-indigo-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-600">
                    替代文本 (Alt)
                  </label>
                  <input
                    type="text"
                    value={imageDraft.alt}
                    onChange={(e) =>
                      setImageDraft((d) => ({ ...d, alt: e.target.value }))
                    }
                    placeholder="图片说明"
                    className="w-full px-2.5 py-1.5 text-xs bg-[#FAFAFB] border border-zinc-200/90 rounded-lg outline-none focus:bg-white focus:border-indigo-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-600">
                    宽度 (mm)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={280}
                    value={imageDraft.widthMm}
                    onChange={(e) =>
                      setImageDraft((d) => ({ ...d, widthMm: e.target.value }))
                    }
                    placeholder="默认自适应"
                    className="w-full px-2.5 py-1.5 text-xs bg-[#FAFAFB] border border-zinc-200/90 rounded-lg outline-none focus:bg-white focus:border-indigo-400 tabular-nums"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-600">
                    对齐方式
                  </label>
                  <div className="flex items-center gap-1">
                    {(["left", "center", "right"] as const).map((al) => (
                      <button
                        key={al}
                        type="button"
                        onClick={() =>
                          setImageDraft((d) => ({ ...d, align: al }))
                        }
                        className={`flex-1 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                          imageDraft.align === al
                            ? "bg-indigo-50 border-indigo-300 text-indigo-700"
                            : "bg-white border-zinc-200/90 text-zinc-600 hover:bg-zinc-50"
                        }`}
                      >
                        {al === "left"
                          ? "居左"
                          : al === "center"
                          ? "居中"
                          : "居右"}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditingId(null)}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => commitInlineEdit(b)}
                  className="px-3 py-1 rounded-lg text-xs font-medium bg-zinc-900 text-white hover:bg-zinc-800 transition-colors cursor-pointer"
                >
                  完成编辑
                </button>
              </div>
            </div>
          ) : (
            <div
              onClick={(e) => e.stopPropagation()}
              className="no-print my-1.5 p-2.5 rounded-xl border border-indigo-300/80 bg-white shadow-[0_6px_20px_-6px_rgba(79,70,229,0.14)] ring-2 ring-indigo-500/10 space-y-2"
            >
              {b.type === "heading" &&
                style.numbering.enabled &&
                isHeadingLevelManaged(b.level, style.numbering) &&
                (() => {
                  const autoPrefix = getHeadingDisplayPrefix(
                    b,
                    proposedHeadingDisplayMap,
                    style.numbering
                  );
                  const excluded = isHeadingExcludedFromNumbering(b);
                  return (
                    <div className="flex items-center justify-between gap-2 pb-1 border-b border-zinc-100 text-[11px]">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-zinc-400 shrink-0 select-none">
                          自动编号
                        </span>
                        <span
                          className="px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-700 font-mono select-none"
                          title="自动编号由当前样式实时计算，不可在此编辑"
                        >
                          {autoPrefix.trim() || "不参与编号"}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleHeadingNumbered(b.id)}
                        className="text-[11px] text-indigo-600 hover:text-indigo-700 font-medium cursor-pointer shrink-0"
                      >
                        {excluded ? "恢复参与编号" : "此标题不参与编号"}
                      </button>
                    </div>
                  );
                })()}
              {b.type === "paragraph" && (
                <div className="flex items-center justify-between gap-2 pb-1 border-b border-zinc-100">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        wrapSelectionInEditor("**", "**", "粗体文本")
                      }
                      title="加粗 (**...**)"
                      className="p-1 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
                    >
                      <Bold className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        wrapSelectionInEditor("*", "*", "斜体文本")
                      }
                      title="斜体 (*...*)"
                      className="p-1 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
                    >
                      <Italic className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        wrapSelectionInEditor("<u>", "</u>", "下划线文本")
                      }
                      title="下划线 (<u>...</u>)"
                      className="p-1 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
                    >
                      <Underline className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => wrapSelectionInEditor("`", "`", "code")}
                      title="行内代码 (`...`)"
                      className="p-1 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
                    >
                      <Code className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <span className="text-[10.5px] text-zinc-400">
                    支持无损行内 Markdown 格式
                  </span>
                </div>
              )}

              <textarea
                ref={textareaRef}
                value={editDraft}
                onChange={(e) => setEditDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setEditingId(null);
                  } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    commitInlineEdit(b);
                  } else if (
                    b.type === "paragraph" &&
                    (e.ctrlKey || e.metaKey)
                  ) {
                    const k = e.key.toLowerCase();
                    if (k === "b") {
                      e.preventDefault();
                      wrapSelectionInEditor("**", "**", "粗体文本");
                    } else if (k === "i") {
                      e.preventDefault();
                      wrapSelectionInEditor("*", "*", "斜体文本");
                    } else if (k === "u") {
                      e.preventDefault();
                      wrapSelectionInEditor("<u>", "</u>", "下划线文本");
                    }
                  }
                }}
                rows={Math.min(
                  8,
                  Math.max(2, Math.ceil(editDraft.length / 45))
                )}
                autoFocus
                className="w-full text-sm text-zinc-900 bg-[#FAFAFB] border border-zinc-200/85 rounded-lg p-2.5 outline-none focus:bg-white focus:border-indigo-400/80 leading-relaxed resize-none"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-zinc-400 select-none">
                  Ctrl+Enter 保存 · Esc 取消
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    className="px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => commitInlineEdit(b)}
                    className="px-3 py-1 rounded-lg text-xs font-medium bg-zinc-900 text-white hover:bg-zinc-800 transition-colors cursor-pointer"
                  >
                    完成编辑
                  </button>
                </div>
              </div>
            </div>
          )
        ) : (
          <BlockContent
            block={b}
            style={style}
            odAssets={odAssets}
            allHeadings={allHeadings}
            onJumpToHeading={requestScrollToBlock}
            highlight={makeHighlight(b.id)}
            headingDisplayMap={proposedHeadingDisplayMap}
          />
        )}
      </div>
    );
  };

  const renderDiffEntry = (entry: BlockDiffEntry) => {
    if (entry.kind === "numbering_batch") {
      const changes = entry.numberingFolded?.changes ?? [];
      const count = entry.numberingFolded?.count ?? changes.length;
      const expanded = Boolean(expandedNumberingBatches[entry.key]);

      return (
        <div
          key={entry.key}
          onClick={(e) => e.stopPropagation()}
          className="no-print relative my-2.5 rounded-xl border border-indigo-200/80 border-l-[3px] border-l-indigo-500 bg-indigo-50/45 overflow-hidden select-none"
        >
          <div className="px-2.5 py-2 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() =>
                setExpandedNumberingBatches((prev) => ({
                  ...prev,
                  [entry.key]: !prev[entry.key],
                }))
              }
              className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer group"
            >
              <span className="text-indigo-500 shrink-0">
                {expanded ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-indigo-100/85 text-indigo-800 shrink-0">
                <ListOrdered className="w-3 h-3" />
                <span>标题编号确定性重排 · 共 {count} 处变更</span>
              </span>
              <span className="text-[10.5px] text-indigo-600/80 group-hover:text-indigo-800 truncate">
                {expanded ? "收起明细" : "点击展开查看"}
              </span>
            </button>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => rejectDiffEntry(entry.key)}
                className="flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-medium bg-white border border-zinc-200/90 text-zinc-600 hover:text-rose-700 hover:bg-rose-50/70 hover:border-rose-200/80 transition-colors cursor-pointer"
              >
                <X className="w-3 h-3" />
                <span>拒绝</span>
              </button>
              <button
                type="button"
                onClick={() => acceptDiffEntry(entry.key)}
                className="flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[11px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 transition-colors shadow-2xs cursor-pointer"
              >
                <Check className="w-3 h-3" />
                <span>接受全部重排</span>
              </button>
            </div>
          </div>

          {expanded && changes.length > 0 && (
            <div className="px-2.5 pb-2.5 pt-1 border-t border-indigo-200/60 bg-white/75 space-y-1 max-h-56 overflow-y-auto">
              {changes.map((ch, idx) => (
                <button
                  key={`${ch.blockId}-${idx}`}
                  type="button"
                  onClick={() => requestScrollToBlock(ch.blockId)}
                  title="点击定位至该标题"
                  className="w-full flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-indigo-50/65 text-left text-[11.5px] transition-colors cursor-pointer"
                >
                  <span className="text-[9.5px] font-mono font-semibold px-1 py-0.5 rounded bg-zinc-100 text-zinc-600 border border-zinc-200/70 shrink-0">
                    H{ch.level ?? 1}
                  </span>
                  <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 line-through decoration-rose-400/80 shrink-0">
                    {ch.oldPrefix.trim() || "(无编号)"}
                  </span>
                  <span className="text-zinc-400 shrink-0">→</span>
                  <span className="font-mono text-[11px] font-medium px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200/70 shrink-0">
                    {ch.newPrefix.trim() || "(无编号)"}
                  </span>
                  <span className="text-zinc-700 truncate flex-1">
                    {ch.text}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      );
    }

    if (entry.kind === "unchanged" && (entry.newBlock || entry.oldBlock)) {
      return renderInteractiveBlock((entry.newBlock ?? entry.oldBlock)!);
    }

    const isAdd = entry.kind === "added";
    const isDel = entry.kind === "deleted";
    const isMod = entry.kind === "modified";
    const targetId = entry.newBlock?.id ?? entry.oldBlock?.id;
    const headingPrefixChanged =
      isMod &&
      entry.oldBlock?.type === "heading" &&
      entry.newBlock?.type === "heading" &&
      (getHeadingDisplayPrefix(
        entry.oldBlock,
        baseHeadingDisplayMap,
        style.numbering
      ) !==
        getHeadingDisplayPrefix(
          entry.newBlock,
          proposedHeadingDisplayMap,
          style.numbering
        ) ||
        (entry.oldBlock.numbered ?? null) !==
          (entry.newBlock.numbered ?? null));
    const hasInlineDiff = Boolean(
      isMod &&
        entry.inlineDiff &&
        entry.inlineDiff.length > 0 &&
        !headingPrefixChanged
    );
    const forceBlockDiff = Boolean(blockDiffModeIds[entry.key]);
    const showInline = hasInlineDiff && !forceBlockDiff;

    return (
      <div
        key={entry.key}
        data-block-id={targetId}
        onClick={(e) => e.stopPropagation()}
        className={`relative my-2.5 rounded-xl p-2.5 border border-l-[3px] transition-colors ${
          isAdd
            ? "bg-emerald-50/45 border-emerald-200/70 border-l-emerald-500"
            : isDel
            ? "bg-rose-50/45 border-rose-200/70 border-l-rose-500"
            : "bg-indigo-50/25 border-indigo-200/70 border-l-indigo-500"
        }`}
      >
        <div className="no-print flex items-center justify-between gap-2 mb-2 select-none">
          <div className="flex items-center gap-1.5">
            <span
              className={`inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full ${
                isAdd
                  ? "bg-emerald-100/80 text-emerald-700"
                  : isDel
                  ? "bg-rose-100/80 text-rose-700"
                  : "bg-indigo-100/80 text-indigo-700"
              }`}
            >
              <Sparkles className="w-2.5 h-2.5" />
              {isAdd ? "AI 新增内容" : isDel ? "AI 建议删除" : "AI 改写对比"}
            </span>

            {hasInlineDiff && (
              <button
                type="button"
                onClick={() =>
                  setBlockDiffModeIds((prev) => ({
                    ...prev,
                    [entry.key]: !prev[entry.key],
                  }))
                }
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-white/90 border border-indigo-200/80 text-indigo-700 hover:bg-indigo-50 transition-colors cursor-pointer"
              >
                {showInline ? (
                  <>
                    <Columns2 className="w-2.5 h-2.5" />
                    <span>整块对比</span>
                  </>
                ) : (
                  <>
                    <GitCompare className="w-2.5 h-2.5" />
                    <span>行内对比</span>
                  </>
                )}
              </button>
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => rejectDiffEntry(entry.key)}
              className="flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-medium bg-white border border-zinc-200/90 text-zinc-600 hover:text-rose-700 hover:bg-rose-50/70 hover:border-rose-200/80 transition-colors cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>拒绝</span>
            </button>
            <button
              type="button"
              onClick={() => acceptDiffEntry(entry.key)}
              className="flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-medium bg-emerald-600 text-white hover:bg-emerald-700 transition-colors shadow-2xs cursor-pointer"
            >
              <Check className="w-3 h-3" />
              <span>接受</span>
            </button>
          </div>
        </div>

        {showInline && entry.inlineDiff ? (
          renderInlineDiffSpans(
            entry.inlineDiff,
            entry.newBlock ?? entry.oldBlock,
            style,
            entry.newBlock ? proposedHeadingDisplayMap : baseHeadingDisplayMap
          )
        ) : (
          <>
            {(isDel || isMod) && entry.oldBlock && (
              <div className="opacity-75 line-through decoration-rose-400/80 bg-rose-50/75 border border-rose-200/45 rounded-lg px-2.5 py-1.5 mb-1.5">
                <BlockContent
                  block={entry.oldBlock}
                  style={style}
                  odAssets={odAssets}
                  allHeadings={allHeadings}
                  onJumpToHeading={requestScrollToBlock}
                  headingDisplayMap={baseHeadingDisplayMap}
                />
              </div>
            )}

            {(isAdd || isMod) && entry.newBlock && (
              <div className="bg-emerald-50/70 border border-emerald-200/50 rounded-lg px-2.5 py-1.5">
                <BlockContent
                  block={entry.newBlock}
                  style={style}
                  odAssets={odAssets}
                  allHeadings={allHeadings}
                  onJumpToHeading={requestScrollToBlock}
                  headingDisplayMap={proposedHeadingDisplayMap}
                />
              </div>
            )}
          </>
        )}
      </div>
    );
  };

  const changedEntriesCount =
    pendingDiff?.entries.filter((e) => e.kind !== "unchanged").length ?? 0;

  const docSections = pendingDiff
    ? splitIntoSections(
        pendingDiff.entries,
        (e) => e.newBlock ?? e.oldBlock
      )
    : splitIntoSections(doc.blocks, (b) => b);

  const renderQuickInsertStrip = () => {
    if (pendingDiff) return null;
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="no-print mt-6 pt-3 border-t border-dashed border-zinc-200/80 flex flex-col items-center gap-2 select-none"
      >
        <div className="inline-flex flex-wrap items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-zinc-50/95 border border-zinc-200/80 text-[11px] text-zinc-600">
          <span className="inline-flex items-center gap-1 text-zinc-400 font-medium px-1">
            <Plus className="w-3 h-3" />
            <span>插入</span>
          </span>
          <button
            type="button"
            onClick={handleInsertParagraph}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-zinc-200/80 hover:border-indigo-300 hover:text-indigo-700 transition-colors cursor-pointer"
          >
            <Pilcrow className="w-3 h-3 text-zinc-500" />
            <span>段落</span>
          </button>
          <button
            type="button"
            onClick={() => void handleInsertImage()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-zinc-200/80 hover:border-indigo-300 hover:text-indigo-700 transition-colors cursor-pointer"
          >
            <ImagePlus className="w-3 h-3 text-zinc-500" />
            <span>图片</span>
          </button>
          <button
            type="button"
            onClick={handleInsertToc}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-zinc-200/80 hover:border-indigo-300 hover:text-indigo-700 transition-colors cursor-pointer"
          >
            <ListTree className="w-3 h-3 text-zinc-500" />
            <span>目录 (TOC)</span>
          </button>
          <button
            type="button"
            onClick={() => handleInsertSectionBreak("portrait")}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-zinc-200/80 hover:border-indigo-300 hover:text-indigo-700 transition-colors cursor-pointer"
          >
            <SeparatorHorizontal className="w-3 h-3 text-zinc-500" />
            <span>分节符</span>
          </button>
          <button
            type="button"
            onClick={() => handleInsertSectionBreak("landscape")}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50/70 border border-indigo-200/75 text-indigo-700 hover:bg-indigo-100/70 transition-colors cursor-pointer"
          >
            <SeparatorHorizontal className="w-3 h-3" />
            <span>横向宽表节</span>
          </button>
        </div>

        {manualImageOpen && (
          <div className="flex items-center gap-1.5 w-full max-w-md bg-white border border-zinc-200/90 rounded-lg p-1.5 shadow-xs">
            <input
              type="text"
              value={manualImageSrc}
              onChange={(e) => setManualImageSrc(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleConfirmManualImage();
                if (e.key === "Escape") setManualImageOpen(false);
              }}
              placeholder="输入图片 https:// URL 或 data:image/...（本地图片请在桌面端选择嵌入）"
              className="flex-1 min-w-0 px-2 py-1 text-xs bg-transparent outline-none"
            />
            <button
              type="button"
              onClick={handleConfirmManualImage}
              className="px-2.5 py-1 rounded-md text-xs font-medium bg-zinc-900 text-white hover:bg-zinc-800 cursor-pointer"
            >
              插入
            </button>
            <button
              type="button"
              onClick={() => setManualImageOpen(false)}
              className="p-1 text-zinc-400 hover:text-zinc-700 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    );
  };

  let runningPageNum = 1;

  return (
    <div
      ref={scrollContainerRef}
      className="onedoc-print-desk h-full w-full overflow-auto bg-[#F2F3F5] relative"
      onClick={() => useAppStore.getState().clearSelection()}
    >
      {/* Pending Diff floating sticky review pill */}
      {pendingDiff && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="no-print sticky top-3.5 left-0 z-30 mx-auto max-w-2xl px-4"
        >
          <div className="animate-float-in bg-white/95 backdrop-blur-md text-zinc-900 rounded-xl px-3.5 py-2.5 shadow-[0_8px_28px_-6px_rgba(15,23,42,0.14),0_1px_3px_rgba(15,23,42,0.06)] border border-zinc-200/85 ring-1 ring-indigo-500/10 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-indigo-50 border border-indigo-200/60 flex items-center justify-center shrink-0">
                <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-zinc-900 tabular-nums">
                  AI 提出了 {changedEntriesCount} 处文档变更
                </div>
                <p className="text-[11px] text-zinc-500 truncate mt-0.5">
                  {pendingDiff.summary}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={rejectAllDiffs}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white border border-zinc-200/90 text-zinc-600 hover:text-rose-700 hover:bg-rose-50/70 hover:border-rose-200/80 transition-colors cursor-pointer"
              >
                全部拒绝
              </button>
              <button
                type="button"
                onClick={acceptAllDiffs}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white shadow-2xs transition-colors cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>全部接受</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="onedoc-print-desk py-10 px-6 min-w-full w-fit">
        <div
          className="onedoc-print-scale-box"
          style={{
            width: `${scaledWidth}px`,
            height: `${scaledHeight}px`,
            margin: "0 auto",
            position: "relative",
          }}
        >
          <div
            className="onedoc-print-zoom-wrap transition-transform duration-150"
            style={{
              width: `${naturalWidth}px`,
              transform: `scale(${zoom})`,
              transformOrigin: "top left",
            }}
          >
            <div ref={contentRef} className="w-fit flex flex-col items-center">
              {docSections.map((sec, secIdx) => {
                const sb = sec.breakBlock;
                const baseSheet = getPageSheetStyle(style);
                const orientation = sb?.orientation;
                const isLandscape =
                  orientation === "landscape"
                    ? true
                    : orientation === "portrait"
                    ? false
                    : style.page.widthMm > style.page.heightMm;

                const sheetW =
                  orientation === "landscape"
                    ? Math.max(style.page.widthMm, style.page.heightMm)
                    : orientation === "portrait"
                    ? Math.min(style.page.widthMm, style.page.heightMm)
                    : style.page.widthMm;
                const sheetH =
                  orientation === "landscape"
                    ? Math.min(style.page.widthMm, style.page.heightMm)
                    : orientation === "portrait"
                    ? Math.max(style.page.widthMm, style.page.heightMm)
                    : style.page.heightMm;

                const sheetStyle: CSSProperties = {
                  ...baseSheet,
                  width: `${sheetW}mm`,
                  minHeight: `${sheetH}mm`,
                };

                const isDifferentFirst = Boolean(
                  sb?.differentFirstPage ??
                    (secIdx === 0 ? hf.differentFirstPage : false)
                );

                const effectiveHeaderText =
                  sb?.headerText !== undefined ? sb.headerText : hf.headerText;
                const effectiveFooterText =
                  sb?.footerText !== undefined ? sb.footerText : hf.footerText;

                const showHeader = isDifferentFirst
                  ? Boolean(hf.showHeader && hf.firstPageHeaderText?.trim())
                  : Boolean(
                      (hf.showHeader || sb?.headerText) && effectiveHeaderText
                    );
                const renderedHeaderText = isDifferentFirst
                  ? hf.firstPageHeaderText
                  : effectiveHeaderText;

                const secStartNum = sb?.pageNumberStart ?? runningPageNum;
                const pageNumberSample = formatSectionPageNumber(
                  secStartNum,
                  sb?.pageNumberStyle ?? "decimal",
                  hf.pageNumberFormat,
                  estimatedPages
                );
                const secPageBreaks = sec.items.filter((item) => {
                  const blk = pendingDiff
                    ? (item as BlockDiffEntry).newBlock ??
                      (item as BlockDiffEntry).oldBlock
                    : (item as DocBlock);
                  return blk?.type === "page_break";
                }).length;
                runningPageNum = secStartNum + secPageBreaks + 1;

                const showFooter = isDifferentFirst
                  ? Boolean(hf.showFooter && hf.firstPageFooterText?.trim())
                  : Boolean(
                      (hf.showFooter || sb?.footerText) &&
                        ((hf.showPageNumber && pageNumberSample !== null) ||
                          effectiveFooterText)
                    );
                const renderedFooterText = isDifferentFirst
                  ? hf.firstPageFooterText
                  : effectiveFooterText;

                const isLastSection = secIdx === docSections.length - 1;
                const isOnlyEmptyDoc =
                  docSections.length === 1 && sec.items.length === 0;

                const breakEntry = sec.breakItem as BlockDiffEntry | undefined;
                const breakHasDiff = Boolean(
                  pendingDiff && breakEntry && breakEntry.kind !== "unchanged"
                );

                return (
                  <div
                    key={sec.key}
                    className="w-full flex flex-col items-center"
                  >
                    {sb &&
                      (breakHasDiff && breakEntry
                        ? renderDiffEntry(breakEntry)
                        : renderSectionDividerPill(sb))}

                    <div
                      style={sheetStyle}
                      className="onedoc-print-sheet rounded-[2px] shadow-[0_1px_3px_rgba(15,23,42,0.06),0_12px_32px_-8px_rgba(15,23,42,0.08)] ring-1 ring-zinc-900/[0.04] relative flex flex-col justify-between select-text"
                    >
                      <div>
                        {/* Header preview */}
                        {showHeader && renderedHeaderText && (
                          <div
                            className="mb-5 pb-1.5 text-[9pt] text-right"
                            style={{
                              color: style.colors.muted,
                              borderBottom: hf.headerBorderBottom
                                ? `0.75pt solid ${style.colors.border}`
                                : undefined,
                              fontFamily: buildFontFamily(
                                style.typography.body
                              ),
                            }}
                          >
                            {renderedHeaderText}
                          </div>
                        )}

                        {/* Body blocks */}
                        <div className="space-y-0.5">
                          {isOnlyEmptyDoc && !pendingDiff ? (
                            <div className="py-24 text-center space-y-2 select-none">
                              <div className="w-9 h-9 rounded-xl bg-zinc-100/90 border border-zinc-200/70 flex items-center justify-center mx-auto text-zinc-400">
                                <Sparkles className="w-4 h-4" />
                              </div>
                              <p className="text-sm text-zinc-400">
                                当前文档为空，可在右侧让 AI Agent 撰写或使用下方快捷插入。
                              </p>
                            </div>
                          ) : pendingDiff ? (
                            (sec.items as BlockDiffEntry[]).map((entry) =>
                              renderDiffEntry(entry)
                            )
                          ) : (
                            (sec.items as DocBlock[]).map((b) =>
                              renderInteractiveBlock(b)
                            )
                          )}
                        </div>

                        {isLastSection && renderQuickInsertStrip()}
                      </div>

                      {/* Footer preview */}
                      {showFooter && (
                        <div
                          className="mt-10 pt-3 text-[9pt] flex items-center gap-4"
                          style={{
                            color: style.colors.muted,
                            justifyContent:
                              hf.pageNumberAlign === "left"
                                ? "flex-start"
                                : hf.pageNumberAlign === "right"
                                ? "flex-end"
                                : "center",
                            fontFamily: buildFontFamily(style.typography.body),
                          }}
                        >
                          {renderedFooterText && (
                            <span>{renderedFooterText}</span>
                          )}
                          {!isDifferentFirst &&
                            hf.showPageNumber &&
                            pageNumberSample !== null && (
                              <span>{pageNumberSample}</span>
                            )}
                        </div>
                      )}
                    </div>

                    {docSections.length > 1 && (
                      <div className="no-print mt-2 mb-1 inline-flex items-center gap-2 px-2.5 py-0.5 rounded-full text-[10.5px] text-zinc-400 tabular-nums select-none">
                        <span>
                          第 {secIdx + 1} 节 · {isLandscape ? "横向" : "纵向"} (
                          {sheetW} × {sheetH} mm)
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Quiet paper metadata / page indicator under sheet */}
              <div className="no-print mt-3.5 inline-flex items-center gap-2 px-2.5 py-0.5 rounded-full text-[11px] text-zinc-400 tabular-nums select-none">
                <span>
                  {docSections.length > 1
                    ? `共 ${docSections.length} 节`
                    : estimatedPages > 1
                    ? `共 ${estimatedPages} 节分页`
                    : "第 1 页"}
                </span>
                <span className="text-zinc-300">·</span>
                <span>
                  {style.page.size} ({style.page.widthMm} × {style.page.heightMm}{" "}
                  mm)
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {headingContextMenu &&
        (() => {
          const targetHeading = doc.blocks.find(
            (item): item is HeadingBlock =>
              item.id === headingContextMenu.blockId && item.type === "heading"
          );
          if (!targetHeading) return null;
          const excluded = isHeadingExcludedFromNumbering(targetHeading);
          const left =
            typeof window !== "undefined"
              ? Math.min(headingContextMenu.x, window.innerWidth - 200)
              : headingContextMenu.x;
          const top =
            typeof window !== "undefined"
              ? Math.min(headingContextMenu.y, window.innerHeight - 56)
              : headingContextMenu.y;
          return (
            <div
              onClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.preventDefault()}
              style={{ left, top }}
              className="no-print fixed z-50 min-w-[172px] p-1 rounded-xl bg-white/95 backdrop-blur-md border border-zinc-200/85 shadow-[0_10px_28px_-6px_rgba(15,23,42,0.18),0_2px_6px_rgba(15,23,42,0.08)] text-xs select-none"
            >
              <button
                type="button"
                onClick={() => toggleHeadingNumbered(targetHeading.id)}
                className="w-full text-left px-2.5 py-1.5 rounded-lg text-zinc-700 hover:bg-indigo-50/85 hover:text-indigo-700 font-medium transition-colors cursor-pointer"
              >
                {excluded ? "恢复参与编号" : "此标题不参与编号"}
              </button>
            </div>
          );
        })()}
    </div>
  );
}
