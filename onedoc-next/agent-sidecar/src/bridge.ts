import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AgentTool, AgentToolResult, BeforeToolCallContext } from "@earendil-works/pi-agent-core";
import { MAX_TOOL_BYTES, parseToolObject, UUID, wireText } from "./json.js";
import { isRecord, type PiCode, type PiCommand, type PiEvent } from "./protocol.js";
import { containsKey, ProviderFailure, type RawCall } from "./response.js";
import { canWrite, toolsForScope, type PiScope, type ToolName, validHandle, validRef } from "./tools.js";
import { unnumbered, validPlain } from "./content.js";

type Reply = Extract<PiCommand, { type: "tool_result" }>;
type Identity = Pick<Reply, "instanceId" | "runId" | "revision">;
type Pending = { call: RawCall; callId: string; settle: (result: AgentToolResult) => void };

const MAX_CALLS = 16;
const HOST_TIMEOUT = 60_000;

function failed(): AgentToolResult {
  return {
    content: [{ type: "text", text: '{"error":"FAILED"}' }],
    details: undefined, isError: true, terminate: true,
  };
}

// One bridge per prompt. Native IDs never cross the host pipe. Pi retains
// ownership of the transcript, validated arguments and tool scheduling.
export class HostToolBridge {
  private readonly seen = new Set<string>();
  private expected: RawCall[] = [];
  private pending?: Pending;
  private closed = false;
  failure?: PiCode;
  readonly tools: AgentTool[];

  constructor(
    private readonly ids: Identity,
    private readonly emit: (event: PiEvent) => void,
    private readonly key: string,
    private readonly timeout: () => void,
    readonly scope: PiScope,
  ) {
    this.tools = toolsForScope(scope).map(definition => ({
      ...definition, executionMode: "sequential",
      execute: (id, args, signal) => this.execute(definition.name, id, args, signal),
    }));
  }

  // Validate the entire batch before giving the response to the SDK. A bad
  // second call must not let an earlier call in the same batch execute.
  receiveCalls(calls: RawCall[]) {
    if (this.closed || this.failure || this.pending || this.expected.length) {
      throw new ProviderFailure("PROTOCOL", true);
    }
    if (this.seen.size + calls.length > MAX_CALLS) throw new ProviderFailure("LIMIT", true);
    for (const { id, name, args } of calls) {
      if (this.seen.has(id) || !this.tools.some(tool => tool.name === name) ||
        (this.scope === "append" && name === "insert_blocks" && (!isRecord(args) || args.after !== "end"))) {
        throw new ProviderFailure("PROVIDER", true);
      }
      this.seen.add(id);
    }
    this.expected = calls;
  }

  async beforeToolCall({ toolCall, args }: BeforeToolCallContext) {
    const raw = this.expected[0];
    if (this.closed || this.failure || this.pending || !raw || raw.name !== toolCall.name ||
      raw.id !== toolCall.id || !isDeepStrictEqual(raw.args, toolCall.arguments) ||
      !isDeepStrictEqual(raw.args, args)) {
      this.failure ??= "PROTOCOL";
      return { block: true, reason: "PROTOCOL", terminate: true };
    }
  }

  private async execute(name: ToolName, id: string, args: unknown, signal?: AbortSignal): Promise<AgentToolResult> {
    const raw = this.expected.shift();
    if (this.closed || signal?.aborted) return failed();
    if (this.failure || this.pending || !raw || raw.name !== name || raw.id !== id ||
      !isDeepStrictEqual(raw.args, args)) {
      this.failure ??= "PROTOCOL";
      return failed();
    }
    const callId = randomUUID();
    return new Promise(resolve => {
      const cancel = () => settle(failed());
      const timer = setTimeout(() => {
        this.failure ??= "TIMEOUT";
        this.timeout();
      }, HOST_TIMEOUT);
      const settle = (result: AgentToolResult) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        this.pending = undefined;
        resolve(result);
      };
      this.pending = { call: raw, callId, settle };
      signal?.addEventListener("abort", cancel, { once: true });
      this.emit({ type: "tool_request", ...this.ids, name, callId, argumentsJson: raw.argumentsJson });
    });
  }

  accept(reply: Reply): boolean {
    const { name, callId, resultJson, isError } = reply;
    const pending = this.pending;
    if (this.closed || !pending || name !== pending.call.name || callId !== pending.callId ||
      reply.instanceId !== this.ids.instanceId || reply.revision !== this.ids.revision ||
      reply.runId !== this.ids.runId) return false;
    const result = parseToolObject(resultJson);
    if (resultJson.includes(this.key) || containsKey(result, this.key)) this.failure = "ECHO";
    else if (!validToolResult(pending.call, this.scope, result, isError)) this.failure = "PROTOCOL";
    if (this.failure) {
      pending.settle(failed());
      return true;
    }
    // Set the cumulative error before ACK. The promise continuation cannot
    // schedule another call until the synchronous dispatcher has emitted ACK.
    if (isError) this.failure = result.error === "LIMIT" || result.error === "TOO_LARGE" ? "LIMIT" : "PROVIDER";
    pending.settle({
      content: [{ type: "text", text: resultJson }], details: undefined, isError, terminate: isError,
    });
    return true;
  }

  finishTurn() {
    if (this.pending || this.expected.length) this.failure ??= "PROTOCOL";
  }

  close() {
    this.closed = true;
    this.expected = [];
    this.pending?.settle(failed());
  }
}

const resultFields = { get_outline: "outline", read_blocks: "blocks", search: "matches" } as const;
const refusals = new Set(["FAILED", "DUPLICATE", "LIMIT", "UNKNOWN", "REPEATED", "TOO_LARGE", "INVALID", "CURSOR", "WINDOW", "SCOPE"]);

function positive(value: unknown, limit: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= limit;
}

function text(value: unknown) {
  return wireText(value, MAX_TOOL_BYTES);
}

function exactly(value: Record<string, unknown>, ...keys: string[]) {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function nextRevision(prior: unknown, current: unknown) {
  if (!validRef(prior) || !validRef(current)) return false;
  const [handle, revision] = prior.split("@");
  return current === handle + "@" + (Number(revision) + 1);
}

function tableReceipt(args: Record<string, unknown>, result: Record<string, unknown>) {
  if (!nextRevision(args.ref, result.ref) || args.op !== result.op) return false;
  switch (args.op) {
    case "set_cells": {
      const { cells } = args;
      return exactly(result, "ref", "op", "cells") && Array.isArray(cells) && Array.isArray(result.cells) &&
        result.cells.length === cells.length && result.cells.every((at: unknown, i: number) =>
          isRecord(at) && exactly(at, "row", "column") &&
          at.row === cells[i].row && at.column === cells[i].column);
    }
    case "insert_row":
    case "delete_row": return exactly(result, "ref", "op", "row") && result.row === args.row;
    case "insert_column":
    case "delete_column": return exactly(result, "ref", "op", "column") && result.column === args.column;
    default: return false;
  }
}

// The host owns scope and authorizations. Independently allowlist disclosed
// fields at the provider boundary before returning a result through Pi.
function validToolResult(call: RawCall, scope: PiScope, result: Record<string, unknown>, isError: boolean) {
  if (isError) return exactly(result, "error") && typeof result.error === "string" && refusals.has(result.error);
  const { name, args } = call;
  if (!isRecord(args)) return false;
  if (name === "insert_blocks") {
    const inserted = result.inserted;
    if (!exactly(result, "inserted") || !Array.isArray(inserted) || !Array.isArray(args.blocks) ||
      inserted.length !== args.blocks.length) return false;
    const seen = new Set<string>();
    for (const item of inserted) {
      if (!isRecord(item) || !exactly(item, "handle", "ref") || !validHandle(item.handle) ||
        seen.has(item.handle) || item.ref !== item.handle + "@1") return false;
      seen.add(item.handle);
    }
    return true;
  }
  if (name === "edit_text") {
    if (!exactly(result, "ref", "value") || !nextRevision(args.ref, result.ref) ||
      typeof args.newText !== "string" || !text(result.value) || !result.value.includes(args.newText) ||
      !validPlain(result.value)) return false;
    return args.field === "text" ||
      ((args.field === "item" || args.field === "caption") && unnumbered(result.value, args.field));
  }
  if (name === "edit_table") return tableReceipt(args, result);
  if (name === "delete_blocks") {
    const { refs } = args;
    return exactly(result, "removed") && Array.isArray(refs) && Array.isArray(result.removed) &&
      result.removed.length === refs.length &&
      result.removed.every((handle: unknown, i: number) => validHandle(handle) && handle === refs[i].split("@")[0]);
  }
  const field = resultFields[name];
  const items = result[field];
  if (!Array.isArray(items) || items.length > 80) return false;
  if ("nextCursor" in result) {
    if (typeof result.nextCursor !== "string" || !UUID.test(result.nextCursor) ||
      !exactly(result, field, "nextCursor")) return false;
  } else if (!exactly(result, field)) return false;
  return items.every((item: unknown) => {
    if (!isRecord(item) || !validHandle(item.handle)) return false;
    if (name === "search") {
      if (!text(item.snippet) || !positive(item.offset, Number.MAX_SAFE_INTEGER)) return false;
      const keys = ["handle", "field", "offset", "snippet"];
      switch (item.field) {
        case "text":
        case "caption": return exactly(item, ...keys);
        case "item": return exactly(item, ...keys, "item") && positive(item.item, 1000);
        case "cell": return exactly(item, ...keys, "row", "column") &&
          positive(item.row, 1000) && positive(item.column, 63);
        default: return false;
      }
    }
    const outline = name === "get_outline";
    const keys = ["handle", "type", outline ? "position" : "ref"];
    if (outline ? !positive(item.position, 10_000) : !validRef(item.ref) ||
      !item.ref.startsWith(item.handle + "@") || (!canWrite(scope) && item.ref !== item.handle + "@1")) return false;
    switch (item.type) {
      case "title": return exactly(item, ...keys, "text") && text(item.text);
      case "heading": return exactly(item, ...keys, "text", "level") && text(item.text) && positive(item.level, 3);
      case "paragraph": return !outline && exactly(item, ...keys, "text") && text(item.text);
      case "list": return !outline && exactly(item, ...keys, "items", "ordered") &&
        typeof item.ordered === "boolean" && Array.isArray(item.items) &&
        positive(item.items.length, 1000) && item.items.every(text);
      case "table": {
        const { caption, rows, rowStart, totalRows } = item;
        return !outline && exactly(item, ...keys, "caption", "rows", "rowStart", "totalRows") &&
          text(caption) && positive(totalRows, 1000) && totalRows >= 2 && positive(rowStart, totalRows) &&
          Array.isArray(rows) && positive(rows.length, totalRows - rowStart + 1) && rows.every(row =>
            Array.isArray(row) && positive(row.length, 63) && row.length === rows[0].length && row.every(text));
      }
      default: return false;
    }
  });
}
