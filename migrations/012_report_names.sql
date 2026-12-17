-- 012: names for the cost report (GET /v1/reports, Dec 2026).
-- frac_studio_users: the display name behind each user id, sent by the uiproxy and saved on the user's next request
-- (middleware/remember-user.ts). Named with a prefix because the database is shared with other services.
-- jobs.target_label: "ANM · Bihar", written when a FRAC is deleted, so its AI cost can still be named in the report.
CREATE TABLE IF NOT EXISTS frac_studio_users (
  id            TEXT PRIMARY KEY,
  name          TEXT        NOT NULL,
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS target_label TEXT;
CREATE INDEX IF NOT EXISTS jobs_created_idx ON jobs (created_at);
