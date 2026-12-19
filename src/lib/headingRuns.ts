import type { TextRun } from "../types/document";
import { InlineMathError } from "./inlineMath";
import { editTextRuns, hasAnyRunFormatting, mergeRuns, sliceTextRuns } from "./odxml/inlineRuns";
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

export function withHeadingText(heading: Heading, text: string): Heading {
  assertHeadingRuns(heading);
  if (text === heading.text) return heading;
  if (!heading.runs) return { ...heading, text };
  return withHeadingRuns(heading, editTextRuns(heading.runs, text));
}
