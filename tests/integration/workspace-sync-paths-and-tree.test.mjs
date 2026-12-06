import assert from "node:assert/strict";
import test from "node:test";
import {
  dirNamesEqualForPath,
  getBaseName,
  getParentDir,
  getRelativeSegmentsWithinRoot,
  isAbsoluteFsPath,
  isWindowsStylePath,
  isWorkspaceTrackedPath,
  joinFsPath,
  normalizeFsPath,
  pathsEqual,
} from "../../src/lib/pathUtils.ts";
import {
  areFileTreesEqual,
  buildDisplayFileTree,
  computeWorkspaceScanSuccess,
} from "../../src/lib/workspace/index.ts";
import {
  BUILTIN_STYLE_PRESETS,
  bridgeState,
  makeDirNode,
  makeFileNode,
  makeOdPayload,
  makeOdSaveResult,
  resetStoreHarness,
  useAppStore,
} from "./helpers/workspaceSyncHarness.mjs";

test.afterEach(() => {
  resetStoreHarness();
});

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

test("P1-12 (pathUtils + REAL useAppStore): POSIX root with literal trailing backslash preserves backslash in actual writer target paths", async () => {
  // Unit assertions for unified pathUtils semantics
  assert.equal(joinFsPath("/tmp/ws\\", "note.od"), "/tmp/ws\\/note.od");
  assert.equal(joinFsPath("/tmp/ws\\/", "note.od"), "/tmp/ws\\/note.od");
  assert.equal(joinFsPath("/", "note.od"), "/note.od");
  assert.equal(joinFsPath("/tmp/ws", "\\weird.od"), "/tmp/ws/\\weird.od");
  assert.equal(joinFsPath("C:\\ws\\", "note.od"), "C:\\ws\\note.od");
  assert.equal(joinFsPath("C:/ws/", "note.od"), "C:/ws/note.od");
  assert.equal(joinFsPath("C:\\", "note.od"), "C:\\note.od");

  assert.equal(getParentDir("/tmp/ws\\/note.od"), "/tmp/ws\\");
  assert.equal(getParentDir("/tmp/ws/a\\b.md"), "/tmp/ws");
  assert.equal(getParentDir("/note.od"), "/");
  assert.equal(getParentDir("C:\\ws\\note.od"), "C:\\ws");
  assert.equal(getParentDir("C:\\note.od"), "C:\\");

  assert.equal(getBaseName("/tmp/ws\\/note.od"), "note.od");
  assert.equal(getBaseName("/tmp/ws/a\\b.md"), "a\\b.md");
  assert.equal(getBaseName("C:\\ws\\note.od"), "note.od");

  assert.equal(isAbsoluteFsPath("/tmp/ws\\"), true);
  assert.equal(isAbsoluteFsPath("C:\\ws"), true);
  assert.equal(isAbsoluteFsPath("relative/doc.od"), false);

  // Ghost display tree under POSIX `/tmp/ws\` preserves literal backslash
  const ghostTree = buildDisplayFileTree(
    [],
    "/tmp/ws\\",
    "/tmp/ws\\/sub/ghost.md",
    "ghost.md",
    "md",
    true
  );
  assert.equal(ghostTree.length, 1);
  assert.equal(ghostTree[0].path, "/tmp/ws\\/sub");
  assert.equal(ghostTree[0].children?.[0].path, "/tmp/ws\\/sub/ghost.md");

  // REAL useAppStore writer path assertions under POSIX root `/tmp/ws\`
  resetStoreHarness();
  const posixRoot = "/tmp/ws\\";
  const writtenOdPaths = [];
  const writtenTextPaths = [];
  const exportedDocxPaths = [];

  bridgeState.scanWorkspace = async () => [];
  bridgeState.writeOdFile = async (p, doc, tpl, _ov, _ws, _src, assets) => {
    writtenOdPaths.push(p);
    return makeOdSaveResult(p, doc, tpl, assets ?? {});
  };
  bridgeState.writeTextFile = async (p) => {
    writtenTextPaths.push(p);
  };
  bridgeState.readOdFile = async (p) =>
    makeOdPayload(p, "doc-posix-converted", "Converted");
  bridgeState.importDocxToAstWithMapping = async () => ({
    id: "doc-posix-converted",
    title: "source",
    styleProfileId: BUILTIN_STYLE_PRESETS[0].id,
    updatedAt: "2026-11-29T12:00:00Z",
    blocks: [
      { type: "paragraph", id: "p1", runs: [{ text: "Converted" }] },
    ],
  });
  bridgeState.exportDocx = async (_doc, _style, outputPath) => {
    exportedDocxPaths.push(outputPath);
    return outputPath;
  };

  useAppStore.setState({ workspacePath: posixRoot });

  // 1. createNewDocumentFile (.od) -> MUST pass `/tmp/ws\/note.od` to writeOdFile
  await useAppStore.getState().createNewDocumentFile("note", "od");
  assert.equal(
    writtenOdPaths[0],
    "/tmp/ws\\/note.od",
    "POSIX root trailing backslash MUST NOT be stripped when creating .od"
  );

  // 2. createNewDocumentFile (.md) -> MUST pass `/tmp/ws\/readme.md` to writeTextFile
  await useAppStore.getState().createNewDocumentFile("readme", "md");
  assert.equal(
    writtenTextPaths[0],
    "/tmp/ws\\/readme.md",
    "POSIX root trailing backslash MUST NOT be stripped when creating .md"
  );

  // 3. convertDocxToOd -> MUST pass `/tmp/ws\/source.od` to writeOdFile
  await useAppStore
    .getState()
    .convertDocxToOd("/tmp/ws\\/source.docx", BUILTIN_STYLE_PRESETS[0]);
  assert.equal(
    writtenOdPaths[1],
    "/tmp/ws\\/source.od",
    "POSIX root trailing backslash MUST NOT be stripped when converting .docx to .od"
  );

  // 4. exportActiveDocx with relative explicitPath -> MUST pass `/tmp/ws\/out.docx`
  await useAppStore.getState().exportActiveDocx("out.docx");
  assert.equal(
    exportedDocxPaths[0],
    "/tmp/ws\\/out.docx",
    "POSIX root trailing backslash MUST NOT be stripped when exporting .docx"
  );
});
