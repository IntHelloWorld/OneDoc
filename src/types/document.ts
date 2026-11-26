export interface TextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  code?: boolean;
  color?: string;
}

export type DocBlock =
  | { type: "title"; id: string; text: string }
  | { type: "subtitle"; id: string; text: string }
  | { type: "heading"; id: string; level: 1 | 2 | 3 | 4; text: string }
  | {
      type: "paragraph";
      id: string;
      runs: TextRun[];
      indent?: boolean;
      align?: "left" | "center" | "right" | "justify";
    }
  | { type: "list"; id: string; ordered: boolean; items: TextRun[][] }
  | {
      type: "quote";
      id: string;
      title?: string;
      text: string;
      variant?: "note" | "warning" | "tip";
    }
  | { type: "code_block"; id: string; language?: string; code: string }
  | {
      type: "table";
      id: string;
      caption?: string;
      headers: string[];
      rows: string[][];
      colWidths?: number[];
      colAligns?: ("left" | "center" | "right")[];
      headerRuns?: TextRun[][];
      rowRuns?: TextRun[][][];
    }
  | {
      type: "image";
      id: string;
      src: string;
      alt?: string;
      caption?: string;
      widthMm?: number;
      align?: "left" | "center" | "right";
    }
  | {
      type: "toc";
      id: string;
      title?: string;
      maxLevel?: 1 | 2 | 3 | 4;
    }
  | {
      type: "section_break";
      id: string;
      breakType?: "nextPage" | "continuous" | "evenPage" | "oddPage";
      orientation?: "portrait" | "landscape";
      pageNumberStyle?: "decimal" | "lowerRoman" | "upperRoman" | "none";
      pageNumberStart?: number;
      differentFirstPage?: boolean;
      headerText?: string;
      footerText?: string;
      label?: string;
    }
  | { type: "divider"; id: string; style?: "solid" | "double_red" }
  | { type: "page_break"; id: string };

export interface DocDocument {
  id: string;
  title: string;
  styleProfileId: string;
  blocks: DocBlock[];
  updatedAt: string;
}

export interface InlineDiffSpan {
  kind: "equal" | "del" | "ins";
  text: string;
}

export type BlockDiffKind = "unchanged" | "added" | "modified" | "deleted";

export interface BlockDiffEntry {
  key: string;
  kind: BlockDiffKind;
  oldBlock?: DocBlock;
  newBlock?: DocBlock;
  inlineDiff?: InlineDiffSpan[];
}

export interface PendingDiff {
  id: string;
  summary: string;
  baseBlocks: DocBlock[];
  proposedBlocks: DocBlock[];
  entries: BlockDiffEntry[];
}

export type LintSeverity = "error" | "warning" | "info";

export interface LintIssue {
  id: string;
  severity: LintSeverity;
  rule: string;
  message: string;
  blockId?: string;
  autoFixable?: boolean;
  suggestion?: string;
}

export interface LintReport {
  score: number;
  issues: LintIssue[];
  checkedAt: string;
  summary: {
    errors: number;
    warnings: number;
    infos: number;
  };
}

export interface DocxParagraphInfo {
  index: number;
  text: string;
  styleId?: string;
  inTable: boolean;
  hasDrawing: boolean;
}

export type DocxPatchOperation =
  | {
      op: "replace_paragraph";
      paragraphIndex: number;
      newText: string;
      asTrackChange?: boolean;
    }
  | {
      op: "find_replace";
      find: string;
      replace: string;
      occurrence?: number;
      asTrackChange?: boolean;
    }
  | {
      op: "insert_after";
      paragraphIndex: number;
      text: string;
      styleId?: string;
      asTrackChange?: boolean;
    }
  | {
      op: "delete_paragraph";
      paragraphIndex: number;
      asTrackChange?: boolean;
    }
  | {
      op: "add_comment";
      paragraphIndex: number;
      targetText?: string;
      comment: string;
      author?: string;
    };

export interface DocxPatchResult {
  outputPath: string;
  appliedCount: number;
  trackChangesCount: number;
  commentsAdded: number;
  warnings: string[];
}

export interface PdfExportResult {
  ok: boolean;
  outputPath?: string;
  engine?: string;
  fallbackPrint?: boolean;
  message: string;
}

export interface FontCheckResult {
  font: string;
  installed: boolean;
  matchedFile?: string;
}
