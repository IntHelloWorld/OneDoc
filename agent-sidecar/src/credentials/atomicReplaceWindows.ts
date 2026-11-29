import { spawn } from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import type {
  AtomicReplaceContext,
  WindowsAtomicReplaceHooks,
} from "./types.js";

const WINDOWS_ATOMIC_REPLACE_PS_SCRIPT = `
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$target = $env:ONEDOC_AUTH_TARGET
$tmp = $env:ONEDOC_AUTH_TMP
$mode = $env:ONEDOC_AUTH_MODE
$simStageErr = $env:ONEDOC_AUTH_SIM_STAGE_ERR
$simReplaceErr = $env:ONEDOC_AUTH_SIM_REPLACE_ERR
$committed = $false

function Read-ExactBytes([System.IO.Stream]$stream, [int]$count) {
  $buf = New-Object byte[] $count
  $offset = 0
  while ($offset -lt $count) {
    $n = $stream.Read($buf, $offset, $count - $offset)
    if ($n -le 0) { throw "Unexpected EOF reading stdin payload" }
    $offset += $n
  }
  return $buf
}

function Expand-FileRights([int64]$raw) {
  $expanded = $raw -band 0x001FFFFF
  if (($raw -band 0x10000000) -ne 0) { $expanded = $expanded -bor 0x001F01FF }
  if (($raw -band 0x80000000) -ne 0) { $expanded = $expanded -bor 0x00120089 }
  if (($raw -band 0x40000000) -ne 0) { $expanded = $expanded -bor 0x00120116 }
  if (($raw -band 0x20000000) -ne 0) { $expanded = $expanded -bor 0x001200A9 }
  return $expanded
}

try {
  $stdin = [Console]::OpenStandardInput()
  $lenBuf = Read-ExactBytes $stdin 4
  $payloadLen = ([int]$lenBuf[0] -shl 24) -bor ([int]$lenBuf[1] -shl 16) -bor ([int]$lenBuf[2] -shl 8) -bor [int]$lenBuf[3]
  if ($payloadLen -lt 0) { throw "Invalid negative payload length" }
  $payload = if ($payloadLen -gt 0) { Read-ExactBytes $stdin $payloadLen } else { New-Object byte[] 0 }

  $tmpAcl = New-Object System.Security.AccessControl.FileSecurity
  $tmpAcl.SetAccessRuleProtection($true, $false)
  $origAllowBySid = @{}
  $origDenyBySid = @{}

  if ($mode -eq "existing") {
    $origAcl = [System.IO.File]::GetAccessControl(
      $target,
      [System.Security.AccessControl.AccessControlSections]::Access -bor
      [System.Security.AccessControl.AccessControlSections]::Owner
    )
    $origOwner = $origAcl.GetOwner([System.Security.Principal.SecurityIdentifier])
    if ($null -eq $origOwner) { throw "Unable to read original file owner SID" }
    $origRules = $origAcl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
    if ($origRules.Count -eq 0) { throw "Original file DACL has no verifiable access rules" }
    foreach ($rule in $origRules) {
      $sid = $rule.IdentityReference.Value
      $rights = Expand-FileRights ([int64]$rule.FileSystemRights)
      if ($rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow) {
        if (-not $origAllowBySid.ContainsKey($sid)) { $origAllowBySid[$sid] = [int64]0 }
        $origAllowBySid[$sid] = $origAllowBySid[$sid] -bor $rights
      } else {
        if (-not $origDenyBySid.ContainsKey($sid)) { $origDenyBySid[$sid] = [int64]0 }
        $origDenyBySid[$sid] = $origDenyBySid[$sid] -bor $rights
      }
      $copy = New-Object System.Security.AccessControl.FileSystemAccessRule(
        $rule.IdentityReference,
        $rule.FileSystemRights,
        $rule.InheritanceFlags,
        $rule.PropagationFlags,
        $rule.AccessControlType
      )
      $tmpAcl.AddAccessRule($copy)
    }
  } else {
    $meSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    if ($null -eq $meSid) { throw "Unable to resolve current Windows user SID" }
    $origAllowBySid[$meSid.Value] = Expand-FileRights ([int64][System.Security.AccessControl.FileSystemRights]::FullControl)
    $meRule = New-Object System.Security.AccessControl.FileSystemAccessRule(
      $meSid,
      [System.Security.AccessControl.FileSystemRights]::FullControl,
      [System.Security.AccessControl.AccessControlType]::Allow
    )
    $tmpAcl.AddAccessRule($meRule)
  }

  # Create temp file with protected DACL atomically inside CreateFileW (zero wide-ACL window)
  $fs = New-Object System.IO.FileStream(
    $tmp,
    [System.IO.FileMode]::CreateNew,
    [System.Security.AccessControl.FileSystemRights]::WriteData,
    [System.IO.FileShare]::None,
    4096,
    [System.IO.FileOptions]::WriteThrough,
    $tmpAcl
  )
  try {
    # Verify actual DACL on temp file is protected and strictly no wider than original BEFORE writing secret bytes
    $actualAcl = [System.IO.File]::GetAccessControl(
      $tmp,
      [System.Security.AccessControl.AccessControlSections]::Access
    )
    if (-not $actualAcl.AreAccessRulesProtected) {
      throw "Temp file DACL is not protected against inheritance"
    }
    $actualDenyBySid = @{}
    foreach ($rule in $actualAcl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
      if ($rule.IsInherited) {
        throw "Temp file contains unexpected inherited ACE"
      }
      $sid = $rule.IdentityReference.Value
      $rights = Expand-FileRights ([int64]$rule.FileSystemRights)
      if ($rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow) {
        if (-not $origAllowBySid.ContainsKey($sid)) {
          throw "Temp file grants access to unexpected SID $sid"
        }
        $allowedMask = $origAllowBySid[$sid] -bor [int64][System.Security.AccessControl.FileSystemRights]::Synchronize
        if (($rights -band (-bnot $allowedMask)) -ne 0) {
          throw "Temp file grants wider rights than original for SID $sid"
        }
      } else {
        if (-not $actualDenyBySid.ContainsKey($sid)) { $actualDenyBySid[$sid] = [int64]0 }
        $actualDenyBySid[$sid] = $actualDenyBySid[$sid] -bor $rights
      }
    }
    foreach ($sid in $origDenyBySid.Keys) {
      $actualDeny = if ($actualDenyBySid.ContainsKey($sid)) { $actualDenyBySid[$sid] } else { [int64]0 }
      if (($origDenyBySid[$sid] -band (-bnot $actualDeny)) -ne 0) {
        throw "Temp file missing required Deny ACE for SID $sid"
      }
    }

    if ($simStageErr) {
      throw $simStageErr
    }

    if ($payload.Length -gt 0) {
      $fs.Write($payload, 0, $payload.Length)
    }
    $fs.Flush($true)
  } finally {
    $fs.Dispose()
  }

  [Console]::Out.WriteLine("PREPARED")
  [Console]::Out.Flush()

  $decision = $stdin.ReadByte()
  if ($decision -ne 1) {
    throw "Commit aborted before atomic publish"
  }

  if ($simReplaceErr) {
    throw $simReplaceErr
  }

  if ($mode -eq "existing") {
    $attempts = 0
    while ($true) {
      try {
        [System.IO.File]::Replace($tmp, $target, [NullString]::Value)
        break
      } catch {
        $attempts++
        $inner = if ($null -ne $_.Exception.InnerException) { $_.Exception.InnerException } else { $_.Exception }
        $hresult = $inner.HResult
        # Retry briefly ONLY on transient Win32 sharing / unable-to-remove-replaced IOException
        # (0x80070020, 0x80070497, 0x80070498 — e.g. Defender scanning newly created temp/target)
        # without ever mutating $target.
        if (
          $attempts -lt 6 -and
          ($inner -is [System.IO.IOException]) -and
          ($hresult -eq -2147024864 -or $hresult -eq -2147023721 -or $hresult -eq -2147023720)
        ) {
          Start-Sleep -Milliseconds (30 * $attempts)
          continue
        }
        throw
      }
    }
  } else {
    [System.IO.File]::Move($tmp, $target)
  }

  $committed = $true
  [Console]::Out.WriteLine("COMMITTED")
  [Console]::Out.Flush()
} finally {
  if (-not $committed -and $tmp -and [System.IO.File]::Exists($tmp)) {
    try { [System.IO.File]::Delete($tmp) } catch {}
  }
}
`;

const WINDOWS_ATOMIC_REPLACE_ENCODED = Buffer.from(
  WINDOWS_ATOMIC_REPLACE_PS_SCRIPT,
  "utf16le"
).toString("base64");

export async function atomicReplaceWindows(
  ctx: AtomicReplaceContext,
  hooks?: WindowsAtomicReplaceHooks
): Promise<void> {
  ctx.verifyOwnership();
  ctx.signal?.throwIfAborted();

  const dir = path.dirname(ctx.realPath);
  ctx.fsImpl.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const tmpPath = `${ctx.realPath}.tmp.${process.pid}.${Date.now()}.${crypto
    .randomBytes(4)
    .toString("hex")}`;
  const mode = ctx.existingStat !== null ? "existing" : "new";

  let committed = false;
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let decided = false;
      let stdoutBuf = "";
      let stderrBuf = "";
      let commitGateError: Error | null = null;

      const child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          WINDOWS_ATOMIC_REPLACE_ENCODED,
        ],
        {
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
          env: {
            ...process.env,
            ONEDOC_AUTH_TARGET: ctx.realPath,
            ONEDOC_AUTH_TMP: tmpPath,
            ONEDOC_AUTH_MODE: mode,
            ...(hooks?.simulateStageError
              ? { ONEDOC_AUTH_SIM_STAGE_ERR: hooks.simulateStageError }
              : {}),
            ...(hooks?.simulateReplaceError
              ? { ONEDOC_AUTH_SIM_REPLACE_ERR: hooks.simulateReplaceError }
              : {}),
          },
        }
      );

      let abortCloseTimer: ReturnType<typeof setTimeout> | null = null;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (abortCloseTimer !== null) {
          clearTimeout(abortCloseTimer);
          abortCloseTimer = null;
        }
        ctx.signal?.removeEventListener("abort", onAbort);
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      };

      const onAbort = () => {
        const abortErr =
          ctx.signal?.reason instanceof Error
            ? ctx.signal.reason
            : new Error("Operation aborted");
        commitGateError = abortErr;
        try {
          if (!decided) {
            decided = true;
            child.stdin.write(Buffer.from([0]));
            child.stdin.end();
          }
        } catch {
          // ignore broken pipe on abort
        }
        try {
          child.kill();
        } catch {
          // ignore kill failure
        }
        if (child.exitCode !== null || child.signalCode !== null) {
          finish(abortErr);
          return;
        }
        if (abortCloseTimer === null) {
          abortCloseTimer = setTimeout(() => {
            finish(abortErr);
          }, 1500);
          abortCloseTimer.unref?.();
        }
      };

      child.on("error", (err) => {
        finish(
          new Error(
            `Failed to invoke Windows atomic replace helper: ${err.message}`,
            { cause: err }
          )
        );
      });

      child.stdin.on("error", () => {
        // EPIPE is expected when PowerShell rejects during Stage 1 before reading commit byte
      });

      child.stderr.on("data", (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf-8");
      });

      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf-8");
        if (!decided && /\bPREPARED\b/.test(stdoutBuf)) {
          decided = true;
          void (async () => {
            try {
              if (hooks?.beforeCommit) {
                await hooks.beforeCommit(tmpPath);
              }
              ctx.verifyOwnership();
              ctx.signal?.throwIfAborted();
              child.stdin.write(Buffer.from([1]));
              child.stdin.end();
            } catch (gateErr) {
              commitGateError =
                gateErr instanceof Error ? gateErr : new Error(String(gateErr));
              try {
                child.stdin.write(Buffer.from([0]));
                child.stdin.end();
              } catch {
                // ignore broken pipe
              }
            }
          })();
        }
      });

      child.on("close", (code) => {
        if (commitGateError) {
          finish(commitGateError);
          return;
        }
        if (code === 0 && /\bCOMMITTED\b/.test(stdoutBuf)) {
          committed = true;
          finish();
          return;
        }
        const detail = stderrBuf.trim() || `helper exited with code ${code}`;
        finish(new Error(`Windows atomic credential replace failed: ${detail}`));
      });

      if (ctx.signal?.aborted) {
        onAbort();
        return;
      }
      ctx.signal?.addEventListener("abort", onAbort, { once: true });

      // Stream payload bytes strictly over stdin (never command-line arguments)
      const header = Buffer.alloc(4);
      header.writeUInt32BE(ctx.payload.length, 0);
      child.stdin.write(header);
      if (ctx.payload.length > 0) {
        child.stdin.write(ctx.payload);
      }
    });

    ctx.verifyOwnership();
  } finally {
    if (!committed) {
      try {
        ctx.fsImpl.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup failure if helper already deleted tmpPath
      }
    }
  }
}
