import assert from "node:assert/strict";
import test from "node:test";
import { startWorkspaceWatchSession } from "../../src/lib/workspace/index.ts";
import { deferred } from "./helpers/workspaceSyncHarness.mjs";

test("P1-01/P1-02: subscribes before watch, verifies liveness, calibrates after watch, and pairs unwatch on dispose", async () => {
  const events = [];
  const unwatchedIds = [];
  let unlistenedChanged = 0;
  let unlistenedError = 0;
  let healthyCalled = 0;

  const session = startWorkspaceWatchSession({
    rootPath: "/ws/alpha",
    healthCheckIntervalMs: 0,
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
    getWatchStatus: async (id) => {
      events.push(`status:${id}`);
      return {
        watchId: id,
        active: true,
        state: "active",
        rootPath: "/ws/alpha",
        reason: null,
      };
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
    "status:7",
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
    healthCheckIntervalMs: 0,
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
    getWatchStatus: async (id) => ({
      watchId: id,
      active: true,
      state: "active",
      rootPath: "/ws/early-unmount",
      reason: null,
    }),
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

  await Promise.resolve();
  await Promise.resolve();
  session.dispose();

  watchDeferred.resolve(99);
  await session.ready;

  assert.deepEqual(unwatchedIds, [99]);
  assert.equal(unlistened, 2);
  assert.equal(healthy, 0);
  assert.equal(refreshed, 0);
});

test("M03: startup runtime error for resolving token is NOT cleared back to healthy when watchWorkspace resolves", async () => {
  const watchDeferred = deferred();
  let errorHandler = null;
  const degradedList = [];
  const intervals = [];
  let clearedIntervals = 0;
  let healthyCalls = 0;
  let refreshes = 0;

  const session = startWorkspaceWatchSession({
    rootPath: "/ws/startup-err",
    healthCheckIntervalMs: 0,
    subscribeChanged: async () => () => {},
    subscribeError: async (handler) => {
      errorHandler = handler;
      return () => {};
    },
    watchWorkspace: () => watchDeferred.promise,
    unwatchWorkspace: async () => true,
    getWatchStatus: async (id) => ({
      watchId: id,
      active: true,
      state: "active",
      rootPath: "/ws/startup-err",
      reason: null,
    }),
    isDocumentVisible: () => true,
    getCurrentWorkspace: () => "/ws/startup-err",
    onRefreshNeeded: () => {
      refreshes += 1;
    },
    onDegraded: (d) => {
      degradedList.push(d);
    },
    onHealthy: () => {
      healthyCalls += 1;
    },
    setIntervalFn: (fn, ms) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearIntervalFn: () => {
      clearedIntervals += 1;
    },
  });

  // Allow subscriptions to attach while watchWorkspace is still pending
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(errorHandler, "error subscription must be registered before watch resolves");

  // Runtime error arrives for token 21 BEFORE watchWorkspace(21) IPC reply reaches JS
  errorHandler({
    rootPath: "/ws/startup-err",
    watchId: 21,
    kind: "permission",
    message: "notify permission error during startup",
  });
  assert.equal(degradedList.length, 1);
  assert.equal(intervals.length, 1, "degraded polling must start");

  // Now watchWorkspace resolves with that SAME token 21
  watchDeferred.resolve(21);
  await session.ready;

  assert.equal(
    healthyCalls,
    0,
    "watchWorkspace resolve MUST NOT mark healthy when token 21 already errored during startup"
  );
  assert.equal(
    clearedIntervals,
    0,
    "watchWorkspace resolve MUST NOT stop degraded polling when token 21 errored during startup"
  );
  assert.equal(refreshes, 1, "calibration refresh still executes");

  session.dispose();
  assert.equal(clearedIntervals, 1);
});

test("M03: stale startup error from old token does NOT block healthy recovery of genuinely newer verified token", async () => {
  const watchDeferred = deferred();
  let errorHandler = null;
  const degradedList = [];
  let healthyCalls = 0;

  const session = startWorkspaceWatchSession({
    rootPath: "/ws/new-gen",
    healthCheckIntervalMs: 0,
    subscribeChanged: async () => () => {},
    subscribeError: async (handler) => {
      errorHandler = handler;
      return () => {};
    },
    watchWorkspace: () => watchDeferred.promise,
    unwatchWorkspace: async () => true,
    getWatchStatus: async (id) => ({
      watchId: id,
      active: true,
      state: "active",
      rootPath: "/ws/new-gen",
      reason: null,
    }),
    isDocumentVisible: () => true,
    getCurrentWorkspace: () => "/ws/new-gen",
    onRefreshNeeded: () => {},
    onDegraded: (d) => {
      degradedList.push(d);
    },
    onHealthy: () => {
      healthyCalls += 1;
    },
    setIntervalFn: () => 1,
    clearIntervalFn: () => {},
  });

  await Promise.resolve();
  await Promise.resolve();

  // Error from OLD token 20 arrives while new token 21 is starting
  errorHandler({
    rootPath: "/ws/new-gen",
    watchId: 20,
    kind: "watcher",
    message: "old generation error",
  });
  assert.equal(degradedList.length, 1);

  // New generation token 21 resolves and getWatchStatus(21) confirms active: true
  watchDeferred.resolve(21);
  await session.ready;

  assert.equal(
    healthyCalls,
    1,
    "verified new generation token 21 may clear degraded state from old token 20"
  );
  session.dispose();
});

test("M03: detached backend handle is detected via getWatchStatus health check, degrades, and triggers single rebuild", async () => {
  let backendActive = true;
  const degradedList = [];
  const rebuildEvents = [];
  const unwatchedIds = [];
  const intervals = [];
  let refreshes = 0;

  const session = startWorkspaceWatchSession({
    rootPath: "/ws/detach",
    healthCheckIntervalMs: 15000,
    pollIntervalMs: 2500,
    subscribeChanged: async () => () => {},
    subscribeError: async () => () => {},
    watchWorkspace: async () => 31,
    unwatchWorkspace: async (id) => {
      unwatchedIds.push(id);
      return true;
    },
    getWatchStatus: async (id) =>
      backendActive
        ? {
            watchId: id,
            active: true,
            state: "active",
            rootPath: "/ws/detach",
            reason: null,
          }
        : {
            watchId: id,
            active: false,
            state: "detached_emit_error",
            rootPath: "/ws/detach",
            reason: "emit IPC failed",
          },
    isDocumentVisible: () => true,
    getCurrentWorkspace: () => "/ws/detach",
    onRefreshNeeded: () => {
      refreshes += 1;
    },
    onDegraded: (d) => {
      degradedList.push(d);
    },
    onHealthy: () => {},
    onRebuildNeeded: (rootPath, status) => {
      rebuildEvents.push({ rootPath, status });
    },
    setIntervalFn: (fn, ms) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearIntervalFn: () => {},
  });

  await session.ready;
  assert.equal(degradedList.length, 0);
  assert.equal(refreshes, 1);
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].ms, 15000, "healthy session runs periodic health check timer");

  // Backend detaches watcher on emit failure without being able to emit an error event
  backendActive = false;

  // Focus / periodic checkHealth discovers the detached handle
  const alive = await session.checkHealth();
  assert.equal(alive, false);
  assert.equal(degradedList.length, 1);
  assert.equal(degradedList[0].kind, "watcher");
  assert.match(degradedList[0].message, /emit IPC failed/);
  assert.equal(refreshes, 2, "must trigger resync refresh on detached handle");
  assert.equal(rebuildEvents.length, 1, "must trigger rebuild exactly once");
  assert.equal(rebuildEvents[0].status.state, "detached_emit_error");
  assert.equal(
    intervals.some((i) => i.ms === 2500),
    true,
    "must enter degraded polling"
  );

  // Subsequent checkHealth does NOT spam rebuild
  assert.equal(await session.checkHealth(), false);
  assert.equal(rebuildEvents.length, 1);

  session.dispose();
  assert.deepEqual(
    unwatchedIds,
    [],
    "already-detached token does not need redundant unwatch"
  );
});

test("P1-02: event subscription failure enters visible degraded mode, polls, and runs calibration scan", async () => {
  const degradedList = [];
  const intervals = [];
  let cleared = 0;
  let refreshes = 0;
  let watchCalled = 0;

  const session = startWorkspaceWatchSession({
    rootPath: "/ws/sub-fail",
    healthCheckIntervalMs: 0,
    subscribeChanged: async () => {
      throw new Error("IPC listen denied");
    },
    subscribeError: async () => () => {},
    watchWorkspace: async () => {
      watchCalled += 1;
      return 1;
    },
    unwatchWorkspace: async () => true,
    getWatchStatus: async (id) => ({
      watchId: id,
      active: true,
      state: "active",
      rootPath: "/ws/sub-fail",
      reason: null,
    }),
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

  assert.equal(watchCalled, 0);
  assert.equal(degradedList.length, 1);
  assert.equal(degradedList[0].kind, "watcher");
  assert.equal(refreshes, 1);
  assert.equal(intervals.length, 1);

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
    healthCheckIntervalMs: 0,
    subscribeChanged: async () => () => {},
    subscribeError: async (handler) => {
      errorHandler = handler;
      return () => {};
    },
    watchWorkspace: async () => 15,
    unwatchWorkspace: async () => true,
    getWatchStatus: async (id) => ({
      watchId: id,
      active: true,
      state: "active",
      rootPath: "/ws/runtime-err",
      reason: null,
    }),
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
