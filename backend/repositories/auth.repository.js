const crypto = require("node:crypto")
const { createDatabaseQuery, DatabaseUnavailableError, isConnectionFailure } = require("./database.repository")

const FIND_USER_FOR_AUTH_BY_EMAIL_SQL = `
SELECT
  u.id,
  u.email,
  u.password_hash,
  u.display_name,
  u.is_active,
  u.deactivated_at,
  u.last_login_at,
  u.supabase_user_id,
  u.auth_provider,
  u.supabase_sync_status,
  a.id AS author_id,
  a.slug AS author_slug,
  a.display_name AS author_display_name,
  a.contributor_type AS author_contributor_type,
  COALESCE(
    ARRAY_AGG(DISTINCT r.name) FILTER (WHERE r.name IS NOT NULL),
    ARRAY[]::TEXT[]
  ) AS roles,
  COALESCE(
    ARRAY_AGG(DISTINCT p.name) FILTER (WHERE p.name IS NOT NULL),
    ARRAY[]::TEXT[]
  ) AS permissions
FROM users AS u
LEFT JOIN authors AS a ON a.user_id = u.id
LEFT JOIN user_roles AS ur ON ur.user_id = u.id
LEFT JOIN roles AS r ON r.id = ur.role_id
LEFT JOIN role_permissions AS rp ON rp.role_id = r.id
LEFT JOIN permissions AS p ON p.id = rp.permission_id
WHERE lower(u.email) = lower($1)
GROUP BY u.id, a.id
LIMIT 1
`

const FIND_USER_FOR_AUTH_BY_SUPABASE_ID_SQL = `
SELECT
  u.id,
  u.email,
  u.display_name,
  u.is_active,
  u.deactivated_at,
  u.last_login_at,
  u.supabase_user_id,
  u.auth_provider,
  u.supabase_sync_status,
  a.id AS author_id,
  a.slug AS author_slug,
  a.display_name AS author_display_name,
  a.contributor_type AS author_contributor_type,
  COALESCE(
    ARRAY_AGG(DISTINCT r.name) FILTER (WHERE r.name IS NOT NULL),
    ARRAY[]::TEXT[]
  ) AS roles,
  COALESCE(
    ARRAY_AGG(DISTINCT p.name) FILTER (WHERE p.name IS NOT NULL),
    ARRAY[]::TEXT[]
  ) AS permissions
FROM users AS u
LEFT JOIN authors AS a ON a.user_id = u.id
LEFT JOIN user_roles AS ur ON ur.user_id = u.id
LEFT JOIN roles AS r ON r.id = ur.role_id
LEFT JOIN role_permissions AS rp ON rp.role_id = r.id
LEFT JOIN permissions AS p ON p.id = rp.permission_id
WHERE u.supabase_user_id = $1
GROUP BY u.id, a.id
LIMIT 1
`

const FIND_SESSION_AUTH_BY_TOKEN_HASH_SQL = `
SELECT
  s.id AS session_id,
  s.user_id,
  s.csrf_token_hash,
  s.expires_at,
  s.revoked_at,
  s.auth_provider AS session_auth_provider,
  s.supabase_session_id,
  s.supabase_access_token_enc,
  s.access_token_expires_at,
  s.token_generation,
  u.email,
  u.display_name,
  u.is_active,
  u.deactivated_at,
  u.last_login_at,
  u.supabase_user_id,
  u.auth_provider,
  u.supabase_sync_status,
  a.id AS author_id,
  a.slug AS author_slug,
  a.display_name AS author_display_name,
  a.contributor_type AS author_contributor_type,
  COALESCE(
    ARRAY_AGG(DISTINCT r.name) FILTER (WHERE r.name IS NOT NULL),
    ARRAY[]::TEXT[]
  ) AS roles,
  COALESCE(
    ARRAY_AGG(DISTINCT p.name) FILTER (WHERE p.name IS NOT NULL),
    ARRAY[]::TEXT[]
  ) AS permissions
FROM user_sessions AS s
JOIN users AS u ON u.id = s.user_id
LEFT JOIN authors AS a ON a.user_id = u.id
LEFT JOIN user_roles AS ur ON ur.user_id = u.id
LEFT JOIN roles AS r ON r.id = ur.role_id
LEFT JOIN role_permissions AS rp ON rp.role_id = r.id
LEFT JOIN permissions AS p ON p.id = rp.permission_id
WHERE s.token_hash = $1
GROUP BY s.id, u.id, a.id
LIMIT 1
`

const INSERT_SESSION_SQL = `
INSERT INTO user_sessions (
  id,
  user_id,
  token_hash,
  csrf_token_hash,
  expires_at,
  ip_address,
  user_agent,
  auth_provider,
  supabase_session_id,
  supabase_refresh_token_enc,
  supabase_access_token_enc,
  access_token_expires_at
)
VALUES ($1, $2, $3, $4, $5, $6::inet, $7, $8, $9, $10, $11, $12)
RETURNING id, expires_at, token_generation
`

const REVOKE_SESSION_BY_HASH_SQL = `
UPDATE user_sessions
SET
  revoked_at = now(),
  revoked_reason = $2,
  supabase_refresh_token_enc = NULL,
  supabase_access_token_enc = NULL,
  refresh_lease_id = NULL,
  refresh_lease_until = NULL
WHERE token_hash = $1
  AND revoked_at IS NULL
RETURNING id, user_id
`

const REVOKE_SESSION_BY_ID_SQL = `
UPDATE user_sessions
SET
  revoked_at = now(),
  revoked_reason = $2,
  supabase_refresh_token_enc = NULL,
  supabase_access_token_enc = NULL,
  refresh_lease_id = NULL,
  refresh_lease_until = NULL
WHERE id = $1
  AND revoked_at IS NULL
RETURNING id, user_id
`

const REVOKE_ALL_USER_SESSIONS_SQL = `
UPDATE user_sessions
SET
  revoked_at = now(),
  revoked_reason = $2,
  supabase_refresh_token_enc = NULL,
  supabase_access_token_enc = NULL,
  refresh_lease_id = NULL,
  refresh_lease_until = NULL
WHERE user_id = $1
  AND revoked_at IS NULL
RETURNING id
`

const TOUCH_SESSION_SQL = `
UPDATE user_sessions
SET last_seen_at = now()
WHERE id = $1
  AND last_seen_at < now() - interval '60 seconds'
`

const RECORD_RATE_LIMIT_ATTEMPT_SQL = `
INSERT INTO auth_rate_limits (
  scope_key,
  attempts,
  window_started_at,
  blocked_until,
  updated_at
)
VALUES (
  $1,
  1,
  now(),
  CASE WHEN $3 <= 1 THEN now() + ($4 * interval '1 second') ELSE NULL END,
  now()
)
ON CONFLICT (scope_key) DO UPDATE
SET
  attempts = CASE
    WHEN auth_rate_limits.window_started_at <= now() - ($2 * interval '1 second')
    THEN 1
    ELSE auth_rate_limits.attempts + 1
  END,
  window_started_at = CASE
    WHEN auth_rate_limits.window_started_at <= now() - ($2 * interval '1 second')
    THEN now()
    ELSE auth_rate_limits.window_started_at
  END,
  blocked_until = CASE
    WHEN (
      CASE
        WHEN auth_rate_limits.window_started_at <= now() - ($2 * interval '1 second')
        THEN 1
        ELSE auth_rate_limits.attempts + 1
      END
    ) >= $3
    THEN now() + ($4 * interval '1 second')
    ELSE auth_rate_limits.blocked_until
  END,
  updated_at = now()
RETURNING
  attempts,
  blocked_until,
  (blocked_until IS NOT NULL AND blocked_until > now()) AS is_blocked
`

const CHECK_RATE_LIMIT_SQL = `
SELECT
  scope_key,
  attempts,
  blocked_until,
  (blocked_until IS NOT NULL AND blocked_until > now()) AS is_blocked
FROM auth_rate_limits
WHERE scope_key = ANY($1::text[])
`

const RESET_RATE_LIMIT_SQL = `
DELETE FROM auth_rate_limits
WHERE scope_key = ANY($1::text[])
`

const CLEANUP_EXPIRED_RATE_LIMITS_SQL = `
DELETE FROM auth_rate_limits
WHERE (blocked_until IS NOT NULL AND blocked_until <= now())
   OR (blocked_until IS NULL AND window_started_at <= now() - ($1 * interval '1 second'))
`

const LOCK_ACTIVE_SUPER_ADMINS_SQL = `
SELECT u.id
FROM users AS u
JOIN user_roles AS ur ON ur.user_id = u.id
JOIN roles AS r ON r.id = ur.role_id
WHERE r.name = 'admin'
  AND u.is_active = TRUE
  AND u.deactivated_at IS NULL
FOR UPDATE OF u
`

const EXPIRE_STALE_INVITATIONS_SQL = `
UPDATE invitations
SET
  revoked_at = now(),
  revoked_reason = 'expired'
WHERE lower(email) = lower($1)
  AND accepted_at IS NULL
  AND revoked_at IS NULL
  AND expires_at <= now()
`

const FIND_ACTIVE_INVITATION_FOR_EMAIL_SQL = `
SELECT id, expires_at
FROM invitations
WHERE lower(email) = lower($1)
  AND accepted_at IS NULL
  AND revoked_at IS NULL
  AND expires_at > now()
LIMIT 1
`

const INSERT_INVITATION_SQL = `
INSERT INTO invitations (
  email,
  role_id,
  contributor_type,
  token_hash,
  invited_by_user_id,
  expires_at
)
SELECT
  lower($1),
  r.id,
  $3,
  $4,
  $5,
  $6
FROM roles AS r
WHERE r.name = $2
RETURNING id, email, contributor_type, expires_at, created_at
`

const LIST_INVITATIONS_SQL = `
SELECT
  i.id,
  i.email,
  r.name AS role_name,
  i.contributor_type,
  i.expires_at,
  i.accepted_at,
  i.revoked_at,
  i.revoked_reason,
  i.created_at,
  inviter.display_name AS invited_by_name
FROM invitations AS i
JOIN roles AS r ON r.id = i.role_id
LEFT JOIN users AS inviter ON inviter.id = i.invited_by_user_id
ORDER BY i.created_at DESC
LIMIT 100
`

const REVOKE_INVITATION_SQL = `
UPDATE invitations
SET
  revoked_at = now(),
  revoked_by_user_id = $2,
  revoked_reason = 'manual_revoke'
WHERE id = $1
  AND accepted_at IS NULL
  AND revoked_at IS NULL
RETURNING id, email
`

const FIND_INVITATION_BY_TOKEN_HASH_SQL = `
SELECT
  i.id,
  i.email,
  i.role_id,
  r.name AS role_name,
  i.contributor_type,
  i.expires_at,
  i.accepted_at,
  i.revoked_at,
  i.revoked_reason
FROM invitations AS i
JOIN roles AS r ON r.id = i.role_id
WHERE i.token_hash = $1
LIMIT 1
`

const LOCK_INVITATION_FOR_ACCEPT_SQL = `
SELECT
  i.id,
  i.email,
  i.role_id,
  r.name AS role_name,
  i.contributor_type,
  i.expires_at,
  i.accepted_at,
  i.revoked_at,
  i.revoked_reason,
  i.provisioning_attempt_id,
  i.provisioning_state,
  i.provisioning_started_at,
  i.provisioned_supabase_user_id
FROM invitations AS i
JOIN roles AS r ON r.id = i.role_id
WHERE i.token_hash = $1
FOR UPDATE OF i
`

const LIST_ADMIN_USERS_SQL = `
SELECT
  u.id,
  u.email,
  u.display_name,
  u.is_active,
  u.deactivated_at,
  u.last_login_at,
  u.created_at,
  u.supabase_user_id,
  u.auth_provider,
  u.supabase_sync_status,
  u.supabase_sync_attempts,
  u.supabase_sync_last_error_code,
  u.supabase_sync_last_attempt_at,
  a.id AS author_id,
  a.slug AS author_slug,
  a.contributor_type AS author_contributor_type,
  COALESCE(
    ARRAY_AGG(DISTINCT r.name) FILTER (WHERE r.name IS NOT NULL),
    ARRAY[]::TEXT[]
  ) AS roles
FROM users AS u
LEFT JOIN authors AS a ON a.user_id = u.id
LEFT JOIN user_roles AS ur ON ur.user_id = u.id
LEFT JOIN roles AS r ON r.id = ur.role_id
GROUP BY u.id, a.id
ORDER BY u.created_at DESC, u.email ASC
`

const FIND_ADMIN_USER_BY_ID_SQL = `
SELECT
  u.id,
  u.email,
  u.display_name,
  u.is_active,
  u.deactivated_at,
  u.last_login_at,
  u.created_at,
  u.supabase_user_id,
  u.auth_provider,
  u.supabase_sync_status,
  u.supabase_sync_attempts,
  u.supabase_sync_last_error_code,
  u.supabase_sync_last_attempt_at,
  a.id AS author_id,
  a.slug AS author_slug,
  a.contributor_type AS author_contributor_type,
  COALESCE(
    ARRAY_AGG(DISTINCT r.name) FILTER (WHERE r.name IS NOT NULL),
    ARRAY[]::TEXT[]
  ) AS roles
FROM users AS u
LEFT JOIN authors AS a ON a.user_id = u.id
LEFT JOIN user_roles AS ur ON ur.user_id = u.id
LEFT JOIN roles AS r ON r.id = ur.role_id
WHERE u.id = $1
GROUP BY u.id, a.id
LIMIT 1
`

class AuthConflictError extends Error {
  constructor(code, message) {
    super(message)
    this.name = "AuthConflictError"
    this.code = code
    this.status = 409
  }
}

class AuthBadRequestError extends Error {
  constructor(code, message) {
    super(message)
    this.name = "AuthBadRequestError"
    this.code = code
    this.status = 400
  }
}

function slugifyDisplayName(value) {
  const base = String(value || "contributor")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  const suffix = crypto.randomBytes(3).toString("hex")
  return `${base || "contributor"}-${suffix}`
}

function createAuthRepository(options = {}) {
  const query = createDatabaseQuery(options)
  const getPool = typeof options.getPool === "function" ? options.getPool : null
  const externalTransaction = typeof options.runInTransaction === "function" ? options.runInTransaction : null

  async function withTransaction(work) {
    if (getPool) {
      let pool
      try {
        pool = getPool()
      } catch {
        throw new DatabaseUnavailableError()
      }
      if (!pool || typeof pool.connect !== "function") {
        throw new DatabaseUnavailableError()
      }

      let client
      try {
        client = await pool.connect()
      } catch (error) {
        if (isConnectionFailure(error)) {
          throw new DatabaseUnavailableError()
        }
        throw error
      }

      const txQuery = async (text, values) => {
        try {
          return await client.query(text, values)
        } catch (error) {
          if (isConnectionFailure(error)) {
            throw new DatabaseUnavailableError()
          }
          throw error
        }
      }

      try {
        await txQuery("BEGIN")
        const result = await work(txQuery)
        await txQuery("COMMIT")
        return result
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {})
        throw error
      } finally {
        client.release()
      }
    }

    if (externalTransaction) {
      return externalTransaction(async (rawTxQuery) => {
        const txQuery = async (text, values) => {
          try {
            return await rawTxQuery(text, values)
          } catch (error) {
            if (isConnectionFailure(error)) {
              throw new DatabaseUnavailableError()
            }
            throw error
          }
        }
        return work(txQuery)
      })
    }

    await query("BEGIN")
    try {
      const result = await work(query)
      await query("COMMIT")
      return result
    } catch (error) {
      await query("ROLLBACK").catch(() => {})
      throw error
    }
  }

  return {
    async findUserForAuthByEmail(email) {
      const result = await query(FIND_USER_FOR_AUTH_BY_EMAIL_SQL, [email])
      return result.rows[0] || null
    },

    async findUserForAuthBySupabaseId(supabaseUserId) {
      const result = await query(FIND_USER_FOR_AUTH_BY_SUPABASE_ID_SQL, [supabaseUserId])
      return result.rows[0] || null
    },

    async findSessionAuthByTokenHash(tokenHash) {
      const result = await query(FIND_SESSION_AUTH_BY_TOKEN_HASH_SQL, [tokenHash])
      return result.rows[0] || null
    },

    async createSession({
      sessionId,
      userId,
      tokenHash,
      csrfTokenHash,
      expiresAt,
      ipAddress = null,
      userAgent = null,
      authProvider = "supabase",
      supabaseSessionId = null,
      supabaseRefreshTokenEnc = null,
      supabaseAccessTokenEnc = null,
      accessTokenExpiresAt = null
    }) {
      if (authProvider === "supabase" && (!supabaseSessionId || !supabaseRefreshTokenEnc || !supabaseAccessTokenEnc)) {
        throw new AuthBadRequestError("invalid_session_binding", "Supabase session ID and encrypted tokens are required")
      }
      return withTransaction(async (txQuery) => {
        const result = await txQuery(INSERT_SESSION_SQL, [
          sessionId || crypto.randomUUID(),
          userId,
          tokenHash,
          csrfTokenHash,
          expiresAt,
          ipAddress,
          userAgent ? String(userAgent).slice(0, 512) : null,
          authProvider,
          supabaseSessionId,
          supabaseRefreshTokenEnc,
          supabaseAccessTokenEnc,
          accessTokenExpiresAt
        ])
        await txQuery("UPDATE users SET last_login_at = now(), updated_at = now() WHERE id = $1", [userId])
        return result.rows[0]
      })
    },

    async touchSession(sessionId) {
      await query(TOUCH_SESSION_SQL, [sessionId])
    },

    async revokeSessionByTokenHash(tokenHash, reason = "logout") {
      const result = await query(REVOKE_SESSION_BY_HASH_SQL, [tokenHash, reason])
      return result.rows[0] || null
    },

    async revokeSessionById(sessionId, reason = "upstream_refresh_revoked") {
      const result = await query(REVOKE_SESSION_BY_ID_SQL, [sessionId, reason])
      return result.rows[0] || null
    },

    async revokeAllUserSessions(userId, reason = "admin_revoked") {
      const result = await query(REVOKE_ALL_USER_SESSIONS_SQL, [userId, reason])
      return result.rows
    },

    async inspectOrClaimRefreshLease({
      sessionId,
      leaseId,
      leaseSeconds = 15,
      freshMarginSeconds = 90
    }) {
      return withTransaction(async (txQuery) => {
        const locked = await txQuery(
          `SELECT
             s.id,
             s.user_id,
             s.revoked_at,
             s.expires_at,
             s.auth_provider,
             s.supabase_session_id,
             s.supabase_refresh_token_enc,
             s.supabase_access_token_enc,
             s.access_token_expires_at,
             s.token_generation,
             s.refresh_lease_id,
             s.refresh_lease_until,
             (s.expires_at IS NOT NULL AND s.expires_at > now()) AS session_not_expired,
             (
               s.access_token_expires_at IS NOT NULL
               AND s.access_token_expires_at > now() + ($2 * interval '1 second')
             ) AS access_still_fresh,
             (
               s.refresh_lease_until IS NOT NULL
               AND s.refresh_lease_until > now()
             ) AS lease_active,
             u.is_active,
             u.deactivated_at,
             u.supabase_user_id
           FROM user_sessions AS s
           JOIN users AS u ON u.id = s.user_id
           WHERE s.id = $1
           FOR UPDATE OF s`,
          [sessionId, freshMarginSeconds]
        )

        const row = locked.rows[0]
        if (!row
          || row.revoked_at
          || !row.session_not_expired
          || !row.is_active
          || row.deactivated_at
          || row.auth_provider !== "supabase"
          || !row.supabase_user_id
          || !row.supabase_session_id
          || !row.supabase_refresh_token_enc) {
          return { status: "invalid_session" }
        }

        if (row.access_still_fresh && row.supabase_access_token_enc) {
          return {
            status: "already_fresh",
            accessTokenEnc: row.supabase_access_token_enc,
            accessTokenExpiresAt: row.access_token_expires_at,
            tokenGeneration: Number(row.token_generation),
            supabaseUserId: row.supabase_user_id,
            supabaseSessionId: row.supabase_session_id
          }
        }

        if (row.lease_active) {
          return {
            status: "lease_busy",
            tokenGeneration: Number(row.token_generation),
            refreshLeaseUntil: row.refresh_lease_until
          }
        }

        const effectiveLeaseId = leaseId || crypto.randomUUID()
        await txQuery(
          `UPDATE user_sessions
           SET
             refresh_lease_id = $2,
             refresh_lease_until = now() + ($3 * interval '1 second')
           WHERE id = $1`,
          [sessionId, effectiveLeaseId, leaseSeconds]
        )

        return {
          status: "claimed",
          leaseId: effectiveLeaseId,
          tokenGeneration: Number(row.token_generation),
          refreshTokenEnc: row.supabase_refresh_token_enc,
          userId: row.user_id,
          supabaseUserId: row.supabase_user_id,
          supabaseSessionId: row.supabase_session_id
        }
      })
    },

    async readSessionRefreshSnapshot(sessionId) {
      const result = await query(
        `SELECT
           s.id,
           s.revoked_at,
           s.expires_at,
           s.supabase_session_id,
           s.supabase_access_token_enc,
           s.access_token_expires_at,
           s.token_generation,
           s.refresh_lease_until,
           (s.expires_at IS NOT NULL AND s.expires_at > now()) AS session_not_expired,
           (s.refresh_lease_until IS NOT NULL AND s.refresh_lease_until > now()) AS lease_active,
           u.is_active,
           u.deactivated_at,
           u.supabase_user_id
         FROM user_sessions AS s
         JOIN users AS u ON u.id = s.user_id
         WHERE s.id = $1
         LIMIT 1`,
        [sessionId]
      )
      return result.rows[0] || null
    },

    async commitRotatedSessionTokens({
      sessionId,
      leaseId,
      expectedGeneration,
      refreshTokenEnc,
      accessTokenEnc,
      accessTokenExpiresAt,
      supabaseSessionId
    }) {
      if (!supabaseSessionId) {
        throw new AuthBadRequestError("invalid_session_binding", "Supabase session ID is required")
      }
      const result = await query(
        `UPDATE user_sessions
         SET
           supabase_refresh_token_enc = $2,
           supabase_access_token_enc = $3,
           access_token_expires_at = $4,
           token_generation = token_generation + 1,
           refresh_lease_id = NULL,
           refresh_lease_until = NULL
         WHERE id = $1
           AND revoked_at IS NULL
           AND supabase_session_id = $5
           AND refresh_lease_id = $6
           AND token_generation = $7
         RETURNING id, token_generation, supabase_access_token_enc, access_token_expires_at`,
        [
          sessionId,
          refreshTokenEnc,
          accessTokenEnc,
          accessTokenExpiresAt,
          supabaseSessionId,
          leaseId,
          expectedGeneration
        ]
      )
      return result.rows[0] || null
    },

    async releaseRefreshLease({ sessionId, leaseId }) {
      const result = await query(
        `UPDATE user_sessions
         SET
           refresh_lease_id = NULL,
           refresh_lease_until = NULL
         WHERE id = $1
           AND refresh_lease_id = $2`,
        [sessionId, leaseId]
      )
      return result.rowCount > 0
    },

    async checkRateLimits(scopeKeys) {
      if (!Array.isArray(scopeKeys) || scopeKeys.length === 0) return []
      const result = await query(CHECK_RATE_LIMIT_SQL, [scopeKeys])
      return result.rows
    },

    async recordRateLimitAttempt({ scopeKey, windowSeconds, maxAttempts, blockSeconds }) {
      const result = await query(RECORD_RATE_LIMIT_ATTEMPT_SQL, [
        scopeKey,
        windowSeconds,
        maxAttempts,
        blockSeconds
      ])
      return result.rows[0]
    },

    async resetRateLimits(scopeKeys) {
      if (!Array.isArray(scopeKeys) || scopeKeys.length === 0) return
      await query(RESET_RATE_LIMIT_SQL, [scopeKeys])
    },

    async cleanupExpiredRateLimits(windowSeconds = 900) {
      const result = await query(CLEANUP_EXPIRED_RATE_LIMITS_SQL, [windowSeconds])
      return result.rowCount || 0
    },

    async createInvitation({
      email,
      roleName,
      contributorType,
      tokenHash,
      invitedByUserId,
      expiresAt
    }) {
      return withTransaction(async (txQuery) => {
        await txQuery("SELECT pg_advisory_xact_lock(88421001, hashtext(lower($1)))", [email])

        const existingUser = await txQuery(
          "SELECT id FROM users WHERE lower(email) = lower($1) LIMIT 1",
          [email]
        )
        if (existingUser.rows[0]) {
          throw new AuthConflictError("user_already_exists", "An account with this email already exists")
        }

        await txQuery(EXPIRE_STALE_INVITATIONS_SQL, [email])

        const pending = await txQuery(FIND_ACTIVE_INVITATION_FOR_EMAIL_SQL, [email])
        if (pending.rows[0]) {
          throw new AuthConflictError(
            "invitation_already_pending",
            "An active invitation already exists for this email"
          )
        }

        try {
          const inserted = await txQuery(INSERT_INVITATION_SQL, [
            email,
            roleName,
            contributorType,
            tokenHash,
            invitedByUserId,
            expiresAt
          ])
          if (!inserted.rows[0]) {
            throw new AuthBadRequestError("invalid_role", "Requested invitation role does not exist")
          }
          return {
            ...inserted.rows[0],
            role_name: roleName
          }
        } catch (error) {
          if (error?.code === "23505") {
            throw new AuthConflictError(
              "invitation_already_pending",
              "An active invitation already exists for this email"
            )
          }
          throw error
        }
      })
    },

    async listInvitations() {
      const result = await query(LIST_INVITATIONS_SQL, [])
      return result.rows
    },

    async revokeInvitation(invitationId, actorUserId) {
      const result = await query(REVOKE_INVITATION_SQL, [invitationId, actorUserId])
      return result.rows[0] || null
    },

    async findInvitationByTokenHash(tokenHash) {
      const result = await query(FIND_INVITATION_BY_TOKEN_HASH_SQL, [tokenHash])
      return result.rows[0] || null
    },

    async claimInvitationProvisioning({ tokenHash, attemptId, lockWindowSeconds = 60 }) {
      return withTransaction(async (txQuery) => {
        const locked = await txQuery(LOCK_INVITATION_FOR_ACCEPT_SQL, [tokenHash])
        const invitation = locked.rows[0]
        if (!invitation) {
          throw new AuthBadRequestError("invalid_invitation", "Invitation link is invalid or expired")
        }
        if (invitation.revoked_at) {
          throw new AuthBadRequestError("invalid_invitation", "Invitation link has been revoked")
        }
        if (invitation.accepted_at) {
          throw new AuthConflictError("invitation_already_used", "Invitation has already been accepted")
        }
        if (new Date(invitation.expires_at).getTime() <= Date.now()) {
          throw new AuthBadRequestError("invitation_expired", "Invitation link has expired")
        }

        const existingUser = await txQuery(
          "SELECT id FROM users WHERE lower(email) = lower($1) LIMIT 1",
          [invitation.email]
        )
        if (existingUser.rows[0]) {
          throw new AuthConflictError("user_already_exists", "An account with this email already exists")
        }

        const startedMs = invitation.provisioning_started_at
          ? new Date(invitation.provisioning_started_at).getTime()
          : 0
        const activeWindowMs = lockWindowSeconds * 1000
        if (
          ["provisioning", "supabase_created"].includes(invitation.provisioning_state)
          && startedMs > 0
          && Date.now() - startedMs < activeWindowMs
        ) {
          throw new AuthConflictError(
            "provisioning_in_progress",
            "Invitation activation is currently in progress. Please wait a moment and try again."
          )
        }

        const previousAttemptId = invitation.provisioning_attempt_id || null
        const nextAttemptId = attemptId || crypto.randomUUID()
        await txQuery(
          `UPDATE invitations
           SET
             provisioning_attempt_id = $2,
             provisioning_state = 'provisioning',
             provisioning_started_at = now()
           WHERE id = $1`,
          [invitation.id, nextAttemptId]
        )

        return {
          ...invitation,
          provisioning_attempt_id: nextAttemptId,
          previous_provisioning_attempt_id: previousAttemptId
        }
      })
    },

    async recordProvisionedSupabaseIdentity({ invitationId, attemptId, supabaseUserId }) {
      const result = await query(
        `UPDATE invitations
         SET
           provisioned_supabase_user_id = $2,
           provisioning_state = 'supabase_created'
         WHERE id = $1
           AND provisioning_attempt_id = $3
           AND provisioning_state = 'provisioning'
           AND accepted_at IS NULL
           AND revoked_at IS NULL
           AND (provisioned_supabase_user_id IS NULL OR provisioned_supabase_user_id = $2)
         RETURNING id, provisioned_supabase_user_id, provisioning_attempt_id`,
        [invitationId, supabaseUserId, attemptId]
      )
      return result.rows[0] || null
    },

    async checkInvitationAdoptionGuard({ invitationId, attemptId, supabaseUserId, email }) {
      return withTransaction(async (txQuery) => {
        const invRes = await txQuery(
          `SELECT id, provisioning_attempt_id, provisioning_state, provisioned_supabase_user_id, accepted_at, revoked_at
           FROM invitations
           WHERE id = $1
           FOR UPDATE`,
          [invitationId]
        )
        const invitation = invRes.rows[0]
        if (!invitation) {
          return { safeToDelete: false, reason: "invitation_not_found" }
        }
        if (invitation.accepted_at) {
          return { safeToDelete: false, reason: "invitation_already_accepted" }
        }
        if (invitation.provisioning_attempt_id !== attemptId) {
          return { safeToDelete: false, reason: "superseded_by_newer_attempt" }
        }

        const userCheck = await txQuery(
          `SELECT id FROM users WHERE supabase_user_id = $1 OR lower(email) = lower($2) LIMIT 1`,
          [supabaseUserId, email]
        )
        if (userCheck.rows[0]) {
          return { safeToDelete: false, reason: "adopted_by_neon_user" }
        }

        return { safeToDelete: true, reason: "unadopted_owned_orphan" }
      })
    },

    async markInvitationProvisioningFailed({ invitationId, attemptId, clearProvisionedIdentity = false }) {
      const result = await query(
        `UPDATE invitations
         SET
           provisioning_state = 'failed',
           provisioned_supabase_user_id = CASE
             WHEN $3::boolean THEN NULL
             ELSE provisioned_supabase_user_id
           END
         WHERE id = $1
           AND provisioning_attempt_id = $2
           AND accepted_at IS NULL`,
        [invitationId, attemptId, Boolean(clearProvisionedIdentity)]
      )
      return result.rowCount > 0
    },

    async completeSupabaseInvitationAcceptance({
      invitationId,
      attemptId,
      supabaseUserId,
      displayName,
      sessionId,
      tokenHash,
      csrfTokenHash,
      expiresAt,
      refreshTokenEnc,
      accessTokenEnc,
      accessTokenExpiresAt,
      supabaseSessionId = null,
      ipAddress = null,
      userAgent = null
    }) {
      return withTransaction(async (txQuery) => {
        const claimed = await txQuery(
          `UPDATE invitations
           SET
             accepted_at = now(),
             provisioning_state = 'completed'
           WHERE id = $1
             AND provisioning_attempt_id = $2
             AND provisioning_state = 'supabase_created'
             AND provisioned_supabase_user_id = $3
             AND accepted_at IS NULL
             AND revoked_at IS NULL
           RETURNING id, email, role_id, contributor_type`,
          [invitationId, attemptId, supabaseUserId]
        )
        const invitation = claimed.rows[0]
        if (!invitation) {
          throw new AuthConflictError(
            "stale_provisioning_attempt",
            "Invitation activation was superseded or already completed"
          )
        }

        const roleRes = await txQuery("SELECT id, name FROM roles WHERE id = $1 LIMIT 1", [invitation.role_id])
        const role = roleRes.rows[0]
        if (!role) {
          throw new AuthBadRequestError("invalid_role", "Invitation role no longer exists")
        }

        const existingUser = await txQuery(
          "SELECT id FROM users WHERE lower(email) = lower($1) OR supabase_user_id = $2 LIMIT 1",
          [invitation.email, supabaseUserId]
        )
        if (existingUser.rows[0]) {
          throw new AuthConflictError("user_already_exists", "An account with this email or identity already exists")
        }

        const createdUser = await txQuery(
          `INSERT INTO users (
             email,
             password_hash,
             display_name,
             supabase_user_id,
             auth_provider,
             supabase_sync_status,
             is_active,
             last_login_at
           )
           VALUES (lower($1), NULL, $2, $3, 'supabase', 'synced', TRUE, now())
           RETURNING id, email, display_name, supabase_user_id, auth_provider, supabase_sync_status, is_active, created_at`,
          [invitation.email, displayName, supabaseUserId]
        )
        const user = createdUser.rows[0]

        await txQuery(
          "INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)",
          [user.id, invitation.role_id]
        )

        const authorSlug = slugifyDisplayName(displayName)
        const createdAuthor = await txQuery(
          `INSERT INTO authors (user_id, display_name, slug, email, contributor_type)
           VALUES ($1, $2, $3, lower($4), $5)
           RETURNING id, slug, display_name, contributor_type`,
          [user.id, displayName, authorSlug, invitation.email, invitation.contributor_type]
        )

        await txQuery(
          "UPDATE invitations SET accepted_by_user_id = $2 WHERE id = $1",
          [invitation.id, user.id]
        )

        const createdSession = await txQuery(INSERT_SESSION_SQL, [
          sessionId || crypto.randomUUID(),
          user.id,
          tokenHash,
          csrfTokenHash,
          expiresAt,
          ipAddress,
          userAgent ? String(userAgent).slice(0, 512) : null,
          "supabase",
          supabaseSessionId,
          refreshTokenEnc,
          accessTokenEnc,
          accessTokenExpiresAt
        ])

        return {
          invitationId: invitation.id,
          roleName: role.name,
          user,
          author: createdAuthor.rows[0],
          session: createdSession.rows[0]
        }
      })
    },

    async listUsers() {
      const result = await query(LIST_ADMIN_USERS_SQL, [])
      return result.rows
    },

    async findUserById(userId) {
      const result = await query(FIND_ADMIN_USER_BY_ID_SQL, [userId])
      return result.rows[0] || null
    },

    async listActiveSupabaseAccessTokensForUser(userId) {
      const result = await query(
        `SELECT id, supabase_access_token_enc, access_token_expires_at
         FROM user_sessions
         WHERE user_id = $1
           AND revoked_at IS NULL
           AND auth_provider = 'supabase'
           AND supabase_access_token_enc IS NOT NULL
           AND (access_token_expires_at IS NULL OR access_token_expires_at > now())
         ORDER BY last_seen_at DESC
         LIMIT 5`,
        [userId]
      )
      return result.rows
    },

    async updateUserStatus(userId, isActive) {
      return withTransaction(async (txQuery) => {
        if (!isActive) {
          await txQuery("SELECT pg_advisory_xact_lock(88421002, 1)")
          const activeAdmins = await txQuery(LOCK_ACTIVE_SUPER_ADMINS_SQL, [])
          const adminIds = activeAdmins.rows.map((r) => r.id)
          if (adminIds.includes(userId) && adminIds.length <= 1) {
            throw new AuthConflictError(
              "last_super_admin",
              "Cannot deactivate the last active Super Admin"
            )
          }
        }

        const updated = await txQuery(
          `UPDATE users
           SET
             is_active = $2,
             deactivated_at = CASE WHEN $2 THEN NULL ELSE now() END,
             supabase_sync_status = CASE
               WHEN supabase_user_id IS NULL THEN 'synced'
               WHEN $2 THEN 'unban_pending'
               ELSE 'ban_pending'
             END,
             updated_at = now()
           WHERE id = $1
           RETURNING id, email, display_name, supabase_user_id, auth_provider, supabase_sync_status, is_active, deactivated_at`,
          [userId, Boolean(isActive)]
        )
        if (!updated.rows[0]) return null

        let revokedCount = 0
        if (!isActive) {
          const revoked = await txQuery(REVOKE_ALL_USER_SESSIONS_SQL, [userId, "account_deactivated"])
          revokedCount = revoked.rows.length
        }
        return {
          user: updated.rows[0],
          revokedCount
        }
      })
    },

    async recordSupabaseSyncResult({
      userId,
      syncStatus,
      lastErrorCode = null,
      incrementAttempt = true
    }) {
      const result = await query(
        `UPDATE users
         SET
           supabase_sync_status = $2,
           supabase_sync_attempts = CASE
             WHEN $2 = 'synced' THEN 0
             WHEN $4 THEN supabase_sync_attempts + 1
             ELSE supabase_sync_attempts
           END,
           supabase_sync_last_error_code = $3,
           supabase_sync_last_attempt_at = now(),
           updated_at = now()
         WHERE id = $1
         RETURNING id, supabase_user_id, is_active, supabase_sync_status, supabase_sync_attempts, supabase_sync_last_error_code, supabase_sync_last_attempt_at`,
        [userId, syncStatus, lastErrorCode, Boolean(incrementAttempt)]
      )
      return result.rows[0] || null
    },

    async replaceUserRoles(userId, roleNames, { contributorType = null } = {}) {
      return withTransaction(async (txQuery) => {
        await txQuery("SELECT pg_advisory_xact_lock(88421002, 1)")
        const activeAdmins = await txQuery(LOCK_ACTIVE_SUPER_ADMINS_SQL, [])
        const adminIds = activeAdmins.rows.map((r) => r.id)
        if (adminIds.includes(userId) && !roleNames.includes("admin") && adminIds.length <= 1) {
          throw new AuthConflictError(
            "last_super_admin",
            "Cannot remove the last active Super Admin role"
          )
        }

        const rolesRes = await txQuery(
          "SELECT id, name FROM roles WHERE name = ANY($1::text[])",
          [roleNames]
        )
        if (rolesRes.rows.length !== roleNames.length) {
          throw new AuthBadRequestError("invalid_role", "One or more requested roles do not exist")
        }

        await txQuery("DELETE FROM user_roles WHERE user_id = $1", [userId])
        for (const role of rolesRes.rows) {
          await txQuery(
            "INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)",
            [userId, role.id]
          )
        }

        if (contributorType) {
          await txQuery(
            "UPDATE authors SET contributor_type = $2, updated_at = now() WHERE user_id = $1",
            [userId, contributorType]
          )
        }

        const updated = await txQuery(FIND_ADMIN_USER_BY_ID_SQL, [userId])
        return updated.rows[0] || null
      })
    },

    async listAuditLogs({ limit = 40 } = {}) {
      const clamped = Math.min(100, Math.max(1, Number(limit) || 40))
      const result = await query(
        `SELECT
           al.id,
           al.user_id,
           al.action,
           al.entity_type,
           al.entity_id,
           al.details,
           al.created_at,
           u.display_name AS actor_display_name,
           u.email AS actor_email
         FROM audit_logs AS al
         LEFT JOIN users AS u ON u.id = al.user_id
         ORDER BY al.created_at DESC
         LIMIT $1`,
        [clamped]
      )
      return result.rows
    }
  }
}

module.exports = {
  AuthBadRequestError,
  AuthConflictError,
  EXPIRE_STALE_INVITATIONS_SQL,
  FIND_INVITATION_BY_TOKEN_HASH_SQL,
  FIND_SESSION_AUTH_BY_TOKEN_HASH_SQL,
  FIND_USER_FOR_AUTH_BY_EMAIL_SQL,
  FIND_USER_FOR_AUTH_BY_SUPABASE_ID_SQL,
  RECORD_RATE_LIMIT_ATTEMPT_SQL,
  createAuthRepository
}
