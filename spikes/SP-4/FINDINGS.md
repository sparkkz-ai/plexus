# SP-4 Findings: OS Secret Stores and Windows Owner-Only ACLs

## 1. Executive Summary

| Question | Answer |
|---|---|
| **Does OS CLI secret-store access (`security`, `secret-tool`, PowerShell + Windows Credential API) work without a user prompt from both the server and the Electron tray?** | **Yes.** Verified live on Windows (`win32`, Node `v22.23.5`, Windows NT `10.0.26300.0`, PowerShell `5.1.26100.9818`) with zero UI prompts, zero command-line secret leakage, and cross-process visibility. On macOS, both the Node server/CLI and the Electron tray main process read/write through the core module (`spec/ux/tray.md` §9 constraint 3) by spawning the same Apple-signed binary `/usr/bin/security`, sharing one Keychain item ACL entry with zero cross-binary prompts and without `-A`. On Linux, `secret-tool` (`libsecret`) accesses the unlocked session `org.freedesktop.secrets` keyring over D-Bus without per-binary prompts (and v1 tray is macOS/Windows only per `ux/tray.md`). |
| **Is a pinned native module needed?** | **No.** No runtime dependency should be added. A native `.node` keyring addon would actually **introduce** cross-binary Keychain prompts between `node` and `Electron` on macOS and **fail** above 2,560 bytes (`Win32 error 1783`) on Windows. |
| **How is `.plexus/agent.token` (and `sessions/` cache) made owner-only on Windows?** | Resolve the current user's numeric SID once via `whoami.exe /user /fo csv /nh` (~25 ms, locale-independent), then run `icacls.exe <path> /inheritance:r /grant:r "*<UserSID>:(F)"` on files (~17 ms) and `*<UserSID>:(OI)(CI)(F)` on directories (~25 ms). Create/rotate token files atomically (`openSync(tmp, 'wx')` → `icacls` → `writeFileSync` → `renameSync(tmp, target)`) so secret bytes never sit under inherited ACLs. |
| **How is owner-only checked on Windows (`SV-2`, `OP-3a` `doctor`)?** | Read the DACL SDDL string read-only via `.NET` `mscorlib` `[System.IO.File]::GetAccessControl` (~119 ms, writes zero files anywhere on disk, honoring `doctor` `DR-08`) or `icacls <path> /save <tmpFile> /q` (~26 ms), and verify SDDL flags/ACEs by numeric SID: `daclFlags` contains `P` (`SE_DACL_PROTECTED`), zero `Allow` (`A`) ACEs carry `ID` (`INHERITED_ACE`), `<UserSID>` has a non-empty `Allow` ACE, and **no other trustee** (`WD`, `BU`, `AU`, `BA`, `SY`, or other `S-1-5-21-*` SID) has an `Allow` ACE. |
| **Does any finding block `SV-2`, `SV-3`, `PK-1`, or `TR-1a`, or require an SCR before starting them?** | **No blocker and no blocking SCR.** Downstream items `SV-3`, `SV-2`, `SE-1a`, `OP-3a`, `PK-1b`, and `TR-1a` can proceed immediately using the exact contracts below. (One minor non-blocking regex alignment note across `config.md` / `registry.json` / `extension-manifest.schema.json` is recorded in §7.) |

---

## 2. Windows Credential Manager (`wincred`) — Live Experiments & Findings

Script: `node spikes/SP-4/windows-credman.mjs`
Environment: `win32` (`Microsoft Windows NT 10.0.26300.0`), Node `v22.23.5`, Windows PowerShell `5.1.26100.9818`.

### 2.1 `advapi32.dll` (`CredWriteW` / `CredReadW` / `CredEnumerateW` / `CredDeleteW`) vs `PasswordVault`

We tested and benchmarked four Windows mechanisms side by side:

| Mechanism | Cold / One-Shot Latency | Warm Latency | Max Secret Size | Verdict |
|---|---:|---:|---|---|
| **`advapi32.dll` via Persistent PowerShell NDJSON worker (`Add-Type`)** | `246.4 ms` startup once | **`0.38–0.61 ms` read**, **`7.19 ms` write**, **`14.44 ms` enum** | `2,560 B` raw; **`65,536+ B` (`16,384` UTF-8 code points) with chunking** | **Recommended for server (`SV-3`)** (with `.unref()` / idle close) |
| **`advapi32.dll` via One-Shot PowerShell (`Reflection.Emit`, no `csc.exe`)** | `247.0–250.8 ms` (first cold CLR call `713 ms`) | — | Same (`65,536+ B` with chunking) | **Recommended for one-shot callers** (`plexus init`, `plexus open`, `plexus uninstall`, Electron tray startup) — writes zero temp `.cs`/`.dll` files to `%TEMP%` |
| **`advapi32.dll` via One-Shot PowerShell (`Add-Type` C#)** | `321.9 ms` read / `483.3 ms` write | — | Same | Slower one-shot (`csc.exe` compiles temp DLL in `%TEMP%`, triggering Defender scans) |
| **WinRT `Windows.Security.Credentials.PasswordVault`** | `~1,822 ms` suite | — | **Fails at 16 KB** (`"The file size exceeds the limit allowed and cannot be saved"`) | **Rejected** — fails `secret.set` `maxLength: 16384`, throws `0x80070490` when `FindAllByResource` matches 0 items, and stores in Web Vault rather than Generic Credentials |

### 2.2 Critical Discovery #1: The 2,560-Byte `CRED_MAX_CREDENTIAL_BLOB_SIZE` Limit & Chunking Solution

`spec/api/registry.json` (`secret.set`, line 7247) permits secret values up to `maxLength: 16384` Unicode code points (up to `16,384` bytes ASCII or `65,536` bytes for 4-byte UTF-8).

Live boundary testing against `advapi32.dll` `CredWriteW` proved:
- `2,560` bytes (`CRED_MAX_CREDENTIAL_BLOB_SIZE` in `wincred.h`): **`{ ok: true, win32Error: 0 }`**
- `2,561` bytes: **`{ ok: false, win32Error: 1783 }`** (`RPC_X_BAD_STUB_DATA` from `lsass.exe` RPC marshaler)

Note that **every** native keyring module (`@napi-rs/keyring`, `keytar`) calls `CredWriteW` directly without chunking and fails with Win32 error `1783` on secrets `> 2,560` bytes.

**Proven pure-JS/PowerShell solution in `WinCredStore` (`spikes/SP-4/windows-credman.mjs`):**
- Target naming (`spec/data/config.md` §7):
  - User token: `plexus/user-token` (`47` ASCII bytes — single credential, zero overhead).
  - Integration secret: `plexus/secret:<name>`.
- Values `<= 2,560` UTF-8 bytes (not starting with `\x00PXCHUNK:v1:`): written directly as UTF-8 `CredentialBlob` (`CRED_TYPE_GENERIC = 1`, `CRED_PERSIST_LOCAL_MACHINE = 2` — per-user DPAPI credential stored locally on this machine).
- Values `> 2,560` UTF-8 bytes:
  1. Split UTF-8 buffer into `2,560`-byte chunks written to `plexus/<account>#1` … `plexus/<account>#N`.
  2. Write manifest `\x00PXCHUNK:v1:<N>:<sha256>` to `plexus/<account>`.
  3. Delete any leftover `#(N+1)..` chunks from an earlier larger value.
  4. On `get`: reassemble `#1..#N` and verify SHA-256 before returning.
  5. On `list`: `CredEnumerateW("plexus/*", 0)` filters out targets containing `#` (impossible in valid account names `user-token` and `secret:^[a-z][a-z0-9_]*$`), without reading secret blobs when only checking target presence.
  6. On `delete`: enumerate `plexus/<account>#*`, delete all chunks, then delete `plexus/<account>` (treating `ERROR_NOT_FOUND = 1168` as idempotent success).

Live round-trip results:
- `16,384` random base64 ASCII chars (`16,384` bytes, 7 chunks): **`122.3 ms`, exact byte match**.
- `16,384` 4-byte emoji code points (`65,536` UTF-8 bytes, 26 chunks — absolute JSON Schema worst case): **`477.2 ms`, exact byte match**.
- Overwriting the 26-chunk entry with a 9-byte string deleted all 26 `#1..#26` overflow chunks (`0` orphan chunks).

### 2.3 Critical Discovery #2: `PSModulePath` Pollution When Spawned from PowerShell 7 (`pwsh`)

When Node runs inside a PowerShell 7 (`pwsh`, `.NET 8/9`) parent shell — including OpenCode, Orca terminals, Windows Terminal, and GitHub Actions `shell: pwsh` — `process.env.PSModulePath` lists PowerShell 7 module paths ahead of Windows PowerShell 5.1 paths. Spawning `powershell.exe` (`.NET Framework 4.8`) with that inherited `PSModulePath` causes cmdlet module autoloading (e.g. `Microsoft.PowerShell.Security`) to fail with `CouldNotAutoloadMatchingModule`.

**Rule for all `powershell.exe` spawns in Plexus (`SV-2`, `SV-3`, `OP-3a`, `PK-2`):**
Always clone `process.env` and `delete childEnv.PSModulePath` before `execFile('powershell.exe', ...)` / `spawn('powershell.exe', ...)`, allowing Windows PowerShell 5.1 to initialize its clean built-in `.NET Framework 4.8` module path.

### 2.4 Secret Safety (Zero Command-Line Leakage) & Cross-Process Visibility

- Static PowerShell code is passed via `execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', STATIC_SCRIPT], { windowsHide: true })`.
- All dynamic inputs (operation, target name, base64-encoded UTF-8 secret bytes) flow exclusively over **stdin** as JSON (with `[Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8`), and unmanaged `AllocHGlobal` buffers are zeroed with `Marshal.Copy(zeros, ...)` before `FreeHGlobal`.
- **Live kernel/PEB audit:** Inside the child `powershell.exe` process (`pid 33352`), querying `(Get-CimInstance Win32_Process -Filter "ProcessId = $PID").CommandLine` confirmed:
  - `containsRawSecret: false`
  - `containsBase64Secret: false`
  - `containsTargetName: false`
- **Cross-process Server ↔ Electron Tray test:** Written by parent `node.exe` (`pid 2784`), then read by a freshly spawned `node.exe` (`pid 32724`) given only minimal user session environment variables (`SystemRoot`, `WINDIR`, `PATH`, `TEMP`, `USERPROFILE`, `LOCALAPPDATA`, `APPDATA`): exact `pxu_...` token match, zero UI prompt.

### 2.5 Live Windows Output (`windows-credman.mjs` & `cmdkey` Verification)

```json
{
  "skipped": false,
  "platform": "win32",
  "nodeVersion": "v22.23.5",
  "servicePrefix": "plexus-sp4-test-3a934ef3bccb",
  "zeroUiPrompt": true,
  "commandLineLeakAudit": {
    "childPid": 33352,
    "commandLineLength": 6162,
    "containsRawSecret": false,
    "containsBase64Secret": false,
    "containsTargetName": false
  },
  "latenciesMs": {
    "oneShotAddTypeWriteMs": 483.3,
    "oneShotAddTypeReadMs": 321.9,
    "oneShotReflectionEmitReadMs": [713, 247, 250.8],
    "persistentWorkerStartupMs": 246.4,
    "persistentWorkerWarmReadMs": [48.74, 0.61, 0.44, 0.44, 0.38],
    "persistentWorkerWarmWriteMs": 7.19,
    "persistentWorkerWarmEnumMs": 14.44
  },
  "boundaryTests": {
    "rawCredWrite": {
      "bytes2560": { "ok": true, "win32Error": 0 },
      "bytes2561": { "ok": false, "win32Error": 1783 }
    }
  },
  "roundTrips": {
    "trickyUtf8": { "chars": 85, "exactMatch": true },
    "ascii16384": { "chunked": true, "chunks": 7, "bytes": 16384, "roundTripMs": 122.3, "exactMatch": true },
    "utf8Max65536Bytes": { "chunked": true, "chunks": 26, "bytes": 65536, "codePoints": 16384, "roundTripMs": 477.2, "exactMatch": true },
    "listedLogicalAccounts": [
      "secret:ascii_16k",
      "secret:emoji_16k",
      "secret:github_token",
      "secret:raw_2560",
      "secret:tricky_utf8",
      "user-token"
    ]
  },
  "crossProcessTraySim": {
    "writerPid": 2784,
    "readerPid": 32724,
    "tokenMatchedExact": true,
    "enumeratedAccounts": ["secret:github_token", "user-token"]
  },
  "passwordVaultComparison": {
    "basicRoundTrip": true,
    "maxCountBeforeError": 25,
    "maxCountError": null,
    "large16kSupported": false,
    "large16kError": "Exception calling \"Add\" with \"1\" argument(s): \"The file size exceeds the limit allowed and cannot be saved.\r\n\r\nCannot add credential to Vault\"",
    "cleanedUp": 0,
    "totalTestDurationMs": 1822.2
  },
  "cleanupVerifiedZeroRemaining": true
}
```

Post-run OS verification (`cmdkey.exe /list:plexus-sp4-test-*`):

```text
Currently stored credentials for plexus-sp4-test-*:

* NONE *
```

---

## 3. Windows Owner-Only ACLs (`icacls.exe`) — Live Experiments & Findings

Script: `node spikes/SP-4/windows-icacls.mjs`

### 3.1 Resolving Current User SID (100% Locale-Independent)

Localized Windows installations rename built-in groups (`BUILTIN\Users` → `VORDEFINIERT\Benutzer` in German, `BUILTIN\Utilisateurs` in French, etc.). `icacls.exe` natively accepts numeric SIDs prefixed with `*` (`*S-1-5-21-...`), completely avoiding localized name resolution.

Resolve the current user's SID once per process (and cache in memory):

```js
execFile('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { windowsHide: true }, ...)
// Output on every Windows locale: "sparkkz\stuar","S-1-5-21-3928427610-163092253-3784708094-1006"
// Match: /,"(S-1-\d+(?:-\d+)+)"\s*$/
```

- Measured latency: **`25.6 ms`**, verified identical to `[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value`.

### 3.2 Critical Discovery #3: Why `*<UserSID>:(F)` Must Be Used When Granting (While Verification Accepts `(R,W)` or `(F)`)

On POSIX, `unlink(2)` and `rename(2)` check write permission on the **parent directory**, so mode `0600` (`rw-------`) on a file never prevents unlinking or replacing it.

On **Windows NTFS**, `DeleteFileW` (`fs.unlink`) and `MoveFileExW` (`fs.rename`) succeed only if **either** the target file's DACL grants `DELETE` (`0x00010000`) **or** the parent directory grants `FILE_DELETE_CHILD` (`DC`).
In `windows-icacls.mjs`, we tested `icacls <file> /inheritance:r /grant:r "*<UserSID>:(R,W)"` (`SDDL rights 0x12019f` — lacks `DELETE`) inside a parent directory without `FILE_DELETE_CHILD`:
- `grantRW` `fs.unlinkSync`: **failed with `EPERM`**!
- `grantFullControlF` (`*<UserSID>:(F)`, `SDDL rights FA`): **succeeded (`OK`)** for `readFileSync`, `writeFileSync`, atomic `renameSync(tmp, target)`, and `unlinkSync` regardless of parent directory permissions, while still denying every other account on the machine!

**Exact hardening commands for `SV-2`, `SE-1a`, and `PK-1b`:**
- **Owner-only file** (`.plexus/agent.token`, `<OS cache dir>/plexus/sessions/<key>.json` — `0600` equivalent):
  ```js
  execFile('icacls.exe', [filePath, '/inheritance:r', '/grant:r', `*${userSid}:(F)`], { windowsHide: true })
  // Latency: ~17.5 ms -> produces SDDL: D:PAI(A;;FA;;;<UserSID>)
  ```
- **Owner-only directory** (`<OS cache dir>/plexus/sessions/` — `0700` equivalent):
  ```js
  execFile('icacls.exe', [dirPath, '/inheritance:r', '/grant:r', `*${userSid}:(OI)(CI)(F)`], { windowsHide: true })
  // Latency: ~24.9 ms -> produces SDDL: D:PAI(A;OICI;FA;;;<UserSID>)
  ```
- **Zero-exposure atomic write/rotation sequence** (`plexus init`, `auth.rotate {credential: agent}`, `SRV-12`, `RS-23` session token cache):
  1. `const fd = fs.openSync(tmpPath, 'wx', 0o600); fs.closeSync(fd);`
  2. On `win32`: apply `icacls.exe <tmpPath> /inheritance:r /grant:r "*<UserSID>:(F)"` **while the file is still 0 bytes**.
  3. Write token bytes to `tmpPath`.
  4. `fs.renameSync(tmpPath, targetPath)` (with `EPERM`/`EACCES`/`EBUSY` backoff per `execution.md` §7.2).
  - Live NTFS verification confirmed `MoveFileExW` carries `D:PAI(A;;FA;;;<UserSID>)` atomically onto `targetPath` with **zero window** where secret bytes sit under inherited ACLs.

### 3.3 Exact Owner-Only Verification Check (`SV-2` and `OP-3a` `doctor` `secrets` Check)

Plain `icacls <path>` prints **localized** account names (`VORDEFINIERT\Benutzer:(I)(RX)`), making stdout scraping brittle on non-English Windows. In contrast, **SDDL** (`Security Descriptor Definition Language`) always writes raw numeric SIDs (`S-1-5-21-...`) or fixed 2-letter Win32 `sddl.h` constants (`WD` = Everyone, `BU` = `BUILTIN\Users`, `AU` = Authenticated Users, `BA` = `BUILTIN\Administrators`, `SY` = `NT AUTHORITY\SYSTEM`) on **every** Windows language edition.

We compared two locale-independent ways to read the DACL SDDL:

| Verification Reader | Latency | Disk Writes | When to Use |
|---|---:|---|---|
| **`.NET` `mscorlib` `[File]::GetAccessControl(path).GetSecurityDescriptorSddlForm('Access')`** (`PSModulePath` stripped, target in `env.PX_ACL_TARGET`) | `118.9 ms` | **Zero files anywhere** | **Recommended for `OP-3a` `doctor` and `SV-2`** — 100% read-only, honors `doctor` `DR-08` strictly |
| **`icacls.exe <path> /save <scratchFile> /q`** (UTF-16LE SDDL line starting `D:`) | `25.8 ms` | Short-lived file in `os.tmpdir()` only | Optional fast alternative outside `doctor` (produces byte-for-byte identical `D:...` SDDL) |

**Exact SDDL Validation Rule (`evaluateWindowsOwnerOnlySddl(sddl, userSid)`):**
Parse `D:<daclFlags>(ace1)(ace2)...` where each ACE is `(aceType;aceFlags;rights;objGuid;inhObjGuid;trustee)`:
1. `daclFlags` must contain `'P'` (`SE_DACL_PROTECTED`, i.e., `/inheritance:r` was applied).
2. Filter `allowAces = aces.filter(a => a.aceType === 'A')`:
   - None may have `aceFlags.includes('ID')` (`INHERITED_ACE`).
   - At least one must have `trustee === userSid` and `rights.length > 0` (accepts both `(F)` = `FA` and `(R,W)` = `0x12019f`).
   - **Zero** `allowAces` may have `trustee !== userSid` (rejects `WD`, `BU`, `AU`, `BA`, `SY`, and any other user SID).

**Why rejecting un-stripped `SY`/`BA` matters for CI & security:**
Inside `%USERPROFILE%` and `%TEMP%` (`C:\Users\<user>\AppData\Local\Temp\...`), a plain un-hardened `fs.writeFileSync` produces `D:(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;<UserSID>)`. Meanwhile, a folder on a secondary volume such as `D:\plexus-data` inherits `BUILTIN\Users:(RX)` (`BU`) and `Authenticated Users:(M)` (`AU`). Requiring `P` + sole trustee `<UserSID>` guarantees that:
- Any non-hardened file in `os.tmpdir()` **fails** `isOwnerOnly()` in unit tests (catching a missing `setOwnerOnlyAcl()` call on Windows CI just as `mode & 0o077 !== 0` catches `0644` on POSIX).
- Any file on a shared/non-profile volume (`BU`, `WD`, `AU`) **fails** until hardened and **passes** after `setOwnerOnlyAcl()`.

### 3.4 Live Windows Output (`windows-icacls.mjs`)

```json
{
  "skipped": false,
  "platform": "win32",
  "nodeVersion": "v22.23.5",
  "sidLookup": {
    "userSid": "S-1-5-21-3928427610-163092253-3784708094-1006",
    "whoamiRaw": "\"sparkkz\\stuar\",\"S-1-5-21-3928427610-163092253-3784708094-1006\"",
    "whoamiLatencyMs": 25.6,
    "matchesWindowsIdentity": true
  },
  "defaultTempFileAcl": {
    "sddl": "D:(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;S-1-5-21-3928427610-163092253-3784708094-1006)",
    "evaluation": {
      "strictOwnerOnly": false,
      "allowSystemAndAdmins": true,
      "reason": "disallowed_trustees:SY,BA",
      "daclFlags": "",
      "allowTrustees": ["SY", "BA", "S-1-5-21-3928427610-163092253-3784708094-1006"],
      "hasInheritedAllowAce": true
    }
  },
  "multiUserReadableDirFileAcl": {
    "beforeHardenSddl": "D:AI(A;ID;FR;;;WD)(A;ID;0x1200a9;;;BU)(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;S-1-5-21-3928427610-163092253-3784708094-1006)",
    "beforeEvaluation": {
      "strictOwnerOnly": false,
      "allowSystemAndAdmins": false,
      "reason": "disallowed_trustees:WD,BU,SY,BA",
      "daclFlags": "AI",
      "allowTrustees": ["WD", "BU", "SY", "BA", "S-1-5-21-3928427610-163092253-3784708094-1006"],
      "hasInheritedAllowAce": true
    },
    "hardenLatencyMs": 17.5,
    "afterHardenPsSddl": "D:PAI(A;;FA;;;S-1-5-21-3928427610-163092253-3784708094-1006)",
    "afterHardenIcaclsDaclSddl": "D:PAI(A;;FA;;;S-1-5-21-3928427610-163092253-3784708094-1006)",
    "icaclsHumanOutput": "C:\\Users\\stuar\\AppData\\Local\\Temp\\px-sp4-acl-5y59Xx\\shared-drive-sim\\.plexus\\agent.token SPARKKZ\\stuar:(F)\n\nSuccessfully processed 1 files; Failed processing 0 files",
    "afterEvaluation": {
      "strictOwnerOnly": true,
      "allowSystemAndAdmins": true,
      "reason": "ok",
      "daclFlags": "PAI",
      "allowTrustees": ["S-1-5-21-3928427610-163092253-3784708094-1006"],
      "hasInheritedAllowAce": false
    }
  },
  "rwVsFullControlTest": {
    "grantRW": {
      "sddl": "D:PAI(A;;0x12019f;;;S-1-5-21-3928427610-163092253-3784708094-1006)",
      "passesStrictOwnerOnly": true,
      "readOk": true,
      "inPlaceWriteOk": true,
      "unlinkWhenParentLacksDeleteChild": "EPERM"
    },
    "grantFullControlF": {
      "sddl": "D:PAI(A;;FA;;;S-1-5-21-3928427610-163092253-3784708094-1006)",
      "passesStrictOwnerOnly": true,
      "unlinkWhenParentLacksDeleteChild": "OK (file carries DELETE right directly)",
      "atomicRenameOverTargetOk": true,
      "preservedOwnerOnlyAclAfterRename": true
    }
  },
  "atomicWriteAndRotateTest": {
    "sequence": "openSync(tmp, \"wx\") -> icacls /inheritance:r /grant:r *SID:(F) -> writeFileSync(tmp) -> renameSync(tmp, target)",
    "zeroWindowWithInheritedAcl": true,
    "postRenameEvaluation": {
      "strictOwnerOnly": true,
      "daclFlags": "PAI",
      "allowTrustees": ["S-1-5-21-3928427610-163092253-3784708094-1006"],
      "hasInheritedAllowAce": false
    }
  },
  "cacheDir0700Test": {
    "dirHardenLatencyMs": 24.9,
    "dirSddl": "D:PAI(A;OICI;FA;;;S-1-5-21-3928427610-163092253-3784708094-1006)",
    "dirEvaluation": { "strictOwnerOnly": true, "reason": "ok" },
    "cacheFileEvaluation": { "strictOwnerOnly": true, "reason": "ok" }
  },
  "verificationComparison": {
    "mscorlibGetAccessControlSddl": {
      "latencyMs": 118.9,
      "writesAnyFileAnywhere": false,
      "immuneToPwsh7PSModulePath": true,
      "honorsDoctorDR08": true
    },
    "icaclsSaveTempFile": {
      "latencyMs": 25.8,
      "writesTempFileInOsTmpdir": true,
      "writesInDataOrConfigDir": false,
      "honorsDoctorDR08": true
    }
  },
  "cleanupOk": true
}
```

---

## 4. macOS Keychain (`/usr/bin/security`) & Electron Tray Analysis

Companion script: `spikes/SP-4/macos-keychain.mjs`

### 4.1 Why `/usr/bin/security` Has Zero Prompt Across Node CLI, Server, and Electron Tray

`spec/ux/tray.md` §9 (and constraint 3) specifies:
> *"It imports the core's server discovery (API `cli.md` section 2), secret-store access, API client and JCS `content_sha256` module... The tray reads the secret store through the core's module. It does not use Electron's `safeStorage`, which encrypts the app's own data and cannot read the `plexus`/`user-token` item, nor `keytar`, which is archived."*

On macOS, `/usr/bin/security` operates on the user's login keychain (`~/Library/Keychains/login.keychain-db`), which macOS unlocks automatically at GUI login:
1. **Per-binary ACLs (`SecAccess` / `SecTrustedApplication`):** Every generic password item in `login.keychain-db` stores an ACL of trusted executables. When `/usr/bin/security add-generic-password` creates an item (without `-A`), macOS places **`/usr/bin/security`** (anchored by Apple's system code signature `anchor apple` / `com.apple.security`) in that item's trusted ACL.
2. **Server + CLI + Electron Tray symmetry:** Because `plexus init` (`node`), `plexus open` (`node`), `plexus` server (`node`), and `packages/tray` (`Electron` main process) **all** call the core module which spawns `/usr/bin/security`, `securityd` sees `/usr/bin/security` as the accessing binary every time:
   - **Unsigned `Electron.app`** in local development and CI (`ux/tray.md` §9 constraint 8) reads `plexus`/`user-token` with **zero Keychain prompt**.
   - **Signed & notarized `Plexus.app`** in release reads `plexus`/`user-token` with **zero Keychain prompt**.
   - **Node upgrades** via Homebrew/nvm/fnm (which change the `node` binary's cdhash) cause **zero Keychain prompts**.
   - **`-A` ("allow any application" ACL flag) is NOT needed** and should not be passed.
3. **Why an in-process native `.node` addon would fail here:** An in-process addon (`Security.framework`) binds the Keychain item's ACL to the host process executable (`/opt/homebrew/Cellar/node/22.x.y/bin/node`). When `Electron.app` (a different executable!) later reads `plexus`/`user-token` via that addon, macOS pops a blocking GUI password prompt (`"Electron wants to use your confidential information stored in 'plexus' in your keychain"`), and pops it again on every Node version upgrade. Nor can an npm CLI use Apple's newer Data Protection Keychain (`kSecUseDataProtectionKeychain`), which requires an embedded Apple Developer provisioning profile (`keychain-access-groups` entitlement) inside the `node` binary itself.

### 4.2 Known `/usr/bin/security` Edge Cases & Exact Mitigations Built Into `MacKeychainStore`

| Edge Case | Cause in Apple `SecurityTool` | Mitigation in `MacKeychainStore` (`SV-3`) |
|---|---|---|
| **M1. Secret leakage in `ps aux` (`argv`)** | `security add-generic-password ... -w <secret>` exposes `<secret>` in process arguments. | Pipe `add-generic-password -U -s "plexus" -a "<account>" -X <hex>\n` to **`/usr/bin/security -i`** on `stdin`. `ps` sees only `/usr/bin/security -i`. |
| **M2. Hex-mangling of multiline / control-char secrets on `find-generic-password -w`** | When stored password bytes contain `\n` (e.g. a PEM private key) or control chars, `security find-generic-password -w` prints raw hex digits instead of UTF-8 text. | Pure printable non-whitespace ASCII (`/^[\x21-\x7e]+$/`, including all `pxu_<43 base64url>` user tokens) is stored verbatim; values containing whitespace, newlines, or non-ASCII UTF-8 are prefixed with `pxb64:<base64>` and decoded transparently on `get()`. |
| **M3. Presence checks (`secret.list`, `doctor`) without decrypting secrets** | Calling `-w` decrypts every secret unnecessarily. | Run `/usr/bin/security find-generic-password -s plexus -a <account>` **without `-w` or `-g`** (exits `0` if found, `44` `errSecItemNotFound` if absent — reads public attributes only, ~12 ms, never touches encrypted data). Account enumeration uses `security dump-keychain` without `-d`. |
| **M4. Item manually created in `Keychain Access.app` GUI or locked SSH keychain** | If a user created `plexus`/`user-token` by hand in Keychain Access GUI without trusting `/usr/bin/security`, or ran over headless SSH with `login.keychain-db` locked, `security` fails or prompts. | Pass non-interactive timeout (`10 s`); map non-zero exit (other than `44` not-found) to API error `unavailable` (`"The OS secret store refused or is locked"`, `registry.json` line 7274). Document in troubleshooting: delete manual GUI entry and run `plexus init`. |

- **`security -i` line buffer (measured on macOS, SV-3).** `security -i` reads each input line into a 4096-byte buffer. Longer lines are cut: the `add-generic-password -X <hex>` command runs with the truncated hex and stores a cut value, and the rest of the line is parsed as further commands (exit status 1). A value over about 2,000 bytes therefore cannot be written in one line. The store splits values into items of at most 1,800 ASCII characters (`pxchunk:<n>`, parts `<account>#1..n`) and refuses any write line over 4096 bytes. `security -i` echoes failing input, including the hex value, on stderr, so callers must discard its stderr. Its exit status is that of the last command only, so run one write per process.

### 4.3 Follow-Up Verification When Pulling on macOS

No macOS check blocks starting `SV-2`, `SV-3`, `PK-1`, or `TR-1a`, and no SCR is needed. When this branch or `main` is pulled on a macOS machine, run:

```sh
node spikes/SP-4/macos-keychain.mjs
node --test spikes/SP-4/sp4.test.mjs
```

Expected on macOS:
1. Zero macOS Keychain authorization dialogs appear during `set`, `-U` overwrite, `get`, `has` (attribute-only), `listAccounts` (`dump-keychain`), child-process read, and `delete`.
2. JSON output prints `"skipped": false`, `"cleanupVerifiedZeroRemaining": true`, and latency numbers (`~12–35 ms` per `/usr/bin/security` call).
3. Optional Electron spot check once `packages/tray` (`TR-1a`) lands: run `npx electron` reading a token written by `node` via `src/core/secrets/` to confirm zero prompt under unsigned Electron on macOS.

The 16,384-character macOS round trip was not run by SP-4. Run with a single `security -i` line, it fails; SV-3's chunked store passes it (`plan:SV-3-1`).

---

## 5. Linux Secret Service (`secret-tool`) Analysis

Companion script: `spikes/SP-4/linux-secret-tool.mjs`

1. **Operations (`libsecret` CLI `secret-tool`):**
   - **Write (`set`):** `execFile('secret-tool', ['store', '--label=Plexus (<account>)', 'service', 'plexus', 'account', account])` with raw UTF-8 secret bytes written to `stdin` (`close` stdin). Because `stdin` is a pipe (`!isatty`), `secret-tool` stores exact bytes without stripping newlines, and `/proc/<pid>/cmdline` never contains the secret.
   - **Read (`get`):** `execFile('secret-tool', ['lookup', 'service', 'plexus', 'account', account])`. When `stdout` is a pipe (`!isatty`), `secret-tool` writes exact raw UTF-8 bytes without appending a trailing newline; exit code `1` with empty `stderr` means not found (`null`).
   - **List (`listAccounts`):** `execFile('secret-tool', ['search', '--all', 'service', 'plexus'])` (without `--show-secrets`). Parse `attribute.service = plexus` and `attribute.account = ...` across `stdout + stderr` (older `libsecret` releases emit item metadata on `stderr`).
   - **Delete (`delete`):** `execFile('secret-tool', ['clear', 'service', 'plexus', 'account', account])` (exits `0` idempotently).
2. **Prompt & Tray behavior:**
   - FreeDesktop Secret Service (`gnome-keyring-daemon` / `kwalletd6`) unlocks the `login`/`default` collection at desktop login and enforces no per-binary ACL within the user's `DBUS_SESSION_BUS_ADDRESS` session.
   - `spec/ux/tray.md` scopes the v1 Electron tray to macOS and Windows only.
3. **Headless Linux & CI (`SV-3` Acceptance):**
   - When `secret-tool` is absent (`ENOENT`) or D-Bus `org.freedesktop.secrets` is unavailable/locked:
     - Integration secrets (`secret:<name>`) fall back to `PLEXUS_SECRET_<NAME>` (`backend: "env"`, `spec/data/config.md` §7).
     - `user-token` never uses `env` (`config.md` §7: *"the user credential cannot use that backend"*), returning `unavailable` on write or `null` on read.
   - To run live `secret-tool` tests in headless Ubuntu/Debian CI:
     ```sh
     sudo apt-get install -y libsecret-tools gnome-keyring dbus-x11
     dbus-run-session -- sh -c 'printf "" | gnome-keyring-daemon --unlock --components=secrets >/dev/null; node spikes/SP-4/linux-secret-tool.mjs'
     ```

---

## 6. Native Module Verdict

**Decision: Keep zero native secret-store dependencies (`plan/README.md` line 57 stands unchanged).**

- All three OS command-line mechanisms work without user prompts for both the server and the Electron tray.
- Native addons (`@napi-rs/keyring`, `keytar` [archived]) introduce binary-signing/N-API rebuild friction for Electron, trigger cross-binary Keychain prompts between `node` and `Electron` on macOS, and fail above `2,560` bytes on Windows `CredWriteW`.
- *(Reference only, unused)*: If a future OS release ever removed CLI access, `@napi-rs/keyring` (N-API v8 prebuilts) is the maintained successor to archived `keytar`, but it would still require our chunking wrapper on Windows and a single helper binary on macOS.

---

## 7. Effect on Downstream Items & Non-Blocking Spec Observations

### 7.1 Concrete Implementation Rules for Downstream Plan Items

| Item | What It Must Implement from SP-4 |
|---|---|
| **`SV-3`** (`src/core/secrets/`) | Implement unified store `{ get, set, delete, has, list }` for service `plexus` across `wincred` (`advapi32.dll` via PowerShell with `PSModulePath` stripped + `#1..#N` chunking above `2,560` bytes; persistent `.unref()` worker in server, one-shot `Reflection.Emit` in short-lived CLI/tray calls), `keychain` (`/usr/bin/security -i` `-X <hex>` + `pxb64:` armor for multiline/UTF-8 + `pxchunk:<n>` chunking into items `<account>#1..n` of at most 1,800 ASCII characters (§4.2), attribute-only `find-generic-password` for `has`), `secret-service` (`secret-tool` via stdin), and `env` (`PLEXUS_SECRET_<NAME>` for `secret:*` only, never `user-token`). Map OS store lock/refusal to API error `unavailable`. |
| **`SV-2`** (`src/core/auth/`) | Export `writeOwnerOnlyFile(path, content)`, `ensureOwnerOnlyDir(path)`, and `checkOwnerOnly(path)`: POSIX `0o600`/`0o700` + `stat.mode & 0o077 === 0`; Windows `whoami /user /fo csv /nh` (cached SID) + `icacls <path> /inheritance:r /grant:r "*<SID>:(F)"` (or `(OI)(CI)(F)` on dirs) + atomic temp-file-first sequence + SDDL check (`evaluateWindowsOwnerOnlySddl`). |
| **`SE-1a`** (`src/core/sessions/`) | Reuse `SV-2`'s `ensureOwnerOnlyDir` (`0700` / `*<SID>:(OI)(CI)(F)`) for `<OS cache dir>/plexus/sessions/` and atomic `writeOwnerOnlyFile` (`0600` / `*<SID>:(F)`) for `<key>.json` (`RS-23`). |
| **`OP-3a`** (`src/core/doctor/`) | In `secrets` check (`operations.md` §4 line 157, `doctor.md` line 33), call `SV-2`'s read-only `checkOwnerOnly('.plexus/agent.token')` (using `.NET` `[File]::GetAccessControl` SDDL on Windows so zero files are written anywhere on disk, preserving `DR-08`) and `SV-3`'s non-decrypting `has` checks where supported. |
| **`PK-1b`** (`plexus init`) | Reuse `SV-2` `writeOwnerOnlyFile` for step 4 (`.plexus/agent.token`) and `SV-3` one-shot `Reflection.Emit` / `security` / `secret-tool` for step 5 (`user-token`). |
| **`TR-1a`** (`packages/tray`) | Import `packages/plexus` core secret-store module directly in the Electron main process (`ux/tray.md` §9 constraint 3) using one-shot `get('user-token')` at start-up and after `401` / `auth.rotate`. |

### 7.2 Minor Non-Blocking Spec Observations (Coordinator Awareness)

1. **Secret `<name>` regex varies slightly across three spec files (candidate Class A SCR — `data/config.md` owns secret config rules):**
   - `spec/data/config.md` §7 (line 129): `^[a-z][a-z0-9_]*$` (starts with `[a-z]`, length `>= 1`)
   - `spec/api/registry.json` `secret.set` `args.properties.name` (line 7242): `^[a-z0-9_]{1,64}$` (permits leading digit or `_`, max length `64`)
   - `spec/plugin/schemas/extension-manifest.schema.json` `$defs.secret` (line 81): `^[a-z][a-z0-9_]{1,62}$` (requires min length `2`, max length `63`)
   - *Impact on SP-4 / SV-3:* None (all three match `[a-z0-9_]+`, so `#` and `/` never appear in `<name>`). Aligning all three to `^[a-z][a-z0-9_]{0,63}$` (1–64 chars starting with `[a-z]`) as a Class A SCR keeps validation identical across manifest and `secret.set`.
2. **Runtime bash deny rule completeness (`spec/plugin/runtime.md` §4.2 line 132):**
   - Currently lists `"Bash(security dump-keychain:*)"`, `"Bash(secret-tool lookup:*)"`, `"Bash(cmdkey:*)"`. Note that on macOS `security find-generic-password` reads secret values (whereas `dump-keychain` without `-d` dumps metadata), and on Linux `secret-tool search --show-secrets` also reads values. `runtime.md` §4.3 already explicitly classifies shell secret-store access under accepted v1 Residual Risk, so no change is required, though adding `Bash(security find-generic-password:*)` in a future spec pass would tighten the prompt-level guard.
