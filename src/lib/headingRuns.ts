import type { TextRun } from "../types/document";
import { InlineMathError } from "./inlineMath";
import { hasAnyRunFormatting, mergeRuns, sliceTextRuns } from "./odxml/inlineRuns";
import type { Heading } from "./style/headingLayouts";

function plainText(runs: TextRun[]): string {
  if (runs.some((r) => r.math !== undefined)) {
    throw new InlineMathError("标题中不支持行内公式");
  }
  return runs.map((r) => r.text).join("");
}

/** Never let a stale formatting snapshot silently replace the title or its outline text. */
export function assertHeadingRuns(heading: Heading): void {
  const { runs, text } = heading;
  if (runs === undefined) return;
  if (
    !Array.isArray(runs) || !runs.length ||
    runs.some((r) => !r.text.length) || plainText(runs) !== text
  ) {
    throw new Error("标题文字与行内格式的内容不一致");
  }
}

/** A formatting edit owns the new text. Unstyled headings keep their compact representation. */
export function withHeadingRuns(heading: Heading, runs: TextRun[]): Heading {
  const text = plainText(runs);
  const merged = mergeRuns(runs);
  const next = { ...heading, text };
  if (hasAnyRunFormatting(merged)) next.runs = merged;
  else delete next.runs;
  return next;
}

/** Numbering may strip a handwritten prefix and supply a generated, unstyled one. */
export function headingRunsForDisplay(
  heading: Heading,
  cleanText: string,
  prefix = ""
): TextRun[] {
  assertHeadingRuns(heading);
  if (!heading.text.endsWith(cleanText)) {
    throw new Error("标题编号处理不能改写标题内容");
  }
  if (!heading.runs) return [{ text: prefix + cleanText }];
  const start = heading.text.length - cleanText.length;
  const runs = sliceTextRuns(heading.runs, start, heading.text.length);
  if (prefix) runs.unshift({ text: prefix });
  return runs;
}

export function withHeadingPrefix(heading: Heading, cleanText: string, prefix = ""): Heading {
  return withHeadingRuns(heading, headingRunsForDisplay(heading, cleanText, prefix));
}

interface HeadingEdit {
  caret: number;
  selection?: { start: number; end: number };
}

// Repeated characters can have different styles. Prefer the actual selected range
// or infer a single insertion/deletion from the caret after the input event.
function editBounds(old: string, text: string, edit?: HeadingEdit) {
  if (edit) {
    const { caret, selection } = edit;
    const suffix = text.length - caret;
    const end = old.length - suffix;
    const start = selection ? selection.start : Math.min(caret, end);
    if (
      (!selection || selection.end === end) &&
      start >= 0 && start <= Math.min(caret, end) && suffix >= 0 &&
      text.slice(0, start) === old.slice(0, start) &&
      text.slice(caret) === old.slice(end)
    ) {
      return { start, suffix };
    }
  }

  // Whole-label rewrites and composition updates may not match the caret.
  const limit = Math.min(old.length, text.length);
  let start = 0;
  while (start < limit && old[start] === text[start]) start++;
  let suffix = 0;
  while (suffix < limit - start && old[old.length - suffix - 1] === text[text.length - suffix - 1]) {
    suffix++;
  }
  return { start, suffix };
}

/**
 * A plain-text edit keeps both unchanged ends. A replacement takes the first
 * replaced character's style. Typing at a boundary continues the preceding run.
 */
export function withHeadingText(heading: Heading, text: string, edit?: HeadingEdit): Heading {
  assertHeadingRuns(heading);
  const { text: old, runs } = heading;
  if (text === old) return heading;
  if (!runs) return { ...heading, text };

  let { start, suffix } = editBounds(old, text, edit);
  // Different supplementary characters may share only part of a surrogate pair.
  if (start && /[\uD800-\uDBFF]/.test(old[start - 1])) start--;
  if (suffix && /[\uDC00-\uDFFF]/.test(old[old.length - suffix])) suffix--;

  const end = old.length - suffix;
  const next = sliceTextRuns(runs, 0, start);
  const insertion = text.slice(start, text.length - suffix);
  if (insertion) {
    const source = start === end && start > 0 ? start - 1 : start;
    const [style] = sliceTextRuns(runs, source, source + 1);
    next.push({ ...style, text: insertion });
  }
  return withHeadingRuns(heading, next.concat(sliceTextRuns(runs, end, old.length)));
}
