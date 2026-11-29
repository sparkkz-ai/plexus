import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  openStateDb,
  stateDbPath,
} from "../../../../src/core/store/state/index.js";
import {
  createClock,
  createIdGenerator,
  createTempFolders,
} from "../../../helpers/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(__dirname, "fixtures", "killed-writer.js");

test("data:DS-4-recovery-01 a writer killed inside a transaction leaves a sound database", async (t) => {
  const folders = await createTempFolders(t);
  const dbPath = stateDbPath(folders.dataDir);

  const child = spawn(process.execPath, [FIXTURE, dbPath], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => {
    stderr += d;
  });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  await new Promise((resolve, reject) => {
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
      if (out.includes("READY")) resolve(undefined);
    });
    child.on("exit", (code) =>
      reject(new Error(`child exited early (${code}): ${stderr}`)),
    );
  });
  child.kill();
  await exited;

  const clock = createClock("2027-03-03T09:00:00.000Z");
  const state = openStateDb({
    dbPath,
    clock,
    idGenerator: createIdGenerator({ clock, seed: 5000 }),
  });
  try {
    const integrity = /** @type {any} */ (
      state.db.prepare("PRAGMA integrity_check").get()
    );
    assert.equal(integrity.integrity_check, "ok");
    assert.equal(state.readPragmas().user_version, 1);
    /** @param {string} prefix */
    const count = (prefix) =>
      /** @type {any} */ (
        state.db
          .prepare("SELECT count(*) AS n FROM reminders WHERE text LIKE ?")
          .get(`${prefix}%`)
      ).n;
    assert.equal(count("batch1-"), 10);
    assert.equal(count("batch2-"), 0);

    await state.writeTransaction((/** @type {any} */ tx) => {
      for (let i = 0; i < 10; i++) {
        tx.db
          .prepare(
            "INSERT INTO reminders (id, due_at, text, created_at, created_by) VALUES (?, ?, ?, ?, ?)",
          )
          .run(tx.nextId(), tx.nowMs, `batch3-${i}`, tx.nowMs, "user");
      }
    });
    assert.equal(count("batch3-"), 10);
  } finally {
    await state.close();
  }
});
