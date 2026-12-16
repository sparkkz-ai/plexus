// OS secret store backends (SP-4 findings): `/usr/bin/security` on macOS, the
// Windows credential API through Windows PowerShell, `secret-tool` on Linux.
// Each runs the OS tool with an argument array; values travel on stdin only.
// A backend stores short ASCII items; the store (store.js) encodes values
// into items no longer than the backend's `maxItem`.

import { spawn } from "node:child_process";
import { CommandError } from "../registry/errors.js";

/** Kills a store call that has not finished, so no caller waits forever. */
export const RUN_TIMEOUT_MS = 20000;

export const SECURITY = "/usr/bin/security";
const NOT_FOUND_MAC = 44;
/** `security -i` reads each line into a 4096-byte buffer and cuts longer ones. */
const SECURITY_LINE_MAX = 4096;

/**
 * @typedef {"keychain" | "wincred" | "secret-service"} BackendName
 * @typedef {{ code: number | null, stdout: string, stderr: string }} RunResult
 * @typedef {(file: string, args: string[], opts?: { input?: string, env?: Record<string, string | undefined> }) => Promise<RunResult>} Run
 *   Runs an executable without a shell. Rejects (error `code` `ENOENT`)
 *   when the executable does not exist.
 * @typedef {{ op: "read" | "exists" | "write" | "delete", account: string, value?: string }} Op
 * @typedef {{ value?: string | null, found?: boolean }} OpResult
 * @typedef {object} Backend
 * @property {BackendName} name
 * @property {number} maxItem Longest item, in ASCII characters.
 * @property {(ops: Op[]) => Promise<OpResult[]>} batch Runs the operations in
 *   order. Throws `unavailable` when the store refuses, and an error with
 *   `absent: true` when the store's tool is missing.
 */

/** The error for a store that refused, timed out or is locked. */
export function refused() {
  return new CommandError(
    "unavailable",
    "The OS secret store refused or is locked.",
  );
}

/**
 * A runner that kills a call after `timeoutMs`.
 * @param {number} timeoutMs
 * @returns {Run}
 */
export function createRunProcess(timeoutMs) {
  return (file, args, opts = {}) =>
    spawnWithTimeout(file, args, opts, timeoutMs);
}

/** @type {Run} */
export function runProcess(file, args, opts = {}) {
  return spawnWithTimeout(file, args, opts, RUN_TIMEOUT_MS);
}

/**
 * @param {string} file @param {string[]} args
 * @param {{ input?: string, env?: Record<string, string | undefined> }} opts
 * @param {number} timeoutMs
 * @returns {Promise<RunResult>}
 */
function spawnWithTimeout(file, args, opts, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      env: opts.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (d) => {
      stdout += d;
    });
    child.stderr.setEncoding("utf8").on("data", (d) => {
      stderr += d;
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      resolve({ code, stdout, stderr });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(opts.input ?? "", "utf8");
  });
}

/**
 * Runs one store call, turning a missing executable into an `absent` error.
 * The store's stderr is never kept: `security -i` echoes its input there.
 * @param {Run} run @param {string} file @param {string[]} args
 * @param {{ input?: string, env?: Record<string, string | undefined> }} opts
 */
async function call(run, file, args, opts) {
  try {
    return await run(file, args, opts);
  } catch (err) {
    if (/** @type {any} */ (err)?.code === "ENOENT") {
      throw Object.assign(new Error(`${file} is not installed`), {
        absent: true,
      });
    }
    throw refused();
  }
}

/**
 * macOS login keychain through `/usr/bin/security`. A write pipes one
 * `add-generic-password` line with the hex value to `security -i`; the exit
 * status of `security -i` is that of its last line, so each write runs alone.
 * @param {{ service: string, run: Run, env: Record<string, string | undefined> }} o
 * @returns {Backend}
 */
export function keychainBackend(o) {
  const opts = { env: o.env };
  return {
    name: "keychain",
    maxItem: 1800,
    async batch(ops) {
      /** @type {OpResult[]} */
      const out = [];
      for (const op of ops) {
        const at = ["-s", o.service, "-a", op.account];
        if (op.op === "read" || op.op === "exists") {
          const args = ["find-generic-password", ...at];
          if (op.op === "read") args.push("-w");
          const r = await call(o.run, SECURITY, args, opts);
          if (r.code === NOT_FOUND_MAC) {
            out.push(op.op === "read" ? { value: null } : { found: false });
          } else if (r.code !== 0) {
            throw refused();
          } else {
            out.push(
              op.op === "read"
                ? { value: r.stdout.replace(/\r?\n$/, "") }
                : { found: true },
            );
          }
        } else if (op.op === "write") {
          const hex = Buffer.from(String(op.value), "utf8").toString("hex");
          const line = `add-generic-password -U ${at.join(" ")} -X ${hex}\n`;
          if (Buffer.byteLength(line) > SECURITY_LINE_MAX) {
            throw new Error("keychain item over the security -i line limit");
          }
          const r = await call(o.run, SECURITY, ["-i"], {
            ...opts,
            input: line,
          });
          if (r.code !== 0) throw refused();
          out.push({});
        } else {
          const r = await call(
            o.run,
            SECURITY,
            ["delete-generic-password", ...at],
            opts,
          );
          if (r.code !== 0 && r.code !== NOT_FOUND_MAC) throw refused();
          out.push({});
        }
      }
      return out;
    },
  };
}

/**
 * Linux Secret Service through `secret-tool`. The value goes on stdin; with
 * a pipe `secret-tool` keeps the bytes exactly.
 * @param {{ service: string, run: Run, env: Record<string, string | undefined> }} o
 * @returns {Backend}
 */
export function secretServiceBackend(o) {
  const opts = { env: o.env };
  return {
    name: "secret-service",
    maxItem: Number.POSITIVE_INFINITY,
    async batch(ops) {
      /** @type {OpResult[]} */
      const out = [];
      for (const op of ops) {
        const attrs = ["service", o.service, "account", op.account];
        if (op.op === "read" || op.op === "exists") {
          const r = await call(
            o.run,
            "secret-tool",
            ["lookup", ...attrs],
            opts,
          );
          // Not found is exit 1 with nothing on stderr.
          const missing = r.code === 1 && r.stderr.trim() === "";
          if (r.code !== 0 && !missing) throw refused();
          if (op.op === "exists") out.push({ found: !missing });
          else
            out.push({ value: missing ? null : r.stdout.replace(/\n$/, "") });
        } else if (op.op === "write") {
          const r = await call(
            o.run,
            "secret-tool",
            ["store", `--label=Plexus ${op.account}`, ...attrs],
            { ...opts, input: String(op.value) },
          );
          if (r.code !== 0) throw refused();
          out.push({});
        } else {
          const r = await call(o.run, "secret-tool", ["clear", ...attrs], opts);
          if (r.code !== 0 && !(r.code === 1 && r.stderr.trim() === "")) {
            throw refused();
          }
          out.push({});
        }
      }
      return out;
    },
  };
}

// Calls CredReadW, CredWriteW and CredDeleteW from advapi32 through a dynamic
// P/Invoke type (Reflection.Emit: no csc.exe, no temporary files). Reads
// `{ops: [{op, target, value?}]}` from stdin and writes `{results: [...]}`.
const WINCRED_SCRIPT = `
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
$M = [System.Runtime.InteropServices.Marshal]
$asm = [System.Reflection.Emit.AssemblyBuilder]::DefineDynamicAssembly((New-Object System.Reflection.AssemblyName('PxCred')), [System.Reflection.Emit.AssemblyBuilderAccess]::Run)
$mod = $asm.DefineDynamicModule('PxCred')
$st = $mod.DefineType('PxCredential', 'Public,SequentialLayout,Sealed', [System.ValueType])
foreach ($f in @(@('Flags',[uint32]),@('Type',[uint32]),@('TargetName',[IntPtr]),@('Comment',[IntPtr]),@('LastWrittenLow',[uint32]),@('LastWrittenHigh',[uint32]),@('CredentialBlobSize',[uint32]),@('CredentialBlob',[IntPtr]),@('Persist',[uint32]),@('AttributeCount',[uint32]),@('Attributes',[IntPtr]),@('TargetAlias',[IntPtr]),@('UserName',[IntPtr]))) { [void]$st.DefineField($f[0], $f[1], 'Public') }
$Cred = $st.CreateType()
$tb = $mod.DefineType('PxAdvapi', 'Public,Abstract,Sealed')
$dll = [System.Runtime.InteropServices.DllImportAttribute]
$attr = New-Object System.Reflection.Emit.CustomAttributeBuilder($dll.GetConstructor(@([string])), @('advapi32.dll'), @($dll.GetField('SetLastError'), $dll.GetField('CharSet')), @($true, [System.Runtime.InteropServices.CharSet]::Unicode))
function Add-PInvoke($name, $ret, $params) {
  $mb = $tb.DefineMethod($name, 'Public,Static,PinvokeImpl', $ret, $params)
  $mb.SetCustomAttribute($attr)
  $mb.SetImplementationFlags($mb.GetMethodImplementationFlags() -bor [System.Reflection.MethodImplAttributes]::PreserveSig)
}
Add-PInvoke 'CredWriteW' ([bool]) @($Cred.MakeByRefType(), [uint32])
Add-PInvoke 'CredReadW' ([bool]) @([string], [int], [int], [IntPtr].MakeByRefType())
Add-PInvoke 'CredDeleteW' ([bool]) @([string], [int], [int])
Add-PInvoke 'CredFree' ([void]) @([IntPtr])
$A = $tb.CreateType()
$req = [Console]::In.ReadToEnd() | ConvertFrom-Json
$results = New-Object System.Collections.ArrayList
foreach ($op in @($req.ops)) {
  $target = [string]$op.target
  if ($op.op -eq 'read' -or $op.op -eq 'exists') {
    $ptr = [IntPtr]::Zero
    if (-not $A::CredReadW($target, 1, 0, [ref]$ptr)) {
      $err = $M::GetLastWin32Error()
      if ($err -eq 1168) { [void]$results.Add(@{ found = $false }) } else { [void]$results.Add(@{ error = $err }) }
      continue
    }
    try {
      if ($op.op -eq 'exists') { [void]$results.Add(@{ found = $true }) }
      else {
        $c = $M::PtrToStructure($ptr, [Type]$Cred)
        $bytes = New-Object byte[] ([int]$c.CredentialBlobSize)
        if ($bytes.Length -gt 0) { $M::Copy($c.CredentialBlob, $bytes, 0, $bytes.Length) }
        [void]$results.Add(@{ found = $true; value = $utf8.GetString($bytes) })
      }
    } finally { $A::CredFree($ptr) }
  } elseif ($op.op -eq 'write') {
    $bytes = $utf8.GetBytes([string]$op.value)
    $pTarget = $M::StringToHGlobalUni($target)
    $pBlob = $M::AllocHGlobal([Math]::Max(1, $bytes.Length))
    try {
      $M::Copy($bytes, 0, $pBlob, $bytes.Length)
      $c = [Activator]::CreateInstance($Cred)
      $c.Type = [uint32]1
      $c.TargetName = $pTarget
      $c.UserName = $pTarget
      $c.CredentialBlobSize = [uint32]$bytes.Length
      $c.CredentialBlob = $pBlob
      $c.Persist = [uint32]2
      if ($A::CredWriteW([ref]$c, [uint32]0)) { [void]$results.Add(@{}) } else { [void]$results.Add(@{ error = $M::GetLastWin32Error() }) }
    } finally {
      $M::Copy((New-Object byte[] $bytes.Length), 0, $pBlob, $bytes.Length)
      $M::FreeHGlobal($pBlob)
      $M::FreeHGlobal($pTarget)
    }
  } else {
    if ($A::CredDeleteW($target, 1, 0)) { [void]$results.Add(@{}) }
    else {
      $err = $M::GetLastWin32Error()
      if ($err -eq 1168) { [void]$results.Add(@{}) } else { [void]$results.Add(@{ error = $err }) }
    }
  }
}
[Console]::Out.Write((ConvertTo-Json -InputObject @{ results = $results.ToArray() } -Compress -Depth 4))
`;

/**
 * Windows Credential Manager (generic credentials, target
 * `<service>/<account>`) through Windows PowerShell. One process runs a
 * whole batch. `PSModulePath` is dropped so a PowerShell 7 parent does not
 * break Windows PowerShell's module loading (SP-4 2.3).
 * @param {{ service: string, run: Run, env: Record<string, string | undefined> }} o
 * @returns {Backend}
 */
export function wincredBackend(o) {
  const env = { ...o.env };
  for (const k of Object.keys(env)) {
    if (k.toLowerCase() === "psmodulepath") delete env[k];
  }
  return {
    name: "wincred",
    maxItem: 2560,
    async batch(ops) {
      if (ops.length === 0) return [];
      const input = JSON.stringify({
        ops: ops.map((op) => ({
          op: op.op,
          target: `${o.service}/${op.account}`,
          ...(op.op === "write" ? { value: op.value } : {}),
        })),
      });
      const r = await call(
        o.run,
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          WINCRED_SCRIPT,
        ],
        { env, input },
      );
      if (r.code !== 0) throw refused();
      /** @type {any[]} */
      let results;
      try {
        results = [].concat(JSON.parse(r.stdout.trim()).results);
      } catch {
        throw refused();
      }
      if (results.length !== ops.length) throw refused();
      return ops.map((op, i) => {
        const res = results[i] ?? {};
        if (res.error !== undefined) throw refused();
        if (op.op === "read") {
          return { value: res.found ? String(res.value ?? "") : null };
        }
        if (op.op === "exists") return { found: res.found === true };
        return {};
      });
    },
  };
}
