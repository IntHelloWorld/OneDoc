import {
  getHeadingDisplayPrefix,
  type HeadingDisplayMap,
} from "../../lib/styleCssMapper";
import type {
  DocBlock,
  InlineDiffSpan,
  TextRun,
} from "../../types/document";
import type { StyleProfile } from "../../types/style";
import {
  escapeRegExp,
  getInlineDiffStyle,
  type HighlightConfig,
} from "./previewHelpers";

export function renderHighlightedText(text: string, hl?: HighlightConfig) {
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

export function renderRuns(runs: TextRun[], hl?: HighlightConfig) {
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

export function renderInlineDiffSpans(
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
