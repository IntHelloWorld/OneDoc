import { hasRangeHosts, type RailRange } from "../../lib/studioPageMap/selection";
import type { StudioRangeEdit, StudioRangeImpact } from "../../types/studioCompare";
import type { StudioDirectContent } from "../../types/studioPageMap";
import { isFixed } from "./directEditTarget";

const invalid = "固定范围与当前排版不一致，请刷新页面后重新选择。";
const validOwner = (id:string) => typeof id === "string" && /^r_[0-9a-f]{32}$/.test(id);
const same = (a:string[],b:string[]) => Array.isArray(a) && a.length === b.length && a.every((id,i) => id === b[i]);

/** Owner membership is native evidence. It may neither omit nor rearrange
 * the printed master, even when an example will vanish from the writing copy. */
export function validateStudioOwners({ owners, blocks, protection, form, exampleIds }:StudioDirectContent) {
  if (owners === undefined) return;
  if (!Array.isArray(owners) || form?.repeatRows || protection?.editableFieldKeys.length) throw Error(invalid);
  let index = 0;
  let writable = 0;
  const used = new Set<string>();
  const examples = new Set(exampleIds);
  for (const [i,o] of owners.entries()) {
    if (!o || !validOwner(o.id) || used.has(o.id) || typeof o.fixed !== "boolean" ||
        owners[i-1]?.fixed === o.fixed || !Array.isArray(o.blockIds)) throw Error(invalid);
    used.add(o.id);
    if (!o.fixed) writable++;
    let material = false;
    for (const id of o.blockIds) {
      const block = blocks[index++];
      if (!block || block.id !== id) throw Error(invalid);
      if (block.type !== "section_break" && block.type !== "page_break" && (!o.fixed || !examples.has(id))) material = true;
    }
    if (!material) throw Error(invalid);
  }
  if (writable < 2 || index !== blocks.length ||
      !same(protection?.prefixIds ?? [],owners[0].fixed ? owners[0].blockIds : []) ||
      !same(protection?.suffixIds ?? [],owners.at(-1)!.fixed ? owners.at(-1)!.blockIds : [])) throw Error(invalid);
}

type Plan = { edit:StudioRangeEdit; label:string } | { issue:string };

/** Preserve the old edge gesture when the master still has a single span.
 * Resizing must overlap exactly one lock, and release requires all its hosts. */
export function interiorPlan(content:StudioDirectContent,range:RailRange):Plan | undefined {
  const { owners,blocks,protection,exampleIds } = content;
  if (!hasRangeHosts(range,content)) return { issue:invalid };
  const ids = range.units.map(u => u.owner.blockId);
  const start = range.units[0].owner.unit!.ordinal;
  const end = start + ids.length;
  if (!owners && (start <= (protection?.prefixIds.length ?? 0) ||
      end >= blocks.length - (protection?.suffixIds.length ?? 0))) return;
  const selected = new Set(ids);
  const touched = owners?.filter(o => o.blockIds.some(id => selected.has(id))) ?? [];
  const fixed = touched.filter(o => o.fixed);
  if (fixed.length > 1) return { issue:"请一次只调整一处中间固定范围。" };
  const lock = fixed[0];
  if (lock && (lock === owners![0] || lock === owners!.at(-1))) {
    return { issue:"调整开头或结尾前，请先解除中间固定。" };
  }
  if (lock && same(ids,lock.blockIds)) {
    return { edit:{ type:"release",ownerId:lock.id,ids },label:"解除中间固定" };
  }
  if (exampleIds?.some(id => selected.has(id))) return { issue:"请先将示例恢复为正文，再固定选区。" };
  if (lock) return { edit:{ type:"resize",ownerId:lock.id,ids },label:"调整中间固定范围" };
  if (owners && (touched.length !== 1 || selected.has(touched[0].blockIds[0]) ||
      selected.has(touched[0].blockIds.at(-1)!))) {
    return { issue:"两侧都须保留正文。调整已有范围时，请一并选中原固定内容。" };
  }
  if (content.form?.repeatRows) return { issue:"请先取消重复行设置，再固定中间内容。" };
  return { edit:{ type:"fix",ids },label:"固定中间内容" };
}

/** Reject incomplete disclosures before displaying a decision. Native confirm
 * independently compares the entire original impact and exact before-images. */
export function checkImpact(content:StudioDirectContent, edit:StudioRangeEdit, impact:StudioRangeImpact) {
  const { blocks,owners,form } = content;
  if (!impact || !/^[a-f0-9]{64}$/.test(impact.revision?.masterRevision) ||
      !Number.isSafeInteger(impact.revision.generation) || impact.revision.generation < 0 ||
      !Array.isArray(impact.moves) || !impact.moves.length || !Array.isArray(impact.retiredOwnerIds)) throw Error(invalid);
  const byId = new Map(owners?.flatMap(o => o.blockIds.map(id => [id,o] as const)));
  const selected = new Set(edit.ids);
  const moves = new Set<string>();
  const groups = new Set<string>();
  const tables:string[] = [], anchors:string[] = [], sections:string[] = [];
  let count = 0, spans = 0;
  let previous:boolean | undefined;
  let lastOwner:string | undefined;
  for (const block of blocks) {
    const id = block.id;
    const owner = byId.get(id);
    const old = owner?.fixed ?? isFixed(content,id);
    const fixed = selected.has(id) ? edit.type !== "release"
      : edit.type !== "fix" && owner?.id === edit.ownerId ? false : old;
    const change = impact.moves[count];
    const moving = change?.blockId === id;
    if (moving) {
      if (change.wasFixed !== old || change.nowFixed !== fixed || !validOwner(change.fromOwner) ||
          !validOwner(change.toOwner) || change.fromOwner === change.toOwner ||
          (owner && change.fromOwner !== owner.id)) throw Error(invalid);
      moves.add(id);
      count++;
      if (block.type === "table") tables.push(id);
      if (block.type === "image" || (block.type === "paragraph" && block.artwork)) anchors.push(id);
      if (block.type === "section_break") sections.push(id);
    } else if (old !== fixed) throw Error(invalid);
    const nextOwner = moving ? change.toOwner : owner?.id;
    if (nextOwner) {
      if (groups.has(nextOwner) && lastOwner !== nextOwner) throw Error(invalid);
      groups.add(nextOwner);
    }
    if (previous !== fixed && !fixed) spans++;
    if (owners && (previous === fixed) !== (lastOwner === nextOwner)) throw Error(invalid);
    previous = fixed;
    lastOwner = nextOwner;
  }
  const retired = owners?.filter(o => !groups.has(o.id)).map(o => o.id) ?? [];
  const occurrences = form?.occurrences ?? [];
  const keys = new Set(occurrences.filter(o => moves.has(o.blockId)).map(o => o.key));
  const linked = occurrences.filter(o => keys.has(o.key)).map(o => o.occurrenceId);
  if (count !== impact.moves.length || !spans || (spans === 1) !== impact.singleWritableSpan ||
      !same(impact.retiredOwnerIds,retired) || !same(impact.tableIds,tables) ||
      !same(impact.anchorIds,anchors) || !same(impact.sectionIds,sections) || !same(impact.occurrenceIds,linked)) {
    throw Error(invalid);
  }
}
