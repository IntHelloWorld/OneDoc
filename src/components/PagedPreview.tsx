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
  Code,
  Columns2,
  GitCompare,
  Image as ImageIcon,
  ImagePlus,
  Italic,
  ListTree,
  Pencil,
  Pilcrow,
  Plus,
  SeparatorHorizontal,
  Sparkles,
  Trash2,
  Underline,
  X,
} from "lucide-react";
import { parseInlineRuns, runsToMarkdown } from "../lib/markdownCodec";
import {
  buildFontFamily,
  formatHeadingNumber,
  getPageSheetStyle,
  specToCss,
} from "../lib/styleCssMapper";
import {
  isTauriRuntime,
  pickImageFile,
  readFileBase64,
} from "../lib/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import type {
  BlockDiffEntry,
  DocBlock,
  InlineDiffSpan,
  TextRun,
} from "../types/document";
import type { StyleProfile } from "../types/style";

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

const imageDataUriCache = new Map<string, string>();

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

function inferImageMime(path: string): string {
  const lower = path.toLowerCase().split(/[?#]/)[0];
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".bmp")) return "image/bmp";
  return "image/png";
}

function resolveLocalImagePath(
  rawSrc: string,
  workspacePath: string | null
): { directUrl: string | null; localPath: string | null } {
  const trimmed = rawSrc.trim();
  if (!trimmed) return { directUrl: null, localPath: null };
  if (/^(data:|https?:|blob:)/i.test(trimmed)) {
    return { directUrl: trimmed, localPath: null };
  }
  const isAbs = /^[a-zA-Z]:[\\/]|^\\\\|^\//.test(trimmed);
  if (isAbs || !workspacePath) {
    return { directUrl: null, localPath: trimmed };
  }
  const sep =
    workspacePath.includes("/") && !workspacePath.includes("\\") ? "/" : "\\";
  const cleanRel = trimmed
    .replace(/^\.[\\/]/, "")
    .replace(/^[\\/]+/, "")
    .replace(/[\\/]+/g, sep);
  return {
    directUrl: null,
    localPath: `${workspacePath.replace(/[\\/]+$/, "")}${sep}${cleanRel}`,
  };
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
  workspacePath,
  hl,
}: {
  block: ImageBlock;
  style: StyleProfile;
  workspacePath: string | null;
  hl?: HighlightConfig;
}) {
  const { directUrl, localPath } = useMemo(
    () => resolveLocalImagePath(block.src, workspacePath),
    [block.src, workspacePath]
  );

  const cachedUri = localPath ? imageDataUriCache.get(localPath) : undefined;
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(
    directUrl ?? cachedUri ?? null
  );
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    if (directUrl) {
      setResolvedSrc(directUrl);
      setLoadFailed(false);
      return;
    }
    if (!localPath) {
      setResolvedSrc(null);
      setLoadFailed(true);
      return;
    }
    const hit = imageDataUriCache.get(localPath);
    if (hit) {
      setResolvedSrc(hit);
      setLoadFailed(false);
      return;
    }
    if (!isTauriRuntime()) {
      setResolvedSrc(null);
      setLoadFailed(true);
      return;
    }

    let cancelled = false;
    setLoadFailed(false);
    readFileBase64(localPath)
      .then((b64) => {
        if (cancelled) return;
        const mime = inferImageMime(localPath);
        const dataUri = `data:${mime};base64,${b64}`;
        imageDataUriCache.set(localPath, dataUri);
        setResolvedSrc(dataUri);
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedSrc(null);
          setLoadFailed(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [directUrl, localPath]);

  const alignCls =
    block.align === "left"
      ? "items-start text-left"
      : block.align === "right"
      ? "items-end text-right"
      : "items-center text-center";

  return (
    <figure className={`my-3 flex flex-col ${alignCls}`}>
      {resolvedSrc && !loadFailed ? (
        <img
          src={resolvedSrc}
          alt={block.alt ?? block.caption ?? "文档图片"}
          onError={() => setLoadFailed(true)}
          style={{
            width: block.widthMm ? `${block.widthMm}mm` : undefined,
            maxWidth: "100%",
            height: "auto",
          }}
          className="rounded-sm border border-zinc-200/70 shadow-2xs object-contain"
        />
      ) : (
        <div
          style={{
            width: block.widthMm ? `${block.widthMm}mm` : "100%",
            maxWidth: "100%",
          }}
          className="px-4 py-6 rounded-lg border border-dashed border-zinc-300 bg-zinc-50/80 text-zinc-500 flex flex-col items-center justify-center gap-1.5 text-xs"
        >
          <ImageIcon className="w-5 h-5 text-zinc-400" />
          <span className="font-medium text-zinc-700">
            {block.alt || "图片占位符"}
          </span>
          <span className="text-[11px] text-zinc-400 break-all max-w-full">
            {localPath ?? block.src}
          </span>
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
  headingPrefix,
  workspacePath,
  allHeadings,
  prefixMap,
  onJumpToHeading,
  highlight,
}: {
  block: DocBlock;
  style: StyleProfile;
  headingPrefix?: string;
  workspacePath: string | null;
  allHeadings: HeadingBlock[];
  prefixMap: Map<string, string>;
  onJumpToHeading: (id: string) => void;
  highlight?: HighlightConfig;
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
      const prefix = headingPrefix ?? "";
      const displayText =
        prefix && !block.text.startsWith(prefix.trim())
          ? `${prefix}${block.text}`
          : block.text;
      return (
        <div style={specToCss(spec)}>
          {renderHighlightedText(displayText, highlight)}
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
          workspacePath={workspacePath}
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
                const prefix = prefixMap.get(h.id) ?? "";
                const label =
                  prefix && !h.text.startsWith(prefix.trim())
                    ? `${prefix}${h.text}`
                    : h.text;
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
  style: StyleProfile
) {
  return (
    <div
      style={getInlineDiffStyle(block, style)}
      className="bg-white/85 border border-indigo-200/60 rounded-lg px-3 py-2 whitespace-pre-wrap break-words"
    >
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

  const beginInlineEdit = (b: DocBlock) => {
    if (b.type === "title" || b.type === "subtitle" || b.type === "heading") {
      setEditingId(b.id);
      setEditDraft(b.text);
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
      if (item.type === "subtitle" || item.type === "heading") {
        return { ...item, text: editDraft };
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
      const fileName = picked.split(/[\\/]/).pop() ?? "图片";
      insertBlockAfterSelected({
        type: "image",
        id: uid("img"),
        src: picked,
        alt: fileName,
        caption: fileName.replace(/\.[^.]+$/, ""),
        widthMm: 120,
        align: "center",
      });
      return;
    }
    setManualImageOpen((v) => !v);
  };

  const handleConfirmManualImage = () => {
    const src = manualImageSrc.trim();
    if (!src) {
      showToast("info", "请输入图片路径或 URL / Data URI");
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

  const prefixMap = useMemo(() => {
    const map = new Map<string, string>();
    const counters: [number, number, number, number] = [0, 0, 0, 0];
    for (const b of activeBlocksForMeta) {
      if (b.type === "heading") {
        const idx = b.level - 1;
        counters[idx] += 1;
        for (let j = idx + 1; j < 4; j++) counters[j] = 0;
        map.set(b.id, formatHeadingNumber(b.level, counters, style.numbering));
      }
    }
    return map;
  }, [activeBlocksForMeta, style.numbering]);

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
        className={`relative group rounded-lg transition-all duration-150 px-2 -mx-2 ${
          isPulsed
            ? "ring-2 ring-indigo-500/80 bg-indigo-50/45 shadow-[0_0_0_4px_rgba(99,102,241,0.12)]"
            : isSelected
            ? "ring-1 ring-indigo-500/60 bg-indigo-50/[0.22] shadow-[0_0_0_3px_rgba(99,102,241,0.06)]"
            : "hover:ring-1 hover:ring-zinc-300/75 hover:bg-zinc-900/[0.015]"
        }`}
      >
        {/* Subtle hover AI cue when unselected */}
        {!isSelected && !isEditing && !pendingDiff && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              toggleBlockSelection(b.id, false);
              onFocusPromptForBlock?.(b.id);
            }}
            title="让 Agent 改写此区块"
            className="no-print opacity-0 group-hover:opacity-100 transition-opacity absolute -top-2.5 right-1 z-10 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-white/95 backdrop-blur-xs border border-zinc-200/85 shadow-2xs text-[10px] font-medium text-indigo-600 hover:bg-indigo-50/90 hover:border-indigo-200/80 cursor-pointer select-none"
          >
            <Sparkles className="w-2.5 h-2.5" />
            <span>AI</span>
          </button>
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
            headingPrefix={prefixMap.get(b.id)}
            workspacePath={workspacePath}
            allHeadings={allHeadings}
            prefixMap={prefixMap}
            onJumpToHeading={requestScrollToBlock}
            highlight={makeHighlight(b.id)}
          />
        )}
      </div>
    );
  };

  const renderDiffEntry = (entry: BlockDiffEntry) => {
    if (entry.kind === "unchanged" && entry.newBlock) {
      return renderInteractiveBlock(entry.newBlock);
    }

    const isAdd = entry.kind === "added";
    const isDel = entry.kind === "deleted";
    const isMod = entry.kind === "modified";
    const targetId = entry.newBlock?.id ?? entry.oldBlock?.id;
    const hasInlineDiff = Boolean(
      isMod && entry.inlineDiff && entry.inlineDiff.length > 0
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
            style
          )
        ) : (
          <>
            {(isDel || isMod) && entry.oldBlock && (
              <div className="opacity-75 line-through decoration-rose-400/80 bg-rose-50/75 border border-rose-200/45 rounded-lg px-2.5 py-1.5 mb-1.5">
                <BlockContent
                  block={entry.oldBlock}
                  style={style}
                  headingPrefix={prefixMap.get(entry.oldBlock.id)}
                  workspacePath={workspacePath}
                  allHeadings={allHeadings}
                  prefixMap={prefixMap}
                  onJumpToHeading={requestScrollToBlock}
                />
              </div>
            )}

            {(isAdd || isMod) && entry.newBlock && (
              <div className="bg-emerald-50/70 border border-emerald-200/50 rounded-lg px-2.5 py-1.5">
                <BlockContent
                  block={entry.newBlock}
                  style={style}
                  headingPrefix={prefixMap.get(entry.newBlock.id)}
                  workspacePath={workspacePath}
                  allHeadings={allHeadings}
                  prefixMap={prefixMap}
                  onJumpToHeading={requestScrollToBlock}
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
              placeholder="输入图片 URL、data:image/... 或相对路径..."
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
    </div>
  );
}
