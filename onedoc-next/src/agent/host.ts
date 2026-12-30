import { isToolName, parseToolArgs, type ToolInputs, type ToolName } from "../../agent-sidecar/src/tools";
import type { Document } from "../model";
import { Draft } from "./draft";
import { authored, outline, Refusal, search, writing, type Entry, type Projection, type Range } from "./projection";

export type ToolReply = { resultJson: string; isError: boolean };
export type Activity = ToolReply & { name: ToolName; locations: number[] };
type Page = { result: object; handles: string[] };
type ReadInput = ToolInputs["read_blocks"];
type Cursor = { name: ToolName; query?: string; next: () => Page };
type Located = { handle: string };
type Executor = { [K in ToolName]: (input: ToolInputs[K]) => Page };

// Allow room for prior turns, schemas, JSON escaping and a continuation token
// inside the sidecar's tighter 64 KiB serialized model request budget.
const pageBytes = 12 * 1024;
const encoder = new TextEncoder();
const size = (object: unknown) => encoder.encode(JSON.stringify(object)).length;
const error = (code: string): ToolReply => ({ isError: true, resultJson: JSON.stringify({ error: code }) });

export class ToolHost {
  private readonly cursors = new Map<string, Cursor>();
  private readonly signatures = new Set<string>();
  private readonly calls = new Set<string>();
  private readonly entries: Entry[];
  private readonly draft?: Draft;
  private finished = false;
  private failure = false;

  constructor(projection: Projection, private readonly report: (item: Activity) => void,
    source?: { doc: Document; selected?: Range },
  ) {
    if (writing(projection.scope)) {
      if (!source) throw new Refusal("SCOPE");
      this.draft = new Draft(source.doc, projection, source.selected);
      this.entries = this.draft.entries;
    } else this.entries = structuredClone(projection.entries);
  }

  turnEnd() {
    if (!this.failure && !this.finished) this.draft?.turnEnd();
  }

  finish() {
    if (this.failure || this.finished) throw new Refusal("FAILED");
    this.finished = true;
    return this.draft?.review();
  }

  private stage(operation: (draft: Draft) => Page): Page {
    if (!this.draft) throw new Refusal("SCOPE");
    const page = operation(this.draft);
    this.cursors.clear();
    this.signatures.clear();
    return page;
  }

  get failed() { return this.failure; }

  private readonly registry: Executor = {
    get_outline: ({ cursor }) => cursor ? this.resume("get_outline", cursor)
      : this.list("get_outline", outline(this.entries)),
    read_blocks: input => input.cursor ? this.resume("read_blocks", input.cursor) : this.read(input),
    search: ({ query, cursor }) => cursor ? this.resume("search", cursor, query)
      : this.list("search", search(this.entries, query), query),
    insert_blocks: input => this.stage(draft => draft.insert(input)),
    edit_text: input => this.stage(draft => draft.edit(input)),
    edit_table: input => this.stage(draft => draft.table(input)),
    delete_blocks: input => this.stage(draft => draft.remove(input)),
  };

  private invoke<N extends ToolName>(name: N, raw: string) {
    const args = parseToolArgs(name, raw);
    const signature = name + JSON.stringify(Object.entries(args).sort(([a], [b]) => a.localeCompare(b)));
    if (this.signatures.has(signature)) throw new Refusal("REPEATED");
    this.signatures.add(signature);
    return this.registry[name](args);
  }

  execute(callId: string, name: ToolName, raw: string): ToolReply {
    let response: ToolReply;
    let locations: number[] = [];
    try {
      if (this.failure || this.finished) throw new Refusal("FAILED");
      if (this.calls.has(callId)) throw new Refusal("DUPLICATE");
      if (this.calls.size >= 16) throw new Refusal("LIMIT");
      this.calls.add(callId);
      if (!isToolName(name)) throw new Refusal("UNKNOWN");
      // Removed handles no longer occur in the staged order after dispatch.
      const prior = name === "delete_blocks" ? this.positions() : undefined;
      const { result, handles } = this.invoke(name, raw);
      if (size(result) > pageBytes) throw new Refusal("TOO_LARGE");
      const positions = prior ?? this.positions();
      locations = [...new Set(handles.map(h => positions.get(h)!))];
      response = { isError: false, resultJson: JSON.stringify(result) };
    } catch (reason) {
      this.failure = true;
      response = error(reason instanceof Refusal ? reason.message : "INVALID");
    }
    if (isToolName(name)) this.report({ name, locations, ...response });
    return response;
  }

  private positions() {
    return new Map(this.entries.map(item => [item.handle, item.index + 1]));
  }

  private resume(name: ToolName, token: string, query?: string) {
    const cursor = this.cursors.get(token);
    if (!cursor || cursor.name !== name || cursor.query !== query) throw new Refusal("CURSOR");
    this.cursors.delete(token);
    return cursor.next();
  }

  private more(cursor: Cursor) {
    const nextCursor = crypto.randomUUID();
    this.cursors.set(nextCursor, cursor);
    return { nextCursor };
  }

  private list(name: "get_outline" | "search", items: Iterator<Located>, query?: string): Page {
    const key = name === "search" ? "matches" : "outline";
    let current = items.next();
    const next = (): Page => {
      const results: Located[] = [];
      let remaining = pageBytes - 120;
      while (!current.done && results.length < 80) {
        const bytes = size(current.value) + 1;
        if (bytes > remaining) {
          if (!results.length) throw new Refusal("TOO_LARGE");
          break;
        }
        remaining -= bytes;
        results.push(current.value);
        current = items.next();
      }
      const more = current.done ? {} : this.more({ name, query, next });
      return { result: { [key]: results, ...more }, handles: results.map(item => item.handle) };
    };
    return next();
  }

  private read({ start, count, rowStart, rowCount }: ReadInput): Page {
    const window = rowStart !== undefined || rowCount !== undefined;
    const limit = count ?? (window ? 1 : 20);
    let at = start === undefined ? 0 : this.entries.findIndex(entry => entry.handle === start);
    if (at < 0 || (window && at === this.entries.length)) throw new Refusal("SCOPE");
    const end = window ? at + 1 : this.entries.length;
    let row = (rowStart ?? 1) - 1;
    const next = (): Page => {
      const blocks: Located[] = [];
      let remaining = pageBytes - 120;
      while (at < end && blocks.length < limit) {
        const { handle, block } = this.entries[at];
        const address = { handle, ref: this.draft ? this.draft.ref(handle) : handle + "@1" };
        if (block.type !== "table") {
          if (window) throw new Refusal("WINDOW");
          const item = { ...address, ...authored(block) };
          const bytes = size(item) + 1;
          if (bytes > remaining) break;
          remaining -= bytes;
          blocks.push(item);
          this.draft?.observe(handle);
        } else {
          const totalRows = block.rows.length;
          const stop = rowCount === undefined ? totalRows : (rowStart ?? 1) - 1 + rowCount;
          if (row >= totalRows || stop > totalRows) throw new Refusal("WINDOW");
          const rows: string[][] = [];
          const item = { ...address, type: "table", caption: block.caption, rowStart: row + 1, totalRows, rows };
          remaining -= size(item) + 1;
          while (row < stop) {
            const bytes = size(block.rows[row]) + 1;
            if (bytes > remaining) break;
            remaining -= bytes;
            rows.push(block.rows[row++]);
          }
          if (!rows.length) break;
          blocks.push(item);
          this.draft?.observe(handle, item.rowStart, rows.length);
          if (row < stop) break;
          row = 0;
        }
        at++;
      }
      if (at < end && !blocks.length) throw new Refusal("TOO_LARGE");
      const more = at < end ? this.more({ name: "read_blocks", next }) : {};
      return { result: { blocks, ...more }, handles: blocks.map(b => b.handle) };
    };
    return next();
  }
}
