-- Phase 1 Supabase Auth Migration: Identity Mapping, BFF Session Vault, Fencing & Sync State
-- Strictly additive & non-destructive: preserves all existing users, password hashes, authors, media, articles, roles & WordPress data.

-- Preflight 1: Fail safely if duplicate case-insensitive emails exist, and verify exact users_email_lower_unique catalog definition
DO $$
DECLARE
  v_index_oid OID;
  v_table_oid OID;
  v_is_unique BOOLEAN;
  v_is_valid BOOLEAN;
  v_indpred PG_NODE_TREE;
  v_amname NAME;
  v_indexdef TEXT;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM users
    GROUP BY lower(email)
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Preflight failed: duplicate case-insensitive emails exist in users';
  END IF;

  v_table_oid := to_regclass(format('%I.users', current_schema()))::oid;

  SELECT
    c.oid,
    i.indisunique,
    i.indisvalid,
    i.indpred,
    am.amname,
    pg_get_indexdef(c.oid)
  INTO
    v_index_oid,
    v_is_unique,
    v_is_valid,
    v_indpred,
    v_amname,
    v_indexdef
  FROM pg_class AS c
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  JOIN pg_index AS i ON i.indexrelid = c.oid
  JOIN pg_am AS am ON am.oid = c.relam
  WHERE n.nspname = current_schema()
    AND c.relname = 'users_email_lower_unique'
    AND c.relkind = 'i';

  IF v_index_oid IS NOT NULL THEN
    IF v_table_oid IS NULL
      OR NOT EXISTS (
        SELECT 1
        FROM pg_index AS i2
        WHERE i2.indexrelid = v_index_oid
          AND i2.indrelid = v_table_oid
          AND i2.indnatts = 1
      )
      OR NOT v_is_unique
      OR NOT v_is_valid
      OR v_indpred IS NOT NULL
      OR v_amname <> 'btree'
      OR v_indexdef !~* 'USING btree \(lower\(email\)\)$'
    THEN
      RAISE EXCEPTION 'Preflight failed: existing users_email_lower_unique index definition is invalid: %', COALESCE(v_indexdef, 'UNKNOWN');
    END IF;
  ELSE
    CREATE UNIQUE INDEX users_email_lower_unique
      ON users (lower(email));
  END IF;
END $$;

-- Additive Supabase identity mapping, gradual password_hash transition, and sync state (NO cross-database FK to auth.users)
ALTER TABLE users
  ALTER COLUMN password_hash DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS supabase_user_id UUID,
  ADD COLUMN IF NOT EXISTS auth_provider TEXT NOT NULL DEFAULT 'local'
    CHECK (auth_provider IN ('local', 'supabase')),
  ADD COLUMN IF NOT EXISTS supabase_sync_status TEXT NOT NULL DEFAULT 'synced'
    CHECK (supabase_sync_status IN ('synced', 'ban_pending', 'unban_pending', 'failed')),
  ADD COLUMN IF NOT EXISTS supabase_sync_attempts INTEGER NOT NULL DEFAULT 0
    CHECK (supabase_sync_attempts >= 0),
  ADD COLUMN IF NOT EXISTS supabase_sync_last_error_code TEXT,
  ADD COLUMN IF NOT EXISTS supabase_sync_last_attempt_at TIMESTAMPTZ;

-- Preflight 2: Fail safely if duplicate non-null Supabase user mappings exist
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM users
    WHERE supabase_user_id IS NOT NULL
    GROUP BY supabase_user_id
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Preflight failed: duplicate non-null users.supabase_user_id values exist';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS users_supabase_user_id_unique
  ON users (supabase_user_id)
  WHERE supabase_user_id IS NOT NULL;

-- BFF token vault, rotation generation, and lease fencing on user_sessions
ALTER TABLE user_sessions
  ADD COLUMN IF NOT EXISTS auth_provider TEXT NOT NULL DEFAULT 'local'
    CHECK (auth_provider IN ('local', 'supabase')),
  ADD COLUMN IF NOT EXISTS supabase_session_id UUID,
  ADD COLUMN IF NOT EXISTS supabase_refresh_token_enc TEXT,
  ADD COLUMN IF NOT EXISTS supabase_access_token_enc TEXT,
  ADD COLUMN IF NOT EXISTS access_token_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS token_generation BIGINT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS refresh_lease_id UUID,
  ADD COLUMN IF NOT EXISTS refresh_lease_until TIMESTAMPTZ;

-- Fenced invitation provisioning correlation & recovery state
ALTER TABLE invitations
  ADD COLUMN IF NOT EXISTS provisioning_attempt_id UUID,
  ADD COLUMN IF NOT EXISTS provisioning_state TEXT NOT NULL DEFAULT 'pending'
    CHECK (provisioning_state IN ('pending', 'provisioning', 'supabase_created', 'completed', 'failed')),
  ADD COLUMN IF NOT EXISTS provisioning_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS provisioned_supabase_user_id UUID;

CREATE INDEX IF NOT EXISTS invitations_provisioned_supabase_idx
  ON invitations (provisioned_supabase_user_id)
  WHERE provisioned_supabase_user_id IS NOT NULL;

-- Durable reservation/state table for one-time Super Admin bootstrap (no DB TX open during external Supabase calls)
CREATE TABLE IF NOT EXISTS cms_bootstrap_operations (
  singleton_slot TEXT PRIMARY KEY CHECK (singleton_slot = 'initial_super_admin'),
  operation_id UUID NOT NULL,
  email TEXT NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
  status TEXT NOT NULL CHECK (status IN ('reserved', 'supabase_created', 'completed', 'failed')),
  supabase_user_id UUID,
  neon_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  last_error_code TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);
