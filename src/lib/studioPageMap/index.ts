import type {
  PageRect, PrintedPage, StudioWordCell, StudioWordMapPage, StudioWordPicture,
  StudioWordText, WordMarkKind,
} from "../../types/studioPageMap";
import { fragment, middle, onPage, origin, owns, type PageFragment, type TargetMap } from "./targets";
import { GlyphResolver } from "./text";

function gap(cp: number, text: ReadonlyMap<number, PageFragment>, blockId: string) {
  const left = text.get(cp-1);
  const right = text.get(cp+1);
  if (!left || !right || left.end !== cp || left.owner.blockId !== blockId
      || right.owner.blockId !== blockId || left.cell?.cell !== right.cell?.cell) return;
  const x = left.x + left.width;
  const width = right.x - x;
  const y = Math.max(left.y, right.y);
  const height = Math.min(left.y+left.height, right.y+right.height)-y;
  if (height >= 6 && width > 1 && width <= Math.min(left.height,right.height)) return { x, y, width, height };
}

// A missing logical token is not sufficient evidence of a blank. A field
// result, drawing or unmatched glyph can occupy the apparent gap.
function clearGap(box: PageRect, page: PrintedPage) {
  const overlaps = (other: PageRect) =>
    Math.min(box.x + box.width, other.x + other.width) - Math.max(box.x, other.x) > 1e-6
    && Math.min(box.y + box.height, other.y + other.height) - Math.max(box.y, other.y) > 1e-6;
  return !page.glyphs.some(overlaps) && !page.objects.some(overlaps);
}

function markBox(
  range: StudioWordText, kind: WordMarkKind, position: number, text: ReadonlyMap<number, PageFragment>,
) {
  if (kind === "space") return gap(position, text, range.owner!.blockId);
  const prior = text.get(position-1);
  const adjoining = prior && prior.owner.blockId === range.owner!.blockId
    && Math.abs(middle(prior).y - middle(range).y) < range.height*.7+2;
  const center = adjoining ? middle(prior).y : middle(range).y;
  let x = adjoining ? prior.x+prior.width : range.x;
  if (kind === "before") x = range.x-8;
  if (kind === "cell") x = Math.max(range.x+1, Math.min(range.x+range.width-8,x));
  return { x, y: center-5, width: 7, height: 10 };
}

function structure(
  range: StudioWordText, text: ReadonlyMap<number,PageFragment>, page: PrintedPage,
  result: PageFragment[], cell?: StudioWordCell,
) {
  if (!owns(range)) return;
  for (const { kind, position } of range.owner.marks) {
    if (!Number.isSafeInteger(position) || position < range.start || position >= range.end) continue;
    const box = markBox(range, kind, position, text);
    if (!box || box.x < 0 || box.y < 0 || box.x+box.width > page.width || box.y+box.height > page.height) continue;
    const item = fragment("mark",range,box);
    item.start = position;
    item.end = position+1;
    item.mark = kind;
    if (cell) item.cell = origin(cell);
    // Structural hints have reverse identities but no invisible click area.
    // Spaces have two independent glyphs and an isolated logical space.
    if (kind !== "space") item.hint = true;
    else {
      const cp = range.positions;
      const offset = position - range.start;
      // A continuous line can identify a mark even when an earlier field
      // changes CP counts. It cannot establish an editable block offset.
      if (cp && (cp.length !== range.text.length ||
        !cp.every((n, i) => n === range.start + i))) continue;
      if (range.text[offset] !== " " || !range.text[offset-1]?.trim()
        || !range.text[offset+1]?.trim() || !clearGap(box,page)) continue;
      if (!cp && range.owner.unit?.generatedPrefix === undefined) {
        const start = position-range.owner.paragraphStart;
        item.utf16 = { start, end: start+1 };
      }
    }
    result.push(item);
  }
}

function distance(a: PageRect, b: PageRect) {
  return Math.max(Math.abs(a.x-b.x), Math.abs(a.y-b.y),
    Math.abs(a.x+a.width-b.x-b.width), Math.abs(a.y+a.height-b.y-b.height));
}

function pictures(rows: StudioWordPicture[], page: PrintedPage) {
  const claims = new Map<PageRect,PageFragment | undefined>();
  for (const picture of rows) {
    if (!owns(picture)) continue;
    const visible = onPage(picture,page);
    if (!visible) continue;
    const objects = page.objects.filter(o => (o.kind === "image" || picture.kind === "floating")
      && distance(o,visible) <= (picture.centered ? 0.75 : 1));
    if (objects.length !== 1) continue;
    const box = objects[0];
    claims.set(box, claims.has(box) ? undefined : fragment("picture",picture,box));
  }
  return Array.from(claims.values()).filter((f): f is PageFragment => !!f);
}

function usableCell(cell: StudioWordCell) {
  return [cell.table,cell.cell,cell.row,cell.col,cell.span,cell.rowSpan]
    .every(n => Number.isSafeInteger(n) && n >= 1)
    && cell.text.endsWith("\x07");
}

export function resolvePage(layout: StudioWordMapPage, page: PrintedPage): TargetMap {
  if (!Number.isSafeInteger(layout.pageNumber) || layout.pageNumber < 1
    || ![page.width,page.height].every(n => Number.isFinite(n) && n > 0)
    || layout.lines.length + layout.cells.length + layout.pictures.length > 10000) {
    throw new Error("无效的 Word 页面范围");
  }
  const fragments: PageFragment[] = [];
  const glyphs = new GlyphResolver(page.glyphs);
  for (const line of layout.lines) {
    const box = onPage(line,page);
    if (!box || !owns(line)) continue;
    if (line.lineType === 1) {
      fragments.push(fragment("table",line,box));
    } else if (line.lineType === 0) {
      fragments.push(fragment("paragraph",line,box));
      if (line.owner.unit?.kind !== "picture") glyphs.link(line);
    }
  }
  for (const cell of layout.cells) {
    const box = onPage(cell,page);
    if (!box || !owns(cell) || !usableCell(cell)) continue;
    const value = fragment("cell",cell,box);
    value.cell = origin(cell);
    fragments.push(value);
    glyphs.link(cell,cell);
  }
  const text = glyphs.unique();
  fragments.push(...text.values(), ...pictures(layout.pictures,page));
  for (const row of layout.lines) {
    if (row.lineType === 0) structure(row,text,page,fragments);
  }
  for (const cell of layout.cells) {
    if (usableCell(cell)) structure(cell,text,page,fragments,cell);
  }
  const owners = new Map<string,PageFragment[]>();
  for (const f of fragments) {
    const group = owners.get(f.owner.blockId);
    if (group) group.push(f);
    else owners.set(f.owner.blockId,[f]);
  }
  const images = page.objects.filter(o => o.kind === "image");
  return { pageNumber: layout.pageNumber, width: page.width, height: page.height, fragments, owners, images };
}
