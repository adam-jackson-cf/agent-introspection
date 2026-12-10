PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT UNIQUE,
  source_role TEXT NOT NULL CHECK (source_role IN ('browser-qa', 'data-qa')),
  category TEXT NOT NULL CHECK (
    category IN (
      'runtime-error',
      'interaction-bug',
      'layout-visual',
      'data-inconsistency',
      'missing-data',
      'facts-health',
      'surface-gap'
    )
  ),
  severity TEXT NOT NULL CHECK (severity IN ('P0', 'P1', 'P2', 'P3')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (
    status IN (
      'open',
      'triaged',
      'in-progress',
      'fixed',
      'verified',
      'wont-fix',
      'duplicate'
    )
  ),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  route_or_surface TEXT NOT NULL DEFAULT '',
  scope_params TEXT NOT NULL DEFAULT '',
  repro_steps TEXT NOT NULL DEFAULT '',
  expected TEXT NOT NULL DEFAULT '',
  observed TEXT NOT NULL DEFAULT '',
  evidence_paths TEXT NOT NULL DEFAULT '[]',
  suspected_files TEXT NOT NULL DEFAULT '[]',
  resolution_note TEXT NOT NULL DEFAULT '',
  fix_commit TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS issue_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  actor TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_issues_status ON issues(status);
CREATE INDEX IF NOT EXISTS idx_issues_source_role ON issues(source_role);
CREATE INDEX IF NOT EXISTS idx_issues_severity ON issues(severity);
CREATE INDEX IF NOT EXISTS idx_issue_events_issue_id ON issue_events(issue_id);
