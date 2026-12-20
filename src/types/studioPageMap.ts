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

export interface StudioWordOwner {
  blockId: string;
  childIndex: number;
  zone: "source" | "editable" | "prefix" | "suffix";
  paragraphStart: number;
  paragraphEnd: number;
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
