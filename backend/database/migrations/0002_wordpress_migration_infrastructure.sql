CREATE TABLE migration_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_sql_sha256 TEXT NOT NULL
    CHECK (source_sql_sha256 ~ '^[0-9a-f]{64}$'),
  parser_version TEXT NOT NULL,
  importer_version TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  execution_mode TEXT NOT NULL
    CHECK (execution_mode IN ('dry_run', 'import')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  run_status TEXT NOT NULL DEFAULT 'running'
    CHECK (run_status IN ('running', 'succeeded', 'failed', 'verification_failed', 'rolled_back')),
  counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  validation_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  CHECK (completed_at IS NULL OR completed_at >= started_at)
);

CREATE INDEX migration_runs_started_at_idx ON migration_runs (started_at DESC);
CREATE INDEX migration_runs_status_idx ON migration_runs (run_status, started_at DESC);

CREATE TABLE wordpress_source_map (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_system TEXT NOT NULL DEFAULT 'wordpress',
  source_table TEXT NOT NULL,
  source_primary_key TEXT NOT NULL,
  source_object_type TEXT,
  target_table TEXT,
  target_id UUID,
  source_row_sha256 TEXT NOT NULL
    CHECK (source_row_sha256 ~ '^[0-9a-f]{64}$'),
  import_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (import_status IN ('pending', 'imported', 'archived', 'excluded', 'failed')),
  migration_run_id UUID REFERENCES migration_runs(id) ON DELETE RESTRICT,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_system, source_table, source_primary_key),
  CHECK (
    (target_table IS NULL AND target_id IS NULL)
    OR (target_table IS NOT NULL AND target_id IS NOT NULL)
  )
);

CREATE INDEX wordpress_source_map_target_idx
  ON wordpress_source_map (target_table, target_id)
  WHERE target_id IS NOT NULL;
CREATE INDEX wordpress_source_map_run_status_idx
  ON wordpress_source_map (migration_run_id, import_status);
CREATE INDEX wordpress_source_map_object_idx
  ON wordpress_source_map (source_object_type, source_primary_key);

CREATE TABLE migration_errors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  migration_run_id UUID NOT NULL REFERENCES migration_runs(id) ON DELETE RESTRICT,
  source_table TEXT NOT NULL,
  source_primary_key TEXT NOT NULL,
  error_code TEXT NOT NULL,
  error_message TEXT NOT NULL,
  retryable BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX migration_errors_run_idx ON migration_errors (migration_run_id, created_at);
CREATE INDEX migration_errors_source_idx
  ON migration_errors (source_table, source_primary_key);

ALTER TABLE wordpress_metadata
  ADD COLUMN source_table TEXT,
  ADD COLUMN source_primary_key TEXT;

CREATE UNIQUE INDEX wordpress_metadata_source_identity_unique
  ON wordpress_metadata (source_table, source_primary_key)
  WHERE source_table IS NOT NULL AND source_primary_key IS NOT NULL;
