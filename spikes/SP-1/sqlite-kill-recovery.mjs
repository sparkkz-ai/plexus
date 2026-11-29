// spikes/SP-1/sqlite-kill-recovery.mjs
// Experiment 2: Process kill recovery in node:sqlite WAL mode.
// Tests uncommitted rollback and committed survival across abrupt child.kill().

import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';

// If run with '--child', execute the child writer workload
if (process.argv[2] === '--child') {
  const mode = process.argv[3];
  const dbPath = process.argv[4];

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');

  if (mode === 'mid_tx') {
    db.exec('BEGIN IMMEDIATE;');
    const stmt = db.prepare('INSERT INTO batches (batch_num, item_num, status) VALUES (?, ?, ?);');
    for (let i = 1; i <= 10; i++) {
      stmt.run(2, i, 'uncommitted_batch_2');
    }
    // Signal parent that we are in mid-transaction with uncommitted writes in WAL
    process.stdout.write('CHILD:MID_TX_READY\n');
    // Stall indefinitely until parent kills us
    setInterval(() => {}, 1000);
  } else if (mode === 'after_commit') {
    db.exec('BEGIN IMMEDIATE;');
    const stmt = db.prepare('INSERT INTO batches (batch_num, item_num, status) VALUES (?, ?, ?);');
    for (let i = 1; i <= 10; i++) {
      stmt.run(4, i, 'committed_batch_4');
    }
    db.exec('COMMIT;');
    // Signal parent that transaction has committed, then stall
    process.stdout.write('CHILD:COMMITTED\n');
    setInterval(() => {}, 1000);
  }
} else {
  // Main parent test runner
  async function run() {
    console.log('=== Experiment 2: SQLite WAL Kill & Crash Recovery ===');
    console.log(`Node.js: ${process.version}, Platform: ${process.platform} (${os.release()})`);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'px-sp1-kill-'));
    const dbPath = path.join(tmpDir, 'recovery.db');
    const selfScript = path.resolve(process.argv[1]);

    try {
      // Step 1: Initialize database with WAL pragmas & base data
      console.log('\n1. Initializing database with WAL settings and baseline data...');
      let db = new DatabaseSync(dbPath);
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA synchronous = NORMAL;');
      db.exec('PRAGMA foreign_keys = ON;');
      db.exec('PRAGMA busy_timeout = 5000;');
      db.exec('PRAGMA user_version = 42;');

      db.exec(`
        CREATE TABLE batches (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          batch_num INTEGER NOT NULL,
          item_num INTEGER NOT NULL,
          status TEXT NOT NULL
        ) STRICT;
      `);

      db.exec('BEGIN IMMEDIATE;');
      const initStmt = db.prepare('INSERT INTO batches (batch_num, item_num, status) VALUES (?, ?, ?);');
      for (let i = 1; i <= 10; i++) {
        initStmt.run(1, i, 'committed_batch_1');
      }
      db.exec('COMMIT;');
      db.close();
      console.log('   Baseline Batch 1 inserted (10 rows), user_version=42, db closed.');

      // Step 2: Test Scenario A — Kill child mid-transaction (uncommitted)
      console.log('\n2. Scenario A: Spawning child writer and killing mid-transaction...');
      await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [selfScript, '--child', 'mid_tx', dbPath], {
          stdio: ['ignore', 'pipe', 'inherit']
        });

        child.stdout.on('data', chunk => {
          const text = chunk.toString();
          if (text.includes('CHILD:MID_TX_READY')) {
            console.log('   Received CHILD:MID_TX_READY. Forcefully killing child process (child.kill())...');
            child.kill();
          }
        });

        child.on('exit', (code, signal) => {
          console.log(`   Child terminated (exit code: ${code}, signal: ${signal}).`);
          resolve();
        });

        child.on('error', reject);
      });

      // Verify Scenario A recovery
      console.log('\n3. Verifying database recovery after mid-transaction kill:');
      db = new DatabaseSync(dbPath);
      const integrityA = db.prepare('PRAGMA integrity_check;').get().integrity_check;
      const versionA = db.prepare('PRAGMA user_version;').get().user_version;
      const batch1RowsA = db.prepare('SELECT COUNT(*) as count FROM batches WHERE batch_num = 1;').get().count;
      const batch2RowsA = db.prepare('SELECT COUNT(*) as count FROM batches WHERE batch_num = 2;').get().count;

      console.log(`   - PRAGMA integrity_check: ${integrityA}`);
      console.log(`   - PRAGMA user_version:    ${versionA}`);
      console.log(`   - Batch 1 rows:           ${batch1RowsA} (expected: 10)`);
      console.log(`   - Batch 2 rows (killed):   ${batch2RowsA} (expected: 0 - cleanly rolled back)`);

      assert.equal(integrityA, 'ok', 'Database integrity check must return "ok"');
      assert.equal(versionA, 42, 'user_version must remain 42');
      assert.equal(batch1RowsA, 10, 'Pre-crash committed batch 1 must be intact');
      assert.equal(batch2RowsA, 0, 'Uncommitted batch 2 must be cleanly rolled back');

      // Parent writes Batch 3 to prove database remains fully writable
      console.log('\n4. Verifying database is writable after crash recovery:');
      db.exec('BEGIN IMMEDIATE;');
      const stmt3 = db.prepare('INSERT INTO batches (batch_num, item_num, status) VALUES (?, ?, ?);');
      for (let i = 1; i <= 10; i++) {
        stmt3.run(3, i, 'committed_batch_3');
      }
      db.exec('COMMIT;');
      const batch3Rows = db.prepare('SELECT COUNT(*) as count FROM batches WHERE batch_num = 3;').get().count;
      console.log(`   - Batch 3 rows: ${batch3Rows} (successfully written and committed)`);
      assert.equal(batch3Rows, 10, 'Batch 3 must be successfully committed');
      db.close();

      // Step 3: Test Scenario B — Kill child immediately after commit
      console.log('\n5. Scenario B: Spawning child writer and killing immediately after COMMIT...');
      await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [selfScript, '--child', 'after_commit', dbPath], {
          stdio: ['ignore', 'pipe', 'inherit']
        });

        child.stdout.on('data', chunk => {
          const text = chunk.toString();
          if (text.includes('CHILD:COMMITTED')) {
            console.log('   Received CHILD:COMMITTED. Forcefully killing child process (child.kill())...');
            child.kill();
          }
        });

        child.on('exit', (code, signal) => {
          console.log(`   Child terminated (exit code: ${code}, signal: ${signal}).`);
          resolve();
        });

        child.on('error', reject);
      });

      // Verify Scenario B recovery
      console.log('\n6. Verifying database recovery after post-commit kill:');
      db = new DatabaseSync(dbPath);
      const integrityB = db.prepare('PRAGMA integrity_check;').get().integrity_check;
      const versionB = db.prepare('PRAGMA user_version;').get().user_version;
      const batch4Rows = db.prepare('SELECT COUNT(*) as count FROM batches WHERE batch_num = 4;').get().count;
      const totalRows = db.prepare('SELECT COUNT(*) as count FROM batches;').get().count;

      console.log(`   - PRAGMA integrity_check: ${integrityB}`);
      console.log(`   - PRAGMA user_version:    ${versionB}`);
      console.log(`   - Batch 4 rows (survived): ${batch4Rows} (expected: 10)`);
      console.log(`   - Total rows in database:  ${totalRows} (expected: 30 = batches 1, 3, 4)`);

      assert.equal(integrityB, 'ok', 'Database integrity check must return "ok"');
      assert.equal(versionB, 42, 'user_version must remain 42');
      assert.equal(batch4Rows, 10, 'Committed batch 4 must survive process termination');
      assert.equal(totalRows, 30, 'Total rows must be exactly 30');

      // Checkpoint WAL and clean shutdown
      console.log('\n7. Verifying WAL checkpointing on recovered database:');
      const checkpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE);').get();
      console.log(`   - PRAGMA wal_checkpoint(TRUNCATE): busy=${checkpoint.busy}, log=${checkpoint.log}, checkpointed=${checkpoint.checkpointed}`);
      db.close();

      console.log('\n=== Experiment 2 Result: PASS ===');
      console.log('Killed mid-transaction transactions rolled back cleanly; committed transactions survived; database integrity remained "ok".');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }

  run().catch(err => {
    console.error('Experiment 2 failed:', err);
    process.exit(1);
  });
}
