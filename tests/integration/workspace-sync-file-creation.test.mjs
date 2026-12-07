import assert from "node:assert/strict";
import test from "node:test";
import { getBaseName } from "../../src/lib/pathUtils.ts";
import {
  BUILTIN_STYLE_PRESETS,
  bridgeState,
  deferred,
  getParagraphText,
  makeFileNode,
  makeOdPayload,
  makeOdSaveResult,
  resetStoreHarness,
  useAppStore,
} from "./helpers/workspaceSyncHarness.mjs";

test.afterEach(() => {
  resetStoreHarness();
});

test("P1-03 (REAL useAppStore): createNewDocumentFile, convertDocxToOd, and writeManagedOdFile serialize through per-path queue and createNew rejects existing file", async () => {
  resetStoreHarness();
  const docPath = "/ws/A/doc.od";
  const docxPath = "/ws/A/source.docx";
  const simulatedDisk = new Map();
  const writeEvents = [];
  let inFlight = 0;
  let maxConcurrent = 0;

  // --- Subcase 1: Slow save on doc.od + concurrent createNewDocumentFile("doc", "od") ---
  const slowSaveGate1 = deferred();
  bridgeState.readOdFile = async (p) =>
    makeOdPayload(p, "doc-p1-03-orig", simulatedDisk.get(p) ?? "Initial Disk");
  bridgeState.scanWorkspace = async () => [
    makeFileNode("doc.od", docPath, "doc.od", "od"),
  ];
  bridgeState.writeOdFile = async (
    p,
    doc,
    tpl,
    _ov,
    _ws,
    _src,
    assets,
    opts
  ) => {
    inFlight += 1;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    const text = getParagraphText(doc);
    const createNew = Boolean(opts?.createNew);
    writeEvents.push({ phase: "start", path: p, text, createNew });
    try {
      if (!createNew && text === "Slow Save V1") {
        await slowSaveGate1.promise;
      }
      if (createNew && simulatedDisk.has(p)) {
        throw new Error(`[ALREADY_EXISTS] 文件已存在，拒绝覆盖: ${p}`);
      }
      simulatedDisk.set(p, text);
      writeEvents.push({ phase: "end", path: p, text, createNew });
      return makeOdSaveResult(p, doc, tpl, assets ?? {});
    } finally {
      inFlight -= 1;
    }
  };

  useAppStore.setState({ workspacePath: "/ws/A", autoSaveEnabled: false });
  await useAppStore
    .getState()
    .openFileNode(makeFileNode("doc.od", docPath, "doc.od", "od"));
  const origDocId = useAppStore.getState().document.id;

  const edited = structuredClone(useAppStore.getState().document);
  edited.blocks[0].runs = [{ text: "Slow Save V1" }];
  useAppStore.getState().updateDocument(edited);

  const slowSavePromise1 = useAppStore.getState().saveActiveFile();
  await Promise.resolve();
  assert.equal(writeEvents.length, 1);

  // Concurrently try to create a new file with the EXACT same name `doc.od`
  const createSameNamePromise = useAppStore
    .getState()
    .createNewDocumentFile("doc", "od");
  await Promise.resolve();
  await Promise.resolve();

  // MUST NOT race in parallel with slow save!
  assert.equal(
    writeEvents.length,
    1,
    "createNewDocumentFile must wait in per-path save queue while slow save is running"
  );
  assert.equal(maxConcurrent, 1);

  // Finish slow save -> create runs next with createNew=true and is rejected by [ALREADY_EXISTS]
  slowSaveGate1.resolve();
  assert.equal(await slowSavePromise1, true);
  await createSameNamePromise;

  assert.equal(maxConcurrent, 1);
  assert.equal(
    simulatedDisk.get(docPath),
    "Slow Save V1",
    "exclusive createNew must NEVER overwrite existing doc.od"
  );
  assert.equal(
    useAppStore.getState().document.id,
    origDocId,
    "failed createNewDocumentFile must preserve current document"
  );
  assert.equal(useAppStore.getState().toast?.type, "error");
  assert.match(useAppStore.getState().toast?.text ?? "", /ALREADY_EXISTS/);
  assert.equal(
    writeEvents.some((e) => e.phase === "start" && e.createNew === true),
    true,
    "createNewDocumentFile must pass { createNew: true } to writeOdFile"
  );

  // --- Subcase 2: Slow save on doc.od + concurrent convertDocxToOd targeting doc.od ---
  const slowSaveGate2 = deferred();
  const convertWriteGate = deferred();
  const orderedEndWrites = [];
  inFlight = 0;
  maxConcurrent = 0;

  bridgeState.importDocxToAstWithMapping = async () => ({
    id: "doc-converted-from-docx",
    title: "doc",
    styleProfileId: BUILTIN_STYLE_PRESETS[0].id,
    updatedAt: "2026-11-29T12:00:00Z",
    blocks: [
      {
        type: "paragraph",
        id: "conv-p1",
        runs: [{ text: "Converted Docx Content" }],
      },
    ],
  });
  bridgeState.writeOdFile = async (p, doc, tpl, _ov, _ws, _src, assets) => {
    inFlight += 1;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    const text = getParagraphText(doc);
    try {
      if (text === "Slow Save V2") {
        await slowSaveGate2.promise;
      } else if (text === "Converted Docx Content") {
        await convertWriteGate.promise;
      }
      simulatedDisk.set(p, text);
      orderedEndWrites.push(text);
      return makeOdSaveResult(p, doc, tpl, assets ?? {});
    } finally {
      inFlight -= 1;
    }
  };

  const edit2 = structuredClone(useAppStore.getState().document);
  edit2.blocks[0].runs = [{ text: "Slow Save V2" }];
  useAppStore.getState().updateDocument(edit2);

  const slowSavePromise2 = useAppStore.getState().saveActiveFile();
  await Promise.resolve();

  const convertPromise = useAppStore
    .getState()
    .convertDocxToOd(docxPath, BUILTIN_STYLE_PRESETS[0], undefined, "doc.od");
  await Promise.resolve();
  await Promise.resolve();

  // Strictly serialized: convert write cannot overlap slowSaveGate2
  assert.equal(maxConcurrent, 1);
  assert.deepEqual(orderedEndWrites, []);

  slowSaveGate2.resolve();
  assert.equal(await slowSavePromise2, true);
  await Promise.resolve();
  await Promise.resolve();

  convertWriteGate.resolve();
  const convertedPath = await convertPromise;
  assert.equal(convertedPath, docPath);
  assert.equal(maxConcurrent, 1);
  assert.deepEqual(orderedEndWrites, [
    "Slow Save V2",
    "Converted Docx Content",
  ]);
  assert.equal(
    simulatedDisk.get(docPath),
    "Converted Docx Content",
    "final disk content must reflect later serialized convert, never clobbered out-of-order"
  );

  // --- Subcase 3: writeManagedOdFile (PdfPreviewPane path) also serializes through queue ---
  const slowSaveGate3 = deferred();
  const managedWrites = [];
  inFlight = 0;
  maxConcurrent = 0;
  bridgeState.writeOdFile = async (p, doc, tpl, _ov, _ws, _src, assets) => {
    inFlight += 1;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    const text = getParagraphText(doc);
    try {
      if (text === "Slow Save V3") {
        await slowSaveGate3.promise;
      }
      managedWrites.push(text);
      return makeOdSaveResult(p, doc, tpl, assets ?? {});
    } finally {
      inFlight -= 1;
    }
  };

  const edit3 = structuredClone(useAppStore.getState().document);
  edit3.blocks[0].runs = [{ text: "Slow Save V3" }];
  useAppStore.getState().updateDocument(edit3);
  const slowSavePromise3 = useAppStore.getState().saveActiveFile();
  await Promise.resolve();

  const pdfDoc = makeOdPayload(docPath, "doc-pdf-import", "PDF Imported").document;
  const managedPromise = useAppStore.getState().writeManagedOdFile({
    targetPath: docPath,
    doc: pdfDoc,
    templateSnapshot: BUILTIN_STYLE_PRESETS[0],
    docOverrides: {},
    workspaceRoot: "/ws/A",
  });
  await Promise.resolve();
  assert.equal(managedWrites.length, 0);
  assert.equal(maxConcurrent, 1);

  slowSaveGate3.resolve();
  await slowSavePromise3;
  await managedPromise;
  assert.equal(maxConcurrent, 1);
  assert.deepEqual(managedWrites, ["Slow Save V3", "PDF Imported"]);
});

test("R4-P0-01 (REAL useAppStore, .md): editing clean source A while creating B.md preserves A edits & dirty, still creates B on disk and refreshes file tree", async () => {
  resetStoreHarness();
  const ws = "/ws/r4-md";
  const pathA = "/ws/r4-md/A.md";
  const pathB = "/ws/r4-md/B.md";
  const pathC = "/ws/r4-md/C.md";
  const pathD = "/ws/r4-md/D.md";
  const diskFiles = new Map([[pathA, "# Source A"]]);
  const writeCalls = [];
  const createBGate = deferred();
  let scanCount = 0;

  const currentTree = () =>
    [...diskFiles.keys()].sort().map((p) => {
      const name = getBaseName(p);
      return makeFileNode(name, p, name, "md");
    });

  bridgeState.scanWorkspace = async (root) => {
    assert.equal(root, ws);
    scanCount += 1;
    return currentTree();
  };
  bridgeState.readWorkspaceFile = async (p) => ({
    path: p,
    name: getBaseName(p),
    kind: "md",
    content: diskFiles.get(p) ?? "",
  });
  bridgeState.writeTextFile = async (p, content, opts) => {
    writeCalls.push({ path: p, content, createNew: Boolean(opts?.createNew) });
    if (p === pathB) {
      await createBGate.promise;
    }
    if (opts?.createNew && diskFiles.has(p)) {
      throw new Error(`[ALREADY_EXISTS] 文件已存在，拒绝覆盖: ${p}`);
    }
    diskFiles.set(p, content);
  };

  useAppStore.setState({ autoSaveEnabled: false });
  await useAppStore.getState().loadWorkspace(ws);
  await useAppStore
    .getState()
    .openFileNode(makeFileNode("A.md", pathA, "A.md", "md"));
  assert.equal(useAppStore.getState().activeFilePath, pathA);
  assert.equal(useAppStore.getState().isDirty, false);
  const docAId = useAppStore.getState().document.id;
  bridgeState.switchDocumentSessionCalls = [];
  const scansBeforeCreate = scanCount;

  // 1. Start creating B.md while A.md is clean -> suspend B's disk write
  const createBPromise = useAppStore
    .getState()
    .createNewDocumentFile("B", "md");
  await Promise.resolve();
  assert.equal(writeCalls.length, 1);
  assert.equal(writeCalls[0].path, pathB);
  assert.equal(writeCalls[0].createNew, true);

  // 2. Edit A while B's disk creation is in flight -> confirm isDirty === true
  const editedAText = "# Source A\n\nunsaved edit during B.md creation";
  useAppStore.getState().updateRawText(editedAText);
  assert.equal(useAppStore.getState().isDirty, true);
  assert.equal(useAppStore.getState().rawText, editedAText);

  // 3. Release B's disk write
  createBGate.resolve();
  await createBPromise;

  // Assertions: B succeeded on disk & file tree refreshed, while A & its edit are 100% preserved
  assert.equal(diskFiles.has(pathB), true, "B.md must be written to disk");
  assert.equal(
    writeCalls.some((c) => c.path === pathA),
    false,
    "A.md must NOT be written during B.md creation"
  );
  assert.ok(scanCount > scansBeforeCreate, "file tree must be refreshed after B.md creation");
  assert.equal(
    useAppStore.getState().fileTree.some((n) => n.path === pathB),
    true,
    "refreshed fileTree must include newly created B.md"
  );
  assert.equal(useAppStore.getState().activeFilePath, pathA);
  assert.equal(useAppStore.getState().document.id, docAId);
  assert.equal(useAppStore.getState().rawText, editedAText);
  assert.equal(useAppStore.getState().isDirty, true);
  assert.deepEqual(
    bridgeState.switchDocumentSessionCalls,
    [],
    "must NOT switch agent document session to B.md when A was preserved"
  );
  assert.equal(useAppStore.getState().toast?.type, "info");
  assert.match(useAppStore.getState().toast?.text ?? "", /B\.md/);

  // 4. Creating C.md when A is ALREADY dirty must also create C & refresh tree without overwriting A
  await useAppStore.getState().createNewDocumentFile("C", "md");
  assert.equal(diskFiles.has(pathC), true);
  assert.equal(
    useAppStore.getState().fileTree.some((n) => n.path === pathC),
    true
  );
  assert.equal(useAppStore.getState().activeFilePath, pathA);
  assert.equal(useAppStore.getState().rawText, editedAText);
  assert.equal(useAppStore.getState().isDirty, true);

  // 5. After saving A (clean & unchanged), creating D.md activates D.md normally
  assert.equal(await useAppStore.getState().saveActiveFile(), true);
  assert.equal(useAppStore.getState().isDirty, false);
  await useAppStore.getState().createNewDocumentFile("D", "md");
  assert.equal(diskFiles.has(pathD), true);
  assert.equal(useAppStore.getState().activeFilePath, pathD);
  assert.equal(useAppStore.getState().isDirty, false);
  assert.deepEqual(bridgeState.switchDocumentSessionCalls, [pathD]);
});

test("R4-P0-01 (REAL useAppStore, .od): editing clean source A while creating B.od (or switching to C.od) preserves active edits & state while creating B.od and refreshing file tree", async () => {
  resetStoreHarness();
  const ws = "/ws/r4-od";
  const pathA = "/ws/r4-od/A.od";
  const pathB = "/ws/r4-od/B.od";
  const pathC = "/ws/r4-od/C.od";
  const pathD = "/ws/r4-od/D.od";
  const pathE = "/ws/r4-od/E.od";
  const diskOd = new Map([
    [pathA, makeOdPayload(pathA, "doc-r4-a", "Initial A")],
    [pathC, makeOdPayload(pathC, "doc-r4-c", "Initial C")],
  ]);
  const writeCalls = [];
  const createBGate = deferred();
  const createDGate = deferred();
  let scanCount = 0;

  const currentTree = () =>
    [...diskOd.keys()].sort().map((p) => {
      const name = getBaseName(p);
      return makeFileNode(name, p, name, "od");
    });

  bridgeState.scanWorkspace = async (root) => {
    assert.equal(root, ws);
    scanCount += 1;
    return currentTree();
  };
  bridgeState.readOdFile = async (p) => {
    const payload = diskOd.get(p);
    if (!payload) throw new Error(`missing ${p}`);
    return structuredClone(payload);
  };
  bridgeState.writeOdFile = async (p, doc, tpl, _ov, _ws, _src, assets, opts) => {
    writeCalls.push({
      path: p,
      text: getParagraphText(doc),
      createNew: Boolean(opts?.createNew),
    });
    if (p === pathB) {
      await createBGate.promise;
    } else if (p === pathD) {
      await createDGate.promise;
    }
    if (opts?.createNew && diskOd.has(p)) {
      throw new Error(`[ALREADY_EXISTS] 文件已存在，拒绝覆盖: ${p}`);
    }
    const saved = makeOdSaveResult(p, doc, tpl, assets ?? {});
    diskOd.set(p, {
      path: p,
      manifest: saved.manifest,
      document: structuredClone(saved.document),
      docXml: saved.docXml,
      templateSnapshot: structuredClone(tpl),
      docOverrides: {},
      assets: { ...saved.assets },
      warnings: [],
      error: null,
    });
    return saved;
  };

  useAppStore.setState({ autoSaveEnabled: false });
  await useAppStore.getState().loadWorkspace(ws);
  await useAppStore
    .getState()
    .openFileNode(makeFileNode("A.od", pathA, "A.od", "od"));
  assert.equal(useAppStore.getState().activeFilePath, pathA);
  assert.equal(useAppStore.getState().isDirty, false);
  const docAId = useAppStore.getState().document.id;
  bridgeState.switchDocumentSessionCalls = [];
  const scansBeforeCreate = scanCount;

  // 1. Start creating B.od while A.od is clean -> suspend B's disk write
  const createBPromise = useAppStore
    .getState()
    .createNewDocumentFile("B", "od");
  await Promise.resolve();
  assert.equal(writeCalls.length, 1);
  assert.equal(writeCalls[0].path, pathB);
  assert.equal(writeCalls[0].createNew, true);

  // 2. Edit A while B.od is writing -> confirm isDirty === true
  const editedADoc = structuredClone(useAppStore.getState().document);
  editedADoc.blocks[0].runs = [{ text: "Edited A during B.od creation" }];
  useAppStore.getState().updateDocument(editedADoc);
  assert.equal(useAppStore.getState().isDirty, true);

  // 3. Release B's disk write
  createBGate.resolve();
  await createBPromise;

  // Assertions: B.od written & tree refreshed; A.od kept active with new edit & isDirty=true; A never written
  assert.equal(diskOd.has(pathB), true, "B.od must be created on disk");
  assert.equal(
    writeCalls.some((c) => c.path === pathA),
    false,
    "A.od must NOT be written during B.od creation"
  );
  assert.ok(scanCount > scansBeforeCreate, "file tree must be refreshed after B.od creation");
  assert.equal(
    useAppStore.getState().fileTree.some((n) => n.path === pathB),
    true,
    "refreshed fileTree must include B.od"
  );
  assert.equal(useAppStore.getState().activeFilePath, pathA);
  assert.equal(useAppStore.getState().document.id, docAId);
  assert.equal(
    getParagraphText(useAppStore.getState().document),
    "Edited A during B.od creation"
  );
  assert.equal(useAppStore.getState().isDirty, true);
  assert.deepEqual(bridgeState.switchDocumentSessionCalls, []);
  assert.equal(useAppStore.getState().toast?.type, "info");
  assert.match(useAppStore.getState().toast?.text ?? "", /B\.od/);

  // 4. Save A (now clean) -> start creating D.od -> switch to C.od before D finishes -> C stays active
  assert.equal(await useAppStore.getState().saveActiveFile(), true);
  assert.equal(useAppStore.getState().isDirty, false);
  bridgeState.switchDocumentSessionCalls = [];

  const createDPromise = useAppStore
    .getState()
    .createNewDocumentFile("D", "od");
  await Promise.resolve();

  await useAppStore
    .getState()
    .requestOpenFileNode(makeFileNode("C.od", pathC, "C.od", "od"));
  assert.equal(useAppStore.getState().activeFilePath, pathC);

  createDGate.resolve();
  await createDPromise;
  assert.equal(diskOd.has(pathD), true, "D.od must still be created on disk");
  assert.equal(
    useAppStore.getState().fileTree.some((n) => n.path === pathD),
    true,
    "refreshed fileTree must include D.od"
  );
  assert.equal(
    useAppStore.getState().activeFilePath,
    pathC,
    "completing older create D.od must NOT overwrite newly opened C.od"
  );
  assert.deepEqual(bridgeState.switchDocumentSessionCalls, [pathC]);

  // 5. Clean C with no concurrent edit/switch -> creating E.od activates E.od normally
  await useAppStore.getState().createNewDocumentFile("E", "od");
  assert.equal(diskOd.has(pathE), true);
  assert.equal(useAppStore.getState().activeFilePath, pathE);
  assert.equal(useAppStore.getState().isDirty, false);
  assert.deepEqual(bridgeState.switchDocumentSessionCalls, [pathC, pathE]);
});

test("CB-P0-01 (REAL useAppStore): no-workspace createNewDocumentFile (.od and .md) preserves dirty source buffer and undoStack", async () => {
  resetStoreHarness();

  // Start with no workspace (default initial desktop state) and autoSave disabled
  useAppStore.setState({ workspacePath: null, autoSaveEnabled: false });

  // Case 1: create an initial clean untitled .od document, then edit it until dirty (with undo entry)
  await useAppStore.getState().createNewDocumentFile("SourceOd", "od");
  assert.equal(useAppStore.getState().workspacePath, null);
  assert.equal(useAppStore.getState().activeFilePath, null);
  assert.equal(useAppStore.getState().activeFileKind, "od");
  assert.equal(useAppStore.getState().isDirty, false);

  const sourceOdId = useAppStore.getState().document.id;
  const editedOd = structuredClone(useAppStore.getState().document);
  assert.equal(editedOd.blocks.length, 2);
  assert.equal(editedOd.blocks[1].type, "paragraph");
  editedOd.blocks[1].runs = [{ text: "Unsaved OD draft without workspace" }];
  useAppStore.getState().updateDocument(editedOd);
  assert.equal(useAppStore.getState().isDirty, true);
  assert.ok(useAppStore.getState().undoStack.length > 0);
  const undoLenBefore = useAppStore.getState().undoStack.length;

  // Attempt creating both a new .od and a new .md while dirty -> BOTH must be blocked
  await useAppStore.getState().createNewDocumentFile("OverwriteOd", "od");
  assert.equal(useAppStore.getState().document.id, sourceOdId);
  assert.equal(useAppStore.getState().activeFileName, "SourceOd.od");
  assert.equal(useAppStore.getState().isDirty, true);
  assert.equal(useAppStore.getState().undoStack.length, undoLenBefore);
  assert.equal(
    useAppStore.getState().document.blocks[1].runs[0].text,
    "Unsaved OD draft without workspace"
  );
  assert.equal(useAppStore.getState().toast?.type, "info");
  assert.doesNotMatch(useAppStore.getState().toast?.text ?? "", /已创建文件/);

  await useAppStore.getState().createNewDocumentFile("OverwriteMd", "md");
  assert.equal(useAppStore.getState().document.id, sourceOdId);
  assert.equal(useAppStore.getState().activeFileName, "SourceOd.od");
  assert.equal(useAppStore.getState().isDirty, true);
  assert.equal(useAppStore.getState().undoStack.length, undoLenBefore);
  assert.doesNotMatch(useAppStore.getState().toast?.text ?? "", /已创建文件/);

  // Case 2: once clean, creating untitled .md succeeds; editing .md until dirty blocks creating new .od/.md
  useAppStore.setState({ isDirty: false });
  await useAppStore.getState().createNewDocumentFile("SourceMd", "md");
  assert.equal(useAppStore.getState().activeFilePath, null);
  assert.equal(useAppStore.getState().activeFileName, "SourceMd.md");
  assert.equal(useAppStore.getState().activeFileKind, "md");
  assert.equal(useAppStore.getState().isDirty, false);

  const sourceMdId = useAppStore.getState().document.id;
  useAppStore
    .getState()
    .updateRawText("# SourceMd\n\nUnsaved markdown draft without workspace\n");
  assert.equal(useAppStore.getState().isDirty, true);

  await useAppStore.getState().createNewDocumentFile("BlockedFromMd", "md");
  assert.equal(useAppStore.getState().document.id, sourceMdId);
  assert.equal(useAppStore.getState().activeFileName, "SourceMd.md");
  assert.equal(useAppStore.getState().isDirty, true);
  assert.match(
    useAppStore.getState().rawText,
    /Unsaved markdown draft without workspace/
  );
  assert.doesNotMatch(useAppStore.getState().toast?.text ?? "", /已创建文件/);

  await useAppStore.getState().createNewDocumentFile("BlockedOdFromMd", "od");
  assert.equal(useAppStore.getState().document.id, sourceMdId);
  assert.equal(useAppStore.getState().activeFileName, "SourceMd.md");
  assert.equal(useAppStore.getState().isDirty, true);
  assert.doesNotMatch(useAppStore.getState().toast?.text ?? "", /已创建文件/);
});
