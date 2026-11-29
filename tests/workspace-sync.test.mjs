import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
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
  classifyWorkspaceWatchError,
  computeWorkspaceScanFailure,
  computeWorkspaceScanSuccess,
  evaluateSaveCommit,
  startWorkspaceWatchSession,
} from "../src/lib/workspaceSync.ts";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, "..");
const TAURI_BRIDGE_URL = pathToFileURL(
  path.join(REPO_ROOT, "src", "lib", "tauriBridge.ts")
).href;
const AGENT_ENGINE_URL = pathToFileURL(
  path.join(REPO_ROOT, "src", "lib", "agentEngine.ts")
).href;

// ============================================================================
// In-Memory Browser Storage & Controllable Tauri Bridge Harness for Real Store
// ============================================================================

class MemoryStorage {
  constructor() {
    this.map = new Map();
  }
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.map.set(String(key), String(value));
  }
  removeItem(key) {
    this.map.delete(String(key));
  }
  key(index) {
    return [...this.map.keys()][index] ?? null;
  }
}

const memoryStorage = new MemoryStorage();
globalThis.localStorage = memoryStorage;
globalThis.window = { __TAURI_INTERNALS__: {} };

const bridgeState = {
  isTauri: true,
  scanWorkspace: async () => [],
  readOdFile: async () => {
    throw new Error("readOdFile not configured");
  },
  readWorkspaceFile: async () => {
    throw new Error("readWorkspaceFile not configured");
  },
  writeOdFile: async () => {
    throw new Error("writeOdFile not configured");
  },
  writeTextFile: async () => {},
  pickSaveOdPath: async () => null,
  switchDocumentSessionCalls: [],
};

globalThis.__ONEDOC_TEST_BRIDGE__ = bridgeState;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const candidate = path.resolve(parentDir, specifier);
      if (!path.extname(candidate)) {
        for (const ext of [".ts", ".tsx", ".js", ".mjs"]) {
          const withExt = `${candidate}${ext}`;
          if (fs.existsSync(withExt)) {
            return {
              url: pathToFileURL(withExt).href,
              shortCircuit: true,
            };
          }
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === TAURI_BRIDGE_URL) {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          const b = () => globalThis.__ONEDOC_TEST_BRIDGE__;
          export const isTauriRuntime = () => Boolean(b().isTauri);
          export const scanWorkspace = (...args) => b().scanWorkspace(...args);
          export const readOdFile = (...args) => b().readOdFile(...args);
          export const readWorkspaceFile = (...args) => b().readWorkspaceFile(...args);
          export const writeOdFile = (...args) => b().writeOdFile(...args);
          export const writeTextFile = (...args) => b().writeTextFile(...args);
          export const pickSaveOdPath = (...args) => b().pickSaveOdPath(...args);
          export const analyzeDocxStyles = async () => { throw new Error("unused"); };
          export const applyRoleMappingToProfile = async () => { throw new Error("unused"); };
          export const checkInstalledFonts = async () => [];
          export const compileOdPreviewBase64 = async () => "";
          export const createSampleWorkspace = async () => "";
          export const deleteInstalledStyle = async () => false;
          export const exportDocx = async () => "";
          export const exportDocxRedline = async () => "";
          export const exportPdf = async () => ({ ok: false, message: "unused" });
          export const exportStyleOds = async () => "";
          export const extractDocxStyleProfile = async () => { throw new Error("unused"); };
          export const importDocxToAstWithMapping = async () => { throw new Error("unused"); };
          export const importStyleOds = async () => { throw new Error("unused"); };
          export const listInstalledStyles = async () => [];
          export const migrateLegacyStyles = async () => [];
          export const pickDocxFile = async () => null;
          export const pickExportOdsPath = async () => null;
          export const pickImportOdsFile = async () => null;
          export const pickSaveDocxPath = async () => null;
          export const pickSavePdfPath = async () => null;
          export const pickWorkspaceFolder = async () => null;
          export const saveInstalledStyle = async (p) => p;
        `,
      };
    }
    if (url === AGENT_ENGINE_URL) {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          export const refreshAgentSessions = async () => {};
          export const switchDocumentSession = async (p) => {
            globalThis.__ONEDOC_TEST_BRIDGE__.switchDocumentSessionCalls.push(p);
          };
        `,
      };
    }
    return nextLoad(url, context);
  },
});

const { useAppStore } = await import("../src/store/useAppStore.ts");
const { BUILTIN_STYLE_PRESETS, cloneStyleProfile } = await import(
  "../src/presets/stylePresets.ts"
);
const { serializeBlocksWithLineMap } = await import(
  "../src/lib/odXmlCodec.ts"
);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFileNode(name, filePath, relativePath, kind = "md", size = 100) {
  return {
    name,
    path: filePath,
    relativePath,
    isDir: false,
    kind,
    size,
  };
}

function makeDirNode(name, dirPath, relativePath, children = []) {
  return {
    name,
    path: dirPath,
    relativePath,
    isDir: true,
    kind: "dir",
    children,
  };
}

function makeOdPayload(filePath, docId, paragraphText, assets = {}) {
  const style = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  const doc = {
    id: docId,
    title: "测试文档",
    styleProfileId: style.id,
    updatedAt: "2026-11-29T10:00:00Z",
    blocks: [
      {
        type: "paragraph",
        id: "p1",
        runs: [{ text: paragraphText }],
      },
    ],
  };
  const docXml = serializeBlocksWithLineMap(doc.blocks, { profile: style }).xml;
  return {
    path: filePath,
    manifest: {
      format: "onedoc-document",
      schemaVersion: 1,
      docId,
      title: doc.title,
      templateId: style.id,
      templateName: style.name,
      templateHash: "hash-test",
      updatedAt: doc.updatedAt,
    },
    document: doc,
    docXml,
    templateSnapshot: style,
    docOverrides: {},
    assets,
    warnings: [],
    error: null,
  };
}

function makeOdSaveResult(filePath, doc, templateSnapshot, assets = {}) {
  const docXml = serializeBlocksWithLineMap(doc.blocks, {
    profile: templateSnapshot,
  }).xml;
  return {
    path: filePath,
    manifest: {
      format: "onedoc-document",
      schemaVersion: 1,
      docId: doc.id,
      title: doc.title,
      templateId: templateSnapshot.id,
      templateName: templateSnapshot.name,
      templateHash: "hash-saved",
      updatedAt: new Date().toISOString(),
    },
    docXml,
    document: structuredClone(doc),
    assets: { ...assets },
    assetsWritten: Object.keys(assets).length,
    assetsRemoved: 0,
    warnings: [],
  };
}

function getParagraphText(doc) {
  const p = doc.blocks.find((b) => b.type === "paragraph");
  return p ? p.runs.map((r) => r.text).join("") : "";
}

function resetStoreHarness() {
  memoryStorage.clear();
  bridgeState.isTauri = true;
  bridgeState.scanWorkspace = async () => [];
  bridgeState.readOdFile = async () => {
    throw new Error("readOdFile not configured");
  };
  bridgeState.readWorkspaceFile = async () => {
    throw new Error("readWorkspaceFile not configured");
  };
  bridgeState.writeOdFile = async () => {
    throw new Error("writeOdFile not configured");
  };
  bridgeState.writeTextFile = async () => {};
  bridgeState.pickSaveOdPath = async () => null;
  bridgeState.switchDocumentSessionCalls = [];

  useAppStore.setState({
    workspacePath: null,
    fileTree: [],
    workspaceScanError: null,
    workspaceWatchDegraded: null,
    activeFilePath: null,
    activeFileName: "welcome.od",
    activeFileKind: "welcome",
    activeFileDeletedOnDisk: false,
    activeFileSyncUncertain: false,
    odCorruptError: null,
    pendingOdRecoveryDraft: null,
    pendingSwitchNode: null,
    isDirty: false,
    autoSaveEnabled: true,
    toast: null,
  });
}

// ============================================================================
// Path Normalization & M09 (POSIX Backslash Filenames)
// ============================================================================

test("pathUtils & M09: Windows drive/UNC/verbatim normalize slashes+case; POSIX preserves case AND literal backslashes", () => {
  assert.equal(isWindowsStylePath("C:\\Docs\\A"), true);
  assert.equal(isWindowsStylePath("\\\\Server\\Share\\Dir"), true);
  assert.equal(isWindowsStylePath("\\\\?\\C:\\Docs\\A"), true);
  assert.equal(isWindowsStylePath("/home/user/Docs"), false);
  assert.equal(isWindowsStylePath("/ws/a\\b.md"), false);
  assert.equal(isWindowsStylePath("/\\weird.md"), false);
  assert.equal(isWindowsStylePath("/ws/a\\b.md", "win32"), false);
  assert.equal(isWindowsStylePath("docs\\note.md", "win32"), true);
  assert.equal(isWindowsStylePath("docs\\note.md"), false);

  assert.equal(normalizeFsPath("C:\\Docs\\A\\"), "c:/docs/a");
  assert.equal(normalizeFsPath("\\\\?\\C:\\Docs\\A"), "c:/docs/a");
  assert.equal(
    normalizeFsPath("\\\\?\\UNC\\Server\\Share\\Dir\\"),
    "//server/share/dir"
  );
  assert.equal(pathsEqual("C:\\Docs\\Note.MD", "c:/docs/note.md"), true);
  assert.equal(normalizeFsPath("docs\\note.md", "win32"), "docs/note.md");

  assert.equal(normalizeFsPath("/home/user/A/"), "/home/user/A");
  assert.equal(normalizeFsPath("/home/user/a/"), "/home/user/a");
  assert.equal(
    pathsEqual("/home/user/A/note.md", "/home/user/a/note.md"),
    false
  );
  assert.equal(dirNamesEqualForPath("/home/user", "A", "a"), false);
  assert.equal(dirNamesEqualForPath("C:\\ws", "A", "a"), true);

  // M09: POSIX `/ws/a\b.md` and `/ws/a/b.md` MUST generate distinct keys and never collide
  assert.equal(normalizeFsPath("/ws/a\\b.md"), "/ws/a\\b.md");
  assert.equal(normalizeFsPath("/ws/a/b.md"), "/ws/a/b.md");
  assert.notEqual(
    normalizeFsPath("/ws/a\\b.md"),
    normalizeFsPath("/ws/a/b.md")
  );
  assert.equal(pathsEqual("/ws/a\\b.md", "/ws/a/b.md"), false);
  assert.deepEqual(getRelativeSegmentsWithinRoot("/ws/a\\b.md", "/ws"), [
    "a\\b.md",
  ]);
  assert.deepEqual(getRelativeSegmentsWithinRoot("/ws/a/b.md", "/ws"), [
    "a",
    "b.md",
  ]);
  assert.equal(isWorkspaceTrackedPath("/ws/a\\b.md", "/ws"), true);
  assert.equal(isWorkspaceTrackedPath("/ws/a/b.md", "/ws"), true);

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

test("M09: deleting POSIX /ws/a\\b.md while /ws/a/b.md still exists detects deletion (and vice versa)", () => {
  const treeOnlySlash = [
    makeDirNode("a", "/ws/a", "a", [
      makeFileNode("b.md", "/ws/a/b.md", "a/b.md"),
    ]),
  ];
  const outcomeBackslashDeleted = computeWorkspaceScanSuccess(
    {
      workspacePath: "/ws",
      fileTree: [
        ...treeOnlySlash,
        makeFileNode("a\\b.md", "/ws/a\\b.md", "a\\b.md"),
      ],
      attachedFiles: [],
      activeFilePath: "/ws/a\\b.md",
      activeFileKind: "md",
      activeFileDeletedOnDisk: false,
      activeFileSyncUncertain: false,
      isDirty: false,
      workspaceScanError: null,
    },
    "/ws",
    treeOnlySlash
  );
  assert.equal(
    outcomeBackslashDeleted.patch?.activeFileDeletedOnDisk,
    true,
    "existence of /ws/a/b.md must NOT mask deletion of /ws/a\\b.md"
  );

  // Ghost node for deleted /ws/a\b.md appears as sibling of dir `a`, not merged inside `a/`
  const display = buildDisplayFileTree(
    treeOnlySlash,
    "/ws",
    "/ws/a\\b.md",
    "a\\b.md",
    "md",
    true
  );
  assert.equal(display.length, 2);
  assert.ok(
    display.some(
      (n) => !n.isDir && n.name === "a\\b.md" && n.deletedOnDisk === true
    )
  );
  assert.ok(
    display.some(
      (n) =>
        n.isDir &&
        n.name === "a" &&
        !n.deletedOnDisk &&
        n.children?.length === 1 &&
        n.children[0].path === "/ws/a/b.md"
    )
  );

  // Vice versa: deleting /ws/a/b.md while /ws/a\b.md still exists detects deletion of /ws/a/b.md
  const treeOnlyBackslash = [makeFileNode("a\\b.md", "/ws/a\\b.md", "a\\b.md")];
  const outcomeSlashDeleted = computeWorkspaceScanSuccess(
    {
      workspacePath: "/ws",
      fileTree: [...treeOnlyBackslash, ...treeOnlySlash],
      attachedFiles: [],
      activeFilePath: "/ws/a/b.md",
      activeFileKind: "md",
      activeFileDeletedOnDisk: false,
      activeFileSyncUncertain: false,
      isDirty: false,
      workspaceScanError: null,
    },
    "/ws",
    treeOnlyBackslash
  );
  assert.equal(
    outcomeSlashDeleted.patch?.activeFileDeletedOnDisk,
    true,
    "existence of /ws/a\\b.md must NOT mask deletion of /ws/a/b.md"
  );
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

  assert.equal(
    display.length,
    2,
    "must create separate ghost dir A instead of merging into a"
  );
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
// P1-01, P1-02 & M03: Watcher Lifecycle, Startup Error Preservation, Health Check
// ============================================================================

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

// ============================================================================
// P1-03 & M04: Strict Structured Error Classification & Cross-Workspace Protection
// ============================================================================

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

// ============================================================================
// P1-05 & M05: Scan Coordinator (Old-Root Refresh Isolation & Same-Root Coalescing)
// ============================================================================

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

// ============================================================================
// P1-04 & M02: Pure Save Commit Evaluator (Document ID + Revision + Corrupt Guard)
// ============================================================================

test("P1-04/M02: evaluateSaveCommit enforces docId, activeFile, editRevision, and odCorruptError", () => {
  const ok = evaluateSaveCommit(
    { targetPath: "C:\\ws\\doc.md", docId: "d1", editRevision: 5 },
    {
      activeFilePath: "c:/ws/doc.md",
      activeFileKind: "md",
      docId: "d1",
      editRevision: 5,
      odCorruptError: null,
    }
  );
  assert.equal(ok.canClearDirtyAndDeleted, true);
  assert.equal(ok.canClearRecoveryDraft, true);

  // Different document id at same path or unsaved Save As -> rejected
  const crossDocSaveAs = evaluateSaveCommit(
    { targetPath: "/ws/doc1.od", docId: "d1", editRevision: 3, isSaveAs: true },
    {
      activeFilePath: null,
      activeFileKind: "od",
      docId: "d2",
      editRevision: 3,
      odCorruptError: null,
    }
  );
  assert.equal(crossDocSaveAs.sameDocument, false);
  assert.equal(crossDocSaveAs.canBindSaveAsPath, false);
  assert.equal(crossDocSaveAs.canClearRecoveryDraft, false);

  // Same document edited to corrupt XML during save -> cannot clear dirty or recovery draft
  const editedToCorrupt = evaluateSaveCommit(
    { targetPath: "/ws/doc.od", docId: "d1", editRevision: 5 },
    {
      activeFilePath: "/ws/doc.od",
      activeFileKind: "od",
      docId: "d1",
      editRevision: 6,
      odCorruptError: "unclosed tag",
    }
  );
  assert.equal(editedToCorrupt.sameDocument, true);
  assert.equal(editedToCorrupt.sameEditRevision, false);
  assert.equal(editedToCorrupt.canClearDirtyAndDeleted, false);
  assert.equal(editedToCorrupt.canClearRecoveryDraft, false);
});

// ============================================================================
// B01, M02, M04 (REAL Production useAppStore Integration Tests!)
// ============================================================================

test("B01 (REAL useAppStore): concurrent autosave A + edit + manual save B serializes writes so disk ends at B and isDirty is accurate", async () => {
  resetStoreHarness();
  const filePath = "/ws/A/plan.od";
  const initialPayload = makeOdPayload(filePath, "doc-b01-1", "Initial V0");
  const diskWrites = [];
  let inFlightWrites = 0;
  let maxConcurrentWrites = 0;
  const gates = [];

  bridgeState.readOdFile = async (p) => {
    assert.equal(p, filePath);
    return structuredClone(initialPayload);
  };
  bridgeState.writeOdFile = async (p, doc, templateSnapshot, _ov, _ws, _src, assets) => {
    inFlightWrites += 1;
    maxConcurrentWrites = Math.max(maxConcurrentWrites, inFlightWrites);
    const gate = deferred();
    const text = getParagraphText(doc);
    gates.push({ gate, text, path: p });
    try {
      await gate.promise;
      diskWrites.push({ path: p, text });
      return makeOdSaveResult(p, doc, templateSnapshot, assets ?? {});
    } finally {
      inFlightWrites -= 1;
    }
  };

  useAppStore.setState({ workspacePath: "/ws/A" });
  await useAppStore.getState().openFileNode(
    makeFileNode("plan.od", filePath, "plan.od", "od")
  );
  assert.equal(useAppStore.getState().activeFilePath, filePath);
  assert.equal(useAppStore.getState().isDirty, false);

  // 1. Edit to Version A and start slow autosave A
  const docA = structuredClone(useAppStore.getState().document);
  docA.blocks[0].runs = [{ text: "Content A (autosave)" }];
  useAppStore.getState().updateDocument(docA);
  assert.equal(useAppStore.getState().isDirty, true);

  const autosaveAPromise = useAppStore
    .getState()
    .saveActiveFile({ silent: true });
  await Promise.resolve();
  assert.equal(gates.length, 1);
  assert.equal(gates[0].text, "Content A (autosave)");

  // 2. While autosave A is STILL in-flight, user edits to Version B and triggers manual save B
  const docB = structuredClone(useAppStore.getState().document);
  docB.blocks[0].runs = [{ text: "Content B (manual)" }];
  useAppStore.getState().updateDocument(docB);

  const manualSaveBPromise = useAppStore
    .getState()
    .saveActiveFile({ silent: false });
  await Promise.resolve();

  // MUST serialize per target file: B MUST NOT start writing while A is still in-flight!
  assert.equal(
    gates.length,
    1,
    "manual save B must wait for in-flight autosave A instead of racing on disk"
  );
  assert.equal(maxConcurrentWrites, 1);

  // 3. Autosave A completes -> B starts immediately; isDirty MUST remain true until B finishes!
  gates[0].gate.resolve();
  const okA = await autosaveAPromise;
  assert.equal(okA, true);
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(
    useAppStore.getState().isDirty,
    true,
    "finishing older autosave A must NOT clear isDirty while B is uncommitted"
  );
  assert.equal(gates.length, 2, "queued manual save B must start right after A finishes");
  assert.equal(gates[1].text, "Content B (manual)");

  // 4. Manual save B completes -> final disk content MUST be B, and isDirty becomes false
  gates[1].gate.resolve();
  const okB = await manualSaveBPromise;
  assert.equal(okB, true);

  assert.equal(maxConcurrentWrites, 1);
  assert.deepEqual(
    diskWrites.map((w) => w.text),
    ["Content A (autosave)", "Content B (manual)"]
  );
  assert.equal(
    diskWrites[diskWrites.length - 1].text,
    "Content B (manual)",
    "final disk bytes must be Version B, never reverted to A"
  );
  assert.equal(useAppStore.getState().isDirty, false);
});

test("B01 (REAL useAppStore): pending edits during slow write coalesce to latest revision without wasted intermediate writes", async () => {
  resetStoreHarness();
  const filePath = "/ws/A/coalesce.od";
  const diskWrites = [];
  const gates = [];

  bridgeState.readOdFile = async () =>
    makeOdPayload(filePath, "doc-coalesce", "V0");
  bridgeState.writeOdFile = async (p, doc, templateSnapshot, _ov, _ws, _src, assets) => {
    const gate = deferred();
    const text = getParagraphText(doc);
    gates.push({ gate, text });
    await gate.promise;
    diskWrites.push(text);
    return makeOdSaveResult(p, doc, templateSnapshot, assets ?? {});
  };

  useAppStore.setState({ workspacePath: "/ws/A" });
  await useAppStore.getState().openFileNode(
    makeFileNode("coalesce.od", filePath, "coalesce.od", "od")
  );

  const editAndSave = (text) => {
    const next = structuredClone(useAppStore.getState().document);
    next.blocks[0].runs = [{ text }];
    useAppStore.getState().updateDocument(next);
    return useAppStore.getState().saveActiveFile({ silent: true });
  };

  const p1 = editAndSave("V1");
  await Promise.resolve();
  const p2 = editAndSave("V2");
  const p3 = editAndSave("V3");
  await Promise.resolve();

  assert.equal(gates.length, 1);
  gates[0].gate.resolve();
  await p1;
  await Promise.resolve();
  await Promise.resolve();

  // V2 and V3 coalesced into a single V3 write!
  assert.equal(gates.length, 2);
  assert.equal(gates[1].text, "V3");
  gates[1].gate.resolve();

  assert.deepEqual(await Promise.all([p2, p3]), [true, true]);
  assert.deepEqual(diskWrites, ["V1", "V3"]);
  assert.equal(useAppStore.getState().isDirty, false);
});

test("B01 & Nit (REAL useAppStore): confirmSwitchFile blocks switch on write failure, blocks on concurrent edit, and waits for queued latest write", async () => {
  resetStoreHarness();
  const pathA = "/ws/A/deleted.od";
  const pathB = "/ws/A/next.md";
  const openedNextCalls = [];
  const diskWrites = [];

  bridgeState.readOdFile = async (p) =>
    makeOdPayload(p, "doc-switch-a", "Original A");
  bridgeState.readWorkspaceFile = async (p) => {
    openedNextCalls.push(p);
    return { path: p, name: "next.md", kind: "md", content: "# Next" };
  };
  bridgeState.scanWorkspace = async () => [
    makeFileNode("deleted.od", pathA, "deleted.od", "od"),
    makeFileNode("next.md", pathB, "next.md", "md"),
  ];

  useAppStore.setState({ workspacePath: "/ws/A" });
  await useAppStore.getState().openFileNode(
    makeFileNode("deleted.od", pathA, "deleted.od", "od")
  );

  // Mark dirty & externally deleted
  const edited1 = structuredClone(useAppStore.getState().document);
  edited1.blocks[0].runs = [{ text: "Edited A1" }];
  useAppStore.getState().updateDocument(edited1);
  useAppStore.setState({ activeFileDeletedOnDisk: true });

  const nextNode = makeFileNode("next.md", pathB, "next.md", "md");

  // Case 1: Write fails -> confirmSwitchFile("save") MUST block switch & preserve dirty + deleted
  bridgeState.writeOdFile = async () => {
    throw new Error("missing embedded asset");
  };
  await useAppStore.getState().requestOpenFileNode(nextNode);
  assert.equal(useAppStore.getState().pendingSwitchNode?.path, pathB);
  await useAppStore.getState().confirmSwitchFile("save");

  assert.equal(useAppStore.getState().activeFilePath, pathA);
  assert.equal(useAppStore.getState().isDirty, true);
  assert.equal(useAppStore.getState().activeFileDeletedOnDisk, true);
  assert.deepEqual(openedNextCalls, []);

  // Case 2: User edits while save inside confirmSwitchFile is in-flight -> MUST block switch!
  const gateConcurrent = deferred();
  bridgeState.writeOdFile = async (p, doc, tpl, _ov, _ws, _src, assets) => {
    await gateConcurrent.promise;
    diskWrites.push(getParagraphText(doc));
    return makeOdSaveResult(p, doc, tpl, assets ?? {});
  };
  await useAppStore.getState().requestOpenFileNode(nextNode);
  const switchDuringEdit = useAppStore.getState().confirmSwitchFile("save");
  await Promise.resolve();

  // Concurrent edit arrives BEFORE write finishes
  const edited2 = structuredClone(useAppStore.getState().document);
  edited2.blocks[0].runs = [{ text: "Edited A2 during save" }];
  useAppStore.getState().updateDocument(edited2);

  gateConcurrent.resolve();
  await switchDuringEdit;

  assert.equal(useAppStore.getState().activeFilePath, pathA);
  assert.equal(useAppStore.getState().isDirty, true);
  assert.equal(useAppStore.getState().activeFileDeletedOnDisk, true);
  assert.deepEqual(openedNextCalls, []);

  // Case 3: Slow autosave A2 is in-flight, user edits to A3, clicks Save & Switch ->
  // MUST wait until A3 actually commits to disk before switching to next.md!
  const gateSlowA2 = deferred();
  const gateFinalA3 = deferred();
  let callIndex = 0;
  bridgeState.writeOdFile = async (p, doc, tpl, _ov, _ws, _src, assets) => {
    const idx = callIndex++;
    const text = getParagraphText(doc);
    if (idx === 0) {
      await gateSlowA2.promise;
    } else {
      await gateFinalA3.promise;
    }
    diskWrites.push(text);
    return makeOdSaveResult(p, doc, tpl, assets ?? {});
  };

  const slowAutosaveA2 = useAppStore.getState().saveActiveFile({ silent: true });
  await Promise.resolve();

  const edited3 = structuredClone(useAppStore.getState().document);
  edited3.blocks[0].runs = [{ text: "Final A3" }];
  useAppStore.getState().updateDocument(edited3);

  await useAppStore.getState().requestOpenFileNode(nextNode);
  const saveAndSwitchA3 = useAppStore.getState().confirmSwitchFile("save");
  await Promise.resolve();

  // Slow A2 finishes -> MUST NOT switch yet because A3 has not finished writing!
  gateSlowA2.resolve();
  await slowAutosaveA2;
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(
    useAppStore.getState().activeFilePath,
    pathA,
    "must NOT switch before Final A3 actually finishes writing to disk"
  );
  assert.deepEqual(openedNextCalls, []);

  // Final A3 finishes -> disk has Final A3 AND switch to next.md completes!
  gateFinalA3.resolve();
  await saveAndSwitchA3;

  assert.equal(diskWrites[diskWrites.length - 1], "Final A3");
  assert.equal(useAppStore.getState().activeFilePath, pathB);
  assert.equal(useAppStore.getState().isDirty, false);
  assert.deepEqual(openedNextCalls, [pathB]);
});

test("M02 (REAL useAppStore): stale save callback does NOT cancel recovery timer or delete newer corrupt XML recovery draft", async () => {
  resetStoreHarness();
  const filePath = "/ws/A/corrupt-race.od";
  const writeGate = deferred();

  bridgeState.readOdFile = async () =>
    makeOdPayload(filePath, "doc-m02-recovery", "Valid V1");
  bridgeState.writeOdFile = async (p, doc, tpl, _ov, _ws, _src, assets) => {
    await writeGate.promise;
    return makeOdSaveResult(p, doc, tpl, assets ?? {});
  };

  useAppStore.setState({ workspacePath: "/ws/A" });
  await useAppStore.getState().openFileNode(
    makeFileNode("corrupt-race.od", filePath, "corrupt-race.od", "od")
  );

  // Edit valid prose and start in-flight save
  const validEdit = structuredClone(useAppStore.getState().document);
  validEdit.blocks[0].runs = [{ text: "Valid V2" }];
  useAppStore.getState().updateDocument(validEdit);
  const saveV2Promise = useAppStore.getState().saveActiveFile({ silent: true });
  await Promise.resolve();

  // While save V2 is still in-flight, user types temporarily broken XML -> schedules 500ms recovery timer
  const brokenXml = '<od-doc version="1"><p>unclosed user draft';
  const parsedOk = useAppStore.getState().updateOdDocXml(brokenXml);
  assert.equal(parsedOk, false);
  assert.ok(useAppStore.getState().odCorruptError);

  // Old V2 save completes now!
  writeGate.resolve();
  await saveV2Promise;

  // Old callback MUST NOT clear corrupt state, dirty flag, or cancel the scheduled recovery timer!
  assert.ok(useAppStore.getState().odCorruptError);
  assert.equal(useAppStore.getState().isDirty, true);

  // Wait > 500ms for the recovery timer to fire and assert draft was persisted to localStorage
  await new Promise((r) => setTimeout(r, 620));
  const storedRaw = memoryStorage.getItem(
    `onedoc.odRecovery.v1:path:${filePath}`
  );
  assert.ok(
    storedRaw,
    "recovery timer must NOT have been cancelled by stale V2 save callback"
  );
  const storedDraft = JSON.parse(storedRaw);
  assert.equal(storedDraft.xml, brokenXml);
  assert.equal(storedDraft.docId, "doc-m02-recovery");

  // Subcase B: already-persisted newer recovery draft in localStorage MUST NOT be deleted
  // when an older valid save returns late!
  const writeGate2 = deferred();
  bridgeState.writeOdFile = async (p, doc, tpl, _ov, _ws, _src, assets) => {
    await writeGate2.promise;
    return makeOdSaveResult(p, doc, tpl, assets ?? {});
  };
  assert.equal(
    useAppStore
      .getState()
      .updateOdDocXml('<od-doc version="1"><p>Valid V3</p></od-doc>'),
    true
  );
  const saveV3Promise = useAppStore.getState().saveActiveFile({ silent: true });
  await Promise.resolve();

  const brokenXml2 = '<od-doc version="1"><p>newer flushed broken draft';
  assert.equal(useAppStore.getState().updateOdDocXml(brokenXml2), false);
  useAppStore.getState().flushOdRecoveryDraft();
  assert.ok(
    memoryStorage.getItem(`onedoc.odRecovery.v1:path:${filePath}`),
    "flushed draft should exist before stale save finishes"
  );

  writeGate2.resolve();
  await saveV3Promise;
  const preservedRaw = memoryStorage.getItem(
    `onedoc.odRecovery.v1:path:${filePath}`
  );
  assert.ok(
    preservedRaw,
    "stale save V3 callback MUST NOT delete already-persisted newer recovery draft"
  );
  assert.equal(JSON.parse(preservedRaw).xml, brokenXml2);
});

test("M02 (REAL useAppStore): cross-document Save As callback never binds path, assets, manifest, or cancels recovery timer of a new unsaved .od doc", async () => {
  resetStoreHarness();
  const saveAsGate = deferred();
  const doc1SavePath = "/ws/A/doc1-saved.od";

  bridgeState.pickSaveOdPath = async () => doc1SavePath;
  bridgeState.writeOdFile = async (p, doc, tpl) => {
    await saveAsGate.promise;
    return makeOdSaveResult(p, doc, tpl, {
      "assets/doc1.png": "data:image/png;base64,AAAA",
    });
  };

  // 1. Create unsaved .od Document 1 (no workspace -> activeFilePath === null)
  await useAppStore.getState().createNewDocumentFile("Doc1", "od");
  const doc1Id = useAppStore.getState().document.id;
  assert.equal(useAppStore.getState().activeFilePath, null);
  assert.equal(useAppStore.getState().activeFileKind, "od");

  // Start Save As for Doc 1 (blocks on writeOdFile)
  const saveAsDoc1Promise = useAppStore.getState().saveActiveFile();
  await Promise.resolve();
  await Promise.resolve();

  // 2. While Doc 1 Save As is in-flight, user creates a brand new unsaved .od Document 2
  //    and edits it into temporarily invalid XML (scheduling Doc 2's recovery timer)
  await useAppStore.getState().createNewDocumentFile("Doc2", "od");
  const doc2Id = useAppStore.getState().document.id;
  assert.notEqual(doc2Id, doc1Id, "distinct new documents must have distinct doc IDs");
  assert.equal(useAppStore.getState().activeFilePath, null);
  assert.equal(useAppStore.getState().activeFileKind, "od");

  const doc2BrokenXml = '<od-doc version="1"><p>doc2 draft in progress';
  assert.equal(useAppStore.getState().updateOdDocXml(doc2BrokenXml), false);

  // 3. Doc 1 Save As finishes now!
  saveAsGate.resolve();
  assert.equal(await saveAsDoc1Promise, true);

  // 4. Assert Doc 2 was NOT corrupted by Doc 1's Save As callback!
  const st = useAppStore.getState();
  assert.equal(st.document.id, doc2Id);
  assert.equal(
    st.activeFilePath,
    null,
    "cross-document Save As callback must NOT bind Doc 2 to Doc 1's path"
  );
  assert.equal(st.odManifest, null);
  assert.deepEqual(st.odAssets, {});
  assert.ok(st.odCorruptError);
  assert.deepEqual(
    bridgeState.switchDocumentSessionCalls,
    [],
    "cross-document Save As callback must NOT switch agent document session"
  );

  // Doc 2's recovery timer MUST still fire and persist Doc 2's draft
  await new Promise((r) => setTimeout(r, 620));
  const doc2DraftRaw = memoryStorage.getItem(
    `onedoc.odRecovery.v1:doc:${doc2Id}`
  );
  assert.ok(doc2DraftRaw, "Doc 2 recovery timer must survive Doc 1 Save As callback");
  assert.equal(JSON.parse(doc2DraftRaw).xml, doc2BrokenXml);
});

test("M04 (REAL useAppStore): switching to workspace B after A scan/watch error preserves auto-save block on A's active file until re-verified or explicitly saved", async () => {
  resetStoreHarness();
  const fileA = "/ws/A/report.od";
  let failScanA = false;

  bridgeState.readOdFile = async () =>
    makeOdPayload(fileA, "doc-m04-cross-ws", "Report A");
  bridgeState.scanWorkspace = async (root) => {
    if (root === "/ws/A") {
      if (failScanA) {
        throw new Error(
          "[IO_ERROR] 读取目录项元数据失败: sharing violation (os error 32)"
        );
      }
      return [makeFileNode("report.od", fileA, "report.od", "od")];
    }
    return [makeFileNode("other.md", "/ws/B/other.md", "other.md", "md")];
  };
  bridgeState.writeOdFile = async (p, doc, tpl, _ov, _ws, _src, assets) =>
    makeOdSaveResult(p, doc, tpl, assets ?? {});

  // 1. Load workspace A and open report.od
  await useAppStore.getState().loadWorkspace("/ws/A");
  await useAppStore.getState().openFileNode(
    makeFileNode("report.od", fileA, "report.od", "od")
  );
  assert.equal(useAppStore.getState().activeFileSyncUncertain, false);

  // 2. Workspace A encounters IO_ERROR (os error 32) during refresh
  failScanA = true;
  await useAppStore.getState().refreshFileTree();
  assert.equal(useAppStore.getState().workspaceScanError?.kind, "io_error");
  assert.equal(useAppStore.getState().activeFileDeletedOnDisk, false);
  assert.equal(useAppStore.getState().activeFileSyncUncertain, true);

  // 3. Switch workspace to B -> B loads cleanly and clears display errors,
  //    but A's active file MUST KEEP activeFileSyncUncertain === true!
  await useAppStore.getState().loadWorkspace("/ws/B");
  assert.equal(useAppStore.getState().workspacePath, "/ws/B");
  assert.equal(useAppStore.getState().workspaceScanError, null);
  assert.equal(useAppStore.getState().workspaceWatchDegraded, null);
  assert.equal(
    useAppStore.getState().activeFileSyncUncertain,
    true,
    "switching to workspace B must NOT clear auto-save protection for A's active file"
  );

  // Edit A's buffer -> auto-save MUST remain blocked!
  const editedA = structuredClone(useAppStore.getState().document);
  editedA.blocks[0].runs = [{ text: "Edited while on workspace B" }];
  useAppStore.getState().updateDocument(editedA);
  assert.equal(
    canScheduleAutoSave({ ...useAppStore.getState(), isTauri: true }),
    false,
    "auto-save must stay blocked after switching to B while A's file is uncertain"
  );

  // 4. Explicit user save succeeds -> clears uncertainty protection!
  assert.equal(await useAppStore.getState().saveActiveFile(), true);
  assert.equal(useAppStore.getState().activeFileSyncUncertain, false);
  assert.equal(useAppStore.getState().isDirty, false);

  // 5. Same protection when watcher degrades on A -> switch to B -> re-verify on A restores it
  failScanA = false;
  await useAppStore.getState().loadWorkspace("/ws/A");
  useAppStore.getState().setWorkspaceWatchDegraded({
    kind: "watcher",
    message: "watch degraded on A",
    workspacePath: "/ws/A",
  });
  assert.equal(useAppStore.getState().activeFileSyncUncertain, true);

  // Poll scan while watcher is STILL degraded on A must NOT clear activeFileSyncUncertain
  await useAppStore.getState().refreshFileTree();
  assert.equal(
    useAppStore.getState().activeFileSyncUncertain,
    true,
    "poll scan while watcher is still degraded must preserve uncertainty across future workspace switch"
  );

  // Switch to B clears workspaceWatchDegraded, but A's active file stays protected
  await useAppStore.getState().loadWorkspace("/ws/B");
  assert.equal(useAppStore.getState().workspaceWatchDegraded, null);
  assert.equal(useAppStore.getState().activeFileSyncUncertain, true);

  // Switch back to A with healthy watcher -> scan verifies report.od exists -> clears uncertainty!
  await useAppStore.getState().loadWorkspace("/ws/A");
  assert.equal(useAppStore.getState().activeFileSyncUncertain, false);
});
