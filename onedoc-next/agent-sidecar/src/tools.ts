import { parseToolObject, UUID, wireText } from "./json.js";

const cursor = {
  type: "string",
  pattern: UUID.source,
  description: "Single-use nextCursor from the same tool. Omit on the first page.",
};

export const TOOL_DEFINITIONS = [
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
        start: { type: "string", pattern: "^b[1-9][0-9]{0,4}$", description: "First handle, omitted for scope start." },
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

export type ToolName = (typeof TOOL_DEFINITIONS)[number]["name"];
export type ToolInputs = {
  get_outline: { cursor?: string };
  read_blocks: { start?: string; count?: number; rowStart?: number; rowCount?: number; cursor?: string };
  search: { query: string; cursor?: string };
};

export function isToolName(name: unknown): name is ToolName {
  return TOOL_DEFINITIONS.some(def => def.name === name);
}

function invalid(): never {
  throw new Error("PROTOCOL");
}

export function validHandle(value: unknown): value is string {
  return typeof value === "string" && /^b[1-9][0-9]{0,4}$/.test(value) && Number(value.slice(1)) <= 10_000;
}

function integer(value: unknown, max: number) {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;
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
  return args as ToolInputs[N];
}
