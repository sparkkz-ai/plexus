// spikes/SP-1/atomic-write-windows.mjs
// Experiment 3: Windows atomic file writes (temp -> fsync -> close -> rename).
// Evaluates baseline overwrite, open handles, non-delete handles, and retry backoff.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

// Helper: atomic write following spec/data/documents.md §7
async function atomicWrite(targetPath, content, retryOptions = null) {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const rand = crypto.randomBytes(4).toString('hex');
  const tmpPath = path.join(dir, `.${base}.plexus-tmp-${rand}`);

  // 1. Write to temporary file with fsync
  const handle = await fs.promises.open(tmpPath, 'w');
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync(); // fsync
  } finally {
    await handle.close();
  }

  // 2. Rename over target, optionally with retry backoff
  if (!retryOptions) {
    try {
      await fs.promises.rename(tmpPath, targetPath);
    } catch (err) {
      try { await fs.promises.unlink(tmpPath); } catch {}
      throw err;
    }
    return { attempts: 1, elapsedMs: 0, errors: [] };
  }

  const { maxTries = 5, initialDelayMs = 50, backoffMultiplier = 2 } = retryOptions;
  let delay = initialDelayMs;
  let attempts = 0;
  const startTime = Date.now();
  const errors = [];

  for (attempts = 1; attempts <= maxTries; attempts++) {
    try {
      await fs.promises.rename(tmpPath, targetPath);
      return { attempts, elapsedMs: Date.now() - startTime, errors };
    } catch (err) {
      errors.push({ attempt: attempts, code: err.code, message: err.message });
      if (['EPERM', 'EBUSY', 'EACCES'].includes(err.code) && attempts < maxTries) {
        await new Promise(r => setTimeout(r, delay));
        delay = Math.round(delay * backoffMultiplier);
      } else {
        try { await fs.promises.unlink(tmpPath); } catch {}
        throw Object.assign(err, { attempts, elapsedMs: Date.now() - startTime, errors });
      }
    }
  }
}

// Child mode for holding open handle via Node
if (process.argv[2] === '--hold-node') {
  const targetPath = process.argv[3];
  let fd = null;
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    const lines = chunk.trim().split(/\r?\n/);
    for (const line of lines) {
      if (line.startsWith('OPEN')) {
        fd = fs.openSync(targetPath, 'r');
        process.stdout.write('NODE_OPENED\n');
      } else if (line.startsWith('CLOSE')) {
        if (fd !== null) {
          fs.closeSync(fd);
          fd = null;
        }
        process.stdout.write('NODE_CLOSED\n');
      } else if (line === 'EXIT') {
        if (fd !== null) {
          try { fs.closeSync(fd); } catch {}
        }
        process.exit(0);
      }
    }
  });
  process.stdout.write('NODE_READY\n');
} else {
  // Main runner
  async function run() {
    console.log('=== Experiment 3: Windows Atomic File Writes & File Locking ===');
    console.log(`Node.js: ${process.version}, Platform: ${process.platform} (${os.release()})`);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'px-sp1-atomic-'));
    const selfScript = path.resolve(process.argv[1]);

    try {
      // -------------------------------------------------------------
      // Condition (a): Normal overwrite baseline (500 rapid iterations)
      // -------------------------------------------------------------
      console.log('\n--- Condition (a): Normal Overwrite Baseline (500 iterations) ---');
      const baselineFile = path.join(tmpDir, 'baseline.txt');
      await fs.promises.writeFile(baselineFile, 'init\n', 'utf8');

      let baselineErrors = 0;
      const errorCodes = {};
      const t0 = Date.now();
      const iterations = 500;

      for (let i = 1; i <= iterations; i++) {
        try {
          await atomicWrite(baselineFile, `iteration_${i}\n`);
        } catch (err) {
          baselineErrors++;
          errorCodes[err.code] = (errorCodes[err.code] || 0) + 1;
        }
      }
      const baselineTimeMs = Date.now() - t0;
      const finalContent = await fs.promises.readFile(baselineFile, 'utf8');

      console.log(`   Completed: ${iterations} rapid atomic overwrites`);
      console.log(`   Total time: ${baselineTimeMs} ms (avg ${(baselineTimeMs / iterations).toFixed(2)} ms/op)`);
      console.log(`   Transient errors without retries: ${baselineErrors}`);
      console.log(`   Final file content: ${finalContent.trim()}`);
      assert.equal(baselineErrors, 0, 'Baseline overwrites on unheld files should have 0 errors');
      assert.equal(finalContent.trim(), `iteration_${iterations}`);

      // -------------------------------------------------------------
      // Condition (b): Another process holds target open via Node fs.open
      // -------------------------------------------------------------
      console.log('\n--- Condition (b): Competing Handle via Node fs.open ---');
      const targetB = path.join(tmpDir, 'target_b.txt');
      await fs.promises.writeFile(targetB, 'target_b_initial\n', 'utf8');

      const nodeHolder = spawn(process.execPath, [selfScript, '--hold-node', targetB], {
        stdio: ['pipe', 'pipe', 'inherit']
      });

      // Wait for child ready
      await new Promise(resolve => {
        const onData = chunk => {
          if (chunk.toString().includes('NODE_READY')) {
            nodeHolder.stdout.off('data', onData);
            resolve();
          }
        };
        nodeHolder.stdout.on('data', onData);
      });

      // Tell child to open handle
      await new Promise(resolve => {
        const onData = chunk => {
          if (chunk.toString().includes('NODE_OPENED')) {
            nodeHolder.stdout.off('data', onData);
            resolve();
          }
        };
        nodeHolder.stdout.on('data', onData);
        nodeHolder.stdin.write('OPEN\n');
      });

      console.log('   Target file held open with Node fs.open (FILE_SHARE_READ|WRITE|DELETE).');
      let conditionBErr = null;
      try {
        await atomicWrite(targetB, 'target_b_overwritten\n');
      } catch (err) {
        conditionBErr = err;
      }

      console.log(`   Atomic write result while handle open: ${conditionBErr ? 'FAILED' : 'SUCCEEDED'}`);
      if (conditionBErr) {
        console.log(`   Error code: ${conditionBErr.code}`);
        console.log(`   Message:    ${conditionBErr.message}`);
      }

      // Close handle
      await new Promise(resolve => {
        const onData = chunk => {
          if (chunk.toString().includes('NODE_CLOSED')) {
            nodeHolder.stdout.off('data', onData);
            resolve();
          }
        };
        nodeHolder.stdout.on('data', onData);
        nodeHolder.stdin.write('CLOSE\n');
      });
      console.log('   Node handle closed.');

      const afterCloseRes = await atomicWrite(targetB, 'target_b_overwritten\n');
      const targetBContent = await fs.promises.readFile(targetB, 'utf8');
      console.log(`   Atomic write after handle close: SUCCEEDED (attempts: ${afterCloseRes.attempts})`);
      console.log(`   Content: ${targetBContent.trim()}`);

      nodeHolder.stdin.write('EXIT\n');
      await new Promise(resolve => nodeHolder.on('exit', resolve));

      assert.ok(conditionBErr, 'Atomic write must fail on Windows when destination file is open in another process');
      assert.equal(conditionBErr.code, 'EPERM', 'Error code must be EPERM');
      assert.equal(targetBContent.trim(), 'target_b_overwritten');

      // -------------------------------------------------------------
      // Condition (c): Competing non-delete-shared Windows handle (PowerShell)
      // -------------------------------------------------------------
      console.log('\n--- Condition (c): Competing Non-Delete-Shared Handle (PowerShell) ---');
      const targetC = path.join(tmpDir, 'target_c.txt');
      await fs.promises.writeFile(targetC, 'target_c_initial\n', 'utf8');

      // Write PowerShell helper script
      const psHelper = path.join(tmpDir, 'ps_lock.ps1');
      const psScriptContent = `
param([string]$FilePath)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::WriteLine("PS_READY")
[Console]::Out.Flush()
$reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput())
$stream = $null

while ($true) {
    $line = $reader.ReadLine()
    if ($null -eq $line -or $line -eq 'EXIT') {
        if ($stream -ne $null) { $stream.Close(); $stream = $null }
        break
    }
    if ($line -eq 'OPEN') {
        $stream = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
        [Console]::WriteLine("PS_LOCKED")
        [Console]::Out.Flush()
    } elseif ($line -eq 'CLOSE') {
        if ($stream -ne $null) { $stream.Close(); $stream = $null }
        [Console]::WriteLine("PS_UNLOCKED")
        [Console]::Out.Flush()
    } elseif ($line.StartsWith('LOCK ')) {
        $ms = [int]($line.Substring(5))
        $tempStream = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
        [Console]::WriteLine("PS_TIMED_LOCKED")
        [Console]::Out.Flush()
        Start-Sleep -Milliseconds $ms
        $tempStream.Close()
        [Console]::WriteLine("PS_TIMED_UNLOCKED")
        [Console]::Out.Flush()
    }
}
`;
      await fs.promises.writeFile(psHelper, psScriptContent, 'utf8');

      const psProc = spawn('powershell.exe', [
        '-NoProfile',
        '-ExecutionPolicy', 'Bypass',
        '-File', psHelper,
        targetC
      ], {
        stdio: ['pipe', 'pipe', 'inherit']
      });

      await new Promise(resolve => {
        const onData = chunk => {
          if (chunk.toString().includes('PS_READY')) {
            psProc.stdout.off('data', onData);
            resolve();
          }
        };
        psProc.stdout.on('data', onData);
      });

      // Request open non-delete lock
      await new Promise(resolve => {
        const onData = chunk => {
          if (chunk.toString().includes('PS_LOCKED')) {
            psProc.stdout.off('data', onData);
            resolve();
          }
        };
        psProc.stdout.on('data', onData);
        psProc.stdin.write('OPEN\n');
      });

      console.log('   Target file held open with FileShare.Read (simulating scanner/editor lock).');
      let conditionCErr = null;
      try {
        await atomicWrite(targetC, 'target_c_overwritten\n');
      } catch (err) {
        conditionCErr = err;
      }

      console.log(`   Atomic write result while handle open: ${conditionCErr ? 'FAILED' : 'SUCCEEDED'}`);
      if (conditionCErr) {
        console.log(`   Error code: ${conditionCErr.code}`);
        console.log(`   Message:    ${conditionCErr.message}`);
      }

      // Release handle
      await new Promise(resolve => {
        const onData = chunk => {
          if (chunk.toString().includes('PS_UNLOCKED')) {
            psProc.stdout.off('data', onData);
            resolve();
          }
        };
        psProc.stdout.on('data', onData);
        psProc.stdin.write('CLOSE\n');
      });
      console.log('   PowerShell non-delete handle released.');

      const afterPsCloseRes = await atomicWrite(targetC, 'target_c_overwritten\n');
      const targetCContent = await fs.promises.readFile(targetC, 'utf8');
      console.log(`   Atomic write after release: SUCCEEDED (attempts: ${afterPsCloseRes.attempts})`);

      assert.ok(conditionCErr, 'Atomic write must fail on Windows when destination has exclusive/non-delete share');
      assert.equal(conditionCErr.code, 'EPERM', 'Error code must be EPERM');
      assert.equal(targetCContent.trim(), 'target_c_overwritten');

      // -------------------------------------------------------------
      // Condition (d): Retry recovery under transient locks (10-150 ms)
      // -------------------------------------------------------------
      console.log('\n--- Condition (d): Retry Recovery Under Transient Locks (10-150 ms) ---');
      const lockDurations = [10, 30, 50, 100, 150];

      // Compare candidate retry configurations:
      // Strategy 1: Interim §7.2 (5 tries, 50ms doubling: 50, 100, 200, 400ms -> max cumulative wait 750ms)
      // Strategy 2: Low-latency (6 tries, 25ms doubling: 25, 50, 100, 200, 400ms -> max cumulative wait 775ms)
      const configs = [
        { name: 'Interim §7.2 (5 tries, 50ms doubling)', maxTries: 5, initialDelayMs: 50, backoffMultiplier: 2 },
        { name: 'Low-latency (6 tries, 25ms doubling)', maxTries: 6, initialDelayMs: 25, backoffMultiplier: 2 }
      ];

      for (const cfg of configs) {
        console.log(`\n   Evaluating strategy: ${cfg.name}`);
        for (const holdMs of lockDurations) {
          // Listen for lock and unlock signals from psProc
          let onUnlockedPromiseResolve = null;
          const onUnlockedPromise = new Promise(r => { onUnlockedPromiseResolve = r; });

          const lockListener = chunk => {
            const str = chunk.toString();
            if (str.includes('PS_TIMED_UNLOCKED')) {
              if (onUnlockedPromiseResolve) onUnlockedPromiseResolve();
            }
          };
          psProc.stdout.on('data', lockListener);

          // Await confirmation that lock is held
          const onLockedPromise = new Promise(resolve => {
            const onLockedData = chunk => {
              if (chunk.toString().includes('PS_TIMED_LOCKED')) {
                psProc.stdout.off('data', onLockedData);
                resolve();
              }
            };
            psProc.stdout.on('data', onLockedData);
          });

          // Instruct psProc to acquire lock for holdMs
          psProc.stdin.write(`LOCK ${holdMs}\n`);
          await onLockedPromise;

          // Attempt atomic write with retry backoff
          const res = await atomicWrite(targetC, `updated_${holdMs}ms_${cfg.initialDelayMs}\n`, cfg);
          await onUnlockedPromise;
          psProc.stdout.off('data', lockListener);

          const readBack = await fs.promises.readFile(targetC, 'utf8');
          const errorSummary = res.errors.map(e => `${e.code}@try#${e.attempt}`).join(', ') || 'none';
          console.log(`     Lock ${holdMs.toString().padStart(3)} ms -> Attempts: ${res.attempts}, Elapsed: ${res.elapsedMs.toString().padStart(3)} ms, Errors caught: [${errorSummary}], Success: ${readBack.trim() === `updated_${holdMs}ms_${cfg.initialDelayMs}`}`);
          assert.equal(readBack.trim(), `updated_${holdMs}ms_${cfg.initialDelayMs}`);
        }
      }

      // Shutdown PowerShell helper
      psProc.stdin.write('EXIT\n');
      await new Promise(resolve => psProc.on('exit', resolve));

      console.log('\n=== Experiment 3 Result: PASS ===');
      console.log('Baseline 500 overwrites succeeded with 0 errors.');
      console.log('Rename over open handles consistently triggers EPERM on Windows.');
      console.log('Retry backoff reliably recovers from transient locks up to 150ms.');

    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }

  run().catch(err => {
    console.error('Experiment 3 failed:', err);
    process.exit(1);
  });
}
