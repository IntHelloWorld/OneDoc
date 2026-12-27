import type { ParagraphArtwork } from "./artwork";
import type {
  DocStyleOverrides,
  DotxTemplateEntry,
  MultiBodySession,
  StyleProfile,
} from "./style";

/** Explicit Word character overrides. Omitted fields inherit from the role. */
export interface RunTypography {
  ascii?: string;
  hAnsi?: string;
  eastAsia?: string;
  hint?: "eastAsia" | "default";
  sizeHalfPt?: number;
  spacingTwips?: number;
  snapToGrid?: boolean;
  highlight?: "none";
  /** Omission follows ordinary emphasis. Inherit leaves this script to Word. */
  boldCs?: "on" | "off" | "inherit";
  italicCs?: "on" | "off" | "inherit";
}

export interface TextRun {
  /** A single U+FFFC in a guarded writing copy, resolved only for output. */
  fieldRef?: string;
  text: string;
  /** A standalone, unstyled inline equation. text is its editable linear expression. */
  math?: "omml";
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Raised ordinary text. Omit the mark to restore the baseline. */
  superscript?: true;
  code?: boolean;
  color?: string;
  typography?: RunTypography;
}

/** Zero-based logical rows, header included. A boundary equal to the row count means append at the end. */
export interface RepeatRowRule {
  blockId: string;
  patternRow: number;
  beforeRow: number;
  occurrenceIds: string[];
}

/** Additional row values are scoped to one instance of an approved pattern. */
export interface RepeatRow {
  id: string;
  values: Record<string, string>;
}

export type RepeatRowChange =
  | { type: "append"; blockId: string }
  | { type: "value"; blockId: string; rowId: string; key: string; value: string };

/** Sparse exceptions to the dense table text and run matrices, in row-major order. */
export interface TableGrid {
  /** Ordered writer instances. The fixed grid itself stays unchanged. */
  repeatRows?: RepeatRow[];
  /** Explicit reference to a named table layout in the effective style. */
  layoutRef?: string;
  rows?: TableGridRow[];
  cells?: TableGridCell[];
}

export interface TableGridRow {
  /** Logical row, zero-based and including the header when present. */
  row: number;
  before?: number;
  after?: number;
}

export interface TableGridCell {
  /** Top-left origin. All omitted and covered slots hold "" and, if rich, []. */
  row: number;
  col: number;
  colSpan?: number;
  rowSpan?: number;
  /** Each LF in this cell separates two physical paragraphs. */
  paragraphs?: true;
}

/** Fractions removed from the source raster, in units of 1/65536. */
export interface PictureCrop {
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
}

export interface PictureAnchor {
  xEmu: number;
  yEmu: number;
  horizontal: "column" | "margin" | "page";
  vertical: "paragraph" | "margin" | "page";
  wrap: "topAndBottom" | "none";
  zIndex: number;
  allowOverlap?: boolean;
  behindText?: boolean;
}

/** Explicit display extent after crop. Without an anchor, the drawing is inline. */
export interface PictureLayout {
  widthEmu: number;
  heightEmu: number;
  crop?: PictureCrop;
  grayscale?: boolean;
  bilevel?: boolean;
  fill?: string;
  anchor?: PictureAnchor;
  legacyVml?: boolean;
  snapToGrid?: boolean;
  paragraphLayoutRef?: string;
  /** Literal text following the anchor in its host paragraph. */
  text?: string;
}

export type DocBlock =
  | { type: "title"; id: string; text: string }
  | { type: "subtitle"; id: string; text: string }
  | {
      type: "heading";
      id: string;
      level: 1 | 2 | 3 | 4;
      text: string;
      /** Optional styled title runs. Their text concatenates to text without the numbering prefix. */
      runs?: TextRun[];
      numPrefix?: string;
      numbered?: boolean;
      layoutRef?: string;
    }
  | {
      type: "paragraph";
      id: string;
      runs: TextRun[];
      /** A standalone inline display or wrapping shapes before this paragraph's text. */
      artwork?: ParagraphArtwork;
      indent?: boolean;
      align?: "left" | "center" | "right" | "justify";
      layoutRef?: string;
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
      grid?: TableGrid;
    }
  | {
      type: "image";
      id: string;
      src: string;
      alt?: string;
      caption?: string;
      widthMm?: number;
      layout?: PictureLayout;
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
  | { type: "page_break"; id: string; layoutRef?: string };

export interface DocDocument {
  id: string;
  title: string;
  styleProfileId: string;
  blocks: DocBlock[];
  fields?: Record<string, string>;
  updatedAt: string;
}

/** Only a native insertion can replace the empty draft ID with an instance identity. */
export interface MultiBodyGap {
  ownerId: string;
  anchorId: string;
  side: "before" | "after";
}

export type MultiBodyOperation =
  | { kind: "replace"; ownerId: string; before: DocBlock; after: DocBlock }
  | ({ kind: "insert"; block: DocBlock } & MultiBodyGap)
  | { kind: "remove"; ownerId: string; before: DocBlock }
  | ({ kind: "move"; before: DocBlock } & MultiBodyGap)
  | { kind: "field"; fieldKey: string; before?: string; after?: string }
  | { kind: "title"; before: string; after: string }
  | { kind: "source"; ownerId: string; xml: string };

export interface MultiBodyPending {
  token: string;
  summary: string;
  document: DocDocument;
  assets: Record<string, string>;
  units: {
    id: string;
    kind: string;
    ownerId?: string;
    blockIds: string[];
    fieldKey?: string;
  }[];
}

export interface FieldCacheHints {
  headingPages: Record<string, number>;
  totalPages?: number;
  converged: boolean;
}

export interface InlineDiffSpan {
  kind: "equal" | "del" | "ins";
  text: string;
}

export type BlockDiffKind =
  | "unchanged"
  | "added"
  | "modified"
  | "deleted"
  | "numbering_batch";

export interface HeadingRenumberChange {
  blockId: string;
  level?: 1 | 2 | 3 | 4;
  oldPrefix: string;
  newPrefix: string;
  text: string;
}

export interface HeadingRenumberDiffSummary {
  count: number;
  changes: HeadingRenumberChange[];
}

export interface BlockDiffEntry {
  key: string;
  kind: BlockDiffKind;
  oldBlock?: DocBlock;
  newBlock?: DocBlock;
  inlineDiff?: InlineDiffSpan[];
  /** Present on kind === "numbering_batch" summary entries */
  numberingFolded?: HeadingRenumberDiffSummary;
  /** Internal link from an unchanged-position heading back to its folding batch entry */
  foldedByBatchKey?: string;
  /** Proposed heading block to apply when its folding batch entry is accepted */
  proposedNumberedBlock?: DocBlock;
}

export interface OdManifest {
  format: "onedoc-document" | string;
  schemaVersion: number;
  requiredCapabilities?: string[];
  docId: string;
  title: string;
  templateId: string;
  templateName: string;
  templateHash: string;
  updatedAt: string;
}

export interface OdPackagePayload {
  multiBody?: MultiBodySession;
  diskRevision?: string;
  path: string;
  manifest: OdManifest;
  document: DocDocument;
  docXml: string;
  templateSnapshot: StyleProfile;
  docOverrides: DocStyleOverrides;
  assets: Record<string, string>;
  nativeTemplate?: DotxTemplateEntry;
  warnings: string[];
  error?: string;
}

export interface OdSaveResult {
  diskRevision?: string;
  writingTemplate?: DotxTemplateEntry;
  path: string;
  manifest: OdManifest;
  docXml: string;
  document: DocDocument;
  assets: Record<string, string>;
  assetsWritten: number;
  assetsRemoved: number;
  warnings: string[];
}

export type XmlNormalizeWarningKind =
  | "stripped-attribute"
  | "stripped-tag"
  | "auto-id"
  | "duplicate-id"
  | "unresolved-table-layout"
  | "auto-num-prefix"
  | "ambiguous-num-prefix"
  | "unescaped-ampersand"
  | "syntax-recovered"
  | "unknown-tag";

export interface XmlNormalizeWarning {
  kind: XmlNormalizeWarningKind | string;
  message: string;
  line?: number;
  blockId?: string;
  detail?: string;
}

export interface VirtualSectionInfo {
  sectionId: string;
  level: 0 | 1 | 2 | 3 | 4;
  numPrefix?: string;
  title: string;
  displayTitle: string;
  startLine: number;
  endLine: number;
  blockCount: number;
  charCount: number;
  blockIds: string[];
}

export interface PendingDiff {
  id: string;
  /** One indivisible decision. Authority stays in the Store's private replay record. */
  writingBatch?: true;
  /** Bound to the exact live revision of a protected writing document. */
  writingRevision?: string;
  proposedTitle?: string;
  summary: string;
  baseBlocks: DocBlock[];
  proposedBlocks: DocBlock[];
  proposedFields?: Record<string, string>;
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

export interface PdfExportResult {
  ok: boolean;
  outputPath?: string;
  engine?: string;
  fallbackPrint?: boolean;
  message: string;
}

export type FontMatchStatus = "exact" | "alias" | "missing";

export interface FontCheckResult {
  font: string;
  installed: boolean;
  status: FontMatchStatus;
  resolvedFamily?: string;
  matchedFile?: string;
}

export interface RecoveryDraft {
  diskRevision?: string;
  path?: string;
  docId: string;
  xml: string;
  savedAt: string;
  baseUpdatedAt?: string;
  editRevision?: number;
}

export type RenderEngineKind = "word" | "wps" | "libreOffice";

export type RenderEnginePreference = "auto" | RenderEngineKind;

export type RenderMarkupMode = "final" | "all";

export type RenderFieldsMode = "none" | "toc";

export type RenderStage =
  | "queued"
  | "compiling"
  | "checkingCache"
  | "rendering"
  | "completed"
  | "cancelled"
  | "failed";

export interface DetectedRenderEngine {
  kind: RenderEngineKind;
  displayName: string;
  version?: string;
  isTruthGrade: boolean;
  isDefaultDocxHost: boolean;
}

export interface RenderEnginesStatus {
  available: boolean;
  activeEngine?: DetectedRenderEngine;
  engines: DetectedRenderEngine[];
  truthPreviewSupported: boolean;
  circuitBroken: boolean;
  circuitReason?: string;
  fallbackHint?: string;
}

export interface RenderDocxPdfRequest {
  docKey: string;
  requestId?: number;
  docxPath?: string;
  doc?: DocDocument;
  style?: StyleProfile;
  workspaceRoot?: string;
  odPath?: string;
  nativeTemplateId?: string;
  nativeShellHash?: string;
  nativeTemplateRevision?: string;
  headingNumberingMode?: string;
  markup?: RenderMarkupMode;
  fields?: RenderFieldsMode;
  engine?: RenderEngineKind;
  timeoutMs?: number;
}

export interface RenderDocxPdfResult {
  ok: boolean;
  pdfPath?: string;
  cached: boolean;
  engine?: RenderEngineKind;
  engineVersion?: string;
  pages?: number;
  durationMs: number;
  cancelled?: boolean;
  superseded?: boolean;
  degradedToApprox?: boolean;
  needsUserOpenInWord?: boolean;
  requestId?: number;
  error?: string;
}

export interface CancelRenderResult {
  docKey: string;
  cancelledQueued: boolean;
  cancelledActive: boolean;
  requestId?: number;
}

export interface RenderProgressEvent {
  docKey: string;
  requestId?: number;
  instanceId: number;
  stage: RenderStage;
  engine?: RenderEngineKind;
  cached?: boolean;
  durationMs?: number;
  message?: string;
}
