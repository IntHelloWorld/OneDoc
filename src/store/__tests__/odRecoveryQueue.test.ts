import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RecoveryDraft } from "../../types/document";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const state = {
  disk: new Map<string, RecoveryDraft>(),
  events: [] as string[],
  saveImpl: null as null | ((draft: RecoveryDraft) => Promise<RecoveryDraft>),
  loadImpl: null as
    | null
    | ((filePath?: string | null, docId?: string | null) => Promise<RecoveryDraft | null>),
  clearImpl: null as
    | null
    | ((filePath?: string | null, docId?: string | null) => Promise<boolean>),
};

function keyOf(filePath?: string | null, docId?: string | null): string {
  return filePath?.trim()
    ? `path:${filePath.trim().toLowerCase()}`
    : `doc:${(docId ?? "").trim()}`;
}

vi.mock("../../lib/tauriBridge", () => ({
  isTauriRuntime: () => true,
  saveRecoveryDraft: vi.fn(async (draft: RecoveryDraft) => {
    if (state.saveImpl) return state.saveImpl(draft);
    state.events.push(`save:${draft.xml}`);
    state.disk.set(keyOf(draft.path, draft.docId), { ...draft });
    return draft;
  }),
  loadRecoveryDraft: vi.fn(
    async (filePath?: string | null, docId?: string | null) => {
      if (state.loadImpl) return state.loadImpl(filePath, docId);
      state.events.push("load");
      return state.disk.get(keyOf(filePath, docId)) ?? null;
    }
  ),
  clearRecoveryDraft: vi.fn(
    async (filePath?: string | null, docId?: string | null) => {
      if (state.clearImpl) return state.clearImpl(filePath, docId);
      state.events.push("clear");
      return state.disk.delete(keyOf(filePath, docId));
    }
  ),
}));

describe("CB-4F-P1-02: odRecoveryStorage FIFO IPC queue prevents out-of-order save/clear/read races", () => {
  beforeEach(() => {
    vi.resetModules();
    state.disk.clear();
    state.events = [];
    state.saveImpl = null;
    state.loadImpl = null;
    state.clearImpl = null;
  });

  it("serializes slow save -> fast clear so slow save NEVER resurrects a cleared draft", async () => {
    const { saveOdRecoveryDraftNow, clearOdRecoveryDraft, readOdRecoveryDraft } =
      await import("../services/odRecoveryStorage");

    const saveGate = createDeferred<void>();
    let clearStarted = false;

    state.saveImpl = async (draft) => {
      state.events.push("save:start");
      await saveGate.promise;
      state.disk.set(keyOf(draft.path, draft.docId), { ...draft });
      state.events.push("save:end");
      return draft;
    };
    state.clearImpl = async (filePath, docId) => {
      clearStarted = true;
      state.events.push("clear:run");
      return state.disk.delete(keyOf(filePath, docId));
    };

    const pSave = saveOdRecoveryDraftNow("C:\\ws\\a.od", "doc-1", "<od-doc>broken");
    const pClear = clearOdRecoveryDraft("C:\\ws\\a.od", "doc-1");
    const pRead = readOdRecoveryDraft("C:\\ws\\a.od", "doc-1");

    // Flush microtasks: clear MUST still wait behind in-flight save
    await Promise.resolve();
    await Promise.resolve();
    expect(clearStarted).toBe(false);

    saveGate.resolve();
    await Promise.all([pSave, pClear, pRead]);

    expect(state.events).toEqual(["save:start", "save:end", "clear:run", "load"]);
    expect(state.disk.size).toBe(0);
    expect(await pRead).toBeNull();
  });

  it("serializes slow clear -> fast save so slow clear NEVER deletes a newer draft", async () => {
    const { saveOdRecoveryDraftNow, clearOdRecoveryDraft, readOdRecoveryDraft } =
      await import("../services/odRecoveryStorage");

    const clearGate = createDeferred<void>();
    let saveStarted = false;

    state.disk.set(keyOf("C:\\ws\\b.od", "doc-2"), {
      path: "C:\\ws\\b.od",
      docId: "doc-2",
      xml: "<od-doc>old",
      savedAt: "2026-06-01T10:00:00.000Z",
    });

    state.clearImpl = async (filePath, docId) => {
      state.events.push("clear:start");
      await clearGate.promise;
      state.disk.delete(keyOf(filePath, docId));
      state.events.push("clear:end");
      return true;
    };
    state.saveImpl = async (draft) => {
      saveStarted = true;
      state.events.push("save:run");
      state.disk.set(keyOf(draft.path, draft.docId), { ...draft });
      return draft;
    };

    const pClear = clearOdRecoveryDraft("C:\\ws\\b.od", "doc-2");
    const pSave = saveOdRecoveryDraftNow("C:\\ws\\b.od", "doc-2", "<od-doc>newer");
    const pRead = readOdRecoveryDraft("C:\\ws\\b.od", "doc-2");

    await Promise.resolve();
    await Promise.resolve();
    expect(saveStarted).toBe(false);

    clearGate.resolve();
    await Promise.all([pClear, pSave, pRead]);

    expect(state.events).toEqual(["clear:start", "clear:end", "save:run", "load"]);
    expect((await pRead)?.xml).toBe("<od-doc>newer");
    expect(state.disk.get(keyOf("C:\\ws\\b.od", "doc-2"))?.xml).toBe(
      "<od-doc>newer"
    );
  });

  it("recovers cleanly when an earlier IPC op rejects without poisoning the queue tail", async () => {
    const { saveOdRecoveryDraftNow, readOdRecoveryDraft } = await import(
      "../services/odRecoveryStorage"
    );
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    let failFirst = true;
    state.saveImpl = async (draft) => {
      if (failFirst) {
        failFirst = false;
        throw new Error("simulated disk EIO");
      }
      state.disk.set(keyOf(draft.path, draft.docId), { ...draft });
      return draft;
    };

    const failed = await saveOdRecoveryDraftNow("C:\\ws\\c.od", "doc-3", "<od-doc>fail");
    expect(failed).toBeNull();
    expect(errSpy).toHaveBeenCalled();

    const succeeded = await saveOdRecoveryDraftNow("C:\\ws\\c.od", "doc-3", "<od-doc>ok");
    expect(succeeded?.xml).toBe("<od-doc>ok");

    const loaded = await readOdRecoveryDraft("C:\\ws\\c.od", "doc-3");
    expect(loaded?.xml).toBe("<od-doc>ok");
    errSpy.mockRestore();
  });
});
