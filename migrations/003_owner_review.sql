-- A sandbox row is either a one-shot replay or an owner-review job that keeps changing after it is created.
ALTER TABLE sandbox_runs ADD COLUMN kind text NOT NULL DEFAULT 'replay' CHECK (kind IN ('replay', 'owner_review'));

-- Fixture choices made when an owner-review job starts: question, output and whether the simulated price change is on.
ALTER TABLE sandbox_runs ADD COLUMN meta jsonb;
