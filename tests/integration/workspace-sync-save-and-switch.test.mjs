import assert from "node:assert/strict";
import test from "node:test";
import { evaluateSaveCommit } from "../../src/lib/workspace/index.ts";
import {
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

test("P0-01 (REAL useAppStore): Save & Switch aborts buffer replacement if source A is edited while target B is slowly reading (.md and .od)", async () => {
  resetStoreHarness();
  const pathA = "/ws/A/source.od";
  const pathBMd = "/ws/A/target.md";
  const pathBOd = "/ws/A/target.od";
  const pathC = "/ws/A/fast.md";
  const diskWrites = [];

  // --- Subcase 1: Save A -> suspend readWorkspaceFile(target.md) -> edit A -> release B ---
  const readMdGate = deferred();
  bridgeState.readOdFile = async (p) => {
    if (p === pathA) return makeOdPayload(p, "doc-p0-01-a", "Initial A");
    throw new Error(`unexpected readOdFile(${p})`);
  };
  bridgeState.writeOdFile = async (p, doc, tpl, _ov, _ws, _src, assets) => {
    diskWrites.push({ path: p, text: getParagraphText(doc) });
    return makeOdSaveResult(p, doc, tpl, assets ?? {});
  };
  bridgeState.readWorkspaceFile = async (p) => {
    if (p === pathBMd) {
      await readMdGate.promise;
      return { path: p, name: "target.md", kind: "md", content: "# Target B" };
    }
    return { path: p, name: "fast.md", kind: "md", content: "# Fast C" };
  };

  useAppStore.setState({ workspacePath: "/ws/A", autoSaveEnabled: false });
  await useAppStore.getState().openFileNode(
    makeFileNode("source.od", pathA, "source.od", "od")
  );
  bridgeState.switchDocumentSessionCalls = [];

  // Edit A and trigger Save & Switch to target.md
  const editA1 = structuredClone(useAppStore.getState().document);
  editA1.blocks[0].runs = [{ text: "Saved A1" }];
  useAppStore.getState().updateDocument(editA1);
  assert.equal(useAppStore.getState().isDirty, true);

  const nodeBMd = makeFileNode("target.md", pathBMd, "target.md", "md");
  await useAppStore.getState().requestOpenFileNode(nodeBMd);
  assert.equal(useAppStore.getState().pendingSwitchNode?.path, pathBMd);

  const switchPromise1 = useAppStore.getState().confirmSwitchFile("save");
  // Let save of A finish and readWorkspaceFile(pathBMd) start & suspend
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(diskWrites, [{ path: pathA, text: "Saved A1" }]);
  assert.equal(useAppStore.getState().activeFilePath, pathA);
  assert.equal(useAppStore.getState().isDirty, false);

  // User continues editing A while B is still being read!
  const editA2 = structuredClone(useAppStore.getState().document);
  editA2.blocks[0].runs = [{ text: "New edit A2 during slow B md read" }];
  useAppStore.getState().updateDocument(editA2);
  assert.equal(useAppStore.getState().isDirty, true);

  // Now release slow read of B
  readMdGate.resolve();
  await switchPromise1;

  // MUST abort switch: active file stays A, buffer retains A2, isDirty === true, no session switch to B!
  assert.equal(useAppStore.getState().activeFilePath, pathA);
  assert.equal(
    getParagraphText(useAppStore.getState().document),
    "New edit A2 during slow B md read"
  );
  assert.equal(useAppStore.getState().isDirty, true);
  assert.deepEqual(bridgeState.switchDocumentSessionCalls, []);
  assert.equal(useAppStore.getState().toast?.type, "info");

  // --- Subcase 2: Save A -> suspend readOdFile(target.od) -> edit A -> release B ---
  const readOdGate = deferred();
  bridgeState.readOdFile = async (p) => {
    assert.equal(p, pathBOd);
    await readOdGate.promise;
    return makeOdPayload(p, "doc-p0-01-b", "Target B OD");
  };

  const nodeBOd = makeFileNode("target.od", pathBOd, "target.od", "od");
  await useAppStore.getState().requestOpenFileNode(nodeBOd);
  const switchPromise2 = useAppStore.getState().confirmSwitchFile("save");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(
    diskWrites[diskWrites.length - 1].text,
    "New edit A2 during slow B md read"
  );
  assert.equal(useAppStore.getState().isDirty, false);

  // User edits A again while target.od is reading
  const editA3 = structuredClone(useAppStore.getState().document);
  editA3.blocks[0].runs = [{ text: "New edit A3 during slow B od read" }];
  useAppStore.getState().updateDocument(editA3);

  readOdGate.resolve();
  await switchPromise2;

  assert.equal(useAppStore.getState().activeFilePath, pathA);
  assert.equal(
    getParagraphText(useAppStore.getState().document),
    "New edit A3 during slow B od read"
  );
  assert.equal(useAppStore.getState().isDirty, true);
  assert.deepEqual(bridgeState.switchDocumentSessionCalls, []);

  // --- Subcase 3: Cancel during save in confirmSwitchFile("save") aborts switch ---
  const saveCancelGate = deferred();
  bridgeState.writeOdFile = async (p, doc, tpl, _ov, _ws, _src, assets) => {
    await saveCancelGate.promise;
    diskWrites.push({ path: p, text: getParagraphText(doc) });
    return makeOdSaveResult(p, doc, tpl, assets ?? {});
  };
  await useAppStore.getState().requestOpenFileNode(
    makeFileNode("fast.md", pathC, "fast.md", "md")
  );
  const saveSwitchCancelled = useAppStore.getState().confirmSwitchFile("save");
  await Promise.resolve();
  await useAppStore.getState().confirmSwitchFile("cancel");
  saveCancelGate.resolve();
  await saveSwitchCancelled;

  assert.equal(useAppStore.getState().activeFilePath, pathA);
  assert.equal(useAppStore.getState().isDirty, false);
  assert.deepEqual(bridgeState.switchDocumentSessionCalls, []);

  // --- Subcase 4: Slow read of B superseded by faster switch to C ---
  const slowReadB = deferred();
  bridgeState.readWorkspaceFile = async (p) => {
    if (p === pathBMd) {
      await slowReadB.promise;
      return { path: p, name: "target.md", kind: "md", content: "# Stale B" };
    }
    return { path: p, name: "fast.md", kind: "md", content: "# Winner C" };
  };
  const openSlowB = useAppStore.getState().requestOpenFileNode(nodeBMd);
  await Promise.resolve();
  await useAppStore
    .getState()
    .requestOpenFileNode(makeFileNode("fast.md", pathC, "fast.md", "md"));
  assert.equal(useAppStore.getState().activeFilePath, pathC);

  slowReadB.resolve();
  await openSlowB;
  assert.equal(
    useAppStore.getState().activeFilePath,
    pathC,
    "superseded slow read B must NOT overwrite newer active file C"
  );
});

test("P0-02 (REAL useAppStore): unsaved .od tracks dirty before path binding; Save As with concurrent edit binds path AND preserves isDirty=true even with autoSave disabled", async () => {
  resetStoreHarness();
  const savedPath = "/ws/A/bound-after-edit.od";
  const otherPath = "/ws/A/other.md";
  const saveAsGate = deferred();
  let diskContent = null;
  const readCalls = [];

  bridgeState.pickSaveOdPath = async () => savedPath;
  bridgeState.writeOdFile = async (p, doc, tpl, _ov, _ws, _src, assets) => {
    const textAtWriteStart = getParagraphText(doc);
    await saveAsGate.promise;
    diskContent = { path: p, text: textAtWriteStart };
    return makeOdSaveResult(p, doc, tpl, assets ?? {});
  };
  bridgeState.readWorkspaceFile = async (p) => {
    readCalls.push(p);
    return { path: p, name: "other.md", kind: "md", content: "# Other" };
  };

  // Welcome doc initially clean
  assert.equal(useAppStore.getState().activeFileKind, "welcome");
  assert.equal(useAppStore.getState().isDirty, false);

  // Disable auto-save
  useAppStore.setState({ autoSaveEnabled: false });

  // 1. Create unsaved pathless .od (no workspace -> activeFilePath === null)
  await useAppStore.getState().createNewDocumentFile("UnsavedNote", "od");
  assert.equal(useAppStore.getState().activeFilePath, null);
  assert.equal(useAppStore.getState().activeFileKind, "od");
  assert.equal(useAppStore.getState().isDirty, false);

  // 2. Edit to "first" -> MUST become dirty even though activeFilePath === null!
  const docFirst = structuredClone(useAppStore.getState().document);
  const pIdx = docFirst.blocks.findIndex((b) => b.type === "paragraph");
  docFirst.blocks[pIdx].runs = [{ text: "first" }];
  useAppStore.getState().updateDocument(docFirst);
  assert.equal(
    useAppStore.getState().isDirty,
    true,
    "editable pathless .od MUST mark isDirty=true on updateDocument"
  );

  // 3. Start Save As and suspend disk write
  const saveAsPromise = useAppStore.getState().saveActiveFile();
  await Promise.resolve();
  await Promise.resolve();

  // 4. While Save As is still writing "first", edit buffer to "second"
  const docSecond = structuredClone(useAppStore.getState().document);
  docSecond.blocks[pIdx].runs = [{ text: "second" }];
  useAppStore.getState().updateDocument(docSecond);
  assert.equal(useAppStore.getState().isDirty, true);

  // 5. Release Save As write
  saveAsGate.resolve();
  assert.equal(await saveAsPromise, true);

  // Assert: disk has "first", buffer has "second", path is bound, AND isDirty === true!
  assert.deepEqual(diskContent, { path: savedPath, text: "first" });
  assert.equal(getParagraphText(useAppStore.getState().document), "second");
  assert.equal(useAppStore.getState().activeFilePath, savedPath);
  assert.equal(
    useAppStore.getState().isDirty,
    true,
    "Save As with lagging disk revision MUST keep isDirty=true even when autoSave is off"
  );

  // 6. Calling normal switch (requestOpenFileNode) MUST trigger unsaved guard, NOT silently overwrite/switch!
  await useAppStore
    .getState()
    .requestOpenFileNode(makeFileNode("other.md", otherPath, "other.md", "md"));
  assert.equal(useAppStore.getState().pendingSwitchNode?.path, otherPath);
  assert.equal(useAppStore.getState().activeFilePath, savedPath);
  assert.equal(getParagraphText(useAppStore.getState().document), "second");
  assert.deepEqual(readCalls, []);

  // Also verify unsaved pathless .md tracks dirty via updateRawText (starting from a clean harness)
  resetStoreHarness();
  useAppStore.setState({ workspacePath: null, pendingSwitchNode: null });
  await useAppStore.getState().createNewDocumentFile("Scratch", "md");
  assert.equal(useAppStore.getState().activeFilePath, null);
  assert.equal(useAppStore.getState().activeFileKind, "md");
  assert.equal(useAppStore.getState().isDirty, false);
  useAppStore.getState().updateRawText("# Unsaved markdown edit");
  assert.equal(useAppStore.getState().isDirty, true);
});
