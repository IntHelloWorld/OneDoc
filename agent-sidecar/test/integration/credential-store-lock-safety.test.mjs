import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  FileCredentialStore,
  readAuthMapSync,
  resolveRealAuthFilePath,
} from "../../dist/credentials/index.js";
import {
  createRmdirTrackingFs,
  credentialStoreDistUrl,
  deferred,
  runNodeScript,
  withIsolatedAuthDir,
} from "../helpers/credentialStoreHelper.mjs";

test("B02: compromised / lost lock refuses to commit AND refuses to delete foreign lock directory", async () => {
  await withIsolatedAuthDir("onedoc-cred-compromised-", async ({ authPath }) => {
    const initialContent = JSON.stringify(
      { safe: { type: "api_key", key: "sk-original" } },
      null,
      2
    );
    fs.writeFileSync(authPath, initialContent, "utf-8");
    const originalBytes = fs.readFileSync(authPath);
    const realAuthPath = resolveRealAuthFilePath(authPath);
    const lockDirPath = `${realAuthPath}.lock`;

    const store = new FileCredentialStore({
      filePath: authPath,
      staleLockMs: 5_000,
    });

    await assert.rejects(
      () =>
        store.modify("attacker-write", async () => {
          assert.equal(fs.statSync(lockDirPath).isDirectory(), true);
          // Simulate external lock theft/loss while transaction is in flight:
          // remove original lock dir and create a brand-new foreign lock dir with a different mtime.
          fs.rmdirSync(lockDirPath);
          fs.mkdirSync(lockDirPath);
          const foreignTime = new Date(Date.now() + 5_000);
          fs.utimesSync(lockDirPath, foreignTime, foreignTime);

          return { type: "api_key", key: "sk-must-never-commit" };
        }),
      (err) => {
        assert.match(err.message, /compromised/i);
        assert.equal(err.code, "ECOMPROMISED");
        return true;
      }
    );

    // Original auth.json bytes MUST remain 100% untouched!
    assert.deepEqual(fs.readFileSync(authPath), originalBytes);
    // Foreign lock directory MUST NOT have been deleted by our release()!
    assert.equal(
      fs.existsSync(lockDirPath),
      true,
      "Compromised holder must never rmdir another holder's lock directory"
    );
    fs.rmdirSync(lockDirPath);
  });
});

test("R4-P1-01: refuses unsafe path-based automatic rmdir of stale proper-lockfile directory with ELOCKSTALE", async () => {
  await withIsolatedAuthDir("onedoc-cred-stale-dir-", async ({ authPath }) => {
    const initialJson = `${JSON.stringify(
      { existing: { type: "api_key", key: "sk-keep-me" } },
      null,
      2
    )}\n`;
    fs.writeFileSync(authPath, initialJson, "utf-8");
    const realAuthPath = resolveRealAuthFilePath(authPath);
    const lockDirPath = `${realAuthPath}.lock`;

    // Simulate orphaned proper-lockfile directory aged 60s in the past
    fs.mkdirSync(lockDirPath);
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(lockDirPath, past, past);

    const tracker = createRmdirTrackingFs();
    const store = new FileCredentialStore({
      filePath: authPath,
      staleLockMs: 2_000,
      lockTimeoutMs: 10_000,
      retryBaseMs: 10,
      fs: tracker.fs,
    });

    await assert.rejects(
      () =>
        store.modify("new-provider", async () => ({
          type: "api_key",
          key: "sk-must-not-write",
        })),
      (err) => {
        assert.equal(err?.code, "ELOCKSTALE");
        assert.ok(
          err.message.includes(lockDirPath),
          `Expected ELOCKSTALE to include lockDirPath, got: ${err.message}`
        );
        return true;
      }
    );

    // Zero unsafe path-based rmdir calls may be issued before acquisition
    assert.equal(tracker.getRmdirCalls(), 0);
    assert.equal(tracker.getRmdirSyncCalls(), 0);
    assert.equal(fs.existsSync(lockDirPath), true);
    assert.equal(fs.readFileSync(authPath, "utf-8"), initialJson);

    // Once the stale lock dir is explicitly cleared out-of-band, normal acquire -> commit -> release rmdir succeeds!
    fs.rmdirSync(lockDirPath);
    await store.modify("after-manual-clear", async () => ({
      type: "api_key",
      key: "sk-clean-commit",
    }));
    assert.equal(
      tracker.getTotalCalls() >= 1,
      true,
      "Normal post-acquire release with live ownership must still rmdir our own lock"
    );
    assert.equal(fs.existsSync(lockDirPath), false);
    assert.equal((await store.read("after-manual-clear"))?.key, "sk-clean-commit");
  });
});

test("P1-02: ENOENT delete/clear NEVER executes lockless write if another process creates auth.json immediately after ENOENT", async () => {
  await withIsolatedAuthDir("onedoc-p102-enoent-barrier-", async ({ authPath }) => {
    let createdOnEnoent = false;
    const racingFs = {
      ...fs,
      statSync: (targetPath, opts) => {
        try {
          return opts !== undefined
            ? fs.statSync(targetPath, opts)
            : fs.statSync(targetPath);
        } catch (err) {
          // Simulate another process creating auth.json immediately after ENOENT!
          if (
            err &&
            err.code === "ENOENT" &&
            path.resolve(String(targetPath)).toLowerCase() ===
              path.resolve(authPath).toLowerCase()
          ) {
            createdOnEnoent = true;
            fs.writeFileSync(
              authPath,
              JSON.stringify(
                { anthropic: { type: "api_key", key: "sk-created-concurrently" } },
                null,
                2
              ),
              "utf-8"
            );
          }
          throw err;
        }
      },
    };

    for (const opName of ["deleteWithResult", "deleteIfType", "clearApiKey"]) {
      if (fs.existsSync(authPath)) fs.unlinkSync(authPath);
      createdOnEnoent = false;
      const store = new FileCredentialStore({
        filePath: authPath,
        fs: racingFs,
      });

      const res =
        opName === "deleteWithResult"
          ? await store.deleteWithResult("anthropic")
          : opName === "deleteIfType"
          ? await store.deleteIfType("anthropic", "api_key")
          : await store.clearApiKey("anthropic");

      assert.equal(createdOnEnoent, true, `Expected ENOENT race trigger for ${opName}`);
      assert.equal(res.removed, false);
      assert.equal(res.reason, "not_found");
      // The file created right after ENOENT MUST NOT have been read or modified without a lock!
      assert.deepEqual(readAuthMapSync(authPath), {
        anthropic: { type: "api_key", key: "sk-created-concurrently" },
      });
    }
  });
});

test("R4-P1-01: controllable barrier directly at rmdir boundary — competing stale observers NEVER issue unsafe rmdir against a concurrent fresh lock", async () => {
  await withIsolatedAuthDir("onedoc-r4-p101-rmdir-barrier-", async ({ dir, authPath }) => {
    fs.writeFileSync(authPath, "{}\n", "utf-8");
    const realAuthPath = resolveRealAuthFilePath(authPath);
    const lockDirPath = `${realAuthPath}.lock`;

    // Plant an aged stale lock directory L0 (60s old)
    fs.mkdirSync(lockDirPath);
    const staleDate = new Date(Date.now() - 60_000);
    fs.utimesSync(lockDirPath, staleDate, staleDate);

    // Part 1: Two competing processes simultaneously observing stale L0 -> BOTH reject with ELOCKSTALE, 0 rmdir issued!
    const tracker1 = createRmdirTrackingFs();
    const contenderA = new FileCredentialStore({
      filePath: authPath,
      staleLockMs: 2_000,
      lockTimeoutMs: 5_000,
      retryBaseMs: 10,
      fs: tracker1.fs,
    });
    const contenderBWorker = runNodeScript(
      `
        import assert from "node:assert/strict";
        import { FileCredentialStore } from ${JSON.stringify(credentialStoreDistUrl)};
        const [filePath] = process.argv.slice(1);
        const store = new FileCredentialStore({ filePath, staleLockMs: 2_000, lockTimeoutMs: 5_000, retryBaseMs: 10 });
        await assert.rejects(
          () => store.modify("contender-b", async () => ({ type: "api_key", key: "sk-b" })),
          (err) => err?.code === "ELOCKSTALE"
        );
      `,
      [authPath]
    );

    await Promise.all([
      assert.rejects(
        () =>
          contenderA.modify("contender-a", async () => ({
            type: "api_key",
            key: "sk-a",
          })),
        (err) => err?.code === "ELOCKSTALE"
      ),
      contenderBWorker,
    ]);
    assert.equal(
      tracker1.getTotalCalls(),
      0,
      "Neither competing stale observer may invoke underlying fs.rmdir"
    );

    // Part 2: Controllable barrier right before proper-lockfile invokes trackedFs.rmdir(lockDirPath)
    // while a separate holder clears L0 and acquires fresh live lock L1!
    const r1AtRmdirEdge = deferred();
    const releaseR1IntoRmdir = deferred();
    let r1UnderlyingRmdirCalls = 0;
    let barrierArmed = true;

    const r1BarrierFs = {
      ...fs,
      stat: (targetPath, optsOrCb, maybeCb) => {
        const cb = typeof optsOrCb === "function" ? optsOrCb : maybeCb;
        const opts = typeof optsOrCb === "function" ? undefined : optsOrCb;
        const isLock =
          path.resolve(String(targetPath)).toLowerCase() ===
          path.resolve(lockDirPath).toLowerCase();
        const wrappedCb = (err, stats) => {
          // proper-lockfile calls removeLock -> trackedFs.rmdir IMMEDIATELY after this stat callback!
          if (
            barrierArmed &&
            isLock &&
            !err &&
            stats &&
            stats.mtime.getTime() < Date.now() - 2_000
          ) {
            barrierArmed = false;
            r1AtRmdirEdge.resolve();
            void releaseR1IntoRmdir.promise.then(() => cb(err, stats));
            return;
          }
          cb(err, stats);
        };
        if (opts !== undefined) fs.stat(targetPath, opts, wrappedCb);
        else fs.stat(targetPath, wrappedCb);
      },
      rmdir: (p, cbOrOpts, maybeCb) => {
        r1UnderlyingRmdirCalls += 1;
        if (typeof cbOrOpts === "function") fs.rmdir(p, cbOrOpts);
        else fs.rmdir(p, cbOrOpts, maybeCb);
      },
      rmdirSync: (p, opts) => {
        r1UnderlyingRmdirCalls += 1;
        fs.rmdirSync(p, opts);
      },
    };

    const reclaimer1 = new FileCredentialStore({
      filePath: authPath,
      staleLockMs: 2_000,
      lockTimeoutMs: 5_000,
      retryBaseMs: 10,
      fs: r1BarrierFs,
    });

    const r1Promise = reclaimer1.modify("reclaimer-1", async () => ({
      type: "api_key",
      key: "sk-r1",
    }));

    // Pause contender 1 right at the rmdir entry boundary!
    await r1AtRmdirEdge.promise;

    // External holder removes L0 and acquires fresh live lock L1 in a separate process
    fs.rmdirSync(lockDirPath);
    const holderReadyFile = path.join(dir, "l1-ready.flag");
    const holderReleaseFile = path.join(dir, "l1-release.flag");
    const holderWorker = runNodeScript(
      `
        import fs from "node:fs";
        import { FileCredentialStore } from ${JSON.stringify(credentialStoreDistUrl)};
        const [filePath, readyFile, releaseFile] = process.argv.slice(1);
        const store = new FileCredentialStore({ filePath, staleLockMs: 5_000, lockTimeoutMs: 10_000, retryBaseMs: 10 });
        await store.modify("live-holder", async () => {
          fs.writeFileSync(readyFile, "held", "utf-8");
          while (!fs.existsSync(releaseFile)) {
            await new Promise((r) => setTimeout(r, 15));
          }
          return { type: "api_key", key: "sk-live-holder" };
        });
      `,
      [authPath, holderReadyFile, holderReleaseFile]
    );

    for (let i = 0; i < 200 && !fs.existsSync(holderReadyFile); i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(
      fs.existsSync(holderReadyFile),
      true,
      "External holder must acquire fresh lock L1"
    );
    const l1StatBefore = fs.statSync(lockDirPath, { bigint: true });

    // Release contender 1 straight into proper-lockfile's trackedFs.rmdir(lockDirPath)!
    releaseR1IntoRmdir.resolve();
    await assert.rejects(
      () => r1Promise,
      (err) => {
        assert.equal(err?.code, "ELOCKSTALE");
        assert.ok(err.message.includes(lockDirPath));
        return true;
      }
    );

    // Contender 1 MUST have issued ZERO underlying fs.rmdir calls and L1 MUST be 100% untouched!
    assert.equal(
      r1UnderlyingRmdirCalls,
      0,
      "Contender 1 MUST NOT issue underlying fs.rmdir at the rmdir boundary"
    );
    assert.equal(fs.existsSync(lockDirPath), true);
    const l1StatAfter = fs.statSync(lockDirPath, { bigint: true });
    assert.equal(l1StatAfter.ino, l1StatBefore.ino);
    assert.equal(l1StatAfter.mtimeNs, l1StatBefore.mtimeNs);

    // Let live holder finish and commit cleanly (ZERO ECOMPROMISED!)
    fs.writeFileSync(holderReleaseFile, "go", "utf-8");
    await holderWorker;

    assert.deepEqual(readAuthMapSync(authPath), {
      "live-holder": { type: "api_key", key: "sk-live-holder" },
    });
    assert.equal(fs.existsSync(lockDirPath), false);
  });
});
