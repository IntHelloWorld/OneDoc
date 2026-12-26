import { sha256HexUtf8 } from "../../lib/crypto/canonicalHash";
import { repeatRowsJson } from "../../lib/repeatRows";
import type { DocDocument } from "../../types/document";

export const MAX_UNDO_STEPS = 50;
export const DEFAULT_UNDO_COALESCE_MS = 800;

export type HistoryRecordKind =
  | "discrete"
  | "typing-raw"
  | "typing-xml"
  | "typing-fields"
  | `typing-row:${string}:${string}`;
type HistoryCoalesceKind = Exclude<HistoryRecordKind, "discrete">;

export interface HistoryRecordOptions {
  kind: HistoryRecordKind;
  now?: number;
  reviewedBatch?: DocDocument;
}

// Only this pair of row lists may cross the single human-command limit.
// Use disk order for keys within each row, preserving row IDs and order.
// Fixed content, permissions and the destination are checked separately.
function rowTransition(before: DocDocument, after: DocDocument) {
  const rows = (doc: DocDocument) => doc.blocks.flatMap(block =>
    block.type === "table" && block.grid?.repeatRows ? [[block.id, repeatRowsJson(block.grid.repeatRows)]] : []);
  return sha256HexUtf8(JSON.stringify([rows(before),rows(after)]));
}

export interface HistoryStatePatch {
  undoStack: DocDocument[];
  redoStack: DocDocument[];
}

export interface HistoryTransitionResult extends HistoryStatePatch {
  target: DocDocument | null;
}

/**
 * Manages document undo/redo history with an 800ms coalescing window for
 * continuous source-text / XML typing edits while keeping discrete structural
 * operations (block edits, template switches, diff accepts) as separate frames.
 */
export class HistoryManager {
  private readonly maxSteps: number;
  private readonly coalesceWindowMs: number;
  private undoStack: DocDocument[] = [];
  private redoStack: DocDocument[] = [];
  private readonly reviewed = new WeakMap<DocDocument, string>();
  private lastCoalesceKind: HistoryCoalesceKind | null = null;
  private lastCoalesceAt = 0;
  private lastCoalesceDocId: string | null = null;

  constructor(opts?: { maxSteps?: number; coalesceWindowMs?: number }) {
    this.maxSteps = opts?.maxSteps ?? MAX_UNDO_STEPS;
    this.coalesceWindowMs = opts?.coalesceWindowMs ?? DEFAULT_UNDO_COALESCE_MS;
  }

  record(prevDoc: DocDocument, opts: HistoryRecordOptions): HistoryStatePatch {
    const now = opts.now ?? Date.now();
    const isTyping = opts.kind !== "discrete";

    if (
      isTyping &&
      this.undoStack.length > 0 &&
      this.lastCoalesceKind === opts.kind &&
      this.lastCoalesceDocId === prevDoc.id &&
      now - this.lastCoalesceAt >= 0 &&
      now - this.lastCoalesceAt <= this.coalesceWindowMs
    ) {
      // Coalesce rapid sequential keystrokes into the active undo frame.
      this.lastCoalesceAt = now;
      if (this.redoStack.length > 0) {
        this.redoStack = [];
      }
      return this.snapshot();
    }

    this.reviewed.delete(prevDoc);
    if (opts.reviewedBatch) this.reviewed.set(prevDoc, rowTransition(prevDoc,opts.reviewedBatch));
    this.undoStack = [
      ...this.undoStack.slice(-(this.maxSteps - 1)),
      prevDoc,
    ];
    this.redoStack = [];

    if (isTyping) {
      this.lastCoalesceKind = opts.kind as HistoryCoalesceKind;
      this.lastCoalesceAt = now;
      this.lastCoalesceDocId = prevDoc.id;
    } else {
      this.resetCoalesceWindow();
    }

    return this.snapshot();
  }

  isReviewedTransition(direction: "undo" | "redo", current: DocDocument, target: DocDocument): boolean {
    const digest = this.reviewed.get(target);
    return digest !== undefined && digest === (direction === "undo"
      ? rowTransition(target,current) : rowTransition(current,target));
  }

  private moveReview(target: DocDocument, current: DocDocument) {
    const digest = this.reviewed.get(target);
    this.reviewed.delete(current);
    if (digest) this.reviewed.set(current,digest);
  }

  undo(currentDoc: DocDocument): HistoryTransitionResult {
    if (this.undoStack.length === 0) {
      return { target: null, ...this.snapshot() };
    }
    const target = this.undoStack[this.undoStack.length - 1];
    this.moveReview(target,currentDoc);
    this.undoStack = this.undoStack.slice(0, -1);
    this.redoStack = [
      ...this.redoStack.slice(-(this.maxSteps - 1)),
      currentDoc,
    ];
    this.resetCoalesceWindow();
    return { target, ...this.snapshot() };
  }

  redo(currentDoc: DocDocument): HistoryTransitionResult {
    if (this.redoStack.length === 0) {
      return { target: null, ...this.snapshot() };
    }
    const target = this.redoStack[this.redoStack.length - 1];
    this.moveReview(target,currentDoc);
    this.redoStack = this.redoStack.slice(0, -1);
    this.undoStack = [
      ...this.undoStack.slice(-(this.maxSteps - 1)),
      currentDoc,
    ];
    this.resetCoalesceWindow();
    return { target, ...this.snapshot() };
  }

  clear(): HistoryStatePatch {
    this.undoStack = [];
    this.redoStack = [];
    this.resetCoalesceWindow();
    return this.snapshot();
  }

  breakCoalesce(): void {
    this.resetCoalesceWindow();
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  snapshot(): HistoryStatePatch {
    return {
      undoStack: this.undoStack,
      redoStack: this.redoStack,
    };
  }

  private resetCoalesceWindow(): void {
    this.lastCoalesceKind = null;
    this.lastCoalesceAt = 0;
    this.lastCoalesceDocId = null;
  }
}
