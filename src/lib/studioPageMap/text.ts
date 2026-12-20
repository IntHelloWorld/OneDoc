import type { PrintedGlyph, StudioWordCell, StudioWordText } from "../../types/studioPageMap";
import { fragment, inside, middle, origin, owns, type PageFragment } from "./targets";

interface Unit {
  start: number;
  end: number;
  text: string;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function textUnits(range: StudioWordText, cell: boolean) {
  const { start, end, text, positions } = range;
  const units: Unit[] = [];
  // Word serializes the final cell end as CR + BEL occupying one CP.
  const terminal = cell && text.endsWith("\r\x07") ? 1 : 0;
  if (positions ? positions.length !== text.length : text.length - terminal !== end - start) return units;
  let previous = start-1;
  for (const { segment, index } of segmenter.segment(text)) {
    if (!segment.trim() || segment.codePointAt(0)! < 32) continue;
    const cp = positions ? positions[index] : start+index;
    if (cp === -1) {
      // Retain the visible token for stream alignment only.
      units.push({ start: -1, end: -1, text: segment });
      continue;
    }
    if (!Number.isSafeInteger(cp) || cp <= previous || cp < start || cp >= end) return [];
    previous = cp;
    if (positions && segment.length !== 1) continue;
    units.push({ start: cp, end: cp + segment.length, text: segment });
  }
  return units;
}

// Compression and fields can make the printed and logical streams differ.
// Keep a full match, a unique embedded match, or unique ordered runs of at
// least three characters. In particular a repeated word is never resolved by
// choosing the first matching offset.
function pair(source: Unit[], glyphs: PrintedGlyph[]) {
  const pairs: [number, number][] = [];
  if (!source.length || !glyphs.length) return pairs;
  if (source.length === glyphs.length && source.every((u, i) => u.text === glyphs[i].text)) {
    return source.map((_, i): [number, number] => [i,i]);
  }
  // A record separator cannot occur in a visible glyph.
  const raw = source.map(u => u.text).join("\u001f");
  const printed = glyphs.map(g => g.text).join("\u001f");
  const offset = printed.indexOf(raw);
  if (offset >= 0 && printed.lastIndexOf(raw) === offset) {
    const begin = printed.slice(0,offset).split("\u001f").length-1;
    if (source.every((u,i) => glyphs[begin+i]?.text === u.text)) {
      return source.map((_,i): [number,number] => [i,begin+i]);
    }
  }
  if (source.length * glyphs.length > 250000) return pairs;
  let from = 0;
  for (let i=0; i<source.length; i++) {
    let size = 0;
    let match = -1;
    for (let j=from; j<glyphs.length; j++) {
      if (source[i].text !== glyphs[j].text) continue;
      let n = 1;
      while (i+n < source.length && source[i+n].text === glyphs[j+n]?.text) n++;
      if (n > size) {
        size = n;
        match = j;
      }
    }
    if (size < 3) continue;
    const window = source.slice(i,i+size).map(u => u.text).join("\u001f");
    if (raw.indexOf(window) !== raw.lastIndexOf(window) || printed.indexOf(window) !== printed.lastIndexOf(window)) continue;
    for (let k=0; k<size; k++) pairs.push([i+k,match+k]);
    i += size - 1;
    from = match + size;
  }
  return pairs;
}

export class GlyphResolver {
  private readonly claims = new Map<PrintedGlyph, PageFragment | undefined>();
  private readonly cpCounts = new Map<number, number>();

  constructor(private readonly glyphs: PrintedGlyph[]) {}

  link(range: StudioWordText, cell?: StudioWordCell) {
    if (!owns(range) || range.width <= 0 || range.height <= 0) return;
    const region = cell ? range : { ...range, x: range.x-4, width: range.width+9 };
    const local = this.glyphs.filter(g => inside(region, middle(g)));
    const raw = textUnits(range, !!cell);
    for (const [i,j] of pair(raw, local)) {
      const unit = raw[i];
      if (unit.start < 0) continue;
      const glyph = local[j];
      const item = fragment("text", range, glyph);
      item.start = unit.start;
      item.end = unit.end;
      if (!range.positions && range.owner.unit?.generatedPrefix === undefined) {
        item.utf16 = {
          start: unit.start - range.owner.paragraphStart,
          end: unit.end - range.owner.paragraphStart,
        };
      }
      if (cell) item.cell = origin(cell);
      this.claims.set(glyph, this.claims.has(glyph) ? undefined : item);
      this.cpCounts.set(unit.start, (this.cpCounts.get(unit.start) ?? 0) + 1);
    }
  }

  unique() {
    const result = new Map<number,PageFragment>();
    for (const it of this.claims.values()) {
      if (it && this.cpCounts.get(it.start) === 1) result.set(it.start,it);
    }
    return result;
  }
}
