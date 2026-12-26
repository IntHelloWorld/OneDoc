import { hasAssignableHosts, isAssignableBlock, type RailRange } from "../../lib/studioPageMap/selection";
import type { StudioDirectChanges, StudioDirectContent, StudioDirectOperation } from "../../types/studioPageMap";

type ExampleOperation = Extract<StudioDirectOperation, { type: "setExamples" }>;

export function validateExamples(content: StudioDirectContent) {
  const { exampleIds, blocks, protection, form } = content;
  if (exampleIds === undefined) return;
  const invalid = "示例范围与当前模板不符，请重新打开模板。";
  if (!Array.isArray(exampleIds) || !exampleIds.length) throw Error(invalid);
  const examples = new Set(exampleIds);
  let i = 0;
  for (const block of blocks) {
    if (examples.has(block.id) && (exampleIds[i++] !== block.id || !isAssignableBlock(block))) {
      throw Error(invalid);
    }
  }
  if (i !== exampleIds.length || (!content.owners && (protection?.prefixIds.some(id => examples.has(id)) ||
      protection?.suffixIds.some(id => examples.has(id)))) || form?.occurrences.some(o => examples.has(o.blockId))) {
    throw Error(invalid);
  }
}

// The save dialog may be opened in the original view or before Word has
// finished printing. Count from the pinned membership and local history.
export function retainedExamples(initial?: string[], changes?: StudioDirectChanges) {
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
  return ids.size;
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
  if (form?.repeatRows?.some(rule => ids.includes(rule.blockId))) {
    return { requests:[], issue:"请先取消重复行设置，再将表格设为示例。" };
  }
  if (content.owners) {
    const selected = new Set(ids);
    const owners = content.owners.filter(o => o.blockIds.some(id => selected.has(id)));
    if (owners.length !== 1 || owners[0].fixed) return { requests:[] };
  }
  const marked = new Set(exampleIds);
  const request: ExampleOperation = {
    type:"setExamples", index, id:ids[0], ids, action:"mark", unlockIds:[], unbindIds:[],
  };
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
