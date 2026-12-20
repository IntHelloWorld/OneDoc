import type { StudioDirectDraft } from "./studioCompare";
import type { StyleProfile } from "./style";

/** Addresses refer to the normalized, immutable Word session. */
export type SourceFormatTarget =
  | { kind: "body"; childIdx: number }
  | {
      kind: "headerFooter";
      sectionIndex: number;
      zone: "header" | "footer";
      variant: "default" | "first" | "even";
    };

export interface SourceFormatRequest {
  sessionId: string;
  target: SourceFormatTarget;
  paragraphIndex?: number;
  runIndex?: number;
}

/** A current rendered child needs both the native block and the exact
 * compiled input. The immutable source cannot identify edited positions. */
export interface DirectFormatRequest {
  sessionId: string;
  target: {
    kind: "direct";
    index: number;
    id: string;
    childIdx: number;
    baseHash: string;
    inputSha256: string;
    draft: StudioDirectDraft;
  };
  paragraphIndex?: never;
  runIndex?: number;
}

export interface SourceCellRef {
  row: number;
  column: number;
}

export interface SourceParagraphRef {
  index: number;
  excerpt: string;
  cellPath: SourceCellRef[];
}

export interface SourceRunRef {
  index: number;
  excerpt: string;
}

export type SourcePropertyKey =
  | "fontZh" | "fontEn" | "sizePt" | "bold" | "italic" | "color" | "align"
  | "firstLineIndentChars" | "firstLineIndent" | "leftIndent" | "rightIndent"
  | "hangingIndent" | "lineSpacingRule" | "lineSpacingValue"
  | "spaceBeforePt" | "spaceAfterPt" | "spaceBeforeLines" | "spaceAfterLines"
  | "keepWithNext" | "keepLines" | "pageBreakBefore" | "widowControl" | "snapToGrid"
  | "gridType" | "gridLinePitch" | "numId" | "ilvl" | "numFormat" | "numText";

export type SourceFormatOrigin =
  | "paragraph" | "run" | "paragraphStyle" | "characterStyle" | "numbering"
  | "docDefaults" | "section" | "tableStyle" | "theme";

export interface SourceFormatProperty {
  key: SourcePropertyKey;
  status: "known" | "mixed" | "unknown";
  raw?: string;
  unit?: "halfPoint" | "twip" | "hundredthChar" | "hundredthLine" | "line240" | "boolean";
  origin?: SourceFormatOrigin;
  styleId?: string;
  themeRef?: string;
  reason?: string;
}

export interface SourceFormatReport {
  effectiveProfile?: StyleProfile;
  part: string;
  sectionIndex: number;
  childIdx?: number;
  sharedSections: number[];
  locked: boolean;
  paragraphs: SourceParagraphRef[];
  paragraphIndex: number;
  runs: SourceRunRef[];
  runIndex?: number;
  properties: SourceFormatProperty[];
  warnings: string[];
}
