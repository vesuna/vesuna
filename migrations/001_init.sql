CREATE TABLE workspaces (
  id text PRIMARY KEY,
  name text NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE TABLE members (
  workspace_id text NOT NULL REFERENCES workspaces(id),
  actor_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'operator')),
  PRIMARY KEY (workspace_id, actor_id)
);

CREATE TABLE jobs (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id),
  client_ref text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('sandbox')),
  currency text NOT NULL CHECK (currency = 'USD'),
  limit_micros bigint NOT NULL CHECK (limit_micros >= 0),
  policy_version integer NOT NULL DEFAULT 1,
  deadline timestamptz,
  approved_providers text[] NOT NULL,
  allowed_tools text[] NOT NULL,
  data_class text NOT NULL,
  operator_id text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'frozen', 'canceled')),
  status_reason text,
  client_fee_micros bigint CHECK (client_fee_micros >= 0),
  created_at timestamptz NOT NULL
);

CREATE TABLE operations (
  id text PRIMARY KEY,
  job_id text NOT NULL REFERENCES jobs(id),
  workspace_id text NOT NULL REFERENCES workspaces(id),
  client_key text NOT NULL,
  fingerprint text NOT NULL,
  label text NOT NULL,
  provider text NOT NULL,
  tool text NOT NULL,
  quote_max_micros bigint NOT NULL CHECK (quote_max_micros > 0),
  quote_expires_at timestamptz NOT NULL,
  reserved_micros bigint NOT NULL CHECK (reserved_micros >= 0),
  confirmed_micros bigint CHECK (confirmed_micros >= 0),
  released_micros bigint NOT NULL DEFAULT 0 CHECK (released_micros >= 0),
  provider_request_id text,
  state text NOT NULL CHECK (state IN ('denied', 'reserved', 'dispatching', 'unknown', 'settled', 'released')),
  reason text,
  policy_version integer NOT NULL,
  dispatch_attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (job_id, client_key)
);

CREATE TABLE amendments (
  id text PRIMARY KEY,
  job_id text NOT NULL REFERENCES jobs(id),
  workspace_id text NOT NULL REFERENCES workspaces(id),
  requested_by text NOT NULL,
  requested_limit_micros bigint NOT NULL CHECK (requested_limit_micros >= 0),
  policy_version integer NOT NULL,
  expires_at timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('pending', 'approved', 'rejected', 'expired')),
  decided_by text,
  created_at timestamptz NOT NULL,
  decided_at timestamptz
);

CREATE TABLE events (
  seq bigserial PRIMARY KEY,
  job_id text NOT NULL REFERENCES jobs(id),
  workspace_id text NOT NULL REFERENCES workspaces(id),
  operation_id text,
  type text NOT NULL,
  actor_id text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE INDEX events_job_seq ON events (job_id, seq);

CREATE FUNCTION events_are_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'events are append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER events_no_rewrite
  BEFORE UPDATE OR DELETE ON events
  FOR EACH ROW EXECUTE FUNCTION events_are_append_only();

CREATE TRIGGER events_no_truncate
  BEFORE TRUNCATE ON events
  FOR EACH STATEMENT EXECUTE FUNCTION events_are_append_only();
