// Child process for recovery.test.js: commits batch 1 through the module,
// opens a write transaction for batch 2, reports READY and waits to be killed.
import { openStateDb } from "../../../../../src/core/store/state/index.js";
import { createClock, createIdGenerator } from "../../../../helpers/index.js";

const dbPath = process.argv[2];
const clock = createClock("2027-03-03T08:00:00.000Z");
const idGenerator = createIdGenerator({ clock, seed: 1000 });
const state = openStateDb({ dbPath, clock, idGenerator });
const insert =
  "INSERT INTO reminders (id, due_at, text, created_at, created_by) VALUES (?, ?, ?, ?, ?)";

await state.writeTransaction((/** @type {any} */ tx) => {
  for (let i = 0; i < 10; i++) {
    tx.db
      .prepare(insert)
      .run(tx.nextId(), tx.nowMs, `batch1-${i}`, tx.nowMs, "user");
  }
});

state.writeTransaction(async (/** @type {any} */ tx) => {
  for (let i = 0; i < 10; i++) {
    tx.db
      .prepare(insert)
      .run(tx.nextId(), tx.nowMs, `batch2-${i}`, tx.nowMs, "user");
  }
  process.stdout.write("READY\n");
  await new Promise(() => {
    setInterval(() => {}, 1000);
  });
});
