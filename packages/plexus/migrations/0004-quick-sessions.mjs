// Step 0004-quick-sessions: lets `sessions.role` be `quick`. SQLite cannot
// change a CHECK, so the table is made again with its rows. Idempotent: a
// database whose table knows the role is unchanged.

const TABLE = `CREATE TABLE sessions (
  id                    TEXT PRIMARY KEY CHECK (length(id) = 26),
  role                  TEXT NOT NULL CHECK (role IN ('orchestrator','job_orchestrator','worker','poll','quick','reviewer')),
  job                   TEXT,
  run                   TEXT,
  name                  TEXT NOT NULL,
  host                  TEXT NOT NULL,
  runtime               TEXT NOT NULL,
  host_ref              TEXT CHECK (host_ref IS NULL OR json_valid(host_ref)),
  cwd                   TEXT,
  tier                  TEXT CHECK (tier IN ('cheap','default','deep')),
  model                 TEXT,
  parent                TEXT,
  report_to             TEXT NOT NULL CHECK (report_to IN ('user','role:orchestrator') OR report_to GLOB 'role:job_orchestrator:?*' OR report_to GLOB 'session:?*'),
  credential           TEXT NOT NULL CHECK (credential IN ('agent','reviewer')),
  token_sha256          TEXT NOT NULL UNIQUE CHECK (length(token_sha256) = 64),
  reviewer              TEXT,
  action_id             TEXT,
  keep_open             INTEGER NOT NULL DEFAULT 0 CHECK (keep_open IN (0,1)),
  state                 TEXT NOT NULL CHECK (state IN ('starting','live','ended','lost')),
  created_at            INTEGER NOT NULL,
  started_at            INTEGER,
  done_at               INTEGER,
  ended_at              INTEGER,
  last_seen_at          INTEGER,
  end_reason            TEXT,
  rev                   INTEGER NOT NULL DEFAULT 1,
  CHECK ((credential = 'reviewer') = (role = 'reviewer')),
  CHECK (role <> 'reviewer' OR (reviewer IS NOT NULL AND action_id IS NOT NULL)),
  CHECK (role <> 'worker' OR (job IS NOT NULL AND run IS NOT NULL)),
  CHECK (role NOT IN ('job_orchestrator','quick') OR job IS NOT NULL),
  CHECK ((state IN ('ended')) = (ended_at IS NOT NULL))
) STRICT`;

const INDEXES = [
  "CREATE INDEX sessions_by_job   ON sessions (job, state)",
  "CREATE INDEX sessions_by_state ON sessions (state)",
];

export default {
  id: "0004-quick-sessions",
  from: 3,
  to: 4,
  describe: "Allow quick sessions in the sessions table",

  /** @param {import("../src/core/migrations/index.js").StepContext} ctx */
  async apply({ dryRun, db }) {
    /** @type {import("../src/core/migrations/index.js").Change[]} */
    const changes = [];
    const table = /** @type {{ sql: string } | undefined} */ (
      db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sessions'",
        )
        .get()
    );
    if (table && !table.sql.includes("'quick'")) {
      changes.push({
        target: "table:sessions",
        op: "ddl",
        detail: "Allow role quick",
      });
      if (!dryRun) {
        const columns = db
          .prepare("PRAGMA table_info(sessions)")
          .all()
          .map((c) => c.name)
          .join(", ");
        // The rowid orders sessions that started in the same millisecond.
        db.exec("ALTER TABLE sessions RENAME TO sessions_before_quick");
        db.exec(TABLE);
        db.exec(
          `INSERT INTO sessions (rowid, ${columns})
           SELECT rowid, ${columns} FROM sessions_before_quick`,
        );
        db.exec("DROP TABLE sessions_before_quick");
        for (const sql of INDEXES) db.exec(sql);
      }
    }
    return { changes };
  },
};
