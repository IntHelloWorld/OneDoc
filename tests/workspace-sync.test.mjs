import assert from "node:assert/strict";
import test from "node:test";
import {
  dirNamesEqualForPath,
  getRelativeSegmentsWithinRoot,
  isWindowsStylePath,
  isWorkspaceTrackedPath,
  normalizeFsPath,
  pathsEqual,
} from "../src/lib/pathUtils.ts";
import {
  WorkspaceScanCoordinator,
  areFileTreesEqual,
  buildDisplayFileTree,
  canScheduleAutoSave,
  classifyWorkspaceScanError,
  computeWorkspaceScanFailure,
  computeWorkspaceScanSuccess,
  evaluateSaveCommit,
  startWorkspaceWatchSession,
} from "../src/lib/workspaceSync.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFileNode(name, path, relativePath, kind = "md", size = 100) {
  return {
    name,
    path,
    relativePath,
    isDir: false,
    kind,
    size,
  };
}

function makeDirNode(name, path, relativePath, children = []) {
  return {
    name,
    path,
    relativePath,
    isDir: true,
    kind: "dir",
    children,
  };
}

// ============================================================================
// Path Normalization & Nit Fixes
// ============================================================================

test("pathUtils: Windows drive/UNC/verbatim paths are case-insensitive; POSIX paths are case-sensitive", () => {
  assert.equal(isWindowsStylePath("C:\\Docs\\A"), true);
  assert.equal(isWindowsStylePath("\\\\Server\\Share\\Dir"), true);
  assert.equal(isWindowsStylePath("\\\\?\\C:\\Docs\\A"), true);
  assert.equal(isWindowsStylePath("/home/user/Docs"), false);

  assert.equal(normalizeFsPath("C:\\Docs\\A\\"), "c:/docs/a");
  assert.equal(normalizeFsPath("\\\\?\\C:\\Docs\\A"), "c:/docs/a");
  assert.equal(normalizeFsPath("\\\\?\\UNC\\Server\\Share\\Dir\\"), "//server/share/dir");
  assert.equal(pathsEqual("C:\\Docs\\Note.MD", "c:/docs/note.md"), true);

  assert.equal(normalizeFsPath("/home/user/A/"), "/home/user/A");
  assert.equal(normalizeFsPath("/home/user/a/"), "/home/user/a");
  assert.equal(pathsEqual("/home/user/A/note.md", "/home/user/a/note.md"), false);
  assert.equal(dirNamesEqualForPath("/home/user", "A", "a"), false);
  assert.equal(dirNamesEqualForPath("C:\\ws", "A", "a"), true);

  assert.deepEqual(
    getRelativeSegmentsWithinRoot("/ws/SubDir/Doc.od", "/ws"),
    ["SubDir", "Doc.od"]
  );
  assert.deepEqual(
    getRelativeSegmentsWithinRoot("c:/ws/SubDir/Doc.od", "C:\\WS\\"),
    ["SubDir", "Doc.od"]
  );
  assert.equal(isWorkspaceTrackedPath("/ws/.git/note.md", "/ws"), false);
  assert.equal(isWorkspaceTrackedPath("/ws/docs/note.md", "/ws"), true);
});

test("Nit: buildDisplayFileTree on POSIX keeps deleted A/note.md separate from existing a/", () => {
  const existingTree = [
    makeDirNode("a", "/ws/a", "a", [
      makeFileNode("keep.md", "/ws/a/keep.md", "a/keep.md"),
    ]),
  ];

  const display = buildDisplayFileTree(
    existingTree,
    "/ws",
    "/ws/A/note.md",
    "note.md",
    "md",
    true
  );

  assert.equal(display.length, 2, "must create separate ghost dir A instead of merging into a");
  const dirLower = display.find((n) => n.name === "a");
  const dirUpper = display.find((n) => n.name === "A");
  assert.ok(dirLower && !dirLower.deletedOnDisk);
  assert.equal(dirLower.children?.length, 1);
  assert.equal(dirLower.children?.[0].name, "keep.md");

  assert.ok(dirUpper && dirUpper.deletedOnDisk === true);
  assert.equal(dirUpper.children?.length, 1);
  assert.equal(dirUpper.children?.[0].path, "/ws/A/note.md");
  assert.equal(dirUpper.children?.[0].deletedOnDisk, true);
});

test("Nit: buildDisplayFileTree on Windows merges deleted docs/note.md into existing Docs/", () => {
  const existingTree = [
    makeDirNode("Docs", "C:\\ws\\Docs", "Docs", [
      makeFileNode("keep.md", "C:\\ws\\Docs\\keep.md", "Docs/keep.md"),
    ]),
  ];

  const display = buildDisplayFileTree(
    existingTree,
    "C:\\ws",
    "c:\\ws\\docs\\note.md",
    "note.md",
    "md",
    true
  );

  assert.equal(display.length, 1);
  assert.equal(display[0].name, "Docs");
  assert.equal(display[0].children?.length, 2);
  assert.ok(
    display[0].children?.some(
      (c) => c.name === "note.md" && c.deletedOnDisk === true
    )
  );
});

test("Nit: areFileTreesEqual compares file size changes", () => {
  const treeA = [makeFileNode("doc.od", "/ws/doc.od", "doc.od", "od", 1024)];
  const treeB = [makeFileNode("doc.od", "/ws/doc.od", "doc.od", "od", 2048)];
  const treeSame = [makeFileNode("doc.od", "/ws/doc.od", "doc.od", "od", 1024)];

  assert.equal(areFileTreesEqual(treeA, treeSame), true);
  assert.equal(areFileTreesEqual(treeA, treeB), false);
});

// ============================================================================
// P1-01 & P1-02: Watcher Session Lifecycle, Calibration Snapshot, Degraded Mode
// ============================================================================

test("P1-01/P1-02: subscribes before watch, calibrates after watch, and pairs unwatch on dispose", async () => {
  const events = [];
  const unwatchedIds = [];
  let unlistenedChanged = 0;
  let unlistenedError = 0;
  let healthyCalled = 0;

  const session = startWorkspaceWatchSession({
    rootPath: "/ws/alpha",
    subscribeChanged: async () => {
      events.push("subscribeChanged");
      return () => {
        unlistenedChanged += 1;
      };
    },
    subscribeError: async () => {
      events.push("subscribeError");
      return () => {
        unlistenedError += 1;
      };
    },
    watchWorkspace: async (root) => {
      events.push(`watch:${root}`);
      return 7;
    },
    unwatchWorkspace: async (id) => {
      unwatchedIds.push(id);
      return true;
    },
    isDocumentVisible: () => true,
    getCurrentWorkspace: () => "/ws/alpha",
    onRefreshNeeded: () => {
      events.push("calibrateRefresh");
    },
    onDegraded: () => {
      assert.fail("must not enter degraded mode on healthy startup");
    },
    onHealthy: () => {
      healthyCalled += 1;
    },
  });

  await session.ready;

  assert.deepEqual(events, [
    "subscribeChanged",
    "subscribeError",
    "watch:/ws/alpha",
    "calibrateRefresh",
  ]);
  assert.equal(healthyCalled, 1);

  session.dispose();
  assert.equal(unlistenedChanged, 1);
  assert.equal(unlistenedError, 1);
  assert.deepEqual(unwatchedIds, [7]);
});

test("P1-01: disposing before watchWorkspace resolves immediately calls unwatchWorkspace(token)", async () => {
  const watchDeferred = deferred();
  const unwatchedIds = [];
  let refreshed = 0;
  let healthy = 0;
  let unlistened = 0;

  const session = startWorkspaceWatchSession({
    rootPath: "/ws/early-unmount",
    subscribeChanged: async () => () => {
      unlistened += 1;
    },
    subscribeError: async () => () => {
      unlistened += 1;
    },
    watchWorkspace: () => watchDeferred.promise,
    unwatchWorkspace: async (id) => {
      unwatchedIds.push(id);
      return true;
    },
    isDocumentVisible: () => true,
    getCurrentWorkspace: () => "/ws/early-unmount",
    onRefreshNeeded: () => {
      refreshed += 1;
    },
    onDegraded: () => {
      assert.fail("must not degrade after dispose");
    },
    onHealthy: () => {
      healthy += 1;
    },
  });

  // Allow subscriptions to finish while watchWorkspace is still pending
  await Promise.resolve();
  await Promise.resolve();
  session.dispose();

  // Now native watch resolves with token 99 after unmount
  watchDeferred.resolve(99);
  await session.ready;

  assert.deepEqual(unwatchedIds, [99]);
  assert.equal(unlistened, 2);
  assert.equal(healthy, 0);
  assert.equal(refreshed, 0);
});

test("P1-02: event subscription failure enters visible degraded mode, polls, and runs calibration scan", async () => {
  const degradedList = [];
  const intervals = [];
  let cleared = 0;
  let refreshes = 0;
  let watchCalled = 0;

  const session = startWorkspaceWatchSession({
    rootPath: "/ws/sub-fail",
    subscribeChanged: async () => {
      throw new Error("IPC listen denied");
    },
    subscribeError: async () => () => {},
    watchWorkspace: async () => {
      watchCalled += 1;
      return 1;
    },
    unwatchWorkspace: async () => true,
    isDocumentVisible: () => true,
    getCurrentWorkspace: () => "/ws/sub-fail",
    onRefreshNeeded: () => {
      refreshes += 1;
    },
    onDegraded: (d) => {
      degradedList.push(d);
    },
    onHealthy: () => {
      assert.fail("must not report healthy when subscription failed");
    },
    setIntervalFn: (fn, ms) => {
      intervals.push({ fn, ms });
      return 123;
    },
    clearIntervalFn: () => {
      cleared += 1;
    },
  });

  await session.ready;

  assert.equal(watchCalled, 0, "must not start orphan watcher when subscribe failed");
  assert.equal(degradedList.length, 1);
  assert.equal(degradedList[0].kind, "watcher");
  assert.equal(refreshes, 1, "must still perform calibration snapshot scan");
  assert.equal(intervals.length, 1, "must enable fallback polling interval");

  // Trigger poll tick
  intervals[0].fn();
  assert.equal(refreshes, 2);

  session.dispose();
  assert.equal(cleared, 1);
});

test("P1-02/P1-03: runtime workspace-watch-error enters degraded mode and ignores stale watchId", async () => {
  let errorHandler = null;
  const degradedList = [];
  const intervals = [];
  let refreshes = 0;

  const session = startWorkspaceWatchSession({
    rootPath: "/ws/runtime-err",
    subscribeChanged: async () => () => {},
    subscribeError: async (handler) => {
      errorHandler = handler;
      return () => {};
    },
    watchWorkspace: async () => 15,
    unwatchWorkspace: async () => true,
    isDocumentVisible: () => true,
    getCurrentWorkspace: () => "/ws/runtime-err",
    onRefreshNeeded: () => {
      refreshes += 1;
    },
    onDegraded: (d) => {
      degradedList.push(d);
    },
    onHealthy: () => {},
    setIntervalFn: (fn, ms) => {
      intervals.push({ fn, ms });
      return 456;
    },
    clearIntervalFn: () => {},
  });

  await session.ready;
  assert.equal(refreshes, 1);

  // Stale watchId must be ignored
  errorHandler({
    rootPath: "/ws/runtime-err",
    watchId: 14,
    kind: "not_found",
    message: "stale error",
  });
  assert.equal(degradedList.length, 0);
  assert.equal(refreshes, 1);

  // Matching watchId not_found error must degrade + trigger refresh
  errorHandler({
    rootPath: "/ws/runtime-err",
    watchId: 15,
    kind: "not_found",
    message: "watched directory removed",
  });
  assert.equal(degradedList.length, 1);
  assert.equal(degradedList[0].kind, "not_found");
  assert.equal(intervals.length, 1);
  assert.equal(refreshes, 2);

  session.dispose();
});

// ============================================================================
// P1-03: Active File Deletion Ownership, Error Classification, Auto-Save Guard
// ============================================================================

test("P1-03: scanning unrelated workspace B never clears activeFileDeletedOnDisk belonging to A", () => {
  const state = {
    workspacePath: "/ws/A",
    fileTree: [],
    attachedFiles: [],
    activeFilePath: "/ws/A/report.od",
    activeFileKind: "od",
    activeFileDeletedOnDisk: true,
    isDirty: true,
    workspaceScanError: null,
  };

  const treeB = [makeFileNode("other.md", "/ws/B/other.md", "other.md")];
  const outcome = computeWorkspaceScanSuccess(state, "/ws/B", treeB, {
    forceSetTree: true,
  });

  assert.ok(outcome.patch);
  assert.equal(outcome.patch.workspacePath, "/ws/B");
  assert.equal(
    outcome.patch.activeFileDeletedOnDisk,
    undefined,
    "activeFileDeletedOnDisk must NOT be reset to false by unrelated workspace B scan"
  );
});

test("P1-03: scan failure classifies NotFound vs Permission/IO, protects buffer, and blocks auto-save", () => {
  assert.equal(
    classifyWorkspaceScanError("[WORKSPACE_NOT_FOUND] 工作区目录不可访问").kind,
    "not_found"
  );
  assert.equal(
    classifyWorkspaceScanError("[PERMISSION_DENIED] 读取目录失败").kind,
    "permission"
  );
  assert.equal(classifyWorkspaceScanError("[IO_ERROR] device offline").kind, "io");

  const baseState = {
    workspacePath: "/ws/A",
    fileTree: [makeFileNode("report.od", "/ws/A/report.od", "report.od", "od")],
    attachedFiles: [],
    activeFilePath: "/ws/A/report.od",
    activeFileKind: "od",
    activeFileDeletedOnDisk: false,
    isDirty: false,
    workspaceScanError: null,
  };

  // Root moved/deleted -> NotFound activates activeFileDeletedOnDisk & isDirty
  const notFound = computeWorkspaceScanFailure(
    baseState,
    "/ws/A",
    "[WORKSPACE_NOT_FOUND] 工作区目录不可访问"
  );
  assert.equal(notFound.error.kind, "not_found");
  assert.equal(notFound.shouldCancelAutoSave, true);
  assert.equal(notFound.shouldNotifyToast, true);
  assert.equal(notFound.patch.activeFileDeletedOnDisk, true);
  assert.equal(notFound.patch.isDirty, true);
  assert.deepEqual(notFound.patch.fileTree, []);

  // Repeat polling failure with same kind/workspace suppresses duplicate toast
  const repeat = computeWorkspaceScanFailure(
    { ...baseState, ...notFound.patch },
    "/ws/A",
    "[WORKSPACE_NOT_FOUND] 工作区目录不可访问"
  );
  assert.equal(repeat.shouldNotifyToast, false);

  // Permission error must NOT falsely mark file deleted or wipe fileTree, but MUST pause auto-save
  const perm = computeWorkspaceScanFailure(
    baseState,
    "/ws/A",
    "[PERMISSION_DENIED] 拒绝访问"
  );
  assert.equal(perm.error.kind, "permission");
  assert.equal(perm.shouldCancelAutoSave, true);
  assert.equal(perm.patch.activeFileDeletedOnDisk, undefined);
  assert.equal(perm.patch.fileTree, undefined);

  assert.equal(
    canScheduleAutoSave({
      autoSaveEnabled: true,
      isDirty: true,
      activeFilePath: "/ws/A/report.od",
      activeFileKind: "od",
      activeFileDeletedOnDisk: false,
      odCorruptError: null,
      workspacePath: "/ws/A",
      workspaceScanError: perm.error,
      workspaceWatchDegraded: null,
      isTauri: true,
    }),
    false
  );

  // Degraded watcher on active workspace also pauses auto-save
  assert.equal(
    canScheduleAutoSave({
      autoSaveEnabled: true,
      isDirty: true,
      activeFilePath: "/ws/A/report.od",
      activeFileKind: "od",
      activeFileDeletedOnDisk: false,
      odCorruptError: null,
      workspacePath: "/ws/A",
      workspaceScanError: null,
      workspaceWatchDegraded: {
        kind: "watcher",
        message: "watcher failed",
        workspacePath: "/ws/A",
      },
      isTauri: true,
    }),
    false
  );

  // Healthy workspace + existing file permits auto-save
  assert.equal(
    canScheduleAutoSave({
      autoSaveEnabled: true,
      isDirty: true,
      activeFilePath: "/ws/A/report.od",
      activeFileKind: "od",
      activeFileDeletedOnDisk: false,
      odCorruptError: null,
      workspacePath: "/ws/A",
      workspaceScanError: null,
      workspaceWatchDegraded: null,
      isTauri: true,
    }),
    true
  );
});

// ============================================================================
// P1-04: Save Commit Semantics, Failed Save Blocks Switch, Concurrent Edit Guard
// ============================================================================

test("P1-04: evaluateSaveCommit enforces same active file AND same editRevision", () => {
  const ok = evaluateSaveCommit(
    { targetPath: "C:\\ws\\doc.md", editRevision: 5 },
    { activeFilePath: "c:/ws/doc.md", editRevision: 5 }
  );
  assert.deepEqual(ok, {
    sameActiveFile: true,
    sameEditRevision: true,
    canClearDirtyAndDeleted: true,
  });

  // Edited while save was in flight
  const editedDuringSave = evaluateSaveCommit(
    { targetPath: "/ws/doc.md", editRevision: 5 },
    { activeFilePath: "/ws/doc.md", editRevision: 6 }
  );
  assert.deepEqual(editedDuringSave, {
    sameActiveFile: true,
    sameEditRevision: false,
    canClearDirtyAndDeleted: false,
  });

  // Switched to another file while save was in flight
  const switchedFile = evaluateSaveCommit(
    { targetPath: "/ws/docA.md", editRevision: 5 },
    { activeFilePath: "/ws/docB.md", editRevision: 5 }
  );
  assert.deepEqual(switchedFile, {
    sameActiveFile: false,
    sameEditRevision: false,
    canClearDirtyAndDeleted: false,
  });
});

test("P1-04: save-and-switch contract blocks switch on write failure and preserves dirty/deleted on concurrent edit", async () => {
  // Minimal faithful harness exercising evaluateSaveCommit + save-and-switch commit semantics
  const state = {
    activeFilePath: "/ws/deleted.od",
    isDirty: true,
    activeFileDeletedOnDisk: true,
    editRevision: 10,
    openedTargets: [],
  };

  async function runSaveAndSwitch(targetPath, writeFn) {
    const snapshot = {
      targetPath: state.activeFilePath,
      editRevision: state.editRevision,
    };
    let saved = false;
    try {
      await writeFn();
      const commit = evaluateSaveCommit(snapshot, state);
      if (commit.canClearDirtyAndDeleted) {
        state.isDirty = false;
        state.activeFileDeletedOnDisk = false;
      }
      saved = true;
    } catch {
      saved = false;
    }

    if (!saved || state.isDirty) {
      return false;
    }
    state.openedTargets.push(targetPath);
    state.activeFilePath = targetPath;
    state.editRevision += 1;
    state.isDirty = false;
    state.activeFileDeletedOnDisk = false;
    return true;
  }

  // Case 1: Write fails -> MUST return false, keep dirty & deletedOnDisk, MUST NOT switch
  const switchedOnFail = await runSaveAndSwitch("/ws/next.md", async () => {
    throw new Error("missing embedded asset");
  });
  assert.equal(switchedOnFail, false);
  assert.equal(state.activeFilePath, "/ws/deleted.od");
  assert.equal(state.isDirty, true);
  assert.equal(state.activeFileDeletedOnDisk, true);
  assert.deepEqual(state.openedTargets, []);

  // Case 2: User edits while save is in flight -> MUST NOT clear dirty or deletedOnDisk, MUST NOT switch
  const inflight = deferred();
  const pendingSwitch = runSaveAndSwitch("/ws/next.md", () => inflight.promise);
  state.editRevision += 1; // Concurrent edit during save
  inflight.resolve();
  const switchedWithConcurrentEdit = await pendingSwitch;
  assert.equal(switchedWithConcurrentEdit, false);
  assert.equal(state.activeFilePath, "/ws/deleted.od");
  assert.equal(state.isDirty, true);
  assert.equal(state.activeFileDeletedOnDisk, true);
  assert.deepEqual(state.openedTargets, []);

  // Case 3: Clean save with no concurrent edits -> clears flags and switches
  const switchedClean = await runSaveAndSwitch("/ws/next.md", async () => {});
  assert.equal(switchedClean, true);
  assert.equal(state.activeFilePath, "/ws/next.md");
  assert.equal(state.isDirty, false);
  assert.equal(state.activeFileDeletedOnDisk, false);
  assert.deepEqual(state.openedTargets, ["/ws/next.md"]);
});

// ============================================================================
// P1-05: Single-Flight Scan Coalescing & Stale-Root Rejection
// ============================================================================

test("P1-05: WorkspaceScanCoordinator coalesces concurrent refreshes to 1 in-flight + 1 trailing rescan", async () => {
  let activeCalls = 0;
  let maxConcurrent = 0;
  let totalCalls = 0;
  const gates = [deferred(), deferred()];
  const committed = [];

  const coordinator = new WorkspaceScanCoordinator({
    scan: async (root) => {
      const idx = totalCalls++;
      activeCalls += 1;
      maxConcurrent = Math.max(maxConcurrent, activeCalls);
      try {
        return await gates[idx].promise;
      } finally {
        activeCalls -= 1;
      }
    },
    getCurrentWorkspace: () => "/ws/A",
    onSuccess: (root, tree) => {
      committed.push({ root, count: tree.length });
    },
    onError: (root, err) => {
      assert.fail(`unexpected error for ${root}: ${String(err)}`);
    },
  });

  // Trigger 5 concurrent refreshes while scan 1 is in flight
  const p1 = coordinator.refresh("/ws/A");
  const p2 = coordinator.refresh("/ws/A");
  const p3 = coordinator.refresh("/ws/A");
  const p4 = coordinator.refresh("/ws/A");
  const p5 = coordinator.refresh("/ws/A");

  assert.equal(totalCalls, 1, "only 1 scan may be in flight for the same root");

  gates[0].resolve([makeFileNode("a.md", "/ws/A/a.md", "a.md")]);
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(totalCalls, 2, "burst of 4 trailing triggers must coalesce into exactly 1 rescan");

  gates[1].resolve([
    makeFileNode("a.md", "/ws/A/a.md", "a.md"),
    makeFileNode("b.md", "/ws/A/b.md", "b.md"),
  ]);

  await Promise.all([p1, p2, p3, p4, p5]);

  assert.equal(maxConcurrent, 1);
  assert.equal(totalCalls, 2);
  assert.deepEqual(committed, [
    { root: "/ws/A", count: 1 },
    { root: "/ws/A", count: 2 },
  ]);
});

test("P1-05: WorkspaceScanCoordinator discards stale root results and stale root errors after switching", async () => {
  let currentWorkspace = "/ws/A";
  const scanA = deferred();
  const scanB = deferred();
  const committed = [];
  const errors = [];

  const coordinator = new WorkspaceScanCoordinator({
    scan: (root) => (root === "/ws/A" ? scanA.promise : scanB.promise),
    getCurrentWorkspace: () => currentWorkspace,
    onSuccess: (root, tree) => {
      currentWorkspace = root;
      committed.push({ root, names: tree.map((n) => n.name) });
    },
    onError: (root, err) => {
      errors.push({ root, err: String(err) });
    },
  });

  const loadA = coordinator.load("/ws/A");
  const loadB = coordinator.load("/ws/B");

  scanB.resolve([makeFileNode("b.od", "/ws/B/b.od", "b.od", "od")]);
  await loadB;

  // Stale root A finishes later -> MUST NOT commit
  scanA.resolve([makeFileNode("a.od", "/ws/A/a.od", "a.od", "od")]);
  await loadA;

  assert.deepEqual(committed, [{ root: "/ws/B", names: ["b.od"] }]);
  assert.deepEqual(errors, []);

  // Also verify stale refresh error from old root does not surface after switch
  const staleRefreshA = deferred();
  const freshLoadC = deferred();
  const coordinator2 = new WorkspaceScanCoordinator({
    scan: (root) => (root === "/ws/A" ? staleRefreshA.promise : freshLoadC.promise),
    getCurrentWorkspace: () => currentWorkspace,
    onSuccess: (root, tree) => {
      currentWorkspace = root;
      committed.push({ root, names: tree.map((n) => n.name) });
    },
    onError: (root, err) => {
      errors.push({ root, err: String(err) });
    },
  });

  currentWorkspace = "/ws/A";
  const rA = coordinator2.refresh("/ws/A");
  const lC = coordinator2.load("/ws/C");
  freshLoadC.resolve([makeFileNode("c.md", "/ws/C/c.md", "c.md")]);
  await lC;

  staleRefreshA.reject(new Error("[WORKSPACE_NOT_FOUND] stale A deleted"));
  await rA;

  assert.deepEqual(errors, [], "stale root error must never be reported after switching to C");
  assert.equal(currentWorkspace, "/ws/C");
});
