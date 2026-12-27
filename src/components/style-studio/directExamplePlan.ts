import { hasAssignableHosts, isAssignableBlock, type RailRange } from "../../lib/studioPageMap/selection";
import type { DocBlock } from "../../types/document";
import type { StudioDirectChanges, StudioDirectContent, StudioDirectOperation } from "../../types/studioPageMap";

type ExampleOperation = Extract<StudioDirectOperation, { type: "setExamples" }>;
const invalid = "示例范围与当前模板不符，请重新打开模板。";

export function validateExampleMembers(blocks: DocBlock[], exampleIds?: string[]) {
  if (exampleIds === undefined) return;
  if (!Array.isArray(exampleIds) || !exampleIds.length) throw Error(invalid);
  const examples = new Set(exampleIds);
  if (examples.size !== exampleIds.length || exampleIds.some(id => typeof id !== "string" || !id)) throw Error(invalid);
  let i = 0;
  for (const block of blocks) {
    if (examples.has(block.id) && (exampleIds[i++] !== block.id || !isAssignableBlock(block))) {
      throw Error(invalid);
    }
  }
  if (i !== exampleIds.length) throw Error(invalid);
}

export function validateExamples(content: StudioDirectContent) {
  const { exampleIds, blocks, protection, form, owners } = content;
  validateExampleMembers(blocks,exampleIds);
  if (!exampleIds) return;
  const examples = new Set(exampleIds);
  if (content.nativeFixed && owners) {
    const writable = new Set(owners.flatMap(o => o.fixed ? [] : o.blockIds));
    if (exampleIds.some(id => !writable.has(id))) throw Error(invalid);
  }
  if ((!owners && (protection?.prefixIds.some(id => examples.has(id)) ||
      protection?.suffixIds.some(id => examples.has(id)))) || form?.occurrences.some(o => examples.has(o.blockId))) {
    throw Error(invalid);
  }
}

// The save dialog may be opened in the original view or before Word has
// finished printing. Count from the pinned membership and local history.
function retainedIds(initial?: string[], changes?: StudioDirectChanges) {
  const ids = new Set(initial);
  for (const op of changes?.operations ?? []) {
    if (op.type === "remove" || (op.type === "layout" && !op.insert && !op.block)) {
      ids.delete(op.id);
    }
    if (op.type !== "setExamples" || op.action === "neutral") continue;
    for (const id of op.ids) {
      if (op.action === "mark") ids.add(id);
      else ids.delete(id);
    }
  }
  return ids;
}

export function retainedExamples(initial?: string[], changes?: StudioDirectChanges) {
  return retainedIds(initial,changes).size;
}

/** Native mark/restore never replace a block or change its ID. Match each
 * fresh authoring print against the pinned membership plus local history. */
export function checkNativeExamples(content: StudioDirectContent, initial?: string[], changes?: StudioDirectChanges) {
  const expected = retainedIds(initial,changes);
  if (expected.size !== (content.exampleIds?.length ?? 0) || content.exampleIds?.some(id => !expected.has(id))) {
    throw Error(invalid);
  }
}

function nativeAction(content: StudioDirectContent, index: number, ids: string[]) {
  const { blocks, owners, protection, form } = content;
  if (!ids.length || !Number.isSafeInteger(index) || index < 0 || ids.some((id,i) => {
    const block = blocks[index+i];
    return !block || block.id !== id || !isAssignableBlock(block);
  })) return;
  const selected = new Set(ids);
  if (owners) {
    const matches = owners.filter(o => o.blockIds.some(id => selected.has(id)));
    if (matches.length !== 1 || matches[0].fixed) return;
    const writable = new Set(matches[0].blockIds);
    if (!ids.every(id => writable.has(id))) return;
  }
  if (protection?.prefixIds.some(id => selected.has(id)) || protection?.suffixIds.some(id => selected.has(id)) ||
      form?.occurrences.some(at => selected.has(at.blockId))) return;
  const marked = new Set(content.exampleIds);
  return ids.every(id => marked.has(id)) ? "restore" : "mark";
}

export function validateNativeExampleOperation(content: StudioDirectContent, op: ExampleOperation) {
  if ((op.action !== "mark" && op.action !== "restore") || op.id !== op.ids[0] || op.unlockIds.length || op.unbindIds.length ||
      nativeAction(content,op.index,op.ids) !== op.action) throw Error(invalid);
}

export interface ExamplePlan {
  requests: ExampleOperation[];
  issue?: string;
}

export function examplePlan(content: StudioDirectContent, range: RailRange): ExamplePlan {
  const { form, protection, exampleIds } = content;
  const index = range.units[0]?.owner.unit?.ordinal;
  if (index === undefined || !hasAssignableHosts(range,content)) return { requests: [] };
  const ids = range.units.map(u => u.owner.blockId);
  const request: ExampleOperation = {
    type:"setExamples", index, id:ids[0], ids, action:"mark", unlockIds:[], unbindIds:[],
  };
  if (content.nativeFixed) {
    const action = nativeAction(content,index,ids);
    return { requests: action ? [{ ...request, action }] : [] };
  }
  if (form?.repeatRows?.some(rule => ids.includes(rule.blockId))) {
    return { requests:[], issue:"请先取消重复行设置，再将表格设为示例。" };
  }
  if (content.owners) {
    const selected = new Set(ids);
    const owners = content.owners.filter(o => o.blockIds.some(id => selected.has(id)));
    if (owners.length !== 1 || owners[0].fixed) return { requests:[] };
  }
  const marked = new Set(exampleIds);
  if (ids.every(id => marked.has(id))) {
    const owner = content.owners?.find(o => o.blockIds.includes(ids[0]));
    const removable = !owner || content.blocks.some(b => b.type !== "section_break" && b.type !== "page_break"
      && !ids.includes(b.id) && owner.blockIds.includes(b.id));
    const requests:ExampleOperation[] = [{ ...request, action:"restore" }, { ...request, action:"neutral" }];
    if (removable) requests.push({ ...request, action:"remove" });
    return { requests };
  }
  if (protection) {
    const p = protection.prefixIds.length;
    const q = content.blocks.length - protection.suffixIds.length;
    const end = index + ids.length;
    if ((index < p && end < p) || (end > q && index > q)) {
      return { requests: [], issue: "请先解除固定，或将选区延伸到固定范围与正文相接的边缘，再设为示例。" };
    }
    request.unlockIds = ids.filter((_,i) => i + index < p || i + index >= q);
    if (request.unlockIds.length && protection.editableFieldKeys.length) {
      return { requests: [], issue: "请先解除固定范围内的填写项，再设为示例。" };
    }
  }
  const hosts = new Set(ids);
  if (form) request.unbindIds = form.occurrences.filter(o => hosts.has(o.blockId)).map(o => o.occurrenceId);
  return { requests:[request] };
}
