#!/usr/bin/env node
/**
 * SP-4 Experiment 1: Windows Credential Manager (`wincred`) via PowerShell
 *
 * Guarded by `process.platform === 'win32'`. Run unchanged:
 *   node spikes/SP-4/windows-credman.mjs
 *
 * Tests and compares:
 *   1. Win32 advapi32.dll (CredWriteW / CredReadW / CredEnumerateW / CredDeleteW)
 *      - Method A1: PowerShell Add-Type (C# P/Invoke, one-shot process)
 *      - Method A2: PowerShell Reflection.Emit dynamic P/Invoke (no csc.exe, no temp DLLs, one-shot)
 *      - Method A3: Persistent PowerShell NDJSON helper (warm process, sub-ms reads)
 *   2. WinRT Windows.Security.Credentials.PasswordVault (comparison & size limits)
 *   3. Zero UI prompt under -NonInteractive + windowsHide: true
 *   4. Command-line leak audit via Win32_Process.CommandLine
 *   5. UTF-8 / metacharacter / newline / emoji round-trip
 *   6. CRED_MAX_CREDENTIAL_BLOB_SIZE (2,560-byte) boundary + transparent chunking
 *      up to registry.json secret.set maxLength: 16384 code points (including 4-byte UTF-8 = 65,536 bytes)
 *   7. Cross-process visibility (separate Node process simulating Electron tray main process)
 *   8. Strict cleanup verified by post-run enumeration
 */

import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

export const CHUNK_MAGIC = '\x00PXCHUNK:v1:';
export const CRED_MAX_BYTES = 2560; // CRED_MAX_CREDENTIAL_BLOB_SIZE in wincred.h

/**
 * Strip `PSModulePath` when spawning Windows PowerShell 5.1 (`powershell.exe`) so an inherited
 * PowerShell 7 (`pwsh`, .NET 8/9) `PSModulePath` never breaks module autoloading in 5.1 (.NET 4.8).
 *
 * @param {NodeJS.ProcessEnv} [baseEnv]
 * @returns {NodeJS.ProcessEnv}
 */
export function sanitizeWindowsPowerShellEnv(baseEnv = process.env) {
  const copy = { ...baseEnv };
  delete copy.PSModulePath;
  return copy;
}

const CSHARP_CREDMAN = `
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class PxCredMan {
  public const int CRED_TYPE_GENERIC = 1;
  public const int CRED_PERSIST_LOCAL_MACHINE = 2;
  public const int ERROR_NOT_FOUND = 1168;

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }

  [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredWrite([In] ref CREDENTIAL userCredential, [In] uint flags);

  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredRead(string target, int type, int reservedFlag, out IntPtr credentialPtr);

  [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredDelete(string target, int type, int flags);

  [DllImport("advapi32.dll", EntryPoint = "CredEnumerateW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredEnumerate(string filter, int flags, out int count, out IntPtr pCredentials);

  [DllImport("advapi32.dll", EntryPoint = "CredFree", SetLastError = true)]
  private static extern void CredFree([In] IntPtr cred);

  public static int WriteRaw(string target, string userName, byte[] blob) {
    IntPtr unmanaged = IntPtr.Zero;
    try {
      if (blob != null && blob.Length > 0) {
        unmanaged = Marshal.AllocHGlobal(blob.Length);
        Marshal.Copy(blob, 0, unmanaged, blob.Length);
      }
      CREDENTIAL cred = new CREDENTIAL();
      cred.Flags = 0;
      cred.Type = CRED_TYPE_GENERIC;
      cred.TargetName = target;
      cred.UserName = userName;
      cred.CredentialBlobSize = (uint)(blob == null ? 0 : blob.Length);
      cred.CredentialBlob = unmanaged;
      cred.Persist = CRED_PERSIST_LOCAL_MACHINE;
      if (!CredWrite(ref cred, 0)) {
        return Marshal.GetLastWin32Error();
      }
      return 0;
    } finally {
      if (unmanaged != IntPtr.Zero) {
        byte[] zeros = new byte[blob.Length];
        Marshal.Copy(zeros, 0, unmanaged, blob.Length);
        Marshal.FreeHGlobal(unmanaged);
      }
    }
  }

  public static byte[] ReadRaw(string target, out int err) {
    IntPtr ptr = IntPtr.Zero;
    if (!CredRead(target, CRED_TYPE_GENERIC, 0, out ptr)) {
      err = Marshal.GetLastWin32Error();
      return null;
    }
    try {
      CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));
      byte[] blob = new byte[cred.CredentialBlobSize];
      if (cred.CredentialBlobSize > 0 && cred.CredentialBlob != IntPtr.Zero) {
        Marshal.Copy(cred.CredentialBlob, blob, 0, (int)cred.CredentialBlobSize);
      }
      err = 0;
      return blob;
    } finally {
      CredFree(ptr);
    }
  }

  public static int DeleteRaw(string target) {
    if (!CredDelete(target, CRED_TYPE_GENERIC, 0)) {
      int err = Marshal.GetLastWin32Error();
      return err == ERROR_NOT_FOUND ? 0 : err;
    }
    return 0;
  }

  public static string[] EnumerateTargets(string filter, out int err) {
    int count = 0;
    IntPtr pCreds = IntPtr.Zero;
    if (!CredEnumerate(filter, 0, out count, out pCreds)) {
      int winErr = Marshal.GetLastWin32Error();
      if (winErr == ERROR_NOT_FOUND) {
        err = 0;
        return new string[0];
      }
      err = winErr;
      return null;
    }
    try {
      string[] names = new string[count];
      for (int i = 0; i < count; i++) {
        IntPtr credPtr = Marshal.ReadIntPtr(pCreds, i * IntPtr.Size);
        CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(credPtr, typeof(CREDENTIAL));
        names[i] = cred.TargetName;
      }
      err = 0;
      return names;
    } finally {
      CredFree(pCreds);
    }
  }
}
`;

const PS_ADD_TYPE_HANDLER = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @'
${CSHARP_CREDMAN}
'@

function Invoke-PxOp($req) {
  $op = $req.op
  if ($op -eq 'write_raw') {
    $bytes = [Convert]::FromBase64String([string]$req.b64)
    $err = [PxCredMan]::WriteRaw([string]$req.target, [string]$req.account, $bytes)
    $cmdLine = $null
    if ($req.auditCmdLine) {
      $cmdLine = (Get-CimInstance Win32_Process -Filter "ProcessId = $PID").CommandLine
    }
    return @{ ok = ($err -eq 0); win32Error = $err; pid = $PID; commandLine = $cmdLine }
  }
  elseif ($op -eq 'read_raw') {
    $err = 0
    $bytes = [PxCredMan]::ReadRaw([string]$req.target, [ref]$err)
    if ($err -eq 1168) {
      return @{ ok = $true; found = $false; b64 = $null; win32Error = 1168 }
    }
    if ($err -ne 0) {
      return @{ ok = $false; found = $false; win32Error = $err }
    }
    return @{ ok = $true; found = $true; b64 = [Convert]::ToBase64String($bytes); win32Error = 0 }
  }
  elseif ($op -eq 'delete_raw') {
    $err = [PxCredMan]::DeleteRaw([string]$req.target)
    return @{ ok = ($err -eq 0); win32Error = $err }
  }
  elseif ($op -eq 'enum_targets') {
    $err = 0
    $names = [PxCredMan]::EnumerateTargets([string]$req.filter, [ref]$err)
    if ($err -ne 0) {
      return @{ ok = $false; win32Error = $err; targets = @() }
    }
    return @{ ok = $true; win32Error = 0; targets = @($names) }
  }
  elseif ($op -eq 'batch') {
    $results = @()
    foreach ($sub in $req.ops) {
      $results += (Invoke-PxOp $sub)
    }
    return @{ ok = $true; results = $results }
  }
  throw "Unknown op: $op"
}
`;

const PS_ONESHOT_ADDTYPE = `
${PS_ADD_TYPE_HANDLER}
$raw = [Console]::In.ReadToEnd()
$req = $raw | ConvertFrom-Json
$res = Invoke-PxOp $req
[Console]::Out.WriteLine(($res | ConvertTo-Json -Compress -Depth 6))
`;

const PS_PERSISTENT_WORKER = `
${PS_ADD_TYPE_HANDLER}
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if ($line.Trim().Length -eq 0) { continue }
  try {
    $req = $line | ConvertFrom-Json
    if ($req.op -eq 'shutdown') {
      [Console]::Out.WriteLine('{"ok":true,"bye":true}')
      [Console]::Out.Flush()
      break
    }
    $res = Invoke-PxOp $req
    [Console]::Out.WriteLine(($res | ConvertTo-Json -Compress -Depth 6))
    [Console]::Out.Flush()
  } catch {
    $errObj = @{ ok = $false; error = $_.Exception.Message }
    [Console]::Out.WriteLine(($errObj | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
  }
}
`;

/**
 * Pure Reflection.Emit one-shot script (no Add-Type, no csc.exe, no temp DLLs in %TEMP%).
 */
const PS_ONESHOT_EMIT = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$asmName = New-Object System.Reflection.AssemblyName('PxCredEmit')
$asm = [AppDomain]::CurrentDomain.DefineDynamicAssembly($asmName, [System.Reflection.Emit.AssemblyBuilderAccess]::Run)
$mod = $asm.DefineDynamicModule('PxCredEmitMod')

$structAttr = [System.Reflection.TypeAttributes]::Public -bor [System.Reflection.TypeAttributes]::SequentialLayout -bor [System.Reflection.TypeAttributes]::Sealed
$credType = $mod.DefineType('PxCredential', $structAttr, [System.ValueType])
[void]$credType.DefineField('Flags', [uint32], 'Public')
[void]$credType.DefineField('Type', [uint32], 'Public')
[void]$credType.DefineField('TargetName', [IntPtr], 'Public')
[void]$credType.DefineField('Comment', [IntPtr], 'Public')
[void]$credType.DefineField('LastWrittenLow', [uint32], 'Public')
[void]$credType.DefineField('LastWrittenHigh', [uint32], 'Public')
[void]$credType.DefineField('CredentialBlobSize', [uint32], 'Public')
[void]$credType.DefineField('CredentialBlob', [IntPtr], 'Public')
[void]$credType.DefineField('Persist', [uint32], 'Public')
[void]$credType.DefineField('AttributeCount', [uint32], 'Public')
[void]$credType.DefineField('Attributes', [IntPtr], 'Public')
[void]$credType.DefineField('TargetAlias', [IntPtr], 'Public')
[void]$credType.DefineField('UserName', [IntPtr], 'Public')
$CredStruct = $credType.CreateType()

$tb = $mod.DefineType('PxAdvapi', 'Public,Abstract,Sealed')
$pinvokeFlags = [System.Reflection.MethodAttributes]::Public -bor [System.Reflection.MethodAttributes]::Static -bor [System.Reflection.MethodAttributes]::PinvokeImpl
$dllImportCtor = [System.Runtime.InteropServices.DllImportAttribute].GetConstructor(@([string]))
$setLastErrField = [System.Runtime.InteropServices.DllImportAttribute].GetField('SetLastError')
$charSetField = [System.Runtime.InteropServices.DllImportAttribute].GetField('CharSet')
$attrBuilder = New-Object System.Reflection.Emit.CustomAttributeBuilder(
  $dllImportCtor,
  @('advapi32.dll'),
  @($setLastErrField, $charSetField),
  @($true, [System.Runtime.InteropServices.CharSet]::Unicode)
)

function Add-PInvoke($name, $retType, $paramTypes) {
  $mb = $tb.DefineMethod($name, $pinvokeFlags, $retType, $paramTypes)
  $mb.SetCustomAttribute($attrBuilder)
  $mb.SetImplementationFlags($mb.GetMethodImplementationFlags() -bor [System.Reflection.MethodImplAttributes]::PreserveSig)
}

Add-PInvoke 'CredWriteW' ([bool]) @($CredStruct.MakeByRefType(), [uint32])
Add-PInvoke 'CredReadW' ([bool]) @([string], [int], [int], [IntPtr].MakeByRefType())
Add-PInvoke 'CredDeleteW' ([bool]) @([string], [int], [int])
Add-PInvoke 'CredEnumerateW' ([bool]) @([string], [int], [int].MakeByRefType(), [IntPtr].MakeByRefType())
Add-PInvoke 'CredFree' ([void]) @([IntPtr])
$Advapi = $tb.CreateType()

$raw = [Console]::In.ReadToEnd()
$req = $raw | ConvertFrom-Json
if ($req.op -eq 'read_raw') {
  $ptr = [IntPtr]::Zero
  $ok = $Advapi::CredReadW([string]$req.target, 1, 0, [ref]$ptr)
  if (-not $ok) {
    $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
    if ($err -eq 1168) {
      [Console]::Out.WriteLine((@{ ok = $true; found = $false; b64 = $null; win32Error = 1168 } | ConvertTo-Json -Compress))
    } else {
      [Console]::Out.WriteLine((@{ ok = $false; found = $false; win32Error = $err } | ConvertTo-Json -Compress))
    }
    exit 0
  }
  try {
    $cred = [System.Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [Type]$CredStruct)
    $size = [int]$cred.CredentialBlobSize
    $bytes = New-Object byte[] $size
    if ($size -gt 0 -and $cred.CredentialBlob -ne [IntPtr]::Zero) {
      [System.Runtime.InteropServices.Marshal]::Copy($cred.CredentialBlob, $bytes, 0, $size)
    }
    [Console]::Out.WriteLine((@{ ok = $true; found = $true; b64 = [Convert]::ToBase64String($bytes); win32Error = 0 } | ConvertTo-Json -Compress))
  } finally {
    $Advapi::CredFree($ptr)
  }
}
elseif ($req.op -eq 'write_raw') {
  $bytes = [Convert]::FromBase64String([string]$req.b64)
  $unmanaged = [IntPtr]::Zero
  $pTarget = [System.Runtime.InteropServices.Marshal]::StringToHGlobalUni([string]$req.target)
  $pUser = [System.Runtime.InteropServices.Marshal]::StringToHGlobalUni([string]$req.account)
  try {
    if ($bytes.Length -gt 0) {
      $unmanaged = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
      [System.Runtime.InteropServices.Marshal]::Copy($bytes, 0, $unmanaged, $bytes.Length)
    }
    $cred = [Activator]::CreateInstance($CredStruct)
    $cred.Flags = [uint32]0
    $cred.Type = [uint32]1
    $cred.TargetName = $pTarget
    $cred.UserName = $pUser
    $cred.CredentialBlobSize = [uint32]$bytes.Length
    $cred.CredentialBlob = $unmanaged
    $cred.Persist = [uint32]2
    $ok = $Advapi::CredWriteW([ref]$cred, [uint32]0)
    $err = if ($ok) { 0 } else { [System.Runtime.InteropServices.Marshal]::GetLastWin32Error() }
    [Console]::Out.WriteLine((@{ ok = $ok; win32Error = $err } | ConvertTo-Json -Compress))
  } finally {
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($pTarget)
    [System.Runtime.InteropServices.Marshal]::FreeHGlobal($pUser)
    if ($unmanaged -ne [IntPtr]::Zero) {
      $zeros = New-Object byte[] $bytes.Length
      [System.Runtime.InteropServices.Marshal]::Copy($zeros, 0, $unmanaged, $bytes.Length)
      [System.Runtime.InteropServices.Marshal]::FreeHGlobal($unmanaged)
    }
  }
}
elseif ($req.op -eq 'delete_raw') {
  $ok = $Advapi::CredDeleteW([string]$req.target, 1, 0)
  $err = if ($ok) { 0 } else { [System.Runtime.InteropServices.Marshal]::GetLastWin32Error() }
  if ($err -eq 1168) { $err = 0; $ok = $true }
  [Console]::Out.WriteLine((@{ ok = $ok; win32Error = $err } | ConvertTo-Json -Compress))
}
elseif ($req.op -eq 'enum_targets') {
  $count = 0
  $pCreds = [IntPtr]::Zero
  $ok = $Advapi::CredEnumerateW([string]$req.filter, 0, [ref]$count, [ref]$pCreds)
  if (-not $ok) {
    $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
    if ($err -eq 1168) {
      [Console]::Out.WriteLine((@{ ok = $true; win32Error = 0; targets = @() } | ConvertTo-Json -Compress))
      exit 0
    }
    [Console]::Out.WriteLine((@{ ok = $false; win32Error = $err; targets = @() } | ConvertTo-Json -Compress))
    exit 0
  }
  try {
    $names = New-Object string[] $count
    for ($i = 0; $i -lt $count; $i++) {
      $credPtr = [System.Runtime.InteropServices.Marshal]::ReadIntPtr($pCreds, $i * [IntPtr]::Size)
      $cred = [System.Runtime.InteropServices.Marshal]::PtrToStructure($credPtr, [Type]$CredStruct)
      $names[$i] = [System.Runtime.InteropServices.Marshal]::PtrToStringUni($cred.TargetName)
    }
    [Console]::Out.WriteLine((@{ ok = $true; win32Error = 0; targets = @($names) } | ConvertTo-Json -Compress))
  } finally {
    $Advapi::CredFree($pCreds)
  }
}
`;

const PS_PASSWORD_VAULT_TEST = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$req = [Console]::In.ReadToEnd() | ConvertFrom-Json
$resource = [string]$req.resource

$null = [Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime]
$vault = New-Object Windows.Security.Credentials.PasswordVault

$report = [ordered]@{
  basicRoundTrip = $false
  maxCountBeforeError = 0
  maxCountError = $null
  large16kSupported = $false
  large16kError = $null
  cleanedUp = 0
}

try {
  $c1 = New-Object Windows.Security.Credentials.PasswordCredential($resource, 'user-token', [string]$req.token)
  $vault.Add($c1)
  $fetched = $vault.Retrieve($resource, 'user-token')
  $fetched.RetrievePassword()
  $report.basicRoundTrip = ($fetched.Password -eq [string]$req.token)
  $vault.Remove($fetched)

  for ($i = 1; $i -le 25; $i++) {
    try {
      $ci = New-Object Windows.Security.Credentials.PasswordCredential($resource, "secret:item_$i", "val_$i")
      $vault.Add($ci)
      $report.maxCountBeforeError = $i
    } catch {
      $report.maxCountError = $_.Exception.Message
      break
    }
  }

  try {
    foreach ($item in $vault.FindAllByResource($resource)) {
      $vault.Remove($item)
    }
  } catch {}

  $big = 'x' * 16384
  try {
    $cbig = New-Object Windows.Security.Credentials.PasswordCredential($resource, 'secret:big16k', $big)
    $vault.Add($cbig)
    $fbig = $vault.Retrieve($resource, 'secret:big16k')
    $fbig.RetrievePassword()
    $report.large16kSupported = ($fbig.Password.Length -eq 16384)
    $vault.Remove($fbig)
  } catch {
    $report.large16kError = $_.Exception.Message
  }
} finally {
  try {
    $rem = $vault.FindAllByResource($resource)
    foreach ($item in $rem) {
      $vault.Remove($item)
      $report.cleanedUp++
    }
  } catch {}
}

[Console]::Out.WriteLine(($report | ConvertTo-Json -Compress))
`;

/**
 * Run a static PowerShell script with JSON input piped over stdin (never argv!).
 * @param {string} psScript
 * @param {unknown} payload
 * @param {{ env?: NodeJS.ProcessEnv, timeoutMs?: number }} [opts]
 */
function runPsJson(psScript, payload, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      {
        windowsHide: true,
        timeout: opts.timeoutMs ?? 20_000,
        maxBuffer: 8 * 1024 * 1024,
        env: sanitizeWindowsPowerShellEnv(opts.env ?? process.env),
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(
            new Error(
              `powershell failed: ${err.message}\nstderr: ${stderr}\nstdout: ${stdout}`,
            ),
          );
          return;
        }
        try {
          resolve(JSON.parse(stdout.trim()));
        } catch (parseErr) {
          reject(
            new Error(
              `Invalid JSON from powershell: ${parseErr.message}\nstdout: ${stdout}\nstderr: ${stderr}`,
            ),
          );
        }
      },
    );
    child.stdin.end(JSON.stringify(payload), 'utf8');
  });
}

/**
 * Persistent warm PowerShell worker for CredMan operations.
 */
export class PersistentWinCredWorker {
  constructor() {
    /** @type {import('node:child_process').ChildProcessWithoutNullStreams | null} */
    this.proc = null;
    /** @type {Array<{resolve: Function, reject: Function}>} */
    this.queue = [];
    this.buf = '';
    this.readyPromise = null;
  }

  async start() {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = new Promise((resolve, reject) => {
      const proc = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          PS_PERSISTENT_WORKER,
        ],
        {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: sanitizeWindowsPowerShellEnv(process.env),
        },
      );
      this.proc = proc;
      let started = false;
      let stderrBuf = '';
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk) => {
        stderrBuf += chunk;
      });
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => {
        this.buf += chunk;
        let idx;
        while ((idx = this.buf.indexOf('\n')) !== -1) {
          const line = this.buf.slice(0, idx).trim();
          this.buf = this.buf.slice(idx + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          if (!started && msg.ready) {
            started = true;
            resolve();
            continue;
          }
          const waiter = this.queue.shift();
          if (waiter) waiter.resolve(msg);
        }
      });
      proc.on('error', (err) => {
        if (!started) reject(err);
        while (this.queue.length) this.queue.shift().reject(err);
      });
      proc.on('close', (code) => {
        if (!started) {
          reject(new Error(`Worker exited early (${code}): ${stderrBuf}`));
        }
        while (this.queue.length) {
          this.queue.shift().reject(new Error(`Worker closed (${code}): ${stderrBuf}`));
        }
      });
    });
    return this.readyPromise;
  }

  async request(payload) {
    await this.start();
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject });
      this.proc.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8');
    });
  }

  async close() {
    if (!this.proc) return;
    try {
      await this.request({ op: 'shutdown' });
    } catch {
      // ignore
    }
    this.proc.kill();
    this.proc = null;
  }
}

/**
 * High-level WinCred store supporting transparent chunking for secrets > 2560 bytes.
 */
export class WinCredStore {
  /**
   * @param {string} service
   * @param {(req: object) => Promise<any>} transport
   */
  constructor(service, transport) {
    this.service = service;
    this.transport = transport;
  }

  targetFor(account) {
    return `${this.service}/${account}`;
  }

  async set(account, value) {
    const raw = Buffer.from(value, 'utf8');
    const primaryTarget = this.targetFor(account);
    const existingTargets = await this.rawEnum(`${primaryTarget}#*`);

    if (raw.byteLength <= CRED_MAX_BYTES && !value.startsWith(CHUNK_MAGIC)) {
      const res = await this.transport({
        op: 'write_raw',
        target: primaryTarget,
        account,
        b64: raw.toString('base64'),
      });
      if (!res.ok) {
        throw new Error(`CredWriteW failed with Win32 error ${res.win32Error}`);
      }
      for (const stale of existingTargets) {
        await this.transport({ op: 'delete_raw', target: stale });
      }
      return { chunked: false, chunks: 1, bytes: raw.byteLength };
    }

    const chunks = [];
    for (let offset = 0; offset < raw.byteLength; offset += CRED_MAX_BYTES) {
      chunks.push(raw.subarray(offset, offset + CRED_MAX_BYTES));
    }
    const sha256 = crypto.createHash('sha256').update(raw).digest('hex');

    for (let i = 0; i < chunks.length; i++) {
      const chunkTarget = `${primaryTarget}#${i + 1}`;
      const res = await this.transport({
        op: 'write_raw',
        target: chunkTarget,
        account: `${account}#${i + 1}`,
        b64: chunks[i].toString('base64'),
      });
      if (!res.ok) {
        throw new Error(`CredWriteW chunk ${i + 1} failed: Win32 error ${res.win32Error}`);
      }
    }

    const manifest = Buffer.from(`${CHUNK_MAGIC}${chunks.length}:${sha256}`, 'utf8');
    const mRes = await this.transport({
      op: 'write_raw',
      target: primaryTarget,
      account,
      b64: manifest.toString('base64'),
    });
    if (!mRes.ok) {
      throw new Error(`CredWriteW manifest failed: Win32 error ${mRes.win32Error}`);
    }

    for (const old of existingTargets) {
      const suffix = Number.parseInt(old.slice(primaryTarget.length + 1), 10);
      if (Number.isInteger(suffix) && suffix > chunks.length) {
        await this.transport({ op: 'delete_raw', target: old });
      }
    }
    return { chunked: true, chunks: chunks.length, bytes: raw.byteLength };
  }

  async get(account) {
    const primaryTarget = this.targetFor(account);
    const res = await this.transport({ op: 'read_raw', target: primaryTarget });
    if (!res.ok) {
      throw new Error(`CredReadW failed with Win32 error ${res.win32Error}`);
    }
    if (!res.found) return null;

    const buf = Buffer.from(res.b64, 'base64');
    const asUtf8 = buf.toString('utf8');
    if (!asUtf8.startsWith(CHUNK_MAGIC)) {
      return asUtf8;
    }

    const rest = asUtf8.slice(CHUNK_MAGIC.length);
    const [countStr, expectedSha] = rest.split(':');
    const count = Number.parseInt(countStr, 10);
    const parts = [];
    for (let i = 1; i <= count; i++) {
      const cRes = await this.transport({
        op: 'read_raw',
        target: `${primaryTarget}#${i}`,
      });
      if (!cRes.ok || !cRes.found) {
        throw new Error(`Missing credential chunk ${i}/${count} for ${account}`);
      }
      parts.push(Buffer.from(cRes.b64, 'base64'));
    }
    const full = Buffer.concat(parts);
    const actualSha = crypto.createHash('sha256').update(full).digest('hex');
    if (actualSha !== expectedSha) {
      throw new Error(`Chunked credential SHA-256 mismatch for ${account}`);
    }
    return full.toString('utf8');
  }

  async delete(account) {
    const primaryTarget = this.targetFor(account);
    const chunks = await this.rawEnum(`${primaryTarget}#*`);
    for (const c of chunks) {
      await this.transport({ op: 'delete_raw', target: c });
    }
    const res = await this.transport({ op: 'delete_raw', target: primaryTarget });
    if (!res.ok) {
      throw new Error(`CredDeleteW failed with Win32 error ${res.win32Error}`);
    }
  }

  async listAccounts() {
    const prefix = `${this.service}/`;
    const targets = await this.rawEnum(`${prefix}*`);
    return targets
      .filter((t) => t.startsWith(prefix) && !t.includes('#'))
      .map((t) => t.slice(prefix.length))
      .sort();
  }

  async rawEnum(filter) {
    const res = await this.transport({ op: 'enum_targets', filter });
    if (!res.ok) {
      throw new Error(`CredEnumerateW failed with Win32 error ${res.win32Error}`);
    }
    return res.targets;
  }
}

export async function runWindowsCredmanSpike() {
  if (process.platform !== 'win32') {
    return {
      skipped: true,
      platform: process.platform,
      reason: 'windows-credman.mjs requires win32',
    };
  }

  const runTag = crypto.randomBytes(6).toString('hex');
  const service = `plexus-sp4-test-${runTag}`;
  const worker = new PersistentWinCredWorker();

  /** @type {Record<string, any>} */
  const summary = {
    skipped: false,
    platform: process.platform,
    nodeVersion: process.version,
    servicePrefix: service,
    zeroUiPrompt: true,
    commandLineLeakAudit: null,
    latenciesMs: {},
    boundaryTests: {},
    roundTrips: {},
    crossProcessTraySim: null,
    passwordVaultComparison: null,
    cleanupVerifiedZeroRemaining: false,
  };

  try {
    const secretSentinel = `pxu_${crypto.randomBytes(32).toString('base64url')}`;
    assert.equal(secretSentinel.length, 47);

    const tAddWrite0 = performance.now();
    const auditWrite = await runPsJson(PS_ONESHOT_ADDTYPE, {
      op: 'write_raw',
      target: `${service}/user-token`,
      account: 'user-token',
      b64: Buffer.from(secretSentinel, 'utf8').toString('base64'),
      auditCmdLine: true,
    });
    const addTypeWriteMs = +(performance.now() - tAddWrite0).toFixed(1);
    assert.equal(auditWrite.ok, true);
    assert.equal(typeof auditWrite.commandLine, 'string');
    assert.equal(auditWrite.commandLine.includes(secretSentinel), false);
    assert.equal(
      auditWrite.commandLine.includes(Buffer.from(secretSentinel).toString('base64')),
      false,
    );
    assert.equal(auditWrite.commandLine.includes(service), false);
    summary.commandLineLeakAudit = {
      childPid: auditWrite.pid,
      commandLineLength: auditWrite.commandLine.length,
      containsRawSecret: false,
      containsBase64Secret: false,
      containsTargetName: false,
    };

    const tAddRead0 = performance.now();
    const addRead = await runPsJson(PS_ONESHOT_ADDTYPE, {
      op: 'read_raw',
      target: `${service}/user-token`,
    });
    const addTypeReadMs = +(performance.now() - tAddRead0).toFixed(1);
    assert.equal(addRead.ok, true);
    assert.equal(addRead.found, true);
    assert.equal(Buffer.from(addRead.b64, 'base64').toString('utf8'), secretSentinel);

    const emitSamples = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      const emitRead = await runPsJson(PS_ONESHOT_EMIT, {
        op: 'read_raw',
        target: `${service}/user-token`,
      });
      emitSamples.push(+(performance.now() - t0).toFixed(1));
      assert.equal(emitRead.ok, true);
      assert.equal(Buffer.from(emitRead.b64, 'base64').toString('utf8'), secretSentinel);
    }

    const emitMissing = await runPsJson(PS_ONESHOT_EMIT, {
      op: 'read_raw',
      target: `${service}/secret:does_not_exist`,
    });
    assert.equal(emitMissing.ok, true);
    assert.equal(emitMissing.found, false);
    assert.equal(emitMissing.win32Error, 1168);

    const tWorkerStart0 = performance.now();
    await worker.start();
    const workerColdStartMs = +(performance.now() - tWorkerStart0).toFixed(1);

    const warmReadSamples = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      const wRead = await worker.request({
        op: 'read_raw',
        target: `${service}/user-token`,
      });
      warmReadSamples.push(+(performance.now() - t0).toFixed(2));
      assert.equal(Buffer.from(wRead.b64, 'base64').toString('utf8'), secretSentinel);
    }

    const tWarmWrite0 = performance.now();
    await worker.request({
      op: 'write_raw',
      target: `${service}/secret:github_token`,
      account: 'secret:github_token',
      b64: Buffer.from('ghp_test_token_value_12345', 'utf8').toString('base64'),
    });
    const warmWriteMs = +(performance.now() - tWarmWrite0).toFixed(2);

    const tWarmEnum0 = performance.now();
    const warmEnum = await worker.request({
      op: 'enum_targets',
      filter: `${service}/*`,
    });
    const warmEnumMs = +(performance.now() - tWarmEnum0).toFixed(2);
    assert.equal(warmEnum.ok, true);
    assert.deepEqual(warmEnum.targets.sort(), [
      `${service}/secret:github_token`,
      `${service}/user-token`,
    ]);

    summary.latenciesMs = {
      oneShotAddTypeWriteMs: addTypeWriteMs,
      oneShotAddTypeReadMs: addTypeReadMs,
      oneShotReflectionEmitReadMs: emitSamples,
      persistentWorkerStartupMs: workerColdStartMs,
      persistentWorkerWarmReadMs: warmReadSamples,
      persistentWorkerWarmWriteMs: warmWriteMs,
      persistentWorkerWarmEnumMs: warmEnumMs,
    };

    // Cross-process visibility test (simulating Electron tray main process)
    const selfPath = fileURLToPath(import.meta.url);
    const minimalTrayEnv = {
      SystemRoot: process.env.SystemRoot,
      WINDIR: process.env.WINDIR,
      PATH: process.env.PATH,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      USERPROFILE: process.env.USERPROFILE,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      APPDATA: process.env.APPDATA,
    };
    const childOut = await new Promise((resolve, reject) => {
      execFile(
        process.execPath,
        [selfPath, '--child-read', service],
        { env: minimalTrayEnv, windowsHide: true, timeout: 15_000 },
        (err, stdout, stderr) => {
          if (err) reject(new Error(`${err.message}\n${stderr}`));
          else resolve(JSON.parse(stdout));
        },
      );
    });
    assert.notEqual(childOut.pid, process.pid);
    assert.equal(childOut.userToken, secretSentinel);
    assert.deepEqual(childOut.accounts, ['secret:github_token', 'user-token']);
    summary.crossProcessTraySim = {
      writerPid: process.pid,
      readerPid: childOut.pid,
      tokenMatchedExact: childOut.userToken === secretSentinel,
      enumeratedAccounts: childOut.accounts,
    };

    // Raw CRED_MAX_CREDENTIAL_BLOB_SIZE (2560-byte) boundary test
    const res2560 = await worker.request({
      op: 'write_raw',
      target: `${service}/secret:raw_2560`,
      account: 'secret:raw_2560',
      b64: Buffer.alloc(2560, 'A').toString('base64'),
    });
    const res2561 = await worker.request({
      op: 'write_raw',
      target: `${service}/secret:raw_2561`,
      account: 'secret:raw_2561',
      b64: Buffer.alloc(2561, 'B').toString('base64'),
    });
    assert.equal(res2560.ok, true);
    assert.equal(res2561.ok, false);
    summary.boundaryTests.rawCredWrite = {
      bytes2560: { ok: res2560.ok, win32Error: res2560.win32Error },
      bytes2561: { ok: res2561.ok, win32Error: res2561.win32Error },
    };

    const store = new WinCredStore(service, (req) => worker.request(req));

    const trickySecret =
      'line1\nline2\r\n$env:USERNAME `backtick` "double" \'single\' $( evil ) 日本語 🔐🧪 <xml>&json';
    await store.set('secret:tricky_utf8', trickySecret);
    assert.equal(await store.get('secret:tricky_utf8'), trickySecret);
    summary.roundTrips.trickyUtf8 = { chars: trickySecret.length, exactMatch: true };

    const ascii16k = crypto.randomBytes(12288).toString('base64');
    assert.equal(ascii16k.length, 16384);
    const t16k0 = performance.now();
    const meta16k = await store.set('secret:ascii_16k', ascii16k);
    assert.equal(await store.get('secret:ascii_16k'), ascii16k);
    summary.roundTrips.ascii16384 = {
      ...meta16k,
      roundTripMs: +(performance.now() - t16k0).toFixed(1),
      exactMatch: true,
    };

    // Worst-case JSON Schema maxLength: 16,384 4-byte Unicode code points = 65,536 UTF-8 bytes (26 chunks)
    const emoji16k = '🔐'.repeat(16384);
    assert.equal([...emoji16k].length, 16384);
    assert.equal(Buffer.byteLength(emoji16k, 'utf8'), 65536);
    const tEmoji0 = performance.now();
    const metaEmoji = await store.set('secret:emoji_16k', emoji16k);
    assert.equal(await store.get('secret:emoji_16k'), emoji16k);
    summary.roundTrips.utf8Max65536Bytes = {
      ...metaEmoji,
      codePoints: 16384,
      roundTripMs: +(performance.now() - tEmoji0).toFixed(1),
      exactMatch: true,
    };

    // Overwrite 26-chunk secret with a short secret and confirm all #1..#26 chunks are deleted
    await store.set('secret:emoji_16k', 'short-now');
    assert.equal(await store.get('secret:emoji_16k'), 'short-now');
    const remainingSubchunks = await store.rawEnum(`${service}/secret:emoji_16k#*`);
    assert.equal(remainingSubchunks.length, 0);

    const listedLogical = await store.listAccounts();
    assert.equal(listedLogical.some((a) => a.includes('#')), false);
    assert.deepEqual(listedLogical, [
      'secret:ascii_16k',
      'secret:emoji_16k',
      'secret:github_token',
      'secret:raw_2560',
      'secret:tricky_utf8',
      'user-token',
    ]);
    summary.roundTrips.listedLogicalAccounts = listedLogical;

    const tVault0 = performance.now();
    const vaultRes = await runPsJson(PS_PASSWORD_VAULT_TEST, {
      resource: `${service}-vault`,
      token: secretSentinel,
    });
    vaultRes.totalTestDurationMs = +(performance.now() - tVault0).toFixed(1);
    summary.passwordVaultComparison = vaultRes;
  } finally {
    await worker.close();
    const enumLeft = await runPsJson(PS_ONESHOT_EMIT, {
      op: 'enum_targets',
      filter: 'plexus-sp4-test-*',
    });
    if (enumLeft.ok && Array.isArray(enumLeft.targets)) {
      for (const target of enumLeft.targets) {
        await runPsJson(PS_ONESHOT_EMIT, { op: 'delete_raw', target });
      }
    }
    const postCheck = await runPsJson(PS_ONESHOT_EMIT, {
      op: 'enum_targets',
      filter: 'plexus-sp4-test-*',
    });
    assert.equal(postCheck.ok, true);
    assert.deepEqual(postCheck.targets, []);
    summary.cleanupVerifiedZeroRemaining = postCheck.targets.length === 0;
  }

  return summary;
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  if (process.argv[2] === '--child-read') {
    const service = process.argv[3];
    const store = new WinCredStore(service, (req) => runPsJson(PS_ONESHOT_EMIT, req));
    Promise.all([store.get('user-token'), store.listAccounts()])
      .then(([userToken, accounts]) => {
        process.stdout.write(JSON.stringify({ pid: process.pid, userToken, accounts }));
      })
      .catch((err) => {
        process.stderr.write(`${err?.stack ?? err}\n`);
        process.exit(1);
      });
  } else {
    runWindowsCredmanSpike()
      .then((res) => {
        console.log(JSON.stringify(res, null, 2));
      })
      .catch((err) => {
        process.stderr.write(`${err?.stack ?? err}\n`);
        process.exit(1);
      });
  }
}
