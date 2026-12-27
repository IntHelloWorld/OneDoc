import type {
  StudioDirectContent, StudioDirectOperation, StudioFieldDefinition, StudioFieldOccurrence,
} from "../../types/studioPageMap";
import { repeatIssue } from "../../lib/repeatRows";
import { resolveTableGrid, type TableGridLayout } from "../../lib/tableGrid";
import { validOccurrenceId, validSingleLine, writingMarkerIssue } from "../../lib/writingFields";
import { boundary, isFixed, isNativeFieldHost, type EditTarget, STALE_TARGET, type TextPosition } from "./directEditTarget";

export function onTarget(target: EditTarget, at: StudioFieldOccurrence): boolean {
  return at.blockId === target.block.id && (target.wholeTable ||
    (at.cell?.row === target.cell?.row && at.cell?.col === target.cell?.col));
}

export function fieldLocations(content: StudioDirectContent) {
  const { blocks, form, protection } = content;
  if (!form) return [];
  const positions = new Map(blocks.map((b,i) => [b.id,i]));
  const paragraphs = new Map<string,string>();
  const prefix = protection?.prefixIds.length ?? 0;
  const suffix = blocks.length - (protection?.suffixIds.length ?? 0);
  return form.definitions.map((definition,i) => ({
    definition, number: i+1,
    rows: form.occurrences.filter(at => at.key === definition.key).map(at => {
      const index = positions.get(at.blockId);
      if (index === undefined) throw Error(STALE_TARGET);
      const block = blocks[index];
      const scope = index < prefix ? "开头固定" : index >= suffix ? "结尾固定" : isFixed(content,at.blockId) ? "中间固定" : "正文";
      const { cell, start, end } = at;
      let text: string;
      if (cell && block.type === "table") {
        const row = cell.row - Number(!!block.headers.length);
        text = (row < 0 ? block.headers : block.rows[row])[cell.col];
      } else if (!cell && block.type === "paragraph") {
        text = paragraphs.get(block.id) ?? block.runs.map(r => r.text).join("");
        paragraphs.set(block.id,text);
      } else throw Error(STALE_TARGET);
      // Avoid clipping the surrogate pair of a neighboring character.
      const left = Math.max(0,start-15);
      const right = Math.min(text.length,end+15);
      return {
        at, index, proof: text.slice(start,end),
        before: text.slice(/[\udc00-\udfff]/.test(text[left]) ? left-1 : left,start),
        after: text.slice(end,/[\udc00-\udfff]/.test(text[right]) ? right+1 : right),
        location: scope + " · 第 " + (index+1) + " 项" +
          (cell ? " · 第 " + (cell.row+1) + " 行第 " + (cell.col+1) + " 列" : ""),
      };
    }).sort((a,b) => a.index-b.index || (a.at.cell?.row ?? 0)-(b.at.cell?.row ?? 0)
      || (a.at.cell?.col ?? 0)-(b.at.cell?.col ?? 0) || a.at.start-b.at.start),
  }));
}

export type FieldGroup = ReturnType<typeof fieldLocations>[number];

const invalidForm = "模板填写项与当前原文不一致，请重新打开模板。";

export function fieldInput(key: string, name: string, initial: string): StudioFieldDefinition {
  const label = name.trim();
  if (!label || !validSingleLine(label,80)) throw Error("请填写单行名称，最多 80 个 UTF-16 单元。");
  if (!validSingleLine(initial,4096)) throw Error("初始值只能使用单行文字，最多 4096 个 UTF-16 单元。");
  return { key, label, ...(initial && { initial }) };
}

function proofAt(text: string, { start, end }: TextPosition): string {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start ||
      end > text.length || !boundary(text,start) || !boundary(text,end)) {
    throw Error("请选择完整的文字，不要拆分字符。");
  }
  const expected = text.slice(start,end);
  if (!validSingleLine(expected,text.length)) throw Error("填写项不能跨过换行或制表符，请重新选择。");
  return expected;
}

function conflicts({ start, end }: TextPosition, at: TextPosition): boolean {
  // Two adjacent replacements have distinct spans. An insertion touching
  // either endpoint has no provable order relative to its neighbor.
  return start === end || at.start === at.end
    ? start <= at.end && end >= at.start : start < at.end && end > at.start;
}

function checkFieldScope({ blocks, protection, owners }: StudioDirectContent) {
  if (protection !== undefined && (!protection || !Array.isArray(protection.prefixIds) ||
      !Array.isArray(protection.suffixIds) || !Array.isArray(protection.editableFieldKeys))) throw Error(invalidForm);
  const p = protection?.prefixIds.length ?? 0;
  const q = blocks.length - (protection?.suffixIds.length ?? 0);
  if (p >= q || protection?.prefixIds.some((id,i) => blocks[i].id !== id) ||
      protection?.suffixIds.some((id,i) => blocks[q+i].id !== id)) throw Error(invalidForm);
  if (!owners && blocks.some((block,i) => i >= p && i < q && block.type === "section_break")) {
    throw Error("正文包含分节符，无法保护填写项的位置。请先在原稿中调整分节。");
  }
}

/** Check the native master graph before a page becomes actionable. The
 * master's proof offsets are deliberately absent from a writer's markers. */
export function validateStudioFields(content: StudioDirectContent): void {
  const { blocks, protection, form, owners } = content;
  if (writingMarkerIssue(blocks)) throw Error(invalidForm);
  if (form === undefined) return;
  checkFieldScope(content);
  if (content.nativeFixed && (!owners || form?.repeatRows !== undefined)) throw Error(invalidForm);
  if (!form || Object.keys(form).length !== (form.repeatRows === undefined ? 2 : 3) ||
      !Array.isArray(form.definitions) || !form.definitions.length || form.definitions.length > 256 ||
      !Array.isArray(form.occurrences) || !form.occurrences.length || form.occurrences.length > 1024) {
    throw Error(invalidForm);
  }
  const keys = new Set<string>();
  for (const d of form.definitions) {
    if (!d || Object.keys(d).length !== (d.initial === undefined ? 2 : 3) ||
        typeof d.key !== "string" || !/^f_[0-9a-f]{32}$/.test(d.key) || keys.has(d.key) ||
        protection?.editableFieldKeys.includes(d.key) || typeof d.label !== "string" || d.label.trim() !== d.label ||
        (d.initial !== undefined && (typeof d.initial !== "string" || !d.initial))) throw Error(invalidForm);
    fieldInput(d.key,d.label,d.initial ?? "");
    keys.add(d.key);
  }
  const fixed = protection && new Set([...protection.prefixIds, ...protection.suffixIds]);
  const hosts = new Map(blocks.map(b => [b.id,b]));
  const ids = new Set<string>();
  const used = new Set<string>();
  const grids = new Map<string,TableGridLayout>();
  const paragraphs = new Map<string,string>();
  const positions = new Map<string,Map<number,TextPosition[]>>();
  for (const at of form.occurrences) {
    if (!at || Object.keys(at).length !== (at.cell === undefined ? 5 : 6) ||
        !validOccurrenceId(at.occurrenceId) || ids.has(at.occurrenceId) || !keys.has(at.key)) throw Error(invalidForm);
    const { cell, blockId } = at;
    const block = hosts.get(blockId);
    let origin = -1;
    let text: string;
    if (block?.type === "paragraph" && cell === undefined && block.artwork === undefined) {
      if (!paragraphs.has(blockId)) {
        if (!Array.isArray(block.runs) || block.runs.some(r => typeof r?.text !== "string" || r.math !== undefined)) {
          throw Error(invalidForm);
        }
        paragraphs.set(blockId,block.runs.map(r => r.text).join(""));
      }
      text = paragraphs.get(blockId)!;
    } else if (block?.type === "table" && block.caption === undefined && cell) {
      const { row, col } = cell;
      if (Object.keys(cell).length !== 2 || !Number.isSafeInteger(row) || row < 0 ||
          !Number.isSafeInteger(col) || col < 0) throw Error(invalidForm);
      const layout = grids.get(blockId) ?? resolveTableGrid(block);
      const slot = layout?.cells[row]?.[col];
      if (!layout || !slot || (slot.paragraphs && (owners || !fixed?.has(blockId)))) throw Error(invalidForm);
      grids.set(blockId,layout);
      const body = row - Number(!!block.headers.length);
      text = (body < 0 ? block.headers : block.rows[body])[col];
      origin = row * layout.cells[row].length + col;
    } else throw Error(invalidForm);
    proofAt(text,at);
    const cells = positions.get(blockId) ?? new Map<number,TextPosition[]>();
    const spans = cells.get(origin) ?? [];
    if (content.nativeFixed && (!isNativeFieldHost(content,block) || spans.length || used.has(at.key) ||
        at.end-at.start > 4096 || (cell ? at.start !== 0 || at.end !== text.length : at.start === at.end))) {
      throw Error(invalidForm);
    }
    if (spans.some(other => conflicts(at,other))) throw Error(invalidForm);
    spans.push(at);
    cells.set(origin,spans);
    positions.set(blockId,cells);
    used.add(at.key);
    ids.add(at.occurrenceId);
  }
  if (used.size !== keys.size) throw Error(invalidForm);
  const issue = repeatIssue(blocks,protection,form);
  if (issue) throw Error(issue);
}

/** Recheck the exact host and proof before recording a field action in native history.
 * A new binding must introduce its own independent definition. */
export function validateNativeFieldOperation(
  content: StudioDirectContent, op: Extract<StudioDirectOperation, { type:"bind" | "editField" | "unbind" }>,
) {
  const block = content.blocks[op.index];
  const { form } = content;
  if (!isNativeFieldHost(content,block) || block.id !== op.id) throw Error(STALE_TARGET);
  if (op.type === "bind") {
    const { definition, occurrence:at } = op;
    if (!definition || definition.key !== at.key || at.blockId !== block.id) throw Error(STALE_TARGET);
    validateStudioFields({ ...content, form: { ...form,
      definitions: [...(form?.definitions ?? []),definition],
      occurrences: [...(form?.occurrences ?? []),at],
    } });
    const text = block.type === "paragraph" ? block.runs.map(r => r.text).join("")
      : block.type === "table" && at.cell ? block.rows[at.cell.row][at.cell.col] : undefined;
    if (text?.slice(at.start,at.end) !== op.expected) throw Error(STALE_TARGET);
    return;
  }
  const at = form?.occurrences.find(o => o.occurrenceId === op.occurrenceId && o.blockId === op.id);
  if (!at || !form) throw Error(STALE_TARGET);
  if (op.type === "editField") {
    if (op.definition.key !== at.key) throw Error(STALE_TARGET);
    validateStudioFields({ ...content, form: { ...form,
      definitions:form.definitions.map(d => d.key === at.key ? op.definition : d),
    } });
  } else validateStudioFields(content);
}

export function bindField(
  content: StudioDirectContent, target: EditTarget, position: TextPosition | undefined,
  link: string, name: string, initial: string,
): StudioDirectOperation {
  const { block, index, cell } = target;
  if (!target.text || content.blocks[index] !== block ||
      (block.type !== "paragraph" && !(block.type === "table" && cell))) throw Error(STALE_TARGET);
  const text = target.text.runs.map(r => r.text).join("");
  if (!position) throw Error(content.nativeFixed ? "请在原文中选中要填写的短文字。" : "请在原文中选中文字或点击要插入的位置。");
  return bindPosition(content, index, cell, text, position, link, name, initial);
}

export function bindPosition(
  content: StudioDirectContent, index: number, cell: EditTarget["cell"], text: string, position: TextPosition,
  link: string, name: string, initial: string,
): Extract<StudioDirectOperation, { type: "bind" }> {
  checkFieldScope(content);
  const block = content.blocks[index];
  if (content.owners && cell && block.type === "table") {
    const origin = resolveTableGrid(block)?.cells[cell.row]?.[cell.col];
    if (origin?.paragraphs) throw Error("中间固定模板暂不支持多段单元格的填写权限。");
    if (content.nativeFixed && (!origin || block.rows[cell.row][cell.col] !== text)) throw Error(STALE_TARGET);
  }
  if (cell && content.form?.repeatRows?.some(r => r.blockId === block.id && r.patternRow === cell.row)) {
    throw Error("请先取消重复行设置，再更改样板行的填写权限。");
  }
  const { start, end } = position;
  const expected = proofAt(text,position);
  const { form } = content;
  if (content.nativeFixed) {
    if (!isNativeFieldHost(content,block) || link || (block.type === "table") !== !!cell ||
        (block.type === "paragraph" && block.runs.map(r => r.text).join("") !== text)) throw Error(STALE_TARGET);
    if (!cell && start === end) throw Error("请选中要填写的短文字，不支持在固定段落中插入新位置。");
    if (cell && (start !== 0 || end !== text.length)) throw Error("只允许选择一个完整的单元格。");
    if (expected.length > 4096) throw Error("请选择不超过 4096 个 UTF-16 单元的文字。");
    if (form?.occurrences.some(at => at.blockId === block.id && at.cell?.row === cell?.row && at.cell?.col === cell?.col)) {
      throw Error("同一固定段落或单元格只能设置一处填写项。");
    }
  }
  if (form?.occurrences.some(at => at.blockId === block.id && at.cell?.row === cell?.row &&
      at.cell?.col === cell?.col && conflicts(position,at))) {
    throw Error("此处已有填写项，请避开已有文字范围和插入点。");
  }
  if (link && !form?.definitions.some(d => d.key === link)) throw Error(STALE_TARGET);
  if (form && form.occurrences.length >= 1024) throw Error("一个模板最多支持 1024 个填写位置。");
  if (!link && form && form.definitions.length >= 256) throw Error(content.nativeFixed
    ? "已达到 256 项上限。" : "已达到 256 项上限，请关联已有填写项。");
  const key = link || "f_" + crypto.randomUUID().replaceAll("-","");
  return {
    type: "bind", index, id: block.id, expected,
    occurrence: {
      key, occurrenceId: "o_" + crypto.randomUUID().replaceAll("-",""), blockId: block.id,
      ...(cell && { cell }), start, end,
    },
    ...(!link && { definition: fieldInput(key,name,initial) }),
  };
}
