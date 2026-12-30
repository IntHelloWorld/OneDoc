import { unnumbered, validPlain } from "../../agent-sidecar/src/content";
import type { ToolInputs } from "../../agent-sidecar/src/tools";
import { blockSchema, documentSchema, type DocBlock, type Document } from "../model";
import { nextBlockId } from "../writer/changes";
import { project, Refusal, writing, type Entry, type Projection, type Range, type Readable } from "./projection";
import { compare, freeze, type Review } from "./review";
import { changeTable, type Axes } from "./table";

type Edit = ToolInputs["edit_text"];
type Insertion = ToolInputs["insert_blocks"];

function replace(value: string, edit: Edit) {
  const { oldText, newText } = edit;
  const at = value.indexOf(oldText);
  if (!oldText || at < 0 || value.indexOf(oldText, at + 1) !== -1) throw new Refusal("INVALID");
  // Replacement text is literal. In particular, never expand $& or $1.
  const result = value.slice(0, at) + newText + value.slice(at + oldText.length);
  if (!validPlain(result) || result === value) throw new Refusal("INVALID");
  return result;
}

function editField(block: Readable, input: Edit) {
  if (input.field === "text" && "text" in block) {
    const value = replace(block.text, input);
    if (block.type === "heading" && !unnumbered(value, "heading")) throw new Refusal("INVALID");
    return { block: { ...block, text: value }, value };
  }
  if (input.field === "caption" && block.type === "table") {
    const value = replace(block.caption, input);
    if (!unnumbered(value, "caption")) throw new Refusal("INVALID");
    return { block: { ...block, caption: value }, value };
  }
  if (input.field === "item" && block.type === "list" && input.item && input.item <= block.items.length) {
    const items = block.items.slice();
    const value = replace(items[input.item - 1], input);
    if (!unnumbered(value, "item")) throw new Refusal("INVALID");
    items[input.item - 1] = value;
    return { block: { ...block, items }, value };
  }
  throw new Refusal("INVALID");
}

// A draft never targets a live writer. Original blocks, the template and metadata
// are immutable. Replacements are built from their current block, never model IDs.
export class Draft {
  readonly entries: Entry[];
  private readonly before: Document;
  private readonly appendOnly: boolean;
  private readonly first: number;
  private readonly originalEnd: number;
  private end: number;
  private count: number;
  private blocks: DocBlock[];
  private readonly revisions = new Map<string, number>();
  // A map entry authorizes the observed fields. The set enumerates only the
  // actual table rows disclosed, never the entire range requested by the model.
  private readonly observed = new Map<string, Set<number>>();
  private readonly pending = new Map<string, Set<number>>();
  private readonly axes = new Map<string, Axes>();
  private readonly removed = new Set<string>();
  private readonly edited = new Map<string, Readable>();
  private readonly added = new Set<string>();

  constructor(doc: Document, view: Projection, selected?: Range) {
    if (!writing(view.scope)) throw new Refusal("SCOPE");
    this.appendOnly = view.scope === "append";
    this.before = freeze(structuredClone(doc));
    const allowed = project(this.before, view.scope, selected);
    if (typeof allowed === "string" || allowed.first !== view.first || allowed.end !== view.end) {
      throw new Refusal("SCOPE");
    }
    this.first = allowed.first;
    this.end = this.originalEnd = allowed.end;
    this.entries = allowed.entries;
    this.count = this.entries.length;
    this.blocks = this.before.blocks.slice();
    for (const { handle } of this.entries) this.revisions.set(handle, 1);
  }

  ref(handle: string) {
    const revision = this.revisions.get(handle);
    if (!revision) throw new Refusal("SCOPE");
    return handle + "@" + revision;
  }

  observe(handle: string, start = 1, count = 0) {
    const rows = this.pending.get(handle) ?? new Set<number>();
    for (let row = start; row < start + count; row++) rows.add(row);
    this.pending.set(handle, rows);
  }

  // Calls within one Pi response run sequentially, but the model has not
  // received any of those results yet. Do not let it guess a future ref.
  turnEnd() {
    for (const [handle, rows] of this.pending) {
      const earlier = this.observed.get(handle);
      if (earlier) for (const row of earlier) rows.add(row);
      this.observed.set(handle, rows);
    }
    this.pending.clear();
  }

  private target(ref: string) {
    const handle = ref.split("@")[0];
    const entry = this.entries.find(item => item.handle === handle);
    if (!entry || ref !== this.ref(handle) || !this.observed.has(handle)) throw new Refusal("SCOPE");
    return entry;
  }

  private validate() {
    if (!documentSchema.safeParse({ ...this.before, blocks: this.blocks }).success) throw new Refusal("INVALID");
  }

  insert({ after, blocks }: Insertion) {
    if (this.appendOnly && after !== "end") throw new Refusal("SCOPE");
    const anchor = this.entries.find(item => item.handle === after);
    const index = after === "start" ? this.first : after === "end" ? this.end : anchor && anchor.index + 1;
    if (index === undefined || index < this.first || index > this.end) throw new Refusal("SCOPE");
    if (index === 0 && this.blocks[0]?.type === "title") throw new Refusal("INVALID");
    const entries = blocks.map((value, offset): Entry => {
      const block = blockSchema.parse({ ...value, id: nextBlockId() });
      if (block.type === "image" || (block.type === "title" && index + offset !== 0)) throw new Refusal("INVALID");
      const handle = "b" + ++this.count;
      this.revisions.set(handle, 1);
      this.added.add(block.id);
      return { handle, block: freeze(block), index: index + offset };
    });
    this.blocks.splice(index, 0, ...entries.map(item => item.block));
    this.validate();
    this.end += entries.length;
    const at = this.entries.findIndex(entry => entry.index >= index);
    for (const entry of this.entries) if (entry.index >= index) entry.index += entries.length;
    this.entries.splice(at < 0 ? this.entries.length : at, 0, ...entries);
    const inserted = entries.map(({ handle }) => ({ handle, ref: this.ref(handle) }));
    return { result: { inserted }, handles: entries.map(entry => entry.handle) };
  }

  private update(entry: Entry, block: Readable, structural = false) {
    entry.block = freeze(block);
    this.blocks[entry.index] = entry.block;
    this.validate();
    this.edited.set(block.id, block);
    const { handle } = entry;
    if (structural) {
      // Even a read earlier in the current batch described the old shape.
      this.pending.delete(handle);
    } else {
      const rows = this.pending.get(handle) ?? new Set<number>();
      for (const row of this.observed.get(handle)!) rows.add(row);
      this.pending.set(handle, rows);
    }
    this.observed.delete(handle);
    this.revisions.set(entry.handle, this.revisions.get(entry.handle)! + 1);
    return this.ref(entry.handle);
  }

  edit(input: Edit) {
    const entry = this.target(input.ref);
    const { block, value } = editField(entry.block, input);
    const ref = this.update(entry, block);
    return { result: { ref, value }, handles: [entry.handle] };
  }

  table(input: ToolInputs["edit_table"]) {
    const entry = this.target(input.ref);
    const { block, handle } = entry;
    if (block.type !== "table") throw new Refusal("INVALID");
    const change = changeTable(block, input, this.observed.get(handle)!, this.axes.get(block.id));
    const ref = this.update(entry, change.block, input.op !== "set_cells");
    if (change.axes) this.axes.set(block.id, change.axes);
    return { result: { ref, ...change.changed }, handles: [handle] };
  }

  remove({ refs }: ToolInputs["delete_blocks"]) {
    const targets = refs.map(ref => this.target(ref));
    const start = targets[0].index;
    for (const [offset, { index, block, handle }] of targets.entries()) {
      // Adjacent handles can straddle an undisclosed image in the document.
      if (index !== start + offset || index < this.first || index >= this.end ||
        (block.type === "table" && this.observed.get(handle)!.size !== block.rows.length)) {
        throw new Refusal("SCOPE");
      }
    }

    this.blocks.splice(start, targets.length);
    this.validate();
    for (const { handle, block } of targets) {
      this.observed.delete(handle);
      this.pending.delete(handle);
      this.revisions.delete(handle);
      this.axes.delete(block.id);
      this.edited.delete(block.id);
      if (!this.added.delete(block.id)) this.removed.add(block.id);
    }
    this.entries.splice(this.entries.indexOf(targets[0]), targets.length);
    for (const entry of this.entries) if (entry.index > start) entry.index -= targets.length;
    this.end -= targets.length;
    const removed = targets.map(item => item.handle);
    return { result: { removed }, handles: removed };
  }

  review(): Review | undefined {
    const before = this.before;
    const after = freeze({ ...before, blocks: this.blocks.slice() });
    const changes = compare(before, after, this.axes);
    if (!changes.length) return;
    const added = new Set(this.added);
    const edited = new Map(this.edited);
    const first = this.first;
    const end = this.originalEnd;
    const removed = new Set(this.removed);
    // Verify the same frozen instances again at acceptance. Moving a block or
    // changing even an unobserved field would break this ordered comparison.
    const permits = (current: Document) => {
      if (JSON.stringify(current) !== JSON.stringify(before) || !documentSchema.safeParse(after).success) return false;
      let index = 0;
      let skipped = 0;
      const skipRemoved = () => {
        while (index < end && index >= first && removed.has(before.blocks[index].id)) {
          if (before.blocks[index].type === "image") return false;
          index++;
          skipped++;
        }
        return true;
      };
      for (const block of after.blocks) {
        if (!skipRemoved()) return false;
        if (added.has(block.id)) {
          if (index < first || index > end || block.type === "image") return false;
          continue;
        }
        const original = before.blocks[index];
        if (!original || original.id !== block.id) return false;
        if (block !== original && (index < first || index >= end || original.type === "image" ||
          block.type !== original.type || edited.get(block.id) !== block)) return false;
        index++;
      }
      return skipRemoved() && skipped === removed.size && index === before.blocks.length;
    };
    if (!permits(before)) throw new Refusal("SCOPE");
    return freeze({ before, after, changes, permits });
  }
}
