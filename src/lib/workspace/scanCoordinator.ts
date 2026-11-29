import type { FileTreeNode } from "../../types/workspace.ts";
import { normalizeFsPath, pathsEqual } from "../pathUtils.ts";

/**
 * Single-flight workspace scan coordinator (M05):
 * - Separates user-requested `targetRootKey` from currently displayed root (`getCurrentWorkspace`)
 * - Stale-root `refresh(A)` is ignored when `targetRootKey` has already moved to `B`,
 *   so an old-root refresh can NEVER cancel or supersede an in-flight `load(B)`
 * - Same-root `load(A)` and `refresh(A)` share one in-flight slot + one coalesced rescan flag
 */
export interface WorkspaceScanCoordinatorHooks {
  scan: (rootPath: string) => Promise<FileTreeNode[]>;
  getCurrentWorkspace: () => string | null;
  onSuccess: (
    rootPath: string,
    tree: FileTreeNode[],
    opts: { forceSetTree: boolean; isLoad: boolean }
  ) => void;
  onError: (
    rootPath: string,
    error: unknown,
    opts: { isLoad: boolean }
  ) => void;
}

interface ScanSlot {
  gen: number;
  rootPath: string;
  rootKey: string;
  pendingRescan: boolean;
  pendingForceSetTree: boolean;
  pendingIsLoad: boolean;
  forceSetTree: boolean;
  isLoad: boolean;
  promise: Promise<boolean>;
}

export class WorkspaceScanCoordinator {
  private generation = 0;
  private targetRootKey: string | null = null;
  private inFlight: ScanSlot | null = null;
  private readonly hooks: WorkspaceScanCoordinatorHooks;

  constructor(hooks: WorkspaceScanCoordinatorHooks) {
    this.hooks = hooks;
  }

  async load(rootPath: string): Promise<boolean> {
    const rootKey = normalizeFsPath(rootPath);

    // Coalesce same-root load onto active in-flight slot (load or refresh) instead of spawning parallel scans
    if (
      this.inFlight &&
      this.inFlight.rootKey === rootKey &&
      this.inFlight.gen === this.generation
    ) {
      this.targetRootKey = rootKey;
      this.inFlight.pendingRescan = true;
      this.inFlight.pendingForceSetTree = true;
      this.inFlight.pendingIsLoad = true;
      return this.inFlight.promise;
    }

    const gen = ++this.generation;
    this.targetRootKey = rootKey;
    return this.startSlot(gen, rootPath, rootKey, true, true);
  }

  async refresh(rootPath: string): Promise<boolean> {
    const rootKey = normalizeFsPath(rootPath);

    // If the user has already requested a different target root (e.g. load(B) is in-flight
    // while displayed root is still A), ignore refresh(A) instead of cancelling load(B).
    if (this.targetRootKey !== null && this.targetRootKey !== rootKey) {
      return false;
    }

    if (this.targetRootKey === null) {
      const displayed = this.hooks.getCurrentWorkspace();
      if (!displayed || normalizeFsPath(displayed) !== rootKey) {
        return false;
      }
      this.targetRootKey = rootKey;
    }

    if (
      this.inFlight &&
      this.inFlight.rootKey === rootKey &&
      this.inFlight.gen === this.generation
    ) {
      this.inFlight.pendingRescan = true;
      return this.inFlight.promise;
    }

    return this.startSlot(this.generation, rootPath, rootKey, false, false);
  }

  private startSlot(
    gen: number,
    rootPath: string,
    rootKey: string,
    forceSetTree: boolean,
    isLoad: boolean
  ): Promise<boolean> {
    const slot: ScanSlot = {
      gen,
      rootPath,
      rootKey,
      pendingRescan: false,
      pendingForceSetTree: false,
      pendingIsLoad: false,
      forceSetTree,
      isLoad,
      promise: Promise.resolve(false),
    };

    slot.promise = (async () => {
      let lastOk = false;
      let currentForce = slot.forceSetTree;
      let currentIsLoad = slot.isLoad;

      try {
        do {
          slot.pendingRescan = false;
          const runForce = currentForce;
          const runIsLoad = currentIsLoad;
          currentForce = false;
          currentIsLoad = false;

          try {
            const tree = await this.hooks.scan(slot.rootPath);
            if (slot.gen !== this.generation) {
              return false;
            }
            if (!runIsLoad) {
              const curWs = this.hooks.getCurrentWorkspace();
              if (!curWs || !pathsEqual(curWs, slot.rootPath)) {
                return false;
              }
            }
            this.hooks.onSuccess(slot.rootPath, tree, {
              forceSetTree: runForce,
              isLoad: runIsLoad,
            });
            lastOk = true;
          } catch (err) {
            if (slot.gen !== this.generation) {
              return false;
            }
            if (!runIsLoad) {
              const curWs = this.hooks.getCurrentWorkspace();
              if (!curWs || !pathsEqual(curWs, slot.rootPath)) {
                return false;
              }
            }
            this.hooks.onError(slot.rootPath, err, { isLoad: runIsLoad });
            lastOk = false;
            // If an initial load(B) failed and only a plain refresh(B) (not another load(B))
            // was coalesced behind it, stop immediately instead of running a doomed refresh
            // against an unloaded root; `finally` reconciles `targetRootKey` to the displayed root.
            if (runIsLoad && !slot.pendingIsLoad) {
              return false;
            }
          }

          if (slot.pendingRescan) {
            currentForce = slot.pendingForceSetTree;
            currentIsLoad = slot.pendingIsLoad;
            slot.pendingForceSetTree = false;
            slot.pendingIsLoad = false;
          }
        } while (slot.pendingRescan && slot.gen === this.generation);

        return lastOk;
      } finally {
        if (this.inFlight === slot) {
          this.inFlight = null;
        }
        // Always reconcile `targetRootKey` back to the actually displayed workspace when
        // the slot owning the latest generation exits (covers failed loads, coalesced
        // load+refresh failures, and early exits on stale displayed root).
        if (slot.gen === this.generation) {
          const displayedWs = this.hooks.getCurrentWorkspace();
          this.targetRootKey = displayedWs ? normalizeFsPath(displayedWs) : null;
        }
      }
    })();

    this.inFlight = slot;
    return slot.promise;
  }
}
