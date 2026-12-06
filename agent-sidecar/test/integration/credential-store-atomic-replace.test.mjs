import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  atomicReplacePosix,
  atomicReplaceWindows,
  FileCredentialStore,
  readAuthMapSync,
  resolveRealAuthFilePath,
  writeBufferFullSync,
} from "../../dist/credentials/index.js";
import {
  createMockPosixFs,
  credentialStoreDistUrl,
  runNodeScript,
  withIsolatedAuthDir,
} from "../helpers/credentialStoreHelper.mjs";

test("B02: symlink / junction alias shares canonical <realpath>.lock and atomic writes preserve symlink", async () => {
  await withIsolatedAuthDir("onedoc-cred-symlink-", async ({ dir }) => {
    const realDir = path.join(dir, "real");
    const realAuthPath = path.join(realDir, "auth.json");
    fs.mkdirSync(realDir, { recursive: true });
    fs.writeFileSync(
      realAuthPath,
      JSON.stringify({ base: { type: "api_key", key: "sk-base" } }, null, 2),
      { encoding: "utf-8", mode: 0o600 }
    );
    if (process.platform !== "win32") {
      fs.chmodSync(realAuthPath, 0o600);
    }

    let aliasAuthPath;
    let isFileSymlink = false;
    const fileLinkPath = path.join(dir, "alias-auth.json");
    try {
      fs.symlinkSync(realAuthPath, fileLinkPath, "file");
      aliasAuthPath = fileLinkPath;
      isFileSymlink = true;
    } catch {
      // On Windows without elevated symlink privilege, directory junctions work unprivileged
      const dirLinkPath = path.join(dir, "alias-dir");
      fs.symlinkSync(realDir, dirLinkPath, "junction");
      aliasAuthPath = path.join(dirLinkPath, "auth.json");
    }

    assert.equal(
      resolveRealAuthFilePath(aliasAuthPath).toLowerCase(),
      resolveRealAuthFilePath(realAuthPath).toLowerCase()
    );

    const realStore = new FileCredentialStore({ filePath: realAuthPath });
    const aliasStore = new FileCredentialStore({ filePath: aliasAuthPath });

    // Concurrent writes through alias and real path must serialize cleanly and preserve both
    const aliasWorkerCode = `
      import { FileCredentialStore } from ${JSON.stringify(credentialStoreDistUrl)};
      const [filePath] = process.argv.slice(1);
      const store = new FileCredentialStore({ filePath, retryBaseMs: 10 });
      await store.modify("via-alias-proc", async () => {
        await new Promise((r) => setTimeout(r, 40));
        return { type: "api_key", key: "sk-alias-proc" };
      });
    `;

    await Promise.all([
      aliasStore.modify("via-alias", async () => {
        await new Promise((r) => setTimeout(r, 30));
        return { type: "api_key", key: "sk-alias" };
      }),
      realStore.modify("via-real", async () => {
        await new Promise((r) => setTimeout(r, 30));
        return { type: "api_key", key: "sk-real" };
      }),
      runNodeScript(aliasWorkerCode, [aliasAuthPath]),
    ]);

    // Symlink MUST still be a symlink (never replaced with a regular file by rename)
    if (isFileSymlink) {
      assert.equal(fs.lstatSync(aliasAuthPath).isSymbolicLink(), true);
    } else {
      assert.equal(fs.lstatSync(path.dirname(aliasAuthPath)).isSymbolicLink(), true);
    }

    // Real target has all entries
    const realMap = readAuthMapSync(realAuthPath);
    assert.deepEqual(Object.keys(realMap).sort(), [
      "base",
      "via-alias",
      "via-alias-proc",
      "via-real",
    ]);

    if (process.platform !== "win32") {
      assert.equal(fs.statSync(realAuthPath).mode & 0o777, 0o600);
    }
  });
});

test("P0-05: writing existing auth.json preserves platform security metadata (Windows explicit DACL & disabled inheritance / POSIX non-default mode)", async () => {
  await withIsolatedAuthDir("onedoc-p005-acl-", async ({ authPath }) => {
    fs.writeFileSync(
      authPath,
      JSON.stringify({ initial: { type: "api_key", key: "sk-init" } }, null, 2),
      "utf-8"
    );

    const store = new FileCredentialStore({ filePath: authPath });

    if (process.platform === "win32") {
      const whoami = spawnSync("whoami", [], { encoding: "utf-8" });
      assert.equal(whoami.status, 0, `whoami failed: ${whoami.stderr}`);
      const currentUser = whoami.stdout.trim();
      assert.ok(currentUser.length > 0);

      // Remove inherited ACEs (/inheritance:r) and set a strict explicit DACL
      // granting Full Control ONLY to the current user (much narrower than parent dir).
      const setAcl = spawnSync(
        "icacls",
        [authPath, "/inheritance:r", "/grant:r", `${currentUser}:(F)`],
        { encoding: "utf-8" }
      );
      assert.equal(
        setAcl.status,
        0,
        `icacls set failed: stdout=${setAcl.stdout} stderr=${setAcl.stderr}`
      );

      const getNormalizedAcl = () => {
        const res = spawnSync("icacls", [authPath], { encoding: "utf-8" });
        assert.equal(res.status, 0, `icacls query failed: ${res.stderr}`);
        return res.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(
            (l) =>
              l.length > 0 &&
              !/Successfully processed|已成功处理/i.test(l)
          );
      };

      const aclBefore = getNormalizedAcl();
      const aclBeforeText = aclBefore.join("\n");
      assert.equal(
        aclBeforeText.includes("(I)"),
        false,
        `Expected inheritance disabled before write, got:\n${aclBeforeText}`
      );
      assert.ok(
        aclBeforeText.toLowerCase().includes(currentUser.toLowerCase()),
        `Expected explicit current user ACE before write, got:\n${aclBeforeText}`
      );

      // Perform multiple write/shrink/delete operations on auth.json
      await store.modify("anthropic", async () => ({
        type: "api_key",
        key: "sk-long-secret-payload-for-windows-dacl-test-1234567890",
      }));
      await store.modify("google-vertex", async () => ({
        type: "api_key",
        key: "sk-override",
        env: { GOOGLE_CLOUD_PROJECT: "p-win" },
      }));
      await store.clearApiKey("google-vertex");
      await store.deleteIfType("anthropic", "api_key");

      const aclAfter = getNormalizedAcl();
      const aclAfterText = aclAfter.join("\n");
      assert.deepEqual(
        aclAfter,
        aclBefore,
        `Windows explicit DACL & disabled inheritance MUST remain 100% intact after writes!\nBefore:\n${aclBeforeText}\nAfter:\n${aclAfterText}`
      );
      assert.equal(
        aclAfterText.includes("(I)"),
        false,
        `Inherited parent ACEs leaked onto auth.json:\n${aclAfterText}`
      );

      // Also verify file content was truncated and written cleanly (no trailing garbage)
      const finalMap = readAuthMapSync(authPath);
      assert.deepEqual(finalMap, {
        initial: { type: "api_key", key: "sk-init" },
        "google-vertex": {
          type: "api_key",
          env: { GOOGLE_CLOUD_PROJECT: "p-win" },
        },
      });
    } else {
      // POSIX: preserve non-default mode 0o640 across atomic temp replacement
      fs.chmodSync(authPath, 0o640);
      assert.equal(fs.statSync(authPath).mode & 0o777, 0o640);

      await store.modify("anthropic", async () => ({
        type: "api_key",
        key: "sk-posix-640-preserved",
      }));

      assert.equal(
        fs.statSync(authPath).mode & 0o777,
        0o640,
        "POSIX non-default mode 0o640 must be preserved after write"
      );
      assert.equal((await store.read("anthropic"))?.key, "sk-posix-640-preserved");
    }
  });
});

test("R4-P0-05: crash-atomic credential replacement preserves exact original bytes on stage/write/replace/interrupt failures and concurrent reads", async () => {
  await withIsolatedAuthDir("onedoc-r4-p005-faults-", async ({ dir, authPath }) => {
    const origContent = `${JSON.stringify(
      {
        anthropic: {
          type: "api_key",
          key: "sk-original-precious-secret-that-must-stay-byte-identical-1234567890",
        },
      },
      null,
      2
    )}\n`;
    const origBytes = Buffer.from(origContent, "utf-8");
    fs.writeFileSync(authPath, origBytes);

    if (process.platform === "win32") {
      // 1. Verify brand-new Windows auth.json is created with protected current-user-only DACL (no inherited ACEs)
      const freshPath = path.join(dir, "brand-new-auth.json");
      const freshStore = new FileCredentialStore({ filePath: freshPath });
      await freshStore.modify("deepseek", async () => ({
        type: "api_key",
        key: "sk-brand-new-win",
      }));
      const freshAcl = spawnSync("icacls", [freshPath], { encoding: "utf-8" });
      assert.equal(freshAcl.status, 0);
      assert.equal(
        freshAcl.stdout.includes("(I)"),
        false,
        `Brand-new Windows auth.json must disable inheritance, got:\n${freshAcl.stdout}`
      );

      // 2. Stage write failure -> rejects, deletes temp file, original auth.json is 100% byte-identical!
      const stageFailStore = new FileCredentialStore({
        filePath: authPath,
        atomicReplace: (ctx) =>
          atomicReplaceWindows(ctx, {
            simulateStageError: "Injected stage write crash",
          }),
      });
      await assert.rejects(
        () =>
          stageFailStore.modify("openai", async () => ({
            type: "api_key",
            key: "sk-short",
          })),
        /Injected stage write crash/
      );
      assert.deepEqual(fs.readFileSync(authPath), origBytes);
      assert.equal(
        fs.readdirSync(dir).filter((f) => f.includes(".tmp.")).length,
        0,
        "Temp file must be cleaned up on stage write failure"
      );

      // 3. Replace failure -> rejects, deletes temp file, original auth.json is 100% byte-identical!
      const replaceFailStore = new FileCredentialStore({
        filePath: authPath,
        atomicReplace: (ctx) =>
          atomicReplaceWindows(ctx, {
            simulateReplaceError: "Injected ReplaceFileW crash",
          }),
      });
      await assert.rejects(
        () =>
          replaceFailStore.modify("openai", async () => ({
            type: "api_key",
            key: "sk-never-published",
          })),
        /Injected ReplaceFileW crash/
      );
      assert.deepEqual(fs.readFileSync(authPath), origBytes);
      assert.equal(
        fs.readdirSync(dir).filter((f) => f.includes(".tmp.")).length,
        0,
        "Temp file must be cleaned up on replace failure"
      );

      // 4. Interrupt via AbortSignal right before COMMIT (after PREPARED) -> original 100% byte-identical!
      const ac = new AbortController();
      const abortStore = new FileCredentialStore({
        filePath: authPath,
        atomicReplace: (ctx) =>
          atomicReplaceWindows(ctx, {
            beforeCommit: () => {
              ac.abort(new Error("Injected pre-commit interrupt"));
            },
          }),
      });
      await assert.rejects(
        () =>
          abortStore.modify(
            "openai",
            async () => ({ type: "api_key", key: "sk-aborted" }),
            { signal: ac.signal }
          ),
        /Injected pre-commit interrupt/
      );
      assert.deepEqual(fs.readFileSync(authPath), origBytes);
      assert.equal(
        fs.readdirSync(dir).filter((f) => f.includes(".tmp.")).length,
        0,
        "Temp file must be cleaned up on pre-commit interrupt"
      );
    }

    // 5. Concurrent locked readers while writer commits -> NEVER observe partial/corrupted JSON!
    const liveStore = new FileCredentialStore({ filePath: authPath });
    const [writeRes, ...readResults] = await Promise.all([
      liveStore.modify("concurrent-writer", async () => ({
        type: "api_key",
        key: "sk-concurrent-atomic-ok",
      })),
      liveStore.read("anthropic"),
      liveStore.read("anthropic"),
      liveStore.read("concurrent-writer"),
    ]);
    assert.equal(writeRes?.key, "sk-concurrent-atomic-ok");
    assert.equal(
      readResults[0]?.key,
      "sk-original-precious-secret-that-must-stay-byte-identical-1234567890"
    );
    assert.equal(readResults[1]?.key, readResults[0]?.key);
    assert.equal(
      readResults[2] === undefined ||
        readResults[2]?.key === "sk-concurrent-atomic-ok",
      true
    );
  });
});

test("R4-P0-05: POSIX atomic replace handles short writes, preserves non-default mode 0o640, and refuses setgid/gid/uid mismatch or extended ACL without in-place fallback", async () => {
  const origPayload = '{"anthropic":{"type":"api_key","key":"sk-orig-posix"}}\n';
  const nextPayload = Buffer.from(
    '{"anthropic":{"type":"api_key","key":"sk-updated-posix-0640"}}\n',
    "utf-8"
  );

  // 1. Short-write loop + non-default 0o640 preservation + temp created with 0o600 + parent dir fsync
  {
    const env = createMockPosixFs({
      initialContent: origPayload,
      initialMode: 0o100640,
      maxWriteChunk: 7,
    });
    await atomicReplacePosix(
      {
        realPath: env.targetKey,
        payload: nextPayload,
        existingStat: env.mockFs.lstatSync(env.targetKey),
        verifyOwnership: () => {},
        fsImpl: env.mockFs,
      },
      { geteuid: () => 1000, detectExtendedAcl: () => false }
    );
    const openTmp = env.ops.find((o) => o.op === "openSync" && o.flags === "wx");
    assert.equal(openTmp.mode, 0o600, "Temp file MUST be created with origMode & 0o600");
    assert.ok(
      env.ops.filter((o) => o.op === "writeSync").length > 3,
      "Expected multiple short-write chunks"
    );
    assert.ok(
      env.ops.some((o) => o.op === "fsyncSync" && o.isDirFd === true),
      "Expected parent directory fsync after rename"
    );
    const finalFile = env.files.get(env.targetKey);
    assert.deepEqual(finalFile.buf, nextPayload);
    assert.equal(finalFile.mode & 0o7777, 0o640);
    assert.equal(env.files.size, 1, "No leftover temp file");
  }

  // 2. Zero-byte short write -> throws, cleans up temp, original untouched!
  {
    const env = createMockPosixFs({
      initialContent: origPayload,
      zeroWriteAtOffset: 7,
    });
    await assert.rejects(
      () =>
        atomicReplacePosix(
          {
            realPath: env.targetKey,
            payload: nextPayload,
            existingStat: env.mockFs.lstatSync(env.targetKey),
            verifyOwnership: () => {},
            fsImpl: env.mockFs,
          },
          { geteuid: () => 1000, detectExtendedAcl: () => false }
        ),
      /Short write/
    );
    assert.equal(env.files.get(env.targetKey).buf.toString("utf-8"), origPayload);
    assert.equal(env.files.size, 1);
  }

  // 3. Setgid parent dir gid mismatch where fchownSync fails -> REFUSES write, NO in-place fallback, original untouched!
  {
    const env = createMockPosixFs({
      initialContent: origPayload,
      initialMode: 0o100640,
      origUid: 1000,
      origGid: 100,
      createdTmpUid: 1000,
      createdTmpGid: 200, // setgid dir created temp with wrong gid 200!
      failFchown: true,
    });
    await assert.rejects(
      () =>
        atomicReplacePosix(
          {
            realPath: env.targetKey,
            payload: nextPayload,
            existingStat: env.mockFs.lstatSync(env.targetKey),
            verifyOwnership: () => {},
            fsImpl: env.mockFs,
          },
          { geteuid: () => 1000, detectExtendedAcl: () => false }
        ),
      /cannot match original owner\/group/
    );
    assert.equal(env.files.get(env.targetKey).buf.toString("utf-8"), origPayload);
    assert.equal(env.files.size, 1);
  }

  // 4. Setgid gid mismatch where fchownSync does not take effect -> re-fstatSync catches it and refuses!
  {
    const env = createMockPosixFs({
      initialContent: origPayload,
      origUid: 1000,
      origGid: 100,
      createdTmpUid: 1000,
      createdTmpGid: 200,
      fchownIgnored: true,
    });
    await assert.rejects(
      () =>
        atomicReplacePosix(
          {
            realPath: env.targetKey,
            payload: nextPayload,
            existingStat: env.mockFs.lstatSync(env.targetKey),
            verifyOwnership: () => {},
            fsImpl: env.mockFs,
          },
          { geteuid: () => 1000, detectExtendedAcl: () => false }
        ),
      /owner\/group mismatch persisted/
    );
    assert.equal(env.files.get(env.targetKey).buf.toString("utf-8"), origPayload);
    assert.equal(env.files.size, 1);
  }

  // 5. Extended POSIX ACL present -> refuses write without touching original!
  {
    const env = createMockPosixFs({ initialContent: origPayload });
    await assert.rejects(
      () =>
        atomicReplacePosix(
          {
            realPath: env.targetKey,
            payload: nextPayload,
            existingStat: env.mockFs.lstatSync(env.targetKey),
            verifyOwnership: () => {},
            fsImpl: env.mockFs,
          },
          { geteuid: () => 1000, detectExtendedAcl: () => true }
        ),
      /extended ACL/
    );
    assert.equal(env.files.get(env.targetKey).buf.toString("utf-8"), origPayload);
    assert.equal(env.files.size, 1);
  }

  // 6. fsyncSync failure & renameSync failure -> temp cleaned up, original byte-identical!
  for (const flags of [{ failFsync: true }, { failRename: true }]) {
    const env = createMockPosixFs({ initialContent: origPayload, ...flags });
    await assert.rejects(() =>
      atomicReplacePosix(
        {
          realPath: env.targetKey,
          payload: nextPayload,
          existingStat: env.mockFs.lstatSync(env.targetKey),
          verifyOwnership: () => {},
          fsImpl: env.mockFs,
        },
        { geteuid: () => 1000, detectExtendedAcl: () => false }
      )
    );
    assert.equal(env.files.get(env.targetKey).buf.toString("utf-8"), origPayload);
    assert.equal(env.files.size, 1);
  }

  // 7. Direct writeBufferFullSync short-write verification
  {
    const chunks = [];
    const tinyFs = {
      writeSync: (_fd, buf, off, len) => {
        const n = Math.min(len, 4);
        chunks.push(buf.subarray(off, off + n).toString("utf-8"));
        return n;
      },
    };
    writeBufferFullSync(1, Buffer.from("ABCDEFGHIJK", "utf-8"), tinyFs);
    assert.deepEqual(chunks, ["ABCD", "EFGH", "IJK"]);
  }
});
