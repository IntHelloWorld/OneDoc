import { validPlain, unnumbered } from "./content.js";
import { MAX_TOOL_BYTES, parseToolObject, UUID, wireText } from "./json.js";

const scopes = ["selection", "document", "append", "edit_selection", "edit_document"] as const;
export type PiScope = (typeof scopes)[number];

export function isPiScope(scope: unknown): scope is PiScope {
  return scopes.some(s => s === scope);
}

export function canWrite(scope: PiScope) {
  return scope === "append" || scope === "edit_selection" || scope === "edit_document";
}

export type WriteBlock =
  | { type: "title"; text: string }
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "table"; caption: string; rows: string[][] };

type CellEdit = { row: number; column: number; oldValue: string; newValue: string };
type TableEdit =
  | { ref: string; op: "set_cells"; cells: CellEdit[] }
  | { ref: string; op: "insert_row"; row: number; values: string[] }
  | { ref: string; op: "delete_row"; row: number }
  | { ref: string; op: "insert_column"; column: number; values: string[] }
  | { ref: string; op: "delete_column"; column: number };

const handle = /^b[1-9][0-9]{0,4}$/;
const reference = /^b[1-9][0-9]{0,4}@(1[0-7]|[1-9])$/;
const text = { type: "string", minLength: 1 };
const cell = { type: "string" };

function block(type: WriteBlock["type"], fields: Record<string, object>) {
  return {
    type: "object", additionalProperties: false, required: ["type", ...Object.keys(fields)],
    properties: { type: { type: "string", enum: [type] }, ...fields },
  };
}

const blocks = {
  type: "array", minItems: 1, maxItems: 80, items: { anyOf: [
    block("title", { text }),
    block("heading", { text, level: { type: "integer", enum: [1, 2, 3] } }),
    block("paragraph", { text }),
    block("list", {
      ordered: { type: "boolean" },
      items: { type: "array", minItems: 1, maxItems: 1000, items: text },
    }),
    block("table", {
      caption: cell,
      rows: {
        type: "array", minItems: 2, maxItems: 1000,
        items: { type: "array", minItems: 1, maxItems: 63, items: cell },
      },
    }),
  ] },
};

const ref = { type: "string", pattern: reference.source, description: "Current block ref, including its revision." };
const column = { type: "integer", minimum: 1, maximum: 63 };
const tableOps = {
  set_cells: ["cells"],
  insert_row: ["row", "values"],
  delete_row: ["row"],
  insert_column: ["column", "values"],
  delete_column: ["column"],
} satisfies Record<TableEdit["op"], string[]>;
const cells = {
  type: "array", minItems: 1, maxItems: 63_000,
  description: "Only for set_cells. Supply each coordinate once with its exact old and proposed new string.",
  items: {
    type: "object", additionalProperties: false, required: ["row", "column", "oldValue", "newValue"],
    properties: { row: { type: "integer", minimum: 1, maximum: 1000 }, column, oldValue: cell, newValue: cell },
  },
};

const cursor = {
  type: "string",
  pattern: UUID.source,
  description: "Single-use nextCursor from the same tool. Omit on the first page.",
};

const readTools = [
  {
    name: "get_outline", label: "Outline",
    description: "List eligible title and heading text with levels, positions and handles. Pass {} to begin.",
    parameters: { type: "object", additionalProperties: false, properties: { cursor } },
  },
  {
    name: "read_blocks", label: "Read",
    description: "Read authorized blocks in order. Pass {} to start. Tables include rowStart and totalRows, with header row 1. For a table window read one block. Continue with cursor alone.",
    parameters: {
      type: "object", additionalProperties: false,
      properties: {
        start: { type: "string", pattern: handle.source, description: "First handle, omitted for scope start." },
        count: { type: "integer", minimum: 1, maximum: 80, description: "Default 20, or 1 for a row window." },
        rowStart: { type: "integer", minimum: 1, maximum: 1000, description: "First table row, one-based." },
        rowCount: { type: "integer", minimum: 1, maximum: 1000 },
        cursor,
      },
    },
  },
  {
    name: "search", label: "Search",
    description: "Find a nonempty literal query in eligible text. A match locates a block. Use read_blocks to inspect it. Supply the same query to continue.",
    parameters: {
      type: "object", additionalProperties: false, required: ["query"],
      properties: { query: { type: "string", minLength: 1, maxLength: 256 }, cursor },
    },
  },
] as const;

export const TOOL_DEFINITIONS = [
  ...readTools,
  {
    name: "insert_blocks", label: "Insert",
    description: "Stage authored blocks in order. Use plain text without generated numbering. A table has a caption and equally wide string rows starting with the header. Returns inserted handles and refs.",
    parameters: {
      type: "object", additionalProperties: false, required: ["after", "blocks"],
      properties: {
        after: {
          type: "string", pattern: "^(start|end|b[1-9][0-9]{0,4})$",
          description: "Use end for append. Otherwise use start or end of the scope, or the handle to insert after.",
        },
        blocks,
      },
    },
  },
  {
    name: "edit_text", label: "Edit",
    description: "Stage one exact replacement in a field observed via read_blocks. Match oldText exactly once. Supply item only for a list item. Returns the new ref and complete field value.",
    parameters: {
      type: "object", additionalProperties: false, required: ["ref", "field", "oldText", "newText"],
      properties: {
        ref,
        field: { type: "string", enum: ["text", "item", "caption"] },
        item: { type: "integer", minimum: 1, maximum: 1000, description: "One-based list index." },
        oldText: text, newText: { type: "string" },
      },
    },
  },
  {
    name: "edit_table", label: "Edit table",
    description: "Edit one observed table revision. Use one-based coordinates. Batch all cell replacements in one set_cells. For structure supply row or column. Insert before the index or append at size plus one. Returns fresh ref and affected coordinates.",
    parameters: {
      type: "object", additionalProperties: false, required: ["ref", "op"],
      properties: {
        ref, op: { type: "string", enum: Object.keys(tableOps) }, cells,
        row: { type: "integer", minimum: 2, maximum: 1000, description: "Only for insert_row or delete_row." },
        column: { ...column, description: "Only for insert_column or delete_column." },
        values: {
          type: "array", minItems: 1, maxItems: 1000, items: cell,
          description: "Only for insertion. Supply exactly one full row or column, including the column header.",
        },
      },
    },
  },
  {
    name: "delete_blocks", label: "Remove blocks",
    description: "Stage removal of fully read consecutive blocks. Supply their current refs in document order. Returns removed handles.",
    parameters: {
      type: "object", additionalProperties: false, required: ["refs"],
      properties: { refs: { type: "array", minItems: 1, maxItems: 80, uniqueItems: true, items: ref } },
    },
  },
] as const;

export function toolsForScope(scope: PiScope) {
  if (!isPiScope(scope)) invalid();
  return canWrite(scope) ? TOOL_DEFINITIONS : readTools;
}

export type ToolName = (typeof TOOL_DEFINITIONS)[number]["name"];
export type ToolInputs = {
  get_outline: { cursor?: string };
  read_blocks: { start?: string; count?: number; rowStart?: number; rowCount?: number; cursor?: string };
  search: { query: string; cursor?: string };
  insert_blocks: { after: string; blocks: WriteBlock[] };
  edit_text: { ref: string; oldText: string; newText: string } & (
    | { field: "item"; item: number }
    | { field: "text" | "caption"; item?: never }
  );
  edit_table: TableEdit;
  delete_blocks: { refs: string[] };
};

export function isToolName(name: unknown): name is ToolName {
  return TOOL_DEFINITIONS.some(def => def.name === name);
}

function invalid(): never {
  throw new Error("PROTOCOL");
}

export function validHandle(value: unknown): value is string {
  // Never recycle a handle. Up to 16 calls can add 80 blocks each.
  return typeof value === "string" && handle.test(value) && Number(value.slice(1)) <= 11_280;
}

export function validRef(value: unknown): value is string {
  return typeof value === "string" && reference.test(value) && validHandle(value.split("@")[0]);
}

function integer(value: unknown, max: number) {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;
}

function plain(value: unknown, allowEmpty = false): value is string {
  return wireText(value, MAX_TOOL_BYTES) && !/[\uFFFE\uFFFF]/.test(value) && validPlain(value, allowEmpty);
}

function validBlock(value: unknown, index: number): value is WriteBlock {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const schema = blocks.items.anyOf.find(option => option.properties.type.enum[0] === item.type);
  if (!schema || Object.keys(item).length !== schema.required.length ||
    schema.required.some(key => !Object.hasOwn(item, key))) return false;
  switch (item.type) {
    case "title": return index === 0 && plain(item.text);
    case "paragraph": return plain(item.text);
    case "heading": return integer(item.level, 3) && plain(item.text) && unnumbered(item.text, "heading");
    case "list": return typeof item.ordered === "boolean" && Array.isArray(item.items) &&
      integer(item.items.length, 1000) && item.items.every(v => plain(v) && unnumbered(v, "item"));
    case "table": {
      const { caption, rows } = item;
      return plain(caption, true) && unnumbered(caption, "caption") && Array.isArray(rows) &&
        integer(rows.length, 1000) && rows.length >= 2 && rows.every(row => Array.isArray(row) &&
          integer(row.length, 63) && row.length === rows[0].length && row.every(v => plain(v, true)));
    }
    default: return false;
  }
}

function validCells(value: unknown): value is CellEdit[] {
  if (!Array.isArray(value) || !integer(value.length, cells.maxItems)) return false;
  const seen = new Set<string>();
  for (const edit of value) {
    if (!edit || typeof edit !== "object" || Array.isArray(edit) ||
      Object.keys(edit).length !== cells.items.required.length ||
      cells.items.required.some(key => !Object.hasOwn(edit, key)) ||
      !integer(edit.row, 1000) || !integer(edit.column, 63) ||
      !wireText(edit.oldValue, MAX_TOOL_BYTES) || !plain(edit.newValue, true)) return false;
    const at = edit.row + "/" + edit.column;
    if (seen.has(at)) return false;
    seen.add(at);
  }
  return true;
}

function checkTable(args: Record<string, unknown>) {
  const { ref, op, row, column, values } = args;
  if (!validRef(ref) || typeof op !== "string" || !Object.hasOwn(tableOps, op)) invalid();
  // Keep the wire schema a single function object. Each operation accepts
  // exactly its own fields, without nullable placeholders for other variants.
  const fields = tableOps[op as TableEdit["op"]];
  if (Object.keys(args).length !== fields.length + 2 || fields.some(k => !Object.hasOwn(args, k))) invalid();
  if (op === "set_cells") {
    if (!validCells(args.cells)) invalid();
    return;
  }
  const byRow = op === "insert_row" || op === "delete_row";
  if (byRow ? !integer(row, 1000) || row === 1 : !integer(column, 63)) invalid();
  if (op === "insert_row" || op === "insert_column") {
    if (!Array.isArray(values) || !integer(values.length, byRow ? 63 : 1000) ||
      (!byRow && values.length < 2) || !values.every(value => plain(value, true))) invalid();
  }
}

// Validate the original JSON, without assigning defaults or accepting Pi's
// schema coercions. The host repeats this check on the exact same bytes.
export function parseToolArgs<N extends ToolName>(name: N, argumentsJson: string): ToolInputs[N] {
  const fields = TOOL_DEFINITIONS.find(def => def.name === name)?.parameters.properties;
  const args = parseToolObject(argumentsJson);
  const keys = Object.keys(args);
  if (!fields || keys.some(key => !Object.hasOwn(fields, key))) invalid();
  if ("cursor" in args && (typeof args.cursor !== "string" || !UUID.test(args.cursor))) invalid();
  if (name === "read_blocks") {
    if ("cursor" in args && keys.length !== 1) invalid();
    if ("start" in args && !validHandle(args.start)) invalid();
    if ("count" in args && !integer(args.count, 80)) invalid();
    if ("rowStart" in args || "rowCount" in args) {
      if ("count" in args && args.count !== 1) invalid();
      if ("rowStart" in args && !integer(args.rowStart, 1000)) invalid();
      if ("rowCount" in args && !integer(args.rowCount, 1000)) invalid();
    }
  }
  if (name === "search" && (!wireText(args.query, 1024) || !args.query.trim() || [...args.query].length > 256)) invalid();
  if (name === "insert_blocks") {
    const { after, blocks } = args;
    if (after !== "start" && after !== "end" && !validHandle(after)) invalid();
    if (!Array.isArray(blocks) || !integer(blocks.length, 80) || !blocks.every(validBlock)) invalid();
  }
  if (name === "edit_text") {
    if (!validRef(args.ref) || !wireText(args.oldText, MAX_TOOL_BYTES) || !args.oldText ||
      !plain(args.newText, true)) invalid();
    if (args.field === "item") {
      if (!integer(args.item, 1000)) invalid();
    } else if ((args.field !== "caption" && args.field !== "text") || "item" in args) invalid();
  }
  if (name === "edit_table") checkTable(args);
  if (name === "delete_blocks") {
    const { refs } = args;
    if (!Array.isArray(refs) || !integer(refs.length, 80) || !refs.every(validRef) ||
      new Set(refs.map(ref => ref.split("@")[0])).size !== refs.length) invalid();
  }
  return args as ToolInputs[N];
}
