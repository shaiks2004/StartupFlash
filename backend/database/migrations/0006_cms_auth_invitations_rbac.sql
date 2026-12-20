-- Phase 1 CMS: Authentication, Invitations, Sessions, Ownership, Rate Limiting & RBAC
-- Strictly additive migration preserving all existing users, roles, permissions, authors, media, and articles.

INSERT INTO roles (name, description) VALUES
  ('guest_author', 'Invitation-only external contributor restricted to own drafts and media')
ON CONFLICT (name) DO NOTHING;

INSERT INTO permissions (name, description) VALUES
  ('articles.read.own', 'Read own draft and submitted articles'),
  ('articles.update.own', 'Update own unpublished articles'),
  ('articles.submit', 'Submit own articles for editorial review'),
  ('articles.review', 'Review and request changes on editorial submissions'),
  ('articles.schedule', 'Schedule approved articles for publication'),
  ('media.upload', 'Upload permitted editorial media'),
  ('media.manage.own', 'Manage own uploaded media assets'),
  ('invitations.create', 'Create contributor invitations'),
  ('invitations.read', 'View contributor invitations'),
  ('invitations.revoke', 'Revoke pending contributor invitations'),
  ('roles.manage.editorial', 'Manage non-admin user roles and status'),
  ('roles.manage.super_admin', 'Manage super-admin roles and privileges'),
  ('audit.read', 'Read CMS security and administrative audit logs')
ON CONFLICT (name) DO NOTHING;

-- Map permissions for admin (Super Admin)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
CROSS JOIN permissions AS p
WHERE r.name = 'admin'
ON CONFLICT DO NOTHING;

-- Map permissions for editor (Editor: full editorial workflow & contributor management, no super-admin/settings)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.name IN (
  'articles.read',
  'articles.read.own',
  'articles.create',
  'articles.update',
  'articles.update.own',
  'articles.publish',
  'articles.submit',
  'articles.review',
  'articles.schedule',
  'media.upload',
  'media.manage.own',
  'invitations.create',
  'invitations.read',
  'invitations.revoke',
  'users.manage',
  'roles.manage.editorial'
)
WHERE r.name = 'editor'
ON CONFLICT DO NOTHING;

-- Map permissions for author (Internal Author) and guest_author (Guest Author)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles AS r
JOIN permissions AS p ON p.name IN (
  'articles.read.own',
  'articles.create',
  'articles.update.own',
  'articles.submit',
  'media.upload',
  'media.manage.own'
)
WHERE r.name IN ('author', 'guest_author')
ON CONFLICT DO NOTHING;

-- Additive user lifecycle columns
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS password_updated_at TIMESTAMPTZ;

-- Additive contributor classification on authors and preflight duplicate check before unique index
ALTER TABLE authors
  ADD COLUMN IF NOT EXISTS contributor_type TEXT NOT NULL DEFAULT 'internal'
    CHECK (contributor_type IN ('internal', 'guest'));

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM authors
    WHERE user_id IS NOT NULL
    GROUP BY user_id
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot create authors_user_id_unique: duplicate non-null authors.user_id rows exist';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS authors_user_id_unique
  ON authors (user_id)
  WHERE user_id IS NOT NULL;

-- Additive media ownership column (nullable default preserves all existing migrated media rows)
ALTER TABLE media
  ADD COLUMN IF NOT EXISTS uploaded_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS media_uploaded_by_user_id_idx
  ON media (uploaded_by_user_id)
  WHERE uploaded_by_user_id IS NOT NULL;

-- Opaque server-side sessions with hashed session and CSRF tokens
CREATE TABLE IF NOT EXISTS user_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  revoked_reason TEXT,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ip_address INET,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS user_sessions_active_idx
  ON user_sessions (user_id, expires_at DESC)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS user_sessions_expires_at_idx
  ON user_sessions (expires_at);

-- Single-use invitation tokens (stored as hashes only)
CREATE TABLE IF NOT EXISTS invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  contributor_type TEXT NOT NULL DEFAULT 'guest'
    CHECK (contributor_type IN ('internal', 'guest')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  accepted_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  revoked_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  revoked_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS invitations_active_email_unique
  ON invitations (lower(email))
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS invitations_created_at_idx
  ON invitations (created_at DESC);

-- Cross-isolate brute-force rate-limit counters
CREATE TABLE IF NOT EXISTS auth_rate_limits (
  scope_key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  blocked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS auth_rate_limits_updated_at_idx
  ON auth_rate_limits (updated_at);
