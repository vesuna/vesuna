ALTER TABLE jobs ADD COLUMN policy_id text;

-- Only a hash is stored. The token itself is shown once, when it is issued.
CREATE TABLE api_tokens (
  token_hash text PRIMARY KEY,
  workspace_id text NOT NULL,
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL,
  revoked_at timestamptz,
  FOREIGN KEY (workspace_id, actor_id) REFERENCES members (workspace_id, actor_id)
);

CREATE TABLE sandbox_sessions (
  session_hash text PRIMARY KEY,
  csrf_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);

-- Index of anonymous replays. Deleting a session removes its rows here, which makes its statements unreachable.
CREATE TABLE sandbox_runs (
  session_hash text NOT NULL REFERENCES sandbox_sessions (session_hash) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  fingerprint text NOT NULL,
  job_id text UNIQUE,
  workspace_id text,
  response jsonb,
  dispatches jsonb,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (session_hash, idempotency_key)
);

CREATE INDEX operations_awaiting_outcome ON operations (updated_at) WHERE state IN ('dispatching', 'unknown');
