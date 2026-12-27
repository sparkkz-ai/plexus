-- Plexus state database: .plexus/state.db, format_version 1.
-- Applied by migration step 0001-initial. Table meanings: state.md.
--
-- Conventions
--   * Every table is STRICT.
--   * Times are INTEGER milliseconds since the Unix epoch, UTC (column suffix _at, or ts).
--   * Ids are 26-character ULIDs (TEXT) unless stated.
--   * JSON is TEXT checked with json_valid().
--   * rev is the row revision for optimistic concurrency: 1 on insert, +1 on every update.
--   * No foreign keys point at sessions or jobs, so retention can delete old rows freely.
--
-- Connection settings, applied by the server on every open (not persisted except journal_mode):
--   PRAGMA journal_mode = WAL;
--   PRAGMA synchronous = NORMAL;
--   PRAGMA foreign_keys = ON;
--   PRAGMA busy_timeout = 5000;
--   PRAGMA wal_autocheckpoint = 1000;
-- The server is the only connection that writes. Backup uses VACUUM INTO.

PRAGMA journal_mode = WAL;

CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;
-- Keys: created_at, last_backup_at, last_backup_dir, last_size_report (JSON), watch:<project> (JSON).

CREATE TABLE sessions (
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
  report_to             TEXT NOT NULL CHECK (report_to IN ('user','role:orchestrator') OR report_to GLOB 'role:job_orchestrator:?*' OR report_to GLOB 'session:?*'), -- mailbox for news about this session
  credential           TEXT NOT NULL CHECK (credential IN ('agent','reviewer')),
  token_sha256          TEXT NOT NULL UNIQUE CHECK (length(token_sha256) = 64), -- SHA-256 of the session-bound token; the token is never stored
  reviewer              TEXT,
  action_id             TEXT,
  keep_open             INTEGER NOT NULL DEFAULT 0 CHECK (keep_open IN (0,1)),
  state                 TEXT NOT NULL CHECK (state IN ('starting','live','ended','lost')),
  created_at            INTEGER NOT NULL,
  started_at            INTEGER,
  done_at               INTEGER,                  -- when the session reported done
  ended_at              INTEGER,
  last_seen_at          INTEGER,
  end_reason            TEXT,
  rev                   INTEGER NOT NULL DEFAULT 1,
  CHECK ((credential = 'reviewer') = (role = 'reviewer')),
  CHECK (role <> 'reviewer' OR (reviewer IS NOT NULL AND action_id IS NOT NULL)),
  CHECK (role <> 'worker' OR (job IS NOT NULL AND run IS NOT NULL)),
  CHECK (role NOT IN ('job_orchestrator','quick') OR job IS NOT NULL),
  CHECK ((state IN ('ended')) = (ended_at IS NOT NULL))
) STRICT;
CREATE INDEX sessions_by_job   ON sessions (job, state);
CREATE INDEX sessions_by_state ON sessions (state);

CREATE TABLE role_leases (
  role        TEXT PRIMARY KEY,            -- 'orchestrator' or 'job_orchestrator:<job-id>'
  session     TEXT NOT NULL,
  acquired_at INTEGER NOT NULL,
  previous    TEXT,                        -- session that held it before
  rev         INTEGER NOT NULL DEFAULT 1,
  CHECK (role = 'orchestrator' OR role GLOB 'job_orchestrator:?*')
) STRICT;

CREATE TABLE messages (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  id           TEXT NOT NULL UNIQUE CHECK (length(id) = 26),
  mailbox      TEXT NOT NULL,              -- 'user' | 'role:orchestrator' | 'role:job_orchestrator:<job>' | 'session:<id>'
  kind         TEXT NOT NULL CHECK (kind IN ('chat','request','question','answer','notice','worker_done')),
  from_actor   TEXT NOT NULL,              -- set by the server from the caller's credential
  job          TEXT,                       -- entity the message is about
  run          TEXT,
  action_id    TEXT,
  session      TEXT,
  subject      TEXT,
  body         TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 65536),
  data         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(data)),
  reply_to     TEXT,                       -- id of the question or request answered
  created_at   INTEGER NOT NULL,
  resolved_at  INTEGER,                    -- requests only: set when an answer with reply_to = id arrives
  CHECK (mailbox IN ('user','role:orchestrator') OR mailbox GLOB 'role:job_orchestrator:?*' OR mailbox GLOB 'session:?*'),
  CHECK (kind <> 'answer' OR reply_to IS NOT NULL),
  CHECK (kind = 'request' OR resolved_at IS NULL)
) STRICT;
-- A message has no delivery state: it is acknowledged when seq <= acks.acked_seq for its mailbox.
CREATE INDEX messages_by_mailbox ON messages (mailbox, seq);
CREATE INDEX messages_requests   ON messages (job) WHERE kind = 'request' AND resolved_at IS NULL;
CREATE INDEX messages_replies    ON messages (reply_to) WHERE reply_to IS NOT NULL;

CREATE TABLE acks (
  mailbox    TEXT PRIMARY KEY,             -- same values as messages.mailbox
  acked_seq  INTEGER NOT NULL DEFAULT 0,   -- every message with seq <= acked_seq is acknowledged; only moves forward
  acked_at   INTEGER,
  acked_by   TEXT
) STRICT;

-- One row per wake attempt. Overdue (unacknowledged past delivery.overdue_after) is computed, not stored.
CREATE TABLE deliveries (
  message_id TEXT NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  attempt    INTEGER NOT NULL CHECK (attempt >= 1),
  channel    TEXT NOT NULL CHECK (channel IN ('host_send','dashboard','tray')),
  at         INTEGER NOT NULL,
  outcome    TEXT NOT NULL CHECK (outcome IN ('ok','failed','unsupported')),
  error      TEXT,
  next_at    INTEGER,
  PRIMARY KEY (message_id, attempt)
) STRICT;
CREATE INDEX deliveries_due ON deliveries (next_at) WHERE next_at IS NOT NULL;

CREATE TABLE intake_items (
  id            TEXT PRIMARY KEY CHECK (length(id) = 26),
  key           TEXT NOT NULL UNIQUE,      -- '<source-id>|<item key>'
  source        TEXT NOT NULL,             -- scheduler entry id of the producing source
  integration   TEXT,                      -- integration name, null for agent-run sources
  kind          TEXT NOT NULL,             -- e.g. review_request, assigned_issue, mention
  title         TEXT NOT NULL CHECK (length(title) <= 300),
  url           TEXT,
  body          TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 65536),
  author        TEXT,
  refs          TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(refs)),
  status        TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','accepted','dismissed')),
  job           TEXT,
  in_set        INTEGER NOT NULL DEFAULT 1 CHECK (in_set IN (0,1)),
  sets          TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(sets)),
  first_seen_at INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL,
  changed_at    INTEGER NOT NULL,
  status_at     INTEGER NOT NULL,
  ext           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(ext)),
  rev           INTEGER NOT NULL DEFAULT 1,
  CHECK ((status = 'accepted') = (job IS NOT NULL))
) STRICT;
CREATE INDEX intake_open ON intake_items (status, in_set, changed_at);

CREATE TABLE intake_events (
  seq     INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL REFERENCES intake_items (id) ON DELETE CASCADE,
  at      INTEGER NOT NULL,
  type    TEXT NOT NULL CHECK (type IN ('seen','changed','left_set','returned','accepted','dismissed','restored')),
  actor   TEXT NOT NULL,
  data    TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(data))
) STRICT;
CREATE INDEX intake_events_by_item ON intake_events (item_id, seq);

CREATE TABLE cursors (
  source     TEXT PRIMARY KEY,             -- scheduler entry id
  cursor     TEXT,                         -- opaque to the core
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE actions (
  id               TEXT PRIMARY KEY CHECK (length(id) = 26),
  job              TEXT,
  integration      TEXT NOT NULL,
  action           TEXT NOT NULL,
  target           TEXT NOT NULL CHECK (json_valid(target)),
  content          TEXT NOT NULL CHECK (json_valid(content) AND length(content) <= 262144),
  summary          TEXT NOT NULL CHECK (length(summary) <= 200),
  state            TEXT NOT NULL CHECK (state IN ('draft','submitted','sending','sent','failed','rejected','discarded')),
  policy           TEXT CHECK (policy IN ('ask','review','auto')),   -- resolved at submit
  awaiting         TEXT CHECK (awaiting IN ('user','reviewer')),     -- who a submitted action waits for
  chat_approval    INTEGER NOT NULL DEFAULT 0 CHECK (chat_approval IN (0,1)),
  reviewer         TEXT,
  content_sha256   TEXT NOT NULL CHECK (length(content_sha256) = 64),
  drafted_by       TEXT NOT NULL,          -- actor
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  submitted_at     INTEGER,
  sent_at          INTEGER,
  approval         TEXT CHECK (approval IS NULL OR json_valid(approval)),
  rejection        TEXT CHECK (rejection IS NULL OR json_valid(rejection)),
  result           TEXT CHECK (result IS NULL OR json_valid(result)),
  error            TEXT CHECK (error IS NULL OR json_valid(error)),
  attempts         INTEGER NOT NULL DEFAULT 0,
  review_session   TEXT,
  review_deadline_at INTEGER,
  snapshot_path    TEXT NOT NULL,          -- 'actions/<yyyy-mm>/<id>.md'
  rev              INTEGER NOT NULL DEFAULT 1,
  CHECK (state IN ('draft','discarded') OR submitted_at IS NOT NULL),
  CHECK (state <> 'sent' OR (approval IS NOT NULL AND sent_at IS NOT NULL)),  -- auto writes approval {by: policy, via: auto}
  CHECK (policy <> 'review' OR reviewer IS NOT NULL),
  CHECK ((state = 'submitted') = (awaiting IS NOT NULL))
) STRICT;
CREATE INDEX actions_open   ON actions (state) WHERE state IN ('draft','submitted','sending','failed');
CREATE INDEX actions_by_job ON actions (job, created_at);

CREATE TABLE actions_log (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  action_id  TEXT NOT NULL REFERENCES actions (id),
  at         INTEGER NOT NULL,
  from_state TEXT,
  to_state   TEXT NOT NULL,
  actor      TEXT NOT NULL,
  data       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(data))
) STRICT;
CREATE INDEX actions_log_by_action ON actions_log (action_id, seq);
-- actions_log is append-only: the server never issues UPDATE or DELETE on it.
CREATE TRIGGER actions_log_no_update BEFORE UPDATE ON actions_log BEGIN SELECT RAISE(ABORT, 'actions_log is append-only'); END;
CREATE TRIGGER actions_log_no_delete BEFORE DELETE ON actions_log BEGIN SELECT RAISE(ABORT, 'actions_log is append-only'); END;

CREATE TABLE events (
  seq      INTEGER PRIMARY KEY AUTOINCREMENT, -- global revision: the SSE revision number is MAX(seq)
  id       TEXT NOT NULL UNIQUE CHECK (length(id) = 26),
  ts       INTEGER NOT NULL,
  type     TEXT NOT NULL,
  actor    TEXT NOT NULL,
  job      TEXT,
  run      TEXT,
  session  TEXT,
  data     TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(data)),
  rendered INTEGER NOT NULL DEFAULT 0 CHECK (rendered IN (0,1))
) STRICT;
CREATE INDEX events_by_job      ON events (job, seq);
CREATE INDEX events_by_type     ON events (type, seq);
CREATE INDEX events_by_ts       ON events (ts);
CREATE INDEX events_unrendered  ON events (seq) WHERE rendered = 0;

CREATE TABLE schedules (
  id               TEXT PRIMARY KEY,       -- 'core:<name>', 'poll:<plugin-id>', 'source:<package-id>/<name>'
  owner            TEXT NOT NULL,          -- 'core', plugin id or package id
  kind             TEXT NOT NULL CHECK (kind IN ('core','poll','source')),
  interval_s       INTEGER CHECK (interval_s IS NULL OR interval_s >= 60),
  cron             TEXT,
  working_hours    INTEGER NOT NULL DEFAULT 0 CHECK (working_hours IN (0,1)),
  enabled          INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  running_since    INTEGER,                -- non-null while a run holds the entry's lock
  last_started_at  INTEGER,
  last_ended_at    INTEGER,
  last_exit        TEXT CHECK (last_exit IN ('ok','failed','timeout','skipped')),
  last_reason      TEXT,                   -- e.g. 'overlap', 'outside_hours', 'interrupted'
  last_duration_ms INTEGER,
  last_error       TEXT,
  next_due_at      INTEGER,
  CHECK ((interval_s IS NULL) <> (cron IS NULL))
) STRICT;

CREATE TABLE reminders (
  id         TEXT PRIMARY KEY CHECK (length(id) = 26),
  job        TEXT,
  due_at     INTEGER NOT NULL,
  text       TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 500),
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  done_at    INTEGER,
  rev        INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX reminders_due ON reminders (due_at) WHERE done_at IS NULL;

CREATE TABLE ref_cache (
  key        TEXT PRIMARY KEY,             -- '<system>:<kind>:<id>'
  system     TEXT NOT NULL,
  kind       TEXT NOT NULL,
  ref_id     TEXT NOT NULL,
  title      TEXT,
  state      TEXT,
  url        TEXT,
  parent     TEXT,
  attention  TEXT,
  detail     TEXT CHECK (detail IS NULL OR json_valid(detail)),  -- integration extras, JSON object
  fetched_at INTEGER NOT NULL,
  error      TEXT
) STRICT;

-- The server's own records about each plugin. Plugins never read or write this table.
CREATE TABLE plugin_state (
  plugin     TEXT NOT NULL,                -- plugin id
  key        TEXT NOT NULL,
  value      TEXT NOT NULL CHECK (json_valid(value)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (plugin, key)
) STRICT;

CREATE TABLE worktrees (
  path           TEXT PRIMARY KEY,         -- absolute, normalised
  repo           TEXT NOT NULL,            -- absolute path of the main repository
  branch         TEXT NOT NULL,
  base           TEXT,                     -- branch it was created from
  root           TEXT NOT NULL,            -- the known worktree root it lies under
  created_by_job TEXT NOT NULL,
  created_by_run TEXT,
  created_at     INTEGER NOT NULL,
  removed_at     INTEGER
) STRICT;

CREATE TABLE browser_sessions (
  id_sha256    TEXT PRIMARY KEY CHECK (length(id_sha256) = 64),  -- SHA-256 of the plexus_session cookie value
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  user_agent   TEXT
) STRICT;

CREATE TABLE proposals (
  id          TEXT PRIMARY KEY CHECK (length(id) = 26),
  job         TEXT NOT NULL,
  run         TEXT,                         -- null for a coordinator without a run
  name        TEXT NOT NULL,                -- folder name under work/proposals/ (or notes/proposals/)
  path        TEXT NOT NULL UNIQUE,         -- 'jobs/<job>/runs/<run>/work/proposals/<name>' or 'jobs/<job>/notes/proposals/<name>'
  session     TEXT NOT NULL,                -- proposing session
  reason      TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 300),
  tier        TEXT NOT NULL CHECK (tier IN ('protected','custom')),
  files       TEXT NOT NULL CHECK (json_valid(files) AND json_array_length(files) >= 1),
                                            -- [{path, sha256, base_sha256}]; path relative to the config folder;
                                            -- base_sha256 null for a new file
  state       TEXT NOT NULL CHECK (state IN ('proposed','applied','rejected')),
  created_at  INTEGER NOT NULL,
  decided_at  INTEGER,
  decision    TEXT CHECK (decision IS NULL OR json_valid(decision)),
                                            -- {by: user|policy, via: dashboard|tray|auto, note?}
  commit_id   TEXT,                         -- config repository commit when applied
  rev         INTEGER NOT NULL DEFAULT 1,
  CHECK ((state = 'proposed') = (decided_at IS NULL)),
  CHECK ((state = 'proposed') = (decision IS NULL)),
  CHECK (state <> 'applied' OR tier = 'custom' OR json_extract(decision, '$.by') = 'user')
) STRICT;
CREATE INDEX proposals_open ON proposals (state) WHERE state = 'proposed';

CREATE TABLE watch_cache (
  project   TEXT NOT NULL,                  -- job id of the project that watches the ref
  ref       TEXT NOT NULL,                  -- '<system>:<kind>:<id>'
  info      TEXT NOT NULL CHECK (json_valid(info)),  -- the refInfo `refs.watch` returned, JSON object
  seen_at   INTEGER NOT NULL,               -- time of the refresh that stored the row
  PRIMARY KEY (project, ref)
) STRICT;

PRAGMA user_version = 4;
