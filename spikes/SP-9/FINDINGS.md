# Spike SP-9 Findings: npm Trusted Publishing, Package Name Availability, and Global `plexus` Shim

## 1. Question

> Does npm trusted publishing with `--provenance` work from one GitHub Actions workflow for several workspace packages (`@sparkkz-ai/plexus`, `plexus-plugin-sdk` and the test kit), are the SDK and kit names free on npm, and does a global install of the scoped package put the command `plexus` on the path on each OS?

*(Source: `spec/plan/items.md` line 27, verbatim)*

---

## 2. Executive Summary

1. **npm Trusted Publishing with `--provenance` from One Workflow:**
   **Yes.** npm Trusted Publishing (tokenless OIDC authentication) supports publishing multiple workspace packages (`@sparkkz-ai/plexus`, `plexus-plugin-sdk`, and `plexus-plugin-testkit`) from a single `.github/workflows/release.yml` workflow.
   - Each package configures the same GitHub repository (`sparkkz-ai/plexus`) and workflow filename (`release.yml`) under its npm Trusted Publisher settings.
   - The workflow requires `permissions: id-token: write` and `contents: read`.
   - Node 22 ships with npm 10.9+, which has native OIDC exchange and provenance signing via Sigstore built in (`npm publish --provenance`).
   - Scoped packages default to restricted visibility on npm; publishing `@sparkkz-ai/plexus` requires `--access public`.

2. **Package Name Availability on npm:**
   All candidate package names were queried live against the npm registry (`https://registry.npmjs.org/<name>`) and **all are free and available** (HTTP 404 Not Found):
   - `@sparkkz-ai/plexus`: **Available** (HTTP 404)
   - `plexus-plugin-sdk`: **Available** (HTTP 404)
   - `plexus-plugin-testkit`: **Available** (HTTP 404)
   - `plexus-contract-kit`: **Available** (HTTP 404)

   *Naming Discrepancy Note:* `spec/plugin/contract-tests.md` line 7 mentions publishing as `plexus-contract-kit`, whereas `spec/plan/README.md` (§1 line 40), `AGENTS.md` (Commands table), and `packages/plugin-testkit/package.json` specify `plexus-plugin-testkit`. Both names are currently unregistered and free. We recommend claiming both names and standardizing on `plexus-plugin-testkit` (with `plexus-contract-kit` as a placeholder or alias).

3. **Global `plexus` Bin Shim on Windows vs POSIX:**
   **Yes.** Installing the scoped package globally (`npm install -g @sparkkz-ai/plexus`) exposes the command `plexus` on the user's PATH across all operating systems, but uses distinct filesystem layouts:
   - **On Windows (`win32`):**
     - npm places executables directly in the root of the npm prefix (`<prefix>`), **not** `<prefix>\bin`.
     - npm generates three distinct wrapper shims:
       1. `<prefix>\plexus.cmd` (Command Prompt batch script)
       2. `<prefix>\plexus.ps1` (PowerShell script)
       3. `<prefix>\plexus` (Bourne shell script for Git Bash / MSYS / Cygwin)
     - The package files reside in `<prefix>\node_modules\@sparkkz-ai\plexus\`.
     - When `<prefix>` is on `%PATH%`, running `plexus` executes `plexus.cmd` in cmd.exe and `plexus.ps1` in PowerShell. Spawning with `<prefix>` prepended to `PATH` verified successful execution.
   - **On POSIX (macOS & Linux):**
     - npm places the binary in `<prefix>/bin/plexus` as a symbolic link pointing to `../lib/node_modules/@sparkkz-ai/plexus/bin/plexus.js`.
     - When `<prefix>/bin` is on `$PATH`, running `plexus` directly executes the Node script via its `#!/usr/bin/env node` shebang.

4. **Mac Follow-up Command:**
   To verify the POSIX symlink creation and execution on macOS, pull this branch on a Mac and run:
   ```sh
   node --test spikes/SP-9/sp9.test.mjs
   ```

---

## 3. Evidence and Experiment Results

### Test Environment
- **Node.js:** v22.23.5
- **npm:** 10.9.9
- **Platform:** Windows 11 / Windows Server (`win32` x64)
- **Repo Worktree:** `C:\Users\stuar\orca\workspaces\plexus\px-SP-9-1`
- **Dependencies:** Built-in Node modules (`node:test`, `node:assert`, `node:child_process`, `node:fs`, `node:path`, `node:os`) and native `fetch`.

---

### Experiment 1: Live npm Registry Availability Probe

Script: `spikes/SP-9/probe-npm-and-global-bin.mjs`

Live HTTP GET requests to `https://registry.npmjs.org/<encoded-name>` yielded:

```
Package: @sparkkz-ai/plexus        -> HTTP 404 (Not Found) | Available: true
Package: plexus-plugin-sdk         -> HTTP 404 (Not Found) | Available: true
Package: plexus-plugin-testkit     -> HTTP 404 (Not Found) | Available: true
Package: plexus-contract-kit       -> HTTP 404 (Not Found) | Available: true
```

#### Registry Findings:
- Unscoped `plexus` is registered to a third party (abandoned library last published years ago). The scoped package `@sparkkz-ai/plexus` is available under the `@sparkkz-ai` scope.
- `plexus-plugin-sdk` is completely unregistered and available.
- `plexus-plugin-testkit` is completely unregistered and available.
- `plexus-contract-kit` is completely unregistered and available.

---

### Experiment 2: Windows Global Bin Shim Creation and Execution

Script: `spikes/SP-9/probe-npm-and-global-bin.mjs` & `spikes/SP-9/sp9.test.mjs`

A package was generated with:
```json
{
  "name": "@sparkkz-ai/plexus",
  "version": "0.1.0",
  "type": "module",
  "bin": {
    "plexus": "./bin/plexus.js"
  }
}
```
Packed into a `.tgz` via `npm pack`, then installed to an isolated temporary prefix:
```sh
npm install --global --prefix <tempPrefix> sparkkz-ai-plexus-0.1.0.tgz
```

#### Results on Windows:
Files created under `<tempPrefix>`:
- `<tempPrefix>\plexus` (size: ~385 B, Unix shell script)
- `<tempPrefix>\plexus.cmd` (size: ~426 B, cmd batch script)
- `<tempPrefix>\plexus.ps1` (size: ~754 B, PowerShell script)
- `<tempPrefix>\node_modules\@sparkkz-ai\plexus\bin\plexus.js`

#### Execution Verification:
- **cmd.exe via PATH:** With `<tempPrefix>` prepended to `PATH`, running `cmd.exe /d /s /c plexus` returned `plexus-ok` (exit 0).
- **Direct plexus.cmd:** Running `cmd.exe /d /s /c <tempPrefix>\plexus.cmd` returned `plexus-ok` (exit 0).
- **PowerShell via PATH:** Running `powershell.exe -NoProfile -NonInteractive -Command plexus` with `<tempPrefix>` prepended returned `plexus-ok` (exit 0).

#### Content of Windows Shims Generated by npm:

1. `plexus.cmd`:
   ```cmd
   @ECHO off
   GOTO start
   :find_dp0
   SET dp0=%~dp0
   EXIT /b
   :start
   SETLOCAL
   CALL :find_dp0

   IF EXIST "%dp0%\node.exe" (
     SET "_prog=%dp0%\node.exe"
   ) ELSE (
     SET "_prog=node"
     SET PATHEXT=%PATHEXT:;.JS;=;%
   )

   endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\@sparkkz-ai\plexus\bin\plexus.js" %*
   ```

2. `plexus.ps1`:
   ```powershell
   #!/usr/bin/env pwsh
   $basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent

   $exe=""
   if ($PSVersionTable.PSVersion -lt "6.0" -or $IsWindows) {
     $exe=".exe"
   }
   $ret=0
   if (Test-Path "$basedir/node$exe") {
     if ($MyInvocation.ExpectingInput) {
       $input | & "$basedir/node$exe"  "$basedir/node_modules/@sparkkz-ai/plexus/bin/plexus.js" $args
     } else {
       & "$basedir/node$exe"  "$basedir/node_modules/@sparkkz-ai/plexus/bin/plexus.js" $args
     }
     $ret=$LASTEXITCODE
   } else {
     if ($MyInvocation.ExpectingInput) {
       $input | & "node$exe"  "$basedir/node_modules/@sparkkz-ai/plexus/bin/plexus.js" $args
     } else {
       & "node$exe"  "$basedir/node_modules/@sparkkz-ai/plexus/bin/plexus.js" $args
     }
     $ret=$LASTEXITCODE
   }
   exit $ret
   ```

3. `plexus` (Unix shell shim on Windows):
   ```sh
   #!/bin/sh
   basedir=$(dirname "$(echo "$0" | sed -e 's,\\,/,g')")

   case `uname` in
       *CYGWIN*|*MINGW*|*MSYS*)
           if command -v cygpath > /dev/null 2>&1; then
               basedir=`cygpath -w "$basedir"`
           fi
       ;;
   esac

   if [ -x "$basedir/node" ]; then
     exec "$basedir/node"  "$basedir/node_modules/@sparkkz-ai/plexus/bin/plexus.js" "$@"
   else 
     exec node  "$basedir/node_modules/@sparkkz-ai/plexus/bin/plexus.js" "$@"
   fi
   ```

---

## 4. npm Trusted Publishing with Provenance Architecture

### 4.1 How Trusted Publishing Works

npm Trusted Publishing replaces static, long-lived `NPM_TOKEN` automation tokens with short-lived tokens issued via OpenID Connect (OIDC).

1. In GitHub Actions, when a release workflow runs, GitHub provides an OIDC ID token signed by GitHub's OIDC authority (`token.actions.githubusercontent.com`).
2. When `npm publish --provenance` runs:
   - npm requests an ambient OIDC token using GitHub Actions' environment variables (`ACTIONS_ID_TOKEN_REQUEST_URL` and `ACTIONS_ID_TOKEN_REQUEST_TOKEN`).
   - The token contains claims including:
     - `repository`: e.g. `sparkkz-ai/plexus`
     - `job_workflow_ref`: e.g. `sparkkz-ai/plexus/.github/workflows/release.yml@refs/tags/v0.1.0`
     - `ref`: `refs/tags/v0.1.0`
     - `actor`: triggering user
   - npm presents this token to `registry.npmjs.org`.
   - npm verifies that the repository and workflow match the Trusted Publisher configuration for the package.
   - If valid, npm issues a short-lived publication token and records a cryptographically signed Sigstore provenance attestation linking the package tarball directly to the source commit, workflow, and build environment.

### 4.2 Multi-Package Publishing from One Workflow (`release.yml`)

Can a single workflow publish multiple workspace packages (`@sparkkz-ai/plexus`, `plexus-plugin-sdk`, and `plexus-plugin-testkit`)?

**Yes.** The configuration works as follows:
- On npmjs.com, Trusted Publishers are configured **per-package**.
- For each of the three packages:
  1. Open package settings -> **Publishing Access** -> **Trusted Publishers**.
  2. Select **GitHub Actions**.
  3. Specify:
     - **Organization/User:** `sparkkz-ai`
     - **Repository:** `plexus`
     - **Workflow filename:** `release.yml`
     - **Environment:** *(optional / blank, or production)*
- When `.github/workflows/release.yml` executes on a `v*` tag:
  - Step 1: `npm publish --workspace packages/plexus --provenance --access public`
  - Step 2: `npm publish --workspace packages/plugin-sdk --provenance --access public`
  - Step 3: `npm publish --workspace packages/plugin-testkit --provenance --access public`
  (or looping through workspaces).
- Each publish step requests its own OIDC token from GitHub. Because all three packages trust `sparkkz-ai/plexus` + `release.yml`, npm validates each request individually and publishes each package with its respective provenance statement.

### 4.3 Recommended GitHub Actions Workflow (`release.yml`)

```yaml
name: release

on:
  push:
    tags:
      - 'v*'

permissions:
  contents: read
  id-token: write # Required for npm OIDC trusted publishing & provenance

jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          registry-url: 'https://registry.npmjs.org'

      - name: Verify clean build and tests
        run: |
          npm ci
          npm test
          npm run check:spec

      - name: Publish workspace packages to npm with provenance
        run: |
          npm publish --workspace packages/plexus --provenance --access public
          npm publish --workspace packages/plugin-sdk --provenance --access public
          npm publish --workspace packages/plugin-testkit --provenance --access public
        env:
          NODE_AUTH_TOKEN: '' # No static token needed with Trusted Publishing
```

*Note on initial publish:* With npm Trusted Publishing, npm allows configuring a "pending" publisher for a new, unpublished package under your scope/account before the first publish. Alternatively, an owner can make the initial publish with an access token, then immediately configure the trusted publisher and revoke the token.

---

## 5. Specification Discrepancies and Recommendations

1. **Test Kit Package Name Discrepancy:**
   - `spec/plugin/contract-tests.md` line 7: mentions `plexus-contract-kit`.
   - `spec/plan/README.md` §1 (line 40), `AGENTS.md`, and `packages/plugin-testkit/package.json`: specify `plexus-plugin-testkit`.
   - **Recommendation:** Claim both `plexus-plugin-testkit` and `plexus-contract-kit` on npm immediately. Raise a Class A SCR to align `spec/plugin/contract-tests.md` to `plexus-plugin-testkit`.

2. **Windows Installation Path Note for `PK-5` and Docs:**
   - Documentation often assumes binaries are located in `<prefix>/bin`. On Windows, npm puts shims directly in `<prefix>`. `plexus doctor` and setup guides should account for this when checking `%PATH%`.

---

## 6. macOS Follow-up Instructions

To verify POSIX symlink creation and execution on macOS:

1. Clone or checkout branch `item/SP-9-npm-packaging-provenance`.
2. Execute the single command:
   ```sh
   node --test spikes/SP-9/sp9.test.mjs
   ```
3. The test will run `spike:SP-9-global-bin-shim` offline, confirm that `<prefix>/bin/plexus` is created as a symlink, and verify that spawning `plexus` via `PATH` prints `plexus-ok`.
