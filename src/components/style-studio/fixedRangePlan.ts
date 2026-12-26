import { isAssignableBlock, type RailRange } from "../../lib/studioPageMap/selection";
import type { DocBlock } from "../../types/document";
import type { FixedEdge, StudioDirectContent, StudioDirectOperation } from "../../types/studioPageMap";

export type Assignment = Extract<StudioDirectOperation, { type: "setFixed" }>;

export interface FixedChoice {
  action: "fix" | "resize" | "release";
  label: string;
  request: Assignment;
  previous: number;
  ordinary: number;
  affected: DocBlock[];
  expand?: string;
}

export type FixedPlan = { choices: FixedChoice[]; issue?: string };

const interior = "固定文档中间的内容会把正文分开。请从开头、结尾或已有固定范围的边缘连续选择。";
const incomplete = "选区包含未能完整定位的内容，请从页边重新选择。";
const noBody = "请至少保留一项可编辑的正文。";

function adjustment(range: RailRange) {
  const ends = [range.anchor.fragment, range.focus.fragment];
  if (ends.some(f => f?.cell || f?.kind === "cell")) {
    return "单元格与所在表格共用版式，不能单独固定。需将选区扩展到整张表格。";
  }
  if (ends.some(f => f?.kind === "text" || f?.kind === "mark")) {
    return "文字、空格和段落格式需要一起保留。需将选区扩展到完整段落。";
  }
  return undefined;
}

/** The selection may overlap or touch an existing edge. Only the actual
 * selected extension can become fixed. Never absorb an unselected gap. */
export function fixedRangePlan(content: StudioDirectContent, range: RailRange): FixedPlan {
  const { blocks, protection } = content;
  const n = blocks.length;
  const p = protection?.prefixIds.length ?? 0;
  const q = n - (protection?.suffixIds.length ?? 0);
  const { units } = range;
  const start = units[0]?.owner.unit?.ordinal;
  const fail = (issue: string) => ({ choices: [], issue });
  if (start === undefined || !Number.isSafeInteger(start) || start < 0 || p >= q ||
      units.some(({ owner, complete }, i) => !complete || owner.unit?.ordinal !== start+i ||
        owner.zone !== "editable" || blocks[start+i]?.id !== owner.blockId) ||
      protection?.prefixIds.some((id,i) => id !== blocks[i].id) ||
      protection?.suffixIds.some((id,i) => id !== blocks[q+i].id)) return fail(incomplete);
  if (blocks.slice(p,q).some(b => b.type === "section_break")) {
    return fail("正文中的分节会影响后续版式，暂时无法在此模板设置固定范围。");
  }
  if (content.exampleIds?.length) {
    const examples = new Set(content.exampleIds);
    if (units.some(u => examples.has(u.owner.blockId))) return { choices: [] };
  }
  const end = start + units.length;
  let edge: FixedEdge;
  let size: number;
  if (end <= p) {
    edge = "prefix";
    size = start === 0 ? end : end === p ? start : p;
  } else if (start >= q) {
    edge = "suffix";
    size = end === n ? n-start : start === q ? n-end : n-q;
  } else if (start <= p && end < q) {
    edge = "prefix";
    size = end;
  } else if (end >= q && start > p) {
    edge = "suffix";
    size = n-start;
  } else {
    return fail(start <= p && end >= q ? noBody : interior);
  }

  const prefix = edge === "prefix";
  const previous = prefix ? p : n-q;
  const name = prefix ? "开头" : "结尾";
  const span = (amount: number) => prefix ? blocks.slice(0,amount) : blocks.slice(n-amount);
  const affected = span(Math.max(size,previous));
  if (!affected.every(isAssignableBlock)) {
    return fail("范围包含不能拆开的结构或无法核对的对象，请调整选区。");
  }
  if (size <= previous && protection?.editableFieldKeys.length) {
    return fail("固定范围含可填写项，暂时无法确定它们的位置。请保留原范围。");
  }
  const choices: FixedChoice[] = [];
  const locked = new Set<string>();
  const patterns = content.form?.repeatRows?.filter(r => affected.some(b => b.id === r.blockId));
  for (const rule of patterns ?? []) locked.add(rule.blockId);
  if (size <= previous && content.form) {
    const tableCells = new Set(content.form.occurrences.filter(at => at.cell)
      .map(at => JSON.stringify([at.blockId, at.cell!.row, at.cell!.col])));
    for (const block of affected) {
      if (block.type === "table" && block.grid?.cells?.some(cell =>
        cell.paragraphs && tableCells.has(JSON.stringify([block.id, cell.row, cell.col])))) locked.add(block.id);
    }
  }
  const add = (amount: number, label: string) => {
    if (locked.size && span(amount).filter(b => locked.has(b.id)).length < locked.size) return;
    choices.push({
      label, previous, affected, expand: adjustment(range),
      action: !amount ? "release" : previous ? "resize" : "fix",
      ordinary: (prefix ? q : n-p) - amount,
      request: {
        type: "setFixed", edge, index: start, id: blocks[start].id,
        ids: span(amount).map(b => b.id),
      },
    });
  };
  if (size !== previous) {
    add(size, !previous ? "固定"+name : (size > previous ? "扩展" : "缩小")+name+"固定范围");
  }
  if (previous && size <= previous) add(0, "解除"+name+"固定");
  if (!choices.length && patterns?.length) return fail("请先取消重复行设置，再解除表格固定。");
  if (!choices.length && locked.size) return fail("请先解除多段单元格的填写权限，再解除表格固定。");
  return { choices };
}

export function fixedItemLabel(block: DocBlock): string {
  if (block.type === "page_break") return "分页符";
  if (block.type === "image") return block.layout?.anchor ? "锚定图片及所在段落" : "图片及所在段落";
  if (block.type === "table") return "整张表格（" + (block.rows.length + Number(!!block.headers.length)) + " 行）";
  if (block.type === "paragraph") {
    const text = block.runs.map(r => r.text).join("");
    return text.trim() ? text : "空白段落";
  }
  if (block.type === "heading" || block.type === "title" || block.type === "subtitle") return block.text;
  throw Error("所选对象无法安全固定。");
}
