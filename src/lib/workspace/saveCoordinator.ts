import { normalizeFsPath } from "../pathUtils.ts";

export type SaveWriteIntent = "auto" | "manual";

export interface FileSaveJob<TResult> {
  targetPath: string;
  docId: string;
  revision: number;
  intent: SaveWriteIntent;
  forceWrite?: boolean;
  coalescable?: boolean;
  /**
   * Optional pre-flight check invoked right before `execute()` runs (after waiting in the per-path queue).
   * Return `{ allow: true }` to proceed with writing, or `{ allow: false, result }` to cancel cleanly
   * without invoking `execute()` (resolving all waiters with `result`).
   */
  beforeExecute?: () => { allow: true } | { allow: false; result: TResult };
  execute: () => Promise<TResult>;
}

interface SaveWaiter<TResult> {
  resolve: (value: TResult) => void;
  reject: (err: unknown) => void;
}

interface ActiveSaveEntry<TResult> {
  docId: string;
  revision: number;
  intent: SaveWriteIntent;
  forceWrite: boolean;
  coalescable: boolean;
  job: FileSaveJob<TResult>;
  waiters: SaveWaiter<TResult>[];
}

interface FileSaveSlot {
  running: ActiveSaveEntry<unknown> | null;
  queue: ActiveSaveEntry<unknown>[];
}

/**
 * Serializes all disk writes targeting the same normalized file path (B01 / P1-03 / P1-04).
 * - At most 1 disk write is in-flight per target path at any instant, so an older
 *   slow write can NEVER complete after and overwrite a newer write on disk.
 * - While a write is in-flight, newer coalescable save requests for the same document & path
 *   coalesce into a single pending latest write, and all waiting callers resolve
 *   only when that superseding write finishes.
 * - Explicit manual writes never piggyback on or get downgraded to `"auto"` writes, and
 *   non-coalescable writes (create/convert) strictly serialize without merging.
 */
export class FileSaveCoordinator {
  private readonly slots = new Map<string, FileSaveSlot>();

  enqueue<TResult>(job: FileSaveJob<TResult>): Promise<TResult> {
    const key = normalizeFsPath(job.targetPath);
    let slot = this.slots.get(key);
    if (!slot) {
      slot = { running: null, queue: [] };
      this.slots.set(key, slot);
    }

    const coalescable = job.coalescable ?? true;

    return new Promise<TResult>((resolve, reject) => {
      const waiter: SaveWaiter<TResult> = { resolve, reject };

      if (!slot!.running) {
        const entry: ActiveSaveEntry<TResult> = {
          docId: job.docId,
          revision: job.revision,
          intent: job.intent,
          forceWrite: Boolean(job.forceWrite),
          coalescable,
          job,
          waiters: [waiter],
        };
        slot!.running = entry as ActiveSaveEntry<unknown>;
        void this.drain(key, slot!);
        return;
      }

      // Join identical in-flight write only when both are coalescable, no newer write is queued,
      // forceWrite is not requested, and an explicit manual write never piggybacks on an auto write
      if (
        slot!.queue.length === 0 &&
        slot!.running.coalescable &&
        coalescable &&
        slot!.running.docId === job.docId &&
        slot!.running.revision === job.revision &&
        (slot!.running.intent === "manual" || job.intent === "auto") &&
        !job.forceWrite
      ) {
        slot!.running.waiters.push(waiter as SaveWaiter<unknown>);
        return;
      }

      // Coalesce pending coalescable writes for the same document targeting this path into the latest revision,
      // upgrading auto -> manual if needed, and never downgrading a pending manual write to auto.
      const tail = slot!.queue[slot!.queue.length - 1];
      if (
        tail &&
        tail.coalescable &&
        coalescable &&
        tail.docId === job.docId &&
        !(tail.intent === "manual" && job.intent === "auto")
      ) {
        const upgradesToManual = tail.intent === "auto" && job.intent === "manual";
        if (upgradesToManual || job.revision >= tail.revision || job.forceWrite) {
          tail.job = job as FileSaveJob<unknown>;
          tail.revision = Math.max(tail.revision, job.revision);
        }
        if (upgradesToManual) {
          tail.intent = "manual";
        }
        tail.forceWrite = tail.forceWrite || Boolean(job.forceWrite);
        tail.waiters.push(waiter as SaveWaiter<unknown>);
        return;
      }

      const queued: ActiveSaveEntry<TResult> = {
        docId: job.docId,
        revision: job.revision,
        intent: job.intent,
        forceWrite: Boolean(job.forceWrite),
        coalescable,
        job,
        waiters: [waiter],
      };
      slot!.queue.push(queued as ActiveSaveEntry<unknown>);
    });
  }

  hasPendingOrRunning(targetPath: string | null | undefined): boolean {
    if (!targetPath) return false;
    const slot = this.slots.get(normalizeFsPath(targetPath));
    return Boolean(slot && (slot.running !== null || slot.queue.length > 0));
  }

  private async drain(key: string, slot: FileSaveSlot): Promise<void> {
    try {
      while (slot.running) {
        const current = slot.running;
        try {
          const preflight = current.job.beforeExecute?.();
          const result =
            preflight && !preflight.allow
              ? preflight.result
              : await current.job.execute();
          for (const w of current.waiters) {
            w.resolve(result);
          }
        } catch (err) {
          for (const w of current.waiters) {
            w.reject(err);
          }
        }

        const next = slot.queue.shift() ?? null;
        slot.running = next;
      }
    } finally {
      if (!slot.running && slot.queue.length === 0 && this.slots.get(key) === slot) {
        this.slots.delete(key);
      }
    }
  }
}
