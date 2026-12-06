import assert from "node:assert/strict";
import test from "node:test";
import {
  WorkspaceScanCoordinator,
  canScheduleAutoSave,
  classifyWorkspaceScanError,
  classifyWorkspaceWatchError,
  computeWorkspaceScanFailure,
  computeWorkspaceScanSuccess,
} from "../../src/lib/workspace/index.ts";
import { deferred, makeFileNode } from "./helpers/workspaceSyncHarness.mjs";

test("M04: strict structured prefix classifier never misclassifies os error 32 as not_found", () => {
  assert.equal(
    classifyWorkspaceScanError("[WORKSPACE_NOT_FOUND] 工作区目录不可访问").kind,
    "not_found"
  );
  assert.equal(
    classifyWorkspaceScanError("[NOT_A_DIRECTORY] 工作区路径不是有效目录").kind,
    "not_a_directory"
  );
  assert.equal(
    classifyWorkspaceScanError("[PERMISSION_DENIED] 读取目录失败").kind,
    "permission"
  );
  assert.equal(
    classifyWorkspaceScanError("[IO_ERROR] device offline").kind,
    "io_error"
  );
  assert.equal(
    classifyWorkspaceScanError(
      "[IO_ERROR] 读取目录项元数据失败: The process cannot access the file because it is being used by another process. (os error 32)"
    ).kind,
    "io_error",
    "os error 32 MUST classify as io_error, NEVER not_found"
  );
  assert.equal(
    classifyWorkspaceScanError(
      "unexpected failure containing os error 32 and os error 3 text"
    ).kind,
    "io_error",
    "unprefixed strings must never trigger substring-guessed not_found"
  );
  assert.equal(
    classifyWorkspaceWatchError("[NOT_A_DIRECTORY] 监听目标不是有效目录").kind,
    "not_a_directory"
  );
  assert.equal(
    classifyWorkspaceWatchError("[WATCHER_CANCELLED] cancelled").kind,
    "watcher"
  );
});

test("P1-03/M04: scanning unrelated workspace B never clears activeFileDeletedOnDisk or activeFileSyncUncertain belonging to A", () => {
  const state = {
    workspacePath: "/ws/A",
    fileTree: [],
    attachedFiles: [],
    activeFilePath: "/ws/A/report.od",
    activeFileKind: "od",
    activeFileDeletedOnDisk: true,
    activeFileSyncUncertain: true,
    isDirty: true,
    workspaceScanError: {
      kind: "permission",
      message: "[PERMISSION_DENIED] denied",
      workspacePath: "/ws/A",
    },
  };

  const treeB = [makeFileNode("other.md", "/ws/B/other.md", "other.md")];
  const outcome = computeWorkspaceScanSuccess(state, "/ws/B", treeB, {
    forceSetTree: true,
  });

  assert.ok(outcome.patch);
  assert.equal(outcome.patch.workspacePath, "/ws/B");
  assert.equal(outcome.patch.workspaceScanError, null);
  assert.equal(
    outcome.patch.activeFileDeletedOnDisk,
    undefined,
    "activeFileDeletedOnDisk must NOT be reset by unrelated workspace B scan"
  );
  assert.equal(
    outcome.patch.activeFileSyncUncertain,
    undefined,
    "activeFileSyncUncertain must NOT be reset by unrelated workspace B scan"
  );
});

test("P1-03/M04: IO/permission failure marks activeFileSyncUncertain without falsely marking deleted and blocks auto-save", () => {
  const baseState = {
    workspacePath: "/ws/A",
    fileTree: [makeFileNode("report.od", "/ws/A/report.od", "report.od", "od")],
    attachedFiles: [],
    activeFilePath: "/ws/A/report.od",
    activeFileKind: "od",
    activeFileDeletedOnDisk: false,
    activeFileSyncUncertain: false,
    isDirty: false,
    workspaceScanError: null,
  };

  const ioFail = computeWorkspaceScanFailure(
    baseState,
    "/ws/A",
    "[IO_ERROR] 读取目录项元数据失败: sharing violation (os error 32)"
  );
  assert.equal(ioFail.error.kind, "io_error");
  assert.equal(ioFail.shouldCancelAutoSave, true);
  assert.equal(ioFail.patch.activeFileDeletedOnDisk, undefined);
  assert.equal(ioFail.patch.fileTree, undefined);
  assert.equal(ioFail.patch.activeFileSyncUncertain, true);

  // Even if workspaceScanError and workspaceWatchDegraded are cleared after switching to B,
  // activeFileSyncUncertain STILL blocks auto-save for A's active file!
  assert.equal(
    canScheduleAutoSave({
      autoSaveEnabled: true,
      isDirty: true,
      activeFilePath: "/ws/A/report.od",
      activeFileKind: "od",
      activeFileDeletedOnDisk: false,
      activeFileSyncUncertain: true,
      odCorruptError: null,
      workspacePath: "/ws/B",
      workspaceScanError: null,
      workspaceWatchDegraded: null,
      isTauri: true,
    }),
    false
  );

  // NotFound activates activeFileDeletedOnDisk & clears fileTree
  const notFound = computeWorkspaceScanFailure(
    baseState,
    "/ws/A",
    "[WORKSPACE_NOT_FOUND] 工作区目录不可访问"
  );
  assert.equal(notFound.error.kind, "not_found");
  assert.equal(notFound.patch.activeFileDeletedOnDisk, true);
  assert.equal(notFound.patch.isDirty, true);
  assert.deepEqual(notFound.patch.fileTree, []);
});

test("M05: refresh(A) arriving while load(B) is pending MUST NOT cancel load(B)", async () => {
  let displayedRoot = "/ws/A";
  const scanB = deferred();
  const scanCalls = [];
  const committed = [];

  const coordinator = new WorkspaceScanCoordinator({
    scan: async (root) => {
      scanCalls.push(root);
      if (root === "/ws/B") {
        return await scanB.promise;
      }
      return [makeFileNode("a.md", "/ws/A/a.md", "a.md")];
    },
    getCurrentWorkspace: () => displayedRoot,
    onSuccess: (root, tree) => {
      displayedRoot = root;
      committed.push({ root, names: tree.map((n) => n.name) });
    },
    onError: (root, err) => {
      assert.fail(`unexpected error for ${root}: ${String(err)}`);
    },
  });

  // Displayed root is still A; user opens workspace B -> load(B) is pending
  const loadBPromise = coordinator.load("/ws/B");
  assert.deepEqual(scanCalls, ["/ws/B"]);

  // Stale refresh for old displayed root A arrives while load(B) is in flight
  const refreshAResult = await coordinator.refresh("/ws/A");
  assert.equal(refreshAResult, false, "old-root refresh(A) must be ignored");
  assert.deepEqual(
    scanCalls,
    ["/ws/B"],
    "old-root refresh(A) must NOT start a scan or supersede load(B)"
  );

  // B finishes -> MUST return true and commit root B
  scanB.resolve([makeFileNode("b.od", "/ws/B/b.od", "b.od", "od")]);
  const loadBResult = await loadBPromise;
  assert.equal(loadBResult, true, "load(B) must succeed despite refresh(A)");
  assert.equal(displayedRoot, "/ws/B");
  assert.deepEqual(committed, [{ root: "/ws/B", names: ["b.od"] }]);
});

test("M05: repeated load(A) and refresh(A) on the same root coalesce onto 1 in-flight + 1 trailing scan", async () => {
  let activeCalls = 0;
  let maxConcurrent = 0;
  let totalCalls = 0;
  let displayedRoot = "/ws/A";
  const gates = [deferred(), deferred()];
  const committed = [];

  const coordinator = new WorkspaceScanCoordinator({
    scan: async () => {
      const idx = totalCalls++;
      activeCalls += 1;
      maxConcurrent = Math.max(maxConcurrent, activeCalls);
      try {
        return await gates[idx].promise;
      } finally {
        activeCalls -= 1;
      }
    },
    getCurrentWorkspace: () => displayedRoot,
    onSuccess: (root, tree, opts) => {
      displayedRoot = root;
      committed.push({ root, count: tree.length, isLoad: opts.isLoad });
    },
    onError: (root, err) => {
      assert.fail(`unexpected error for ${root}: ${String(err)}`);
    },
  });

  const p1 = coordinator.load("/ws/A");
  const p2 = coordinator.load("/ws/A");
  const p3 = coordinator.refresh("/ws/A");
  const p4 = coordinator.load("/ws/A");

  assert.equal(totalCalls, 1, "same-root load/refresh burst must open only 1 scan");

  gates[0].resolve([makeFileNode("a.md", "/ws/A/a.md", "a.md")]);
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(
    totalCalls,
    2,
    "burst of trailing load/refresh calls must coalesce into 1 trailing rescan"
  );

  gates[1].resolve([
    makeFileNode("a.md", "/ws/A/a.md", "a.md"),
    makeFileNode("b.md", "/ws/A/b.md", "b.md"),
  ]);

  const results = await Promise.all([p1, p2, p3, p4]);
  assert.deepEqual(results, [true, true, true, true]);
  assert.equal(maxConcurrent, 1);
  assert.equal(totalCalls, 2);
  assert.deepEqual(committed, [
    { root: "/ws/A", count: 1, isLoad: true },
    { root: "/ws/A", count: 2, isLoad: true },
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

  scanA.resolve([makeFileNode("a.od", "/ws/A/a.od", "a.od", "od")]);
  await loadA;

  assert.deepEqual(committed, [{ root: "/ws/B", names: ["b.od"] }]);
  assert.deepEqual(errors, []);

  // Failed load(B) restores targetRoot to displayed root A so subsequent refresh(A) works again
  const coordinator2 = new WorkspaceScanCoordinator({
    scan: async (root) => {
      if (root === "/ws/bad") {
        throw new Error("[WORKSPACE_NOT_FOUND] missing");
      }
      return [makeFileNode("a.md", "/ws/A/a.md", "a.md")];
    },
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
  assert.equal(await coordinator2.load("/ws/bad"), false);
  assert.equal(await coordinator2.refresh("/ws/A"), true);
});

test("P1-05: WorkspaceScanCoordinator restores targetRootKey to displayed root A after coalesced load(B)+refresh(B) fails on first scan", async () => {
  let displayedRoot = "/ws/A";
  const scanBGates = [];
  const scanCalls = [];
  const committed = [];
  const errors = [];

  const coordinator = new WorkspaceScanCoordinator({
    scan: async (root) => {
      scanCalls.push(root);
      if (root === "/ws/B") {
        const g = deferred();
        scanBGates.push(g);
        return await g.promise;
      }
      return [
        makeFileNode("a-updated.od", "/ws/A/a-updated.od", "a-updated.od", "od"),
      ];
    },
    getCurrentWorkspace: () => displayedRoot,
    onSuccess: (root, tree) => {
      displayedRoot = root;
      committed.push({ root, names: tree.map((n) => n.name) });
    },
    onError: (root, err, opts) => {
      errors.push({ root, err: String(err), isLoad: opts.isLoad });
    },
  });

  // 1. Displayed root is A -> start load(B) and coalesce refresh(B) onto the same slot
  const loadB = coordinator.load("/ws/B");
  const refreshB = coordinator.refresh("/ws/B");
  assert.deepEqual(scanCalls, ["/ws/B"]);

  // 2. First scan of B fails
  scanBGates[0].reject(new Error("[WORKSPACE_NOT_FOUND] B missing"));
  assert.deepEqual(await Promise.all([loadB, refreshB]), [false, false]);
  assert.equal(displayedRoot, "/ws/A");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].isLoad, true);
  assert.deepEqual(
    scanCalls,
    ["/ws/B"],
    "must not run doomed trailing plain refresh against unloaded B"
  );

  // 3. Subsequent refresh(A) MUST succeed and update displayed root A!
  const refreshAResult = await coordinator.refresh("/ws/A");
  assert.equal(
    refreshAResult,
    true,
    "displayed root A must retain refresh capability after coalesced load(B)+refresh(B) failure"
  );
  assert.deepEqual(committed, [{ root: "/ws/A", names: ["a-updated.od"] }]);

  // 4. Also verify coalesced load(B)+load(B): first fails, second retries load(B) and fails -> refresh(A) still works!
  scanBGates.length = 0;
  const loadB1 = coordinator.load("/ws/B");
  const loadB2 = coordinator.load("/ws/B");
  scanBGates[0].reject(new Error("[IO_ERROR] transient 1"));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(scanBGates.length, 2, "coalesced second load(B) retries loading B");
  scanBGates[1].reject(new Error("[IO_ERROR] transient 2"));
  assert.deepEqual(await Promise.all([loadB1, loadB2]), [false, false]);
  assert.equal(await coordinator.refresh("/ws/A"), true);
});
