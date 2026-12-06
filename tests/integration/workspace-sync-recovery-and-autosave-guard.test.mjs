import assert from "node:assert/strict";
import test from "node:test";
import {
  canExecuteQueuedAutoSave,
  canScheduleAutoSave,
} from "../../src/lib/workspace/index.ts";
import {
  bridgeState,
  deferred,
  getParagraphText,
  makeFileNode,
  makeOdPayload,
  makeOdSaveResult,
  memoryStorage,
  recoveryDocKey,
  recoveryPathKey,
  resetStoreHarness,
  useAppStore,
} from "./helpers/workspaceSyncHarness.mjs";

test.afterEach(() => {
  resetStoreHarness();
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

  // Wait > 500ms for the recovery timer to fire and assert draft was persisted via native recoveryApi (OD-4 B)
  await new Promise((r) => setTimeout(r, 620));
  const storedDraft = bridgeState.recoveryDrafts.get(recoveryPathKey(filePath));
  assert.ok(
    storedDraft,
    "recovery timer must NOT have been cancelled by stale V2 save callback"
  );
  assert.equal(storedDraft.xml, brokenXml);
  assert.equal(storedDraft.docId, "doc-m02-recovery");
  assert.equal(
    memoryStorage.length,
    0,
    "OD-4 B native recovery MUST NOT write anything to localStorage"
  );

  // Subcase B: already-persisted newer recovery draft MUST NOT be deleted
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
  await Promise.resolve();
  assert.ok(
    bridgeState.recoveryDrafts.get(recoveryPathKey(filePath)),
    "flushed draft should exist before stale save finishes"
  );

  writeGate2.resolve();
  await saveV3Promise;
  const preservedDraft = bridgeState.recoveryDrafts.get(
    recoveryPathKey(filePath)
  );
  assert.ok(
    preservedDraft,
    "stale save V3 callback MUST NOT delete already-persisted newer recovery draft"
  );
  assert.equal(preservedDraft.xml, brokenXml2);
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

  // Doc 2's recovery timer MUST still fire and persist Doc 2's draft via native recoveryApi
  await new Promise((r) => setTimeout(r, 620));
  const doc2Draft = bridgeState.recoveryDrafts.get(recoveryDocKey(doc2Id));
  assert.ok(doc2Draft, "Doc 2 recovery timer must survive Doc 1 Save As callback");
  assert.equal(doc2Draft.xml, doc2BrokenXml);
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

test("P1-04 (REAL useAppStore): queued auto-save V2 is cancelled before writer when watch degrades on A & workspace switches to B, preserving activeFileSyncUncertain & isDirty", async () => {
  resetStoreHarness();
  const fileA = "/ws/A/report.od";
  const v1Gate = deferred();
  const writerCalls = [];

  bridgeState.scanWorkspace = async (root) => {
    if (root === "/ws/A") {
      return [makeFileNode("report.od", fileA, "report.od", "od")];
    }
    return [makeFileNode("other.md", "/ws/B/other.md", "other.md", "md")];
  };
  bridgeState.readOdFile = async () =>
    makeOdPayload(fileA, "doc-p1-04", "Initial V0");
  bridgeState.writeOdFile = async (p, doc, tpl, _ov, _ws, _src, assets) => {
    const text = getParagraphText(doc);
    writerCalls.push({ path: p, text });
    if (text === "V1") {
      await v1Gate.promise;
    }
    return makeOdSaveResult(p, doc, tpl, assets ?? {});
  };

  // 1. Load workspace A & open report.od with autoSaveEnabled = true
  useAppStore.setState({ autoSaveEnabled: true });
  await useAppStore.getState().loadWorkspace("/ws/A");
  await useAppStore
    .getState()
    .openFileNode(makeFileNode("report.od", fileA, "report.od", "od"));

  // 2. Edit to V1 -> start V1 write occupying the per-path slot
  const docV1 = structuredClone(useAppStore.getState().document);
  docV1.blocks[0].runs = [{ text: "V1" }];
  useAppStore.getState().updateDocument(docV1);
  const v1Promise = useAppStore
    .getState()
    .saveActiveFile({ silent: true, intent: "auto" });
  await Promise.resolve();
  assert.equal(writerCalls.length, 1);
  assert.equal(writerCalls[0].text, "V1");

  // 3. Edit to V2 -> enqueue V2 auto-save behind V1 while A is still healthy
  const docV2 = structuredClone(useAppStore.getState().document);
  docV2.blocks[0].runs = [{ text: "V2" }];
  useAppStore.getState().updateDocument(docV2);
  const v2AutoPromise = useAppStore
    .getState()
    .saveActiveFile({ silent: true, intent: "auto" });
  await Promise.resolve();
  assert.equal(writerCalls.length, 1, "V2 must be queued behind V1");

  // 4. Watcher fails on A -> activeFileSyncUncertain=true; then switch workspace to B!
  useAppStore.getState().setWorkspaceWatchDegraded({
    kind: "watcher",
    message: "notify error on A",
    workspacePath: "/ws/A",
  });
  assert.equal(useAppStore.getState().activeFileSyncUncertain, true);

  await useAppStore.getState().loadWorkspace("/ws/B");
  assert.equal(useAppStore.getState().workspacePath, "/ws/B");
  assert.equal(useAppStore.getState().workspaceWatchDegraded, null);
  assert.equal(useAppStore.getState().activeFileSyncUncertain, true);

  // 5. Release V1!
  v1Gate.resolve();
  await v1Promise;
  const v2Ok = await v2AutoPromise;

  // CRITICAL ASSERTIONS:
  // - V2 auto-save MUST NOT call writer!
  // - activeFileSyncUncertain === true AND isDirty === true MUST BOTH BE PRESERVED!
  assert.equal(v2Ok, false, "queued auto-save V2 must cancel when sync is uncertain");
  assert.deepEqual(
    writerCalls,
    [{ path: fileA, text: "V1" }],
    "queued auto-save V2 must NEVER invoke writeOdFile under sync uncertainty"
  );
  assert.equal(useAppStore.getState().activeFileSyncUncertain, true);
  assert.equal(useAppStore.getState().isDirty, true);
  assert.equal(getParagraphText(useAppStore.getState().document), "V2");

  // 6. Explicit MANUAL save CAN override protection to recover and clear flags
  const manualOk = await useAppStore.getState().saveActiveFile();
  assert.equal(manualOk, true);
  assert.equal(writerCalls.length, 2);
  assert.equal(writerCalls[1].text, "V2");
  assert.equal(useAppStore.getState().activeFileSyncUncertain, false);
  assert.equal(useAppStore.getState().isDirty, false);

  // --- Also verify queued auto-save for text/markdown cancels on activeFileDeletedOnDisk ---
  const mdPath = "/ws/A/note.md";
  const mdV1Gate = deferred();
  const textWrites = [];
  bridgeState.readWorkspaceFile = async (p) => ({
    path: p,
    name: "note.md",
    kind: "md",
    content: "# Initial",
  });
  bridgeState.writeTextFile = async (p, content) => {
    textWrites.push({ path: p, content });
    if (content === "# MD V1") {
      await mdV1Gate.promise;
    }
  };
  await useAppStore
    .getState()
    .openFileNode(makeFileNode("note.md", mdPath, "note.md", "md"));
  useAppStore.getState().updateRawText("# MD V1");
  const mdV1Promise = useAppStore
    .getState()
    .saveActiveFile({ silent: true, intent: "auto" });
  await Promise.resolve();

  useAppStore.getState().updateRawText("# MD V2");
  const mdV2Promise = useAppStore
    .getState()
    .saveActiveFile({ silent: true, intent: "auto" });
  await Promise.resolve();

  // External deletion happens while V1 is in-flight
  useAppStore.setState({ activeFileDeletedOnDisk: true });
  mdV1Gate.resolve();
  await mdV1Promise;
  const mdV2Ok = await mdV2Promise;

  assert.equal(mdV2Ok, false);
  assert.deepEqual(textWrites, [{ path: mdPath, content: "# MD V1" }]);
  assert.equal(useAppStore.getState().activeFileDeletedOnDisk, true);
  assert.equal(useAppStore.getState().isDirty, true);

  // Unit guard sanity check
  assert.equal(
    canExecuteQueuedAutoSave(
      { ...useAppStore.getState(), docId: useAppStore.getState().document.id, isTauri: true },
      { targetPath: mdPath, docId: useAppStore.getState().document.id, kind: "md" }
    ),
    false
  );
});

test("Nit (REAL useAppStore): recovery timer validates docId + path + editRevision, retargets on Save As, and loadWorkspace surfaces migration/session errors", async () => {
  resetStoreHarness();
  const pathA = "/ws/A/timer-check.od";
  bridgeState.readOdFile = async () =>
    makeOdPayload(pathA, "doc-timer-nit", "Clean");

  useAppStore.setState({ workspacePath: "/ws/A" });
  await useAppStore
    .getState()
    .openFileNode(makeFileNode("timer-check.od", pathA, "timer-check.od", "od"));

  // 1. Corrupt XML schedules recovery timer with (docId, pathA, editRevision=R)
  assert.equal(
    useAppStore.getState().updateOdDocXml('<od-doc version="1"><p>broken 1'),
    false
  );
  // Mutate editRevision externally (same docId & path, different revision!) before 500ms fires
  useAppStore.setState((s) => ({ editRevision: s.editRevision + 1 }));
  await new Promise((r) => setTimeout(r, 620));
  assert.equal(
    bridgeState.recoveryDrafts.get(recoveryPathKey(pathA)),
    undefined,
    "recovery timer MUST NOT persist when editRevision no longer matches scheduled metadata"
  );

  // 2. Corrupt XML followed by activeFilePath change (same docId & editRevision, different path!)
  assert.equal(
    useAppStore.getState().updateOdDocXml('<od-doc version="1"><p>broken 2'),
    false
  );
  useAppStore.setState({ activeFilePath: "/ws/A/other-path.od" });
  await new Promise((r) => setTimeout(r, 620));
  assert.equal(
    bridgeState.recoveryDrafts.get(recoveryPathKey("/ws/A/other-path.od")),
    undefined,
    "recovery timer MUST NOT persist when activeFilePath no longer matches scheduled metadata"
  );

  // 3. Save As binding path while corrupt recovery timer is pending retargets timer to new path
  resetStoreHarness();
  const saveAsGate = deferred();
  const boundPath = "/ws/A/retargeted.od";
  bridgeState.pickSaveOdPath = async () => boundPath;
  bridgeState.writeOdFile = async (p, doc, tpl, _ov, _ws, _src, assets) => {
    await saveAsGate.promise;
    return makeOdSaveResult(p, doc, tpl, assets ?? {});
  };
  useAppStore.setState({ autoSaveEnabled: false });
  await useAppStore.getState().createNewDocumentFile("Retarget", "od");
  const savePromise = useAppStore.getState().saveActiveFile();
  await Promise.resolve();
  await Promise.resolve();
  const brokenDuringSaveAs = '<od-doc version="1"><p>broken during save as';
  assert.equal(useAppStore.getState().updateOdDocXml(brokenDuringSaveAs), false);
  saveAsGate.resolve();
  await savePromise;
  await new Promise((r) => setTimeout(r, 620));
  const retargetedDraft = bridgeState.recoveryDrafts.get(
    recoveryPathKey(boundPath)
  );
  assert.ok(
    retargetedDraft,
    "recovery timer retargeted by Save As must persist draft under newly bound path"
  );
  assert.equal(retargetedDraft.xml, brokenDuringSaveAs);

  // 4. loadWorkspace does NOT silently swallow migration or refreshAgentSessions failures
  resetStoreHarness();
  bridgeState.scanWorkspace = async () => [
    makeFileNode("a.md", "/ws/err/a.md", "a.md", "md"),
  ];
  bridgeState.migrateLegacyStyles = async () => {
    throw new Error("disk full during migration");
  };
  await useAppStore.getState().loadWorkspace("/ws/err");
  assert.equal(useAppStore.getState().toast?.type, "error");
  assert.match(useAppStore.getState().toast?.text ?? "", /迁移失败/);
  assert.equal(
    memoryStorage.getItem("onedoc.migratedStyleWorkspaces.v1"),
    null,
    "failed migration must NOT mark workspace as migrated"
  );

  resetStoreHarness();
  bridgeState.scanWorkspace = async () => [
    makeFileNode("a.md", "/ws/err2/a.md", "a.md", "md"),
  ];
  bridgeState.refreshAgentSessions = async () => {
    throw new Error("sidecar offline");
  };
  await useAppStore.getState().loadWorkspace("/ws/err2");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(useAppStore.getState().toast?.type, "info");
  assert.match(useAppStore.getState().toast?.text ?? "", /同步 AI 会话列表失败/);
});
