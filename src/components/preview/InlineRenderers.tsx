import { createElement, type ReactElement } from "react";
import { parseInlineMath, type MathNode } from "../../lib/inlineMath";
import {
  getHeadingDisplayPrefix,
  type HeadingDisplayMap,
} from "../../lib/style";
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
            ? "bg-[#BAE6FD] text-[#0F172A] ring-1 ring-[#2563EB]/45"
            : "bg-[#E0F2FE] text-[#0F172A]"
        }`}
      >
        {part}
      </mark>
    ) : (
      <span key={idx}>{part}</span>
    )
  );
}

// React's intrinsic JSX declarations do not cover MathML. Only emit known
// element names from the parsed expression, with literal tokens as text nodes.
function mathRow(nodes: MathNode[]): ReactElement {
  return createElement("mrow", null, ...nodes.map(mathElement));
}

function mathElement(node: MathNode): ReactElement {
  switch (node.kind) {
    case "literal": {
      if (node.value === " ") return createElement("mspace", { width: "0.25em" });
      const tag = /\p{N}/u.test(node.value) ? "mn" : /\p{L}/u.test(node.value) ? "mi" : "mo";
      return createElement(tag, null, node.value);
    }
    case "group":
      return mathRow(node.body);
    case "frac":
      return createElement("mfrac", null, mathRow(node.numerator), mathRow(node.denominator));
    case "radical":
      return node.degree
        ? createElement("mroot", null, mathRow(node.body), mathRow(node.degree))
        : createElement("msqrt", null, mathRow(node.body));
    case "script": {
      const base = mathElement(node.base);
      if (node.sub && node.sup) {
        return createElement("msubsup", null, base, mathRow(node.sub), mathRow(node.sup));
      }
      if (node.sub) return createElement("msub", null, base, mathRow(node.sub));
      if (node.sup) return createElement("msup", null, base, mathRow(node.sup));
      throw new Error("Missing subscript or superscript");
    }
  }
}

export function InlineEquation({ source }: { source: string }) {
  return createElement(
    "math",
    { display: "inline", "aria-label": source },
    mathRow(parseInlineMath(source))
  );
}

export function renderRuns(runs: TextRun[], hl?: HighlightConfig) {
  return runs.map((r, idx) => {
    if (r.math === "omml") return <InlineEquation key={idx} source={r.text} />;
    const cls = [
      r.code
        ? "bg-[#F1F5F9] text-[#0F172A] border border-[rgba(15,23,42,0.08)] px-1 py-[0.5px] rounded font-mono text-[0.88em]"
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
      className="whitespace-pre-wrap break-words"
    >
      {headingPrefix && <span>{headingPrefix}</span>}
      {spans.map((span, idx) => {
        if (span.kind === "del") {
          return (
            <del
              key={idx}
              className="bg-[#FDECEE] text-[#C2253A] line-through decoration-[#C2253A]/75 px-1 py-0.5 rounded-[4px] mx-0.5"
            >
              {span.text}
            </del>
          );
        }
        if (span.kind === "ins") {
          return (
            <ins
              key={idx}
              className="bg-[#E3F6EF] text-[#0E7A5F] no-underline font-medium px-1.5 py-0.5 rounded-[4px] mx-0.5"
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
