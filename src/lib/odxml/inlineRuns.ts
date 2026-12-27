import type { TextRun } from "../../types/document";
import { FIELD_SOURCE_ERROR, validOccurrenceId } from "../writingFields";
import { InlineMathError } from "../inlineMath";
import { runTypographyError, sameTypography } from "./runTypography";

export function assertRunFormatting(run: TextRun): void {
  for (const mark of [run.bold, run.italic]) {
    if (mark !== undefined && typeof mark !== "boolean") throw new Error("粗体和斜体须为布尔值");
  }
  if (run.fieldRef !== undefined && (!validOccurrenceId(run.fieldRef) || run.text !== "\ufffc" || run.math !== undefined)) {
    throw new Error(FIELD_SOURCE_ERROR);
  }
  if (run.typography !== undefined) {
    if (run.math !== undefined) throw new InlineMathError("行内公式不能带有文字排版设置");
    const error = runTypographyError(run.typography);
    if (error) throw new Error(error);
  }
  if (run.superscript === undefined) return;
  if (run.superscript !== true) throw new Error("上标须为 true，取消上标请移除 superscript 属性");
  if (run.math !== undefined) throw new InlineMathError("行内公式不能带有上标文字格式");
}

function sameRunMarks(a: TextRun, b: TextRun): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    Boolean(a.underline) === Boolean(b.underline) &&
    a.superscript === b.superscript &&
    Boolean(a.code) === Boolean(b.code) &&
    sameTypography(a.typography, b.typography)
  );
}

function textRunEqual(a: TextRun, b: TextRun): boolean {
  return a === b || (
    a.text === b.text && a.math === b.math && a.fieldRef === b.fieldRef &&
    a.color === b.color && sameRunMarks(a, b)
  );
}

export function runsListEqual(a: TextRun[], b: TextRun[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!textRunEqual(a[i], b[i])) return false;
  }
  return true;
}

export function mergeRuns(runs: TextRun[]): TextRun[] {
  const merged: TextRun[] = [];
  for (const r of runs) {
    assertRunFormatting(r);
    // Equations and field references are indivisible, including adjacent identical marks.
    if (r.math !== undefined || r.fieldRef !== undefined) {
      merged.push({ ...r });
      continue;
    }
    if (!r.text) continue;
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.math === undefined && prev.fieldRef === undefined &&
      sameRunMarks(prev, r) &&
      (prev.color ?? "") === (r.color ?? "")
    ) {
      prev.text += r.text;
    } else {
      const clean: TextRun = { text: r.text };
      if (r.bold !== undefined) clean.bold = r.bold;
      if (r.italic !== undefined) clean.italic = r.italic;
      if (r.underline) clean.underline = true;
      if (r.superscript) clean.superscript = true;
      if (r.code) clean.code = true;
      if (r.color) clean.color = r.color;
      if (r.typography) clean.typography = { ...r.typography };
      merged.push(clean);
    }
  }
  return merged;
}

export function hasAnyRunFormatting(runs: TextRun[]): boolean {
  return runs.some(
    (r) => r.math !== undefined || r.fieldRef !== undefined || r.bold !== undefined || r.italic !== undefined || r.underline ||
      r.superscript || r.code || Boolean(r.color) || r.typography !== undefined
  );
}

/** Slice literal text while preserving the local styling of intersecting runs. */
export function sliceTextRuns(runs: TextRun[], start: number, end: number): TextRun[] {
  const result: TextRun[] = [];
  let offset = 0;
  for (const run of runs) {
    if (offset >= end) break;
    const next = offset + run.text.length;
    if (next > start) {
      if (run.math !== undefined) {
        throw new Error("不能按文字位置切分行内公式");
      }
      const text = run.text.slice(Math.max(start - offset, 0), end - offset);
      if (text) result.push({ ...run, text });
    }
    offset = next;
  }
  return result;
}

interface RunEdit {
  caret: number;
  selection?: { start: number; end: number };
}

// Repeated characters can have different styles. Prefer the actual selected range
// or infer a single insertion/deletion from the caret after the input event.
function editBounds(old: string, text: string, edit?: RunEdit) {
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

  // Full replacements and composition updates may not match the caret.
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
export function editTextRuns(runs: TextRun[], text: string, edit?: RunEdit): TextRun[] {
  const old = runs.map(run => run.text).join("");
  if (text === old) return runs;
  if (!text || !hasAnyRunFormatting(runs)) return [{ text }];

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
    // A boundary can supply marks but never an occurrence identity.
    const { fieldRef: _omit, ...marks } = { ...style };
    next.push({ ...marks, text: insertion });
  }
  return mergeRuns(next.concat(sliceTextRuns(runs, end, old.length)));
}
