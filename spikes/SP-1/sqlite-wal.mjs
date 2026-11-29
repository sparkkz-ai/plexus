// spikes/SP-1/sqlite-wal.mjs
// Experiment 1: node:sqlite WAL mode pragmas, read-back verification, and concurrent readers while writer commits.

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import assert from 'node:assert/strict';

if (!isMainThread) {
  // Worker reader logic
  const { dbPath, workerId, durationMs } = workerData;
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');
  
  let readCount = 0;
  let uncommittedSeen = 0;
  let busyErrors = 0;
  const valuesSeen = new Set();
  
  const startTime = Date.now();
  while (Date.now() - startTime < durationMs) {
    try {
      const row = db.prepare("SELECT val FROM state WHERE key = 'counter';").get();
      if (row) {
        valuesSeen.add(row.val);
        if (typeof row.val === 'string' && row.val.includes('uncommitted')) {
          uncommittedSeen++;
        }
      }
      readCount++;
    } catch (err) {
      if (err.message && err.message.includes('busy')) {
        busyErrors++;
      } else {
        throw err;
      }
    }
  }
  
  db.close();
  parentPort.postMessage({ workerId, readCount, uncommittedSeen, busyErrors, valuesSeen: Array.from(valuesSeen) });
  process.exit(0);
}

// Main thread logic
async function run() {
  console.log('=== Experiment 1: SQLite WAL Mode & Concurrency ===');
  console.log(`Node.js: ${process.version}, Platform: ${process.platform} (${os.release()})`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'px-sp1-wal-'));
  const dbPath = path.join(tmpDir, 'state.db');

  try {
    const db = new DatabaseSync(dbPath);

    // 1. Apply spec/data/state.md §1 pragmas
    console.log('\n1. Applying pragmas from spec/data/state.md §1...');
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA wal_autocheckpoint = 1000;');
    db.exec('PRAGMA user_version = 1;');

    // 2. Read back and verify all pragmas
    console.log('2. Verifying read-back of pragmas:');
    const journalMode = db.prepare('PRAGMA journal_mode;').get().journal_mode;
    const synchronous = db.prepare('PRAGMA synchronous;').get().synchronous;
    const foreignKeys = db.prepare('PRAGMA foreign_keys;').get().foreign_keys;
    const busyTimeout = db.prepare('PRAGMA busy_timeout;').get().timeout;
    const autocheckpoint = db.prepare('PRAGMA wal_autocheckpoint;').get().wal_autocheckpoint;
    const userVersion = db.prepare('PRAGMA user_version;').get().user_version;

    console.log(`   - journal_mode:        ${journalMode} (expected: wal)`);
    console.log(`   - synchronous:         ${synchronous} (expected: 1 [NORMAL])`);
    console.log(`   - foreign_keys:        ${foreignKeys} (expected: 1 [ON])`);
    console.log(`   - busy_timeout:        ${busyTimeout} ms (expected: 5000)`);
    console.log(`   - wal_autocheckpoint:  ${autocheckpoint} pages (expected: 1000)`);
    console.log(`   - user_version:        ${userVersion} (expected: 1)`);

    assert.equal(journalMode.toLowerCase(), 'wal', 'journal_mode must be wal');
    assert.equal(synchronous, 1, 'synchronous must be 1 (NORMAL)');
    assert.equal(foreignKeys, 1, 'foreign_keys must be 1 (ON)');
    assert.equal(busyTimeout, 5000, 'busy_timeout must be 5000');
    assert.equal(autocheckpoint, 1000, 'wal_autocheckpoint must be 1000');
    assert.equal(userVersion, 1, 'user_version must be 1');

    // Create table & initial data
    db.exec('CREATE TABLE state (key TEXT PRIMARY KEY, val TEXT) STRICT;');
    db.exec("INSERT INTO state (key, val) VALUES ('counter', 'val_0');");

    // Check WAL files created
    console.log('\n3. Checking SQLite auxiliary files:');
    const files = fs.readdirSync(tmpDir);
    console.log('   Files in db dir:', files.join(', '));
    assert.ok(files.includes('state.db'), 'state.db exists');
    assert.ok(files.some(f => f.includes('state.db-wal')), 'state.db-wal exists in WAL mode');

    // 4. Test concurrent readers while writer holds transaction
    console.log('\n4. Testing concurrent readers while writer holds an active transaction...');
    
    // Spawn 3 reader workers that read continuously for 1000ms
    const durationMs = 1200;
    const numWorkers = 3;
    const workerPromises = [];
    for (let i = 0; i < numWorkers; i++) {
      workerPromises.push(new Promise((resolve, reject) => {
        const w = new Worker(new URL(import.meta.url), {
          workerData: { dbPath, workerId: i + 1, durationMs }
        });
        w.on('message', resolve);
        w.on('error', reject);
        w.on('exit', code => {
          if (code !== 0) reject(new Error(`Worker ${i+1} exited with code ${code}`));
        });
      }));
    }

    // Let workers start reading
    await new Promise(r => setTimeout(r, 100));

    // Writer performs 5 sequential write transactions with pauses
    for (let step = 1; step <= 5; step++) {
      db.exec('BEGIN IMMEDIATE;');
      db.exec(`UPDATE state SET val = 'val_${step}_uncommitted' WHERE key = 'counter';`);
      // Hold transaction open for 100ms
      await new Promise(r => setTimeout(r, 100));
      db.exec(`UPDATE state SET val = 'val_${step}_committed' WHERE key = 'counter';`);
      db.exec('COMMIT;');
      await new Promise(r => setTimeout(r, 50));
    }

    // Await reader results
    const workerResults = await Promise.all(workerPromises);
    
    console.log('\n5. Reader worker results:');
    let totalReads = 0;
    let totalUncommittedSeen = 0;
    let totalBusy = 0;
    for (const res of workerResults) {
      console.log(`   Worker ${res.workerId}: ${res.readCount} reads, uncommitted seen: ${res.uncommittedSeen}, busy errors: ${res.busyErrors}`);
      console.log(`     Values observed: [${res.valuesSeen.join(', ')}]`);
      totalReads += res.readCount;
      totalUncommittedSeen += res.uncommittedSeen;
      totalBusy += res.busyErrors;
    }

    assert.ok(totalReads > 100, `Expected > 100 total reads, got ${totalReads}`);
    assert.equal(totalUncommittedSeen, 0, 'Readers must NEVER observe uncommitted data');
    assert.equal(totalBusy, 0, 'Readers must NEVER receive SQLITE_BUSY in WAL mode');

    console.log('\n=== Experiment 1 Result: PASS ===');
    console.log(`All pragmas verified, ${totalReads} concurrent reads served without blocking writer, 0 SQLITE_BUSY, 0 uncommitted reads.`);

    db.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

run().catch(err => {
  console.error('Experiment 1 failed:', err);
  process.exit(1);
});
