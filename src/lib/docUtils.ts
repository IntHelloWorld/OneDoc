import type {
  DocBlock,
  DocDocument,
  HeadingRenumberChange,
  PendingDiff,
} from "../types/document";
import type { StyleProfile } from "../types/style";
import type { FileKind } from "../types/workspace";

export interface PdfPageSection {
  pageNum: number;
  text: string;
}

const PDF_PAGE_MARKER_RE = /^---\s*第\s*(\d+)\s*页\s*---\s*$/;

export function isEditableDocumentKind(kind: FileKind | "welcome"): boolean {
  return kind === "od" || kind === "md" || kind === "txt";
}

export function isPlainTextJsonFile(
  kind: FileKind | "welcome",
  fileName: string
): boolean {
  return kind === "txt" && fileName.trim().toLowerCase().endsWith(".json");
}

export function isNonSemanticDocument(
  kind: FileKind | "welcome",
  fileName: string
): boolean {
  return (
    isPlainTextJsonFile(kind, fileName) || kind === "docx" || kind === "pdf"
  );
}

/**
 * Collect all block IDs from the active document and any pending diff baseline/proposed
 * snapshots so newly allocated block IDs never collide with previously seen IDs.
 */
export function collectBaselineBlockIds(
  doc: DocDocument,
  pendingDiff: PendingDiff | null
): Set<string> {
  const ids = new Set<string>();
  for (const b of doc.blocks) {
    if (b.id) ids.add(b.id);
  }
  if (pendingDiff) {
    for (const b of pendingDiff.baseBlocks) {
      if (b.id) ids.add(b.id);
    }
    for (const b of pendingDiff.proposedBlocks) {
      if (b.id) ids.add(b.id);
    }
  }
  return ids;
}

/**
 * Diff two block arrays by heading ID and return headings whose `numPrefix` changed.
 */
export function extractHeadingRenumberChanges(
  before: DocBlock[],
  after: DocBlock[]
): HeadingRenumberChange[] {
  const beforeMap = new Map<string, Extract<DocBlock, { type: "heading" }>>();
  for (const b of before) {
    if (b.type === "heading") beforeMap.set(b.id, b);
  }
  const changes: HeadingRenumberChange[] = [];
  for (const b of after) {
    if (b.type !== "heading") continue;
    const prev = beforeMap.get(b.id);
    if (!prev) continue;
    const oldPrefix = prev.numPrefix ?? "";
    const newPrefix = b.numPrefix ?? "";
    if (oldPrefix !== newPrefix) {
      changes.push({
        blockId: b.id,
        level: b.level,
        oldPrefix,
        newPrefix,
        text: b.text,
      });
    }
  }
  return changes;
}

/**
 * Collect the ordered deduplicated list of Chinese and English font names declared
 * across all typography roles of a `StyleProfile`.
 */
export function collectStyleFontList(style: StyleProfile): string[] {
  const seen = new Set<string>();
  const fonts: string[] = [];
  for (const spec of Object.values(style.typography)) {
    for (const f of [spec.fontZh, spec.fontEn]) {
      const clean = f?.trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        fonts.push(clean);
      }
    }
  }
  return fonts;
}

export function parsePdfPages(rawText: string): PdfPageSection[] {
  const normalized = rawText.replace(/\r\n/g, "\n");
  if (!normalized.trim()) return [];

  const lines = normalized.split("\n");
  const pages: PdfPageSection[] = [];
  let currentPageNum = 1;
  let buffer: string[] = [];
  let sawMarker = false;

  for (const line of lines) {
    const m = line.trim().match(PDF_PAGE_MARKER_RE);
    if (m) {
      if (sawMarker || buffer.some((l) => l.trim().length > 0)) {
        pages.push({
          pageNum: currentPageNum,
          text: buffer.join("\n").trim(),
        });
      }
      sawMarker = true;
      currentPageNum = Number(m[1]) || pages.length + 1;
      buffer = [];
    } else {
      buffer.push(line);
    }
  }

  if (sawMarker || buffer.some((l) => l.trim().length > 0)) {
    pages.push({
      pageNum: currentPageNum,
      text: buffer.join("\n").trim(),
    });
  }

  return pages;
}

export function pdfTextToDocument(
  rawText: string,
  fileName: string,
  styleProfileId: string,
  docId?: string
): DocDocument {
  const baseName = fileName.replace(/\.pdf$/i, "") || "导入PDF文档";
  const pages = parsePdfPages(rawText);
  const blocks: DocBlock[] = [
    {
      type: "title",
      id: `pdf-title-${Date.now().toString(36)}`,
      text: baseName,
    },
  ];

  let pSeq = 0;
  for (const page of pages) {
    const rawParas = page.text
      .split(/\n{2,}/)
      .map((chunk) => chunk.replace(/\s*\n\s*/g, " ").trim())
      .filter((chunk) => chunk.length > 0);

    const paragraphs =
      rawParas.length > 0
        ? rawParas
        : page.text
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean);

    for (const para of paragraphs) {
      pSeq += 1;
      blocks.push({
        type: "paragraph",
        id: `pdf-p-${pSeq}`,
        runs: [{ text: para }],
      });
    }
  }

  if (blocks.length === 1) {
    blocks.push({
      type: "paragraph",
      id: "pdf-p-empty",
      runs: [{ text: rawText.trim() || "（未能从 PDF 提取到文本段落）" }],
    });
  }

  return {
    id: docId ?? `doc-pdf-${Date.now().toString(36)}`,
    title: baseName,
    styleProfileId,
    updatedAt: new Date().toISOString(),
    blocks,
  };
}
