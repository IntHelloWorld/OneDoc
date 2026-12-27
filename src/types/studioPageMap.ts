import type { HeaderFooterConfig, PageSetup, PicturePlacementStyle, TemplateHeaderFooterLockInfo } from "./style";
import type { DocBlock, RepeatRowRule } from "./document";
import type { TableLayout } from "./layouts";

/** CPs are half-open offsets in a Word story. They are never JavaScript
 * string indices. Measurements use physical points from the displayed page's
 * top left, after applying the PDF crop, rotation and user unit. */
export interface Point {
  x: number;
  y: number;
}

export interface PageRect extends Point {
  width: number;
  height: number;
}

export type WordMarkKind = "paragraph" | "empty" | "cell" | "line" | "page" | "section"
  | "before" | "tab" | "space";

/** One top-level paragraph, table, picture anchor or structural boundary.
 * Ordinals count unsupported members too. A missing ordinal is a barrier. */
export interface StudioWordUnit {
  ordinal: number;
  kind: "paragraph" | "table" | "picture" | "boundary";
  pictureCount: number;
  /** A single compiler-generated spacing CP before the next verified member. */
  trailingSpacer?: true;
  /** Generated UTF-16 prefix. This paragraph has whole-unit authority only. */
  generatedPrefix?: number;
}

export interface StudioWordOwner {
  blockId: string;
  childIndex: number;
  zone: "source" | "editable" | "prefix" | "suffix";
  paragraphStart: number;
  paragraphEnd: number;
  /** Structural membership only. This never grants a character offset. */
  unit?: StudioWordUnit;
  marks: { kind: WordMarkKind; position: number }[];
}

export interface WordSpan {
  story: number;
  start: number;
  end: number;
  owner?: StudioWordOwner;
}

export interface StudioWordText extends PageRect, WordSpan {
  text: string;
  /** Non-linear ranges require explicit UTF-16 to CP correspondence. */
  positions?: number[];
}

export interface StudioWordLine extends StudioWordText {
  lineType: number;
  rectangle: number;
}

export interface StudioWordCell extends StudioWordText {
  table: number;
  cell: number;
  row: number;
  col: number;
  span: number;
  rowSpan: number;
}

export interface StudioWordPicture extends PageRect, WordSpan {
  kind: "inline" | "floating";
  centered: boolean;
}

export interface StudioWordMapPage {
  pageNumber: number;
  lines: StudioWordLine[];
  cells: StudioWordCell[];
  pictures: StudioWordPicture[];
}

export interface StudioWordLayout {
  pageCount: number;
  pages: StudioWordMapPage[];
}

export interface PrintedGlyph extends PageRect {
  text: string;
}

export interface PrintedPage {
  width: number;
  height: number;
  glyphs: PrintedGlyph[];
  objects: (PageRect & { kind: "image" | "path" })[];
}

/** The native session owns the baseline and stable IDs. Content always
 * describes the validated master used for this particular Word print. */
export interface StudioPageSettings {
  page: PageSetup;
  headerFooter: HeaderFooterConfig;
  headerFooterLock: TemplateHeaderFooterLockInfo;
  priorContents: Record<string, string[]>;
  printedLabels: Record<string,string>;
  nativeLevels?: number[];
  nativePrefixes?: Record<string, string>;
}

export interface StudioOwner {
  id: string;
  fixed: boolean;
  blockIds: string[];
}

export interface StudioDirectContent {
  nativeFixed?: boolean;
  owners?: StudioOwner[];
  tableLayouts?: TableLayout[];
  exampleIds?: string[];
  settings?: StudioPageSettings;
  form?: StudioFieldForm;
  baseHash: string;
  blocks: DocBlock[];
  protection?: {
    prefixIds: string[];
    suffixIds: string[];
    editableFieldKeys: string[];
  };
}

export interface StudioFieldDefinition {
  key: string;
  label: string;
  initial?: string;
}

export interface StudioFieldCell {
  row: number;
  col: number;
}

/** UTF-16 proof offsets within one host. Equal offsets indicate an insertion. */
export interface StudioFieldOccurrence {
  occurrenceId: string;
  key: string;
  blockId: string;
  cell?: StudioFieldCell;
  start: number;
  end: number;
}

export interface StudioFieldForm {
  repeatRows?: RepeatRowRule[];
  definitions: StudioFieldDefinition[];
  occurrences: StudioFieldOccurrence[];
}

export type FixedEdge = "prefix" | "suffix";
export type ExampleAction = "mark" | "restore" | "neutral" | "remove";
export type StudioDirectOperation =
  | { type: "applyRange"; receipt: string }
  | ({ type: "setRepeatRow"; index: number; id: string } & Omit<RepeatRowRule, "blockId">)
  | { type: "clearRepeatRow"; index: number; id: string }
  | { type: "setExamples"; action: ExampleAction; index: number; id: string; ids: string[]; unbindIds: string[]; unlockIds: string[] }
  | { type: "setPage"; page: PageSetup; headerFooter: HeaderFooterConfig }
  | { type: "layout"; index: number; id: string; insert: boolean; block?: Extract<DocBlock, { type: "section_break" | "toc" | "page_break" }> }
  | { type: "numberHeading"; index: number; id: string; enabled: boolean; migration?: { before: string; after: string } }
  | { type: "assignRole"; index: number; id: string; role: "body" | "h1" | "h2" | "h3" | "h4" }
  | { type: "placePicture"; index: number; id: string; placement: PicturePlacementStyle }
  | { type: "setFixed"; edge: FixedEdge; index: number; id: string; ids: string[] }
  | { type: "update"; index: number; id: string; block: DocBlock }
  | { type: "bind"; index: number; id: string; occurrence: StudioFieldOccurrence; expected: string; definition?: StudioFieldDefinition }
  | { type: "editField"; index: number; id: string; occurrenceId: string; definition: StudioFieldDefinition }
  | { type: "unbind"; index: number; id: string; occurrenceId: string }
  | { type: "remove"; index: number; id: string; unbindIds?: string[] }
  | { type: "insert"; index: number; id: string; side: "before" | "after"; block: DocBlock }
  | { type: "first"; block: DocBlock };

export interface StudioDirectChanges {
  sourceRange?: string;
  /** Supplied only for multiple native writing regions, checked against the receipt. */
  sourceRegionCount?: number;
  baseHash: string;
  operations: StudioDirectOperation[];
}
