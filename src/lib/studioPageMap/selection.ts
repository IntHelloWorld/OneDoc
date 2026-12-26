import type { DocBlock } from "../../types/document";
import type { Point, StudioDirectContent, StudioWordOwner } from "../../types/studioPageMap";
import { assertNever } from "../assertNever";
import { hitPage, type PageFragment, type TargetKind, type TargetMap } from "./targets";

export interface RailPiece {
  readonly pageNumber: number;
  readonly top: number;
  readonly bottom: number;
  /** Physical line or row boxes plus the verified pictures owned by this unit. */
  readonly boxes: readonly PageFragment[];
}

export interface RailUnit {
  readonly owner: StudioWordOwner;
  readonly kind: "paragraph" | "table";
  readonly pieces: readonly RailPiece[];
  readonly complete: boolean;
}

export interface RailPoint {
  readonly unit: RailUnit;
  readonly pageNumber: number;
  /** Absent for a hit in the strip. */
  readonly fragment?: PageFragment;
}

export interface RailRange {
  readonly anchor: RailPoint;
  readonly focus: RailPoint;
  readonly units: readonly RailUnit[];
  readonly editable: boolean;
}

interface Part {
  pageNumber: number;
  box: PageFragment;
}

function sameOwner(a: StudioWordOwner, b: StudioWordOwner) {
  return a.blockId === b.blockId && a.zone === b.zone && a.childIndex === b.childIndex;
}

// The table envelope comes from rows. Cell ranges have their own local CPs.
// A floating image follows its anchor without extending the strip into the
// adjacent paragraph. Missing pictures or clipped continuations block selection.
function assemble(parts: Part[]): RailUnit | undefined {
  const first = parts.find(p => p.box.kind !== "picture");
  if (!first) return;
  const { owner, kind } = first.box;
  const { unit } = owner;
  if (kind !== "paragraph" && kind !== "table") return;
  let complete = !!unit && Number.isSafeInteger(unit.ordinal) && unit.ordinal >= 0
    && (kind === "table" ? unit.kind === "table"
      : unit.kind === "paragraph" || unit.kind === "picture" || unit.kind === "boundary");
  const pictures = new Set<number>();
  const rows = new Map<number, PageFragment[]>();
  let cursor = owner.paragraphStart;
  for (const { pageNumber, box } of parts) {
    const other = box.owner;
    if (!sameOwner(owner, other) || other.paragraphStart !== owner.paragraphStart
      || other.paragraphEnd !== owner.paragraphEnd || other.unit?.ordinal !== unit?.ordinal
      || other.unit?.kind !== unit?.kind || other.unit?.pictureCount !== unit?.pictureCount
      || other.unit?.trailingSpacer !== unit?.trailingSpacer
      || other.unit?.generatedPrefix !== unit?.generatedPrefix
      || box.story !== 1 || box.end <= box.start) complete = false;
    if (box.kind === "picture") {
      if (pictures.has(box.start)) complete = false;
      pictures.add(box.start);
    } else {
      if (box.kind !== kind || box.start !== cursor) complete = false;
      cursor = box.end;
    }
    const group = rows.get(pageNumber);
    if (group) group.push(box);
    else rows.set(pageNumber, [box]);
  }
  const pieces: RailPiece[] = [];
  for (const [pageNumber, boxes] of rows) {
    const lines = boxes.filter(box => box.kind === kind);
    if (!lines.length) {
      complete = false;
      continue;
    }
    pieces.push({
      pageNumber, boxes,
      top: Math.min(...lines.map(b => b.y)),
      bottom: Math.max(...lines.map(b => b.y + b.height)),
    });
  }
  return { owner, kind, pieces, complete: complete && cursor === owner.paragraphEnd
    && pictures.size === unit?.pictureCount };
}

function adjacent(left: StudioWordOwner, right: StudioWordOwner) {
  if (!left.unit || !right.unit || left.unit.ordinal + 1 !== right.unit.ordinal) return false;
  // The compiler emits a blank spacer after an ordinary table. Only a
  // separately verified table may bridge this single non-editable CP.
  if (left.unit.trailingSpacer) {
    return left.zone === "editable" && left.unit.kind === "table"
      && left.childIndex + 2 === right.childIndex && left.paragraphEnd + 1 === right.paragraphStart;
  }
  return left.paragraphEnd === right.paragraphStart;
}

function allowsOffset({ fragment }: RailPoint) {
  return !fragment || (!fragment.hint && ((fragment.kind !== "text" && fragment.kind !== "mark")
    || (!!fragment.utf16 && fragment.owner.unit?.kind !== "picture")));
}

/** Mirrors native whole_unit. This is structural eligibility only, never
 * permission to edit a break or infer a caret from an object placeholder. */
export function isAssignableBlock(block: DocBlock): boolean {
  switch (block.type) {
    case "title":
    case "subtitle":
    case "heading":
    case "page_break":
      return true;
    case "paragraph":
      return !block.artwork && !block.runs.some(run => run.math);
    case "table":
      return block.caption === undefined && !!block.grid;
    case "image": {
      const { layout } = block;
      return block.caption === undefined && layout?.text === undefined && !layout?.legacyVml &&
        layout?.anchor?.horizontal !== "margin" && layout?.anchor?.vertical !== "margin";
    }
    case "list":
    case "quote":
    case "code_block":
    case "toc":
    case "section_break":
    case "divider":
      return false;
    default:
      return assertNever(block);
  }
}

/** Validate a freshly reconstructed interval against this print's logical
 * owners. A narrow hit may propose its whole host, subject to explicit
 * confirmation. Uncertain offsets or structural hints grant no authority. */
export function hasAssignableHosts(range: RailRange, content: StudioDirectContent) {
  const first = range.units[0]?.owner.unit?.ordinal;
  if (first === undefined || !allowsOffset(range.anchor) || !allowsOffset(range.focus)) return false;
  return range.units.every(({ complete, owner }, i) => {
    const { unit } = owner;
    const block = content.blocks[first+i];
    if (!complete || owner.zone !== "editable" || unit?.ordinal !== first+i ||
      !block || block.id !== owner.blockId || !isAssignableBlock(block)) return false;
    if (block.type === "image") return unit.kind === "picture" && unit.pictureCount === 1;
    if (unit.pictureCount) return false;
    if (block.type === "table") return unit.kind === "table";
    if (block.type === "page_break") return unit.kind === "boundary";
    return unit.kind === "paragraph";
  });
}

/** The native interior review accepts entire typed hosts, including section
 * boundaries and verified anchor groups. Broader structural coverage applies
 * only to whole units selected in the strip, never to guessed text offsets. */
export function hasRangeHosts(range:RailRange,content:StudioDirectContent) {
  if (hasAssignableHosts(range,content)) return true;
  if (range.anchor.fragment || range.focus.fragment) return false;
  const first = range.units[0]?.owner.unit?.ordinal;
  if (first === undefined) return false;
  return range.units.every(({ owner,complete },i) => {
    const block = content.blocks[first+i];
    const { unit } = owner;
    if (!complete || owner.zone !== "editable" || unit?.ordinal !== first+i || block?.id !== owner.blockId) return false;
    if (block.type === "table") return unit.kind === "table";
    if (block.type === "image") return unit.kind === "picture" && unit.pictureCount === 1;
    if (block.type === "section_break" || block.type === "page_break") return unit.kind === "boundary" && !unit.pictureCount;
    if (block.type === "paragraph" && block.artwork) {
      return unit.kind === "paragraph" && unit.pictureCount === (block.artwork.kind === "inline" ? 1 : block.artwork.shapes.length);
    }
    return unit.kind === "paragraph" && !unit.pictureCount;
  });
}

/** Immutable membership belongs to one bounded, ordered window of printed pages.
 * Ordinal adjacency catches skipped compiler spans, including zero-width ones.
 * CP adjacency catches holes in Word's main story, even when XML IDs look adjacent. */
export class ParagraphRail {
  readonly units: readonly RailUnit[];
  private readonly byBlock = new Map<string, RailUnit>();
  private readonly index = new Map<RailUnit, number>();
  private readonly points = new WeakSet<RailPoint>();
  private readonly pages = new Map<number, TargetMap>();
  private readonly strips = new Map<number, { unit: RailUnit; piece: RailPiece }[]>();

  constructor(maps: readonly TargetMap[]) {
    const parts = new Map<string, Part[]>();
    for (const [i, map] of maps.entries()) {
      const { pageNumber } = map;
      if (!Number.isSafeInteger(pageNumber) || pageNumber < 1
          || (i && pageNumber !== maps[i-1].pageNumber + 1)) throw Error("段落选择需要连续的页面");
      this.pages.set(pageNumber, map);
      this.strips.set(pageNumber, []);
      for (const box of map.fragments) {
        if (box.kind !== "paragraph" && box.kind !== "table" && box.kind !== "picture") continue;
        const id = box.owner.blockId;
        const group = parts.get(id);
        if (group) group.push({ pageNumber, box });
        else parts.set(id, [{ pageNumber, box }]);
      }
    }
    const units = Array.from(parts.values(), assemble).filter((u): u is RailUnit => !!u)
      .sort((a,b) => a.owner.paragraphStart - b.owner.paragraphStart);
    const ordinals = new Map<number, RailUnit>();
    const conflicts = new Set<RailUnit>();
    for (const [i, unit] of units.entries()) {
      const { owner } = unit;
      const ordinal = owner.unit?.ordinal;
      if (ordinal !== undefined) {
        const previous = ordinals.get(ordinal);
        if (previous) {
          conflicts.add(previous);
          conflicts.add(unit);
        }
        ordinals.set(ordinal, unit);
      }
      if (i && (units[i-1].owner.paragraphEnd > owner.paragraphStart ||
        units[i-1].owner.childIndex >= owner.childIndex)) {
        conflicts.add(units[i-1]);
        conflicts.add(unit);
      }
    }
    this.units = units.map(u => conflicts.has(u) ? { ...u, complete: false } : u);
    this.units.forEach((unit, i) => {
      this.byBlock.set(unit.owner.blockId, unit);
      this.index.set(unit, i);
      for (const piece of unit.pieces) this.strips.get(piece.pageNumber)!.push({ unit, piece });
    });
  }

  hit(pageNumber: number, point: Point, rounding: number, kind: TargetKind | "rail"): RailPoint | undefined {
    const page = this.pages.get(pageNumber);
    if (!page || !Number.isFinite(rounding) || rounding < 0 || !Number.isFinite(point.y)) return;
    let unit: RailUnit | undefined;
    let fragment: PageFragment | undefined;
    if (kind === "rail") {
      const inset = Math.max(0.5, rounding);
      for (const item of this.strips.get(pageNumber)!) {
        const { top, bottom } = item.piece;
        if (point.y < top || point.y >= bottom) continue;
        if (unit || point.y < top + inset || point.y >= bottom - inset) return;
        unit = item.unit;
      }
    } else {
      fragment = hitPage(page, kind, point, rounding);
      if (!fragment) return;
      unit = this.byBlock.get(fragment.owner.blockId);
      if (!unit || !sameOwner(unit.owner, fragment.owner)
        || !unit.pieces.some(p => p.pageNumber === pageNumber)) return;
    }
    if (!unit) return;
    const hit = Object.freeze({ pageNumber, unit, fragment });
    this.points.add(hit);
    return hit;
  }

  range(anchor: RailPoint, focus: RailPoint): RailRange | undefined {
    if (!this.points.has(anchor) || !this.points.has(focus)
        || anchor.fragment?.kind !== focus.fragment?.kind) return;
    const a = this.index.get(anchor.unit)!;
    const b = this.index.get(focus.unit)!;
    const units = this.units.slice(Math.min(a,b), Math.max(a,b) + 1);
    if (units.some(({ owner, complete, pieces }, i) => !complete || owner.zone !== anchor.unit.owner.zone
      || (i > 0 && (!adjacent(units[i-1].owner, owner)
        || units[i-1].pieces.at(-1)!.pageNumber > pieces[0].pageNumber)))) return;
    const editable = units.every(u => u.owner.zone === "editable" && u.owner.unit?.kind !== "boundary")
      && allowsOffset(anchor) && allowsOffset(focus);
    return Object.freeze({ anchor, focus, units: Object.freeze(units), editable });
  }
}
