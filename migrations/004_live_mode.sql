-- A job is either a sandbox job on test doubles or a live job on a real provider. The mode is fixed at creation
-- and repeated on every statement row, so the two can never be mixed up in an export.
ALTER TABLE jobs DROP CONSTRAINT jobs_mode_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_mode_check CHECK (mode IN ('sandbox', 'live'));
