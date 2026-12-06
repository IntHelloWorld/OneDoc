import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FileCredentialStore } from "../../agent-sidecar/dist/credentials/index.js";
import { createSidecarRuntime } from "../../agent-sidecar/dist/server.js";
import {
  appendSessionMessages,
  listSessions,
  loadSession,
  saveSessionMeta,
} from "../../agent-sidecar/dist/sessionStore.js";
import { createChannelRegistries } from "../../agent-sidecar/dist/channelRegistries.js";
import {
  deferred,
  loadRealAgentEngineHarness,
  makeConfigureAckData,
  makeGetStateAckData,
} from "./helpers/agentEngineHarness.mjs";

test("R4-P1-06: listSessions throws on readdirSync error, refreshAgentSessions awaits execution, and lost delete ACK reconciles cleanly with unfiltered list", async () => {
  // 1. listSessions MUST throw on non-ENOENT readdirSync errors (never return [])
  const badWsDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-r4-p106-badws-"));
  try {
    fs.mkdirSync(path.join(badWsDir, ".onedoc"), { recursive: true });
    // Put a regular file where `.onedoc/sessions` directory should be -> ENOTDIR!
    fs.writeFileSync(path.join(badWsDir, ".onedoc", "sessions"), "not-a-dir", "utf-8");
    assert.throws(
      () => listSessions(badWsDir),
      /读取会话目录失败/,
      "Non-ENOENT readdirSync error (ENOTDIR) must throw instead of returning []"
    );

    const eaccesFs = {
      ...fs,
      readdirSync: () => {
        const err = new Error("EACCES: permission denied");
        err.code = "EACCES";
        throw err;
      },
    };
    assert.throws(
      () => listSessions(badWsDir, null, eaccesFs),
      /读取会话目录失败/,
      "EACCES readdirSync error must throw instead of returning []"
    );

    // ENOENT (non-existent sessions directory) still returns [] cleanly
    const cleanWsDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-r4-p106-emptyws-"));
    try {
      assert.deepEqual(listSessions(cleanWsDir), []);
    } finally {
      fs.rmSync(cleanWsDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(badWsDir, { recursive: true, force: true });
  }

  // 2. refreshAgentSessions awaits real execution ACK, and lost delete ACK reconciles
  //    ONLY via successful unfiltered list_sessions (preserving pending delete on read error!)
  const harness = await loadRealAgentEngineHarness({ isDesktop: true });
  try {
    const {
      ensurePiSidecarWired,
      refreshAgentSessions,
      deleteAgentSession,
      useAppStore,
    } = harness.mod;

    let refreshAckGate = null;
    let failReconcileListOnce = false;
    const listRequests = [];

    harness.bridgeState.onSendCommand = (cmd) => {
      const inst = harness.bridgeState.instanceCounter;
      if (cmd.type === "get_state" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: inst,
            requestId: cmd.requestId,
            command: "get_state",
            ok: true,
            data: makeGetStateAckData({ sessionId: "sess-rotated-after-lost-ack" }),
          });
        });
      } else if (cmd.type === "configure" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: inst,
            requestId: cmd.requestId,
            command: "configure",
            ok: true,
            data: makeConfigureAckData(cmd),
          });
        });
      } else if (cmd.type === "list_sessions" && cmd.requestId) {
        listRequests.push(cmd);
        const respond = () => {
          if (failReconcileListOnce) {
            failReconcileListOnce = false;
            harness.emitRpcEvent({
              type: "command_result",
              instanceId: inst,
              requestId: cmd.requestId,
              command: "list_sessions",
              ok: false,
              error: "读取会话目录失败: EACCES",
            });
            return;
          }
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: inst,
            requestId: cmd.requestId,
            command: "list_sessions",
            ok: true,
            data: {
              sessions: [
                {
                  sessionId: "sess-other-still-exists",
                  docKey: "other.od",
                  title: "Other",
                  updatedAt: new Date().toISOString(),
                  messageCount: 1,
                  preview: "other",
                },
              ],
              unfiltered: Boolean(cmd.unfiltered),
            },
          });
        };
        if (refreshAckGate) {
          const gate = refreshAckGate;
          refreshAckGate = null;
          void gate.promise.then(respond);
        } else {
          queueMicrotask(respond);
        }
      } else if (cmd.type === "delete_session" && cmd.requestId) {
        // Simulate server committing delete + emitting state(newId), then losing ACK!
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "state",
            instanceId: inst,
            sessionId: "sess-rotated-after-lost-ack",
            isStreaming: false,
            messageCount: 0,
            tools: [],
            config: makeGetStateAckData().config,
            configRevision: 1,
          });
        });
      }
      return inst;
    };

    useAppStore.setState({ workspacePath: "/mock/ws-r4-p106" });
    await ensurePiSidecarWired();

    // 2a. refreshAgentSessions MUST wait for real execution ACK!
    const myRefreshGate = deferred();
    refreshAckGate = myRefreshGate;
    let refreshSettled = false;
    const refreshP = refreshAgentSessions(false).then(() => {
      refreshSettled = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      refreshSettled,
      false,
      "refreshAgentSessions must NOT resolve before list_sessions execution ACK"
    );
    myRefreshGate.resolve();
    await refreshP;
    assert.equal(refreshSettled, true);

    // 2b. Lost delete_session ACK after state(newId) already updated activeSessionId:
    const store = useAppStore.getState();
    store.setActiveSessionId("sess-to-delete-lost-ack");
    store.setMessages([
      {
        id: "stale-msg-1",
        role: "user",
        content: "Stale message from deleted session",
        timestamp: new Date().toISOString(),
      },
    ]);

    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...rest) =>
      realSetTimeout(fn, ms === 15000 ? 30 : ms, ...rest);

    try {
      // First reconcile attempt fails with readdirSync EACCES -> MUST preserve pending delete (do NOT clear yet!)
      failReconcileListOnce = true;
      listRequests.length = 0;
      const delRes = await deleteAgentSession("sess-to-delete-lost-ack", true);
      assert.equal(delRes, false);
      await new Promise((r) => realSetTimeout(r, 60));

      assert.ok(
        listRequests.some((c) => c.unfiltered === true && c.docKey === null),
        "Delete reconciliation MUST query authoritative unfiltered list_sessions"
      );
      assert.equal(
        useAppStore.getState().messages.length,
        1,
        "Failed list_sessions read error MUST NOT falsely clear messages or drop pending delete"
      );

      // Next reconcile attempt succeeds with authoritative unfiltered list -> MUST clear stale messages even though activeSessionId already rotated!
      // Trigger another unknown outcome (e.g. second delete timeout or disconnect) or re-run reconcile via disconnect:
      harness.emitSidecarExit({
        instanceId: harness.bridgeState.instanceCounter,
        reason: "reconnect to re-verify pending delete",
        lastError: null,
      });
      // Kick reconcile for sessions via a fresh timeout on list_sessions or reset:
      const prevOnSend = harness.bridgeState.onSendCommand;
      let dropNextRefreshOnce = true;
      harness.bridgeState.onSendCommand = (cmd) => {
        if (cmd.type === "list_sessions" && cmd.requestId && dropNextRefreshOnce) {
          dropNextRefreshOnce = false;
          return harness.bridgeState.instanceCounter; // drop ACK to trigger reconcile drain!
        }
        return prevOnSend(cmd);
      };
      await assert.rejects(() => refreshAgentSessions(true));
      await new Promise((r) => realSetTimeout(r, 80));

      assert.equal(
        useAppStore.getState().messages.length,
        0,
        "Authoritative unfiltered reconcile MUST clear stale messages even when state(newId) already rotated activeSessionId"
      );
      assert.equal(
        useAppStore.getState().activeSessionId,
        "sess-rotated-after-lost-ack"
      );
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  } finally {
    harness.cleanup();
  }
});

test("CB-P1-03: single-file EACCES throws (no silent empty list), delete_session post-delete list failure reports deleted=true, and unknown-delete reconcile requires BOTH get_state and unfiltered list", async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-cb-p103-ws-"));
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-cb-p103-auth-"));
  const authPath = path.join(authDir, "auth.json");

  try {
    // Seed two real sessions: one with meta+jsonl, one jsonl-only legacy
    appendSessionMessages(wsDir, "sess-meta-eacces", [
      { role: "user", content: "Protected meta session", timestamp: Date.now() },
    ]);
    saveSessionMeta(wsDir, {
      sessionId: "sess-meta-eacces",
      docKey: "doc-1.od",
      title: "Protected meta session",
      updatedAt: new Date().toISOString(),
      messageCount: 1,
      preview: "Protected meta session",
    });
    appendSessionMessages(wsDir, "sess-jsonl-eacces", [
      { role: "user", content: "Protected jsonl session", timestamp: Date.now() },
    ]);

    // (a) Single-file EACCES on .meta.json and .jsonl MUST throw (NEVER silently omit!)
    const eaccesMetaFs = {
      ...fs,
      readFileSync: (filePath, encoding) => {
        if (String(filePath).endsWith("sess-meta-eacces.meta.json")) {
          const err = new Error("EACCES: permission denied on meta file");
          err.code = "EACCES";
          throw err;
        }
        return fs.readFileSync(filePath, encoding);
      },
    };
    assert.throws(
      () => listSessions(wsDir, null, eaccesMetaFs, { strict: true }),
      /读取会话元数据文件失败/,
      "Single-file EACCES on .meta.json MUST throw in strict mode"
    );
    assert.throws(
      () => listSessions(wsDir, null, eaccesMetaFs, { strict: false }),
      /读取会话元数据文件失败/,
      "Single-file EACCES on .meta.json MUST throw even in display mode"
    );

    const eaccesJsonlFs = {
      ...fs,
      readFileSync: (filePath, encoding) => {
        if (String(filePath).endsWith("sess-jsonl-eacces.jsonl")) {
          const err = new Error("EBUSY: resource busy on jsonl file");
          err.code = "EBUSY";
          throw err;
        }
        return fs.readFileSync(filePath, encoding);
      },
    };
    assert.throws(
      () => listSessions(wsDir, null, eaccesJsonlFs, { strict: true }),
      /读取会话消息文件失败/,
      "Single-file EBUSY on .jsonl MUST throw in strict mode"
    );

    // Single-file JSON syntax corruption: tolerated in display mode, throws in strict authoritative mode!
    const corruptWs = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-cb-p103-corrupt-"));
    try {
      const corruptDir = path.join(corruptWs, ".onedoc", "sessions");
      fs.mkdirSync(corruptDir, { recursive: true });
      fs.writeFileSync(
        path.join(corruptDir, "sess-corrupt.meta.json"),
        "{not-valid-json",
        "utf-8"
      );
      assert.deepEqual(
        listSessions(corruptWs, null, fs, { strict: false }),
        [],
        "Display mode may tolerate single corrupt JSON meta file"
      );
      assert.throws(
        () => listSessions(corruptWs, null, fs, { strict: true }),
        /解析会话元数据文件失败/,
        "Strict authoritative mode MUST throw on corrupt JSON meta file"
      );
    } finally {
      fs.rmSync(corruptWs, { recursive: true, force: true });
    }

    // (b) delete_session deletes file & rotates active session, then listSessionsFn throws ->
    //     Sidecar STILL returns ok:true { deleted: true, deletedSessionId, nextActiveSessionId, listRefreshError }
    //     AND frontend clears deleted session + triggers refreshAgentSessions retry!
    const credStore = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(credStore, () => authPath);
    const harnessB = await loadRealAgentEngineHarness({ isDesktop: true });
    try {
      let failListOnce = false;
      let listSessionsCalls = 0;
      const runtime = createSidecarRuntime({
        registries,
        credentials: credStore,
        listSessionsImpl: (ws, docKey, fsArg, opts) => {
          listSessionsCalls += 1;
          if (failListOnce) {
            failListOnce = false;
            const err = new Error("EACCES: transient list refresh denied");
            err.code = "EACCES";
            throw err;
          }
          return listSessions(ws, docKey, fsArg, opts);
        },
        emit: (ev) => {
          harnessB.emitRpcEvent({
            ...ev,
            instanceId: harnessB.bridgeState.instanceCounter || 1,
            sidecarInstanceId: harnessB.bridgeState.instanceCounter || 1,
          });
        },
      });

      harnessB.bridgeState.onSendCommand = (cmd) => {
        void runtime.dispatchRaw(cmd);
        return harnessB.bridgeState.instanceCounter;
      };

      const {
        ensurePiSidecarWired,
        loadAgentSession,
        deleteAgentSession,
        useAppStore,
      } = harnessB.mod;
      useAppStore.setState({ workspacePath: wsDir });
      await ensurePiSidecarWired({ skipInitialConfigure: true });
      await loadAgentSession("sess-meta-eacces");
      assert.equal(useAppStore.getState().activeSessionId, "sess-meta-eacces");
      assert.equal(useAppStore.getState().messages.length, 1);

      // Fail ONLY the post-delete listSessions refresh!
      listSessionsCalls = 0;
      failListOnce = true;
      const delOk = await deleteAgentSession("sess-meta-eacces", false);
      assert.equal(
        delOk,
        true,
        "deleteAgentSession MUST return true when deletion committed even if post-delete list refresh failed"
      );
      assert.equal(
        loadSession(wsDir, "sess-meta-eacces"),
        null,
        "Session file must be deleted on disk"
      );
      assert.equal(
        useAppStore.getState().messages.length,
        0,
        "Active deleted session messages MUST be cleared"
      );
      assert.notEqual(
        useAppStore.getState().activeSessionId,
        "sess-meta-eacces",
        "activeSessionId must rotate to nextActiveSessionId"
      );
      // Wait briefly for the async refreshAgentSessions retry triggered by listRefreshError
      await new Promise((r) => setTimeout(r, 40));
      assert.ok(
        listSessionsCalls >= 2,
        `Expected failed post-delete list + retry refreshAgentSessions (>=2 calls), got ${listSessionsCalls}`
      );
    } finally {
      harnessB.cleanup();
    }

    // (c) Unknown-delete reconcile MUST preserve pendingUnknownDeleteSessions when get_state fails
    //     (even if unfiltered list_sessions succeeds!), and ONLY consume when BOTH get_state AND unfiltered list succeed!
    const harnessC = await loadRealAgentEngineHarness({ isDesktop: true });
    try {
      const {
        ensurePiSidecarWired,
        deleteAgentSession,
        refreshAgentSessions,
        useAppStore,
      } = harnessC.mod;

      let failReconcileGetState = false;
      let dropNextListAck = false;
      let listReconcileCount = 0;

      harnessC.bridgeState.onSendCommand = (cmd) => {
        const inst = harnessC.bridgeState.instanceCounter;
        if (cmd.type === "get_state" && cmd.requestId) {
          queueMicrotask(() => {
            if (failReconcileGetState) {
              harnessC.emitRpcEvent({
                type: "command_result",
                instanceId: inst,
                requestId: cmd.requestId,
                command: "get_state",
                ok: false,
                error: "Simulated transient get_state failure",
              });
              return;
            }
            harnessC.emitRpcEvent({
              type: "command_result",
              instanceId: inst,
              requestId: cmd.requestId,
              command: "get_state",
              ok: true,
              data: makeGetStateAckData({ sessionId: "sess-rotated-dual-ok" }),
            });
          });
        } else if (cmd.type === "list_sessions" && cmd.requestId) {
          if (dropNextListAck) {
            dropNextListAck = false;
            return inst; // timeout to trigger second reconcile pass
          }
          if (cmd.unfiltered) {
            listReconcileCount += 1;
          }
          queueMicrotask(() => {
            harnessC.emitRpcEvent({
              type: "command_result",
              instanceId: inst,
              requestId: cmd.requestId,
              command: "list_sessions",
              ok: true,
              data: {
                sessions: [],
                unfiltered: Boolean(cmd.unfiltered),
              },
            });
          });
        } else if (cmd.type === "delete_session" && cmd.requestId) {
          // Drop ACK -> unknown timeout!
          return inst;
        }
        return inst;
      };

      useAppStore.setState({
        workspacePath: wsDir,
        activeSessionId: "sess-pending-dual",
        messages: [
          {
            id: "dual-msg-1",
            role: "user",
            content: "Must not be cleared while get_state fails",
            timestamp: new Date().toISOString(),
          },
        ],
      });
      await ensurePiSidecarWired({ skipInitialConfigure: true });

      const realSetTimeout = globalThis.setTimeout;
      globalThis.setTimeout = (fn, ms, ...rest) =>
        realSetTimeout(fn, ms === 15000 ? 25 : ms, ...rest);

      try {
        // Reconcile pass 1: get_state FAILS, unfiltered list_sessions SUCCEEDS ->
        // MUST preserve pending delete and MUST NOT clear messages!
        failReconcileGetState = true;
        const delRes = await deleteAgentSession("sess-pending-dual", false);
        assert.equal(delRes, false);
        await new Promise((r) => realSetTimeout(r, 70));

        assert.equal(
          listReconcileCount,
          1,
          "First reconcile pass should have queried unfiltered list_sessions"
        );
        assert.equal(
          useAppStore.getState().messages.length,
          1,
          "When get_state fails, reconcile MUST preserve pendingUnknownDeleteSessions and NOT clear messages"
        );
        assert.equal(
          useAppStore.getState().activeSessionId,
          "sess-pending-dual"
        );

        // Reconcile pass 2: BOTH get_state AND unfiltered list_sessions SUCCEED ->
        // pending delete is now consumed, messages cleared, activeSessionId rotated!
        failReconcileGetState = false;
        dropNextListAck = true;
        await assert.rejects(() => refreshAgentSessions(false));
        await new Promise((r) => realSetTimeout(r, 80));

        assert.ok(
          listReconcileCount >= 2,
          "Preserved pending delete MUST trigger unfiltered query again on second reconcile pass"
        );
        assert.equal(
          useAppStore.getState().messages.length,
          0,
          "Once BOTH get_state and unfiltered list succeed, stale messages MUST be cleared"
        );
        assert.equal(
          useAppStore.getState().activeSessionId,
          "sess-rotated-dual-ok"
        );
      } finally {
        globalThis.setTimeout = realSetTimeout;
      }
    } finally {
      harnessC.cleanup();
    }
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
    fs.rmSync(authDir, { recursive: true, force: true });
  }
});
