import type { TextRun } from "../../types/document";

function textRunEqual(a: TextRun, b: TextRun): boolean {
  if (a === b) return true;
  return (
    a.text === b.text &&
    a.math === b.math &&
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.underline) === Boolean(b.underline) &&
    Boolean(a.code) === Boolean(b.code) &&
    (a.color ?? undefined) === (b.color ?? undefined)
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
    // Formula boundaries are semantic, even between two adjacent equations.
    if (r.math !== undefined) {
      merged.push({ ...r });
      continue;
    }
    if (!r.text) continue;
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.math === undefined &&
      Boolean(prev.bold) === Boolean(r.bold) &&
      Boolean(prev.italic) === Boolean(r.italic) &&
      Boolean(prev.underline) === Boolean(r.underline) &&
      Boolean(prev.code) === Boolean(r.code) &&
      (prev.color ?? "") === (r.color ?? "")
    ) {
      prev.text += r.text;
    } else {
      const clean: TextRun = { text: r.text };
      if (r.bold) clean.bold = true;
      if (r.italic) clean.italic = true;
      if (r.underline) clean.underline = true;
      if (r.code) clean.code = true;
      if (r.color) clean.color = r.color;
      merged.push(clean);
    }
  }
  return merged;
}

export function hasAnyRunFormatting(runs: TextRun[]): boolean {
  return runs.some(
    (r) => r.math !== undefined || r.bold || r.italic || r.underline || r.code || Boolean(r.color)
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
