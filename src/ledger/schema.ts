/**
 * Schema versions in order, in SQLite's dialect. Amounts are integer microdollars. Dates are ISO 8601 text in UTC,
 * which sorts in time order. Lists and JSON documents are JSON text.
 */
export const MIGRATIONS: string[] = [
  `
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'operator')),
  PRIMARY KEY (workspace_id, actor_id)
);

-- A job is either a simulated job on test doubles or a live job on a real provider. The mode is fixed at creation
-- and repeated on every statement row, so the two can never be mixed up in an export.
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  client_ref TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('sandbox', 'live')),
  currency TEXT NOT NULL CHECK (currency = 'USD'),
  limit_micros INTEGER NOT NULL CHECK (limit_micros >= 0),
  policy_version INTEGER NOT NULL DEFAULT 1,
  deadline TEXT,
  approved_providers TEXT NOT NULL,
  allowed_tools TEXT NOT NULL,
  data_class TEXT NOT NULL,
  operator_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'frozen', 'canceled')),
  status_reason TEXT,
  client_fee_micros INTEGER CHECK (client_fee_micros >= 0),
  created_at TEXT NOT NULL,
  policy_id TEXT
);

CREATE TABLE operations (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  client_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  label TEXT NOT NULL,
  provider TEXT NOT NULL,
  tool TEXT NOT NULL,
  quote_max_micros INTEGER NOT NULL CHECK (quote_max_micros > 0),
  quote_expires_at TEXT NOT NULL,
  reserved_micros INTEGER NOT NULL CHECK (reserved_micros >= 0),
  confirmed_micros INTEGER CHECK (confirmed_micros >= 0),
  released_micros INTEGER NOT NULL DEFAULT 0 CHECK (released_micros >= 0),
  provider_request_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('denied', 'reserved', 'dispatching', 'unknown', 'settled', 'released')),
  reason TEXT,
  policy_version INTEGER NOT NULL,
  dispatch_attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (job_id, client_key)
);

CREATE INDEX operations_awaiting_outcome ON operations (updated_at) WHERE state IN ('dispatching', 'unknown');

CREATE TABLE amendments (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  requested_by TEXT NOT NULL,
  requested_limit_micros INTEGER NOT NULL CHECK (requested_limit_micros >= 0),
  policy_version INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'rejected', 'expired')),
  decided_by TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  operation_id TEXT,
  type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX events_job_seq ON events (job_id, seq);

CREATE TRIGGER events_no_update BEFORE UPDATE ON events
BEGIN
  SELECT RAISE(ABORT, 'events are append-only');
END;

CREATE TRIGGER events_no_delete BEFORE DELETE ON events
BEGIN
  SELECT RAISE(ABORT, 'events are append-only');
END;

-- Only a hash is stored. The token itself is shown once, when it is issued.
CREATE TABLE api_tokens (
  token_hash TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY (workspace_id, actor_id) REFERENCES members (workspace_id, actor_id)
);

CREATE TABLE sandbox_sessions (
  session_hash TEXT PRIMARY KEY,
  csrf_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- Index of anonymous replays. Deleting a session removes its rows here, which makes its statements unreachable.
-- A row is either a one-shot replay or an owner-review job that keeps changing after it is created.
-- meta holds the fixture choices made when an owner-review job starts.
CREATE TABLE sandbox_runs (
  session_hash TEXT NOT NULL REFERENCES sandbox_sessions (session_hash) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  job_id TEXT UNIQUE,
  workspace_id TEXT,
  response TEXT,
  dispatches TEXT,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'replay' CHECK (kind IN ('replay', 'owner_review')),
  meta TEXT,
  PRIMARY KEY (session_hash, idempotency_key)
);
`,
  // Version 2 is additive, and it can be run again if a start is interrupted halfway.
  `
-- One row per accepted sign-up, kept for 24 hours. address_key is a keyed hash of the address, never the address.
CREATE TABLE IF NOT EXISTS signups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  address_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS signups_address ON signups (address_key, created_at);

CREATE TABLE IF NOT EXISTS settings (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- What stays after a workspace is deleted: its id, the time, who asked and how many rows went. No name, no content.
CREATE TABLE IF NOT EXISTS workspace_deletions (
  workspace_id TEXT PRIMARY KEY,
  deleted_at TEXT NOT NULL,
  deleted_by TEXT NOT NULL,
  jobs INTEGER NOT NULL,
  operations INTEGER NOT NULL,
  events INTEGER NOT NULL
);

-- Journal rows still cannot be deleted one by one. They go only with their whole workspace, after its deletion is recorded.
DROP TRIGGER IF EXISTS events_no_delete;

CREATE TRIGGER events_no_delete BEFORE DELETE ON events
WHEN NOT EXISTS (SELECT 1 FROM workspace_deletions d WHERE d.workspace_id = OLD.workspace_id)
BEGIN
  SELECT RAISE(ABORT, 'events are append-only');
END;
`,
  // Version 3 is additive and can be run again. None of its tables is referenced by an earlier table, so the code of
  // version 2 runs on this schema unchanged.
  `
-- One row per sign-in text handed out. It is removed when it is used or ten minutes later.
CREATE TABLE IF NOT EXISTS wallet_challenges (
  nonce TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  message TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- Only a hash of the session cookie is stored.
CREATE TABLE IF NOT EXISTS wallet_sessions (
  session_hash TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- Which account may act as owner of which workspace. address is lowercase. Rows go with their workspace.
CREATE TABLE IF NOT EXISTS wallet_links (
  address TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (address, workspace_id)
);

CREATE INDEX IF NOT EXISTS wallet_links_workspace ON wallet_links (workspace_id);
`,
];
