import type { RailPoint, RailRange } from "../../lib/studioPageMap/selection";
import type { PageFragment } from "../../lib/studioPageMap/targets";
import type { StudioDirectContent, StudioFieldOccurrence } from "../../types/studioPageMap";
import { PAGE_LIMIT, type RailWindow, type StudioWordPageState } from "./studioWordPages";

export interface FieldLocation {
  state: StudioWordPageState;
  range?: RailRange;
}

function sameHost(f: PageFragment, at: StudioFieldOccurrence, index: number) {
  return !f.hint && f.owner.zone === "editable" && f.owner.unit?.ordinal === index &&
    f.owner.blockId === at.blockId && (at.cell
      ? f.cell?.row === at.cell.row + 1 && f.cell.col === at.cell.col + 1
      : !f.cell);
}

// Issue both endpoints through the same unambiguous hit test as a click.
// Blank positions, spaces without ink and ligatures can identify a host
// without implying a character selection.
export function fieldRange(sheet: RailWindow, at: StudioFieldOccurrence, index: number, wholeCell = false) {
  let first: RailPoint | undefined;
  let last: RailPoint | undefined;
  let host: RailPoint | undefined;
  for (const { targets: map } of sheet.pages) {
    for (const f of map.fragments) {
      if (!sameHost(f,at,index)) continue;
      const box = f.kind === (at.cell ? "cell" : "paragraph");
      const text = at.start < at.end && f.kind === "text" && f.utf16;
      const start = text && text.start === at.start && f.start - f.owner.paragraphStart === at.start;
      const end = text && text.end === at.end && f.end - f.owner.paragraphStart === at.end;
      if ((!box || host) && !start && !end) continue;
      const point = sheet.rail.hit(map.pageNumber, { x: f.x + f.width/2, y: f.y + f.height/2 }, 0, f.kind);
      if (!point || point.fragment !== f || !point.unit.complete) continue;
      if (box) host = point;
      if (start) first = point;
      if (end) last = point;
    }
  }
  if (!wholeCell && first && last && first.unit === last.unit) return sheet.rail.range(first,last);
  if (host) return sheet.rail.range(host,host);
}

function matches(content: StudioDirectContent, at: StudioFieldOccurrence) {
  return content.form?.occurrences.some(o => o.occurrenceId === at.occurrenceId && o.key === at.key &&
    o.blockId === at.blockId && o.cell?.row === at.cell?.row && o.cell?.col === at.cell?.col &&
    o.start === at.start && o.end === at.end);
}

/** Search by verified ordinals in bounded windows. Each request may retire
 * the previous sheet. No hit or page coordinate is carried across prints. */
export async function locateField(
  state: StudioWordPageState, at: StudioFieldOccurrence,
  load: (start: number, count: number) => Promise<StudioWordPageState | undefined>,
): Promise<FieldLocation | undefined> {
  const content = state.directContent;
  const count = state.page?.identity.pageCount;
  if (!content || !matches(content,at) || !count) return;
  const index = content.blocks.findIndex(b => b.id === at.blockId);
  if (index < 0) return;
  let low = 1;
  let high = count;
  const visited = new Set<number>();
  while (state.railWindow) {
    const sheet = state.railWindow;
    const range = fieldRange(sheet,at,index,!!content.nativeFixed && !!at.cell);
    if (range?.editable) return { state, range };
    const start = sheet.pages[0].identity.pageNumber;
    const end = sheet.pages.at(-1)!.identity.pageNumber;
    visited.add(start);
    const ordinals = sheet.rail.units.flatMap(u => u.owner.unit ? [u.owner.unit.ordinal] : []);
    // Include the previous window when a host starts before this sheet.
    if (ordinals.length && index < ordinals[0]) high = Math.min(high,start-1);
    else if (ordinals.length && index > ordinals.at(-1)!) low = Math.max(low,end+1);
    else if (ordinals.includes(index)) {
      if (sheet.rail.units.some(u => u.owner.blockId === at.blockId && u.complete)) break;
      low = Math.max(low,start-PAGE_LIMIT+1);
      high = Math.min(high,end);
    }
    let next = Math.floor((low+high)/2);
    while (next <= high && visited.has(next)) next++;
    if (next > high) {
      next = low;
      while (next <= high && visited.has(next)) next++;
    }
    if (low > high || next > high) break;
    const fresh = await load(next,count);
    if (!fresh?.railWindow || !fresh.directContent || fresh.directContent.baseHash !== content.baseHash ||
        fresh.page?.identity.pageCount !== count || fresh.directContent.blocks[index]?.id !== at.blockId ||
        !matches(fresh.directContent,at)) return;
    state = fresh;
  }
  return { state };
}
