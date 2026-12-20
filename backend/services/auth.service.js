const { AuthBadRequestError, AuthConflictError } = require("../repositories/auth.repository")
const {
  decryptSecret,
  deriveSessionCsrfToken,
  encryptSecret,
  generateOpaqueToken,
  sha256Hex
} = require("./auth-crypto")
const { EmailDeliveryError } = require("./resend-mail.service")
const { SupabaseAuthError } = require("./supabase-auth.client")
const { JwtVerificationError } = require("./supabase-jwt.service")

const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60
const DEFAULT_ACCESS_TTL_SECONDS = 3600
const INVITATION_TTL_HOURS = 72
const IP_RATE_WINDOW_SECONDS = 15 * 60
const IP_RATE_MAX_ATTEMPTS = 20
const IP_EMAIL_RATE_WINDOW_SECONDS = 15 * 60
const IP_EMAIL_RATE_MAX_ATTEMPTS = 5
const INVITE_VERIFY_MAX_ATTEMPTS = 10
const INVITE_ACCEPT_MAX_ATTEMPTS = 5
const RATE_BLOCK_SECONDS = 15 * 60
const REFRESH_LEASE_SECONDS = 15
const REFRESH_FOLLOWER_WAITS_MS = [250, 500, 750, 1000, 1500, 1500]
const COMMIT_RETRY_BACKOFFS_MS = [50, 150, 400]
const MAX_AUTO_SYNC_ATTEMPTS = 5

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ASSIGNABLE_ROLES = new Set(["admin", "editor", "author", "guest_author"])
const AUTHOR_ROLES = new Set(["author", "guest_author"])

class AuthServiceError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message)
    this.name = "AuthServiceError"
    this.status = status
    this.code = code
    Object.assign(this, extra)
  }
}

function normalizeEmail(rawEmail) {
  const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : ""
  if (!email || email.length > 320 || !EMAIL_REGEX.test(email)) {
    throw new AuthServiceError(400, "invalid_email", "A valid email address is required")
  }
  return email
}

function validatePasswordInput(password, { field = "Password", forVerification = false } = {}) {
  if (typeof password !== "string" || password.length === 0 || password.length > 1024) {
    throw new AuthServiceError(400, "invalid_password", "A valid password is required")
  }
  if (!forVerification && password.length < 12) {
    throw new AuthServiceError(400, "weak_password", `${field} must be at least 12 characters long`)
  }
  return password
}

function validateUuid(value, label = "ID") {
  if (typeof value !== "string" || !UUID_REGEX.test(value)) {
    throw new AuthServiceError(400, "invalid_id", `A valid ${label} is required`)
  }
  return value
}

function serializeAuthUser(row) {
  if (!row) return null
  const roles = Array.isArray(row.roles) ? [...row.roles].sort() : []
  const permissions = Array.isArray(row.permissions) ? [...row.permissions].sort() : []
  return {
    id: row.id || row.user_id,
    email: row.email,
    displayName: row.display_name,
    isActive: Boolean(row.is_active),
    deactivatedAt: row.deactivated_at || null,
    lastLoginAt: row.last_login_at || null,
    createdAt: row.created_at || null,
    authProvider: row.auth_provider || "local",
    supabaseSyncStatus: row.supabase_sync_status || "synced",
    supabaseSyncAttempts: Number(row.supabase_sync_attempts || 0),
    supabaseSyncLastErrorCode: row.supabase_sync_last_error_code || null,
    supabaseSyncLastAttemptAt: row.supabase_sync_last_attempt_at || null,
    roles,
    permissions,
    author: row.author_id
      ? {
          id: row.author_id,
          slug: row.author_slug || null,
          displayName: row.author_display_name || row.display_name,
          contributorType: row.author_contributor_type || "internal"
        }
      : null
  }
}

function maskEmail(email) {
  const [local, domain] = String(email || "").split("@")
  if (!local || !domain) return ""
  const visible = local.length <= 2 ? local[0] : `${local.slice(0, 2)}***`
  return `${visible}@${domain}`
}

function mapRepoError(error) {
  if (error instanceof AuthServiceError) return error
  if (error instanceof AuthConflictError) {
    return new AuthServiceError(409, error.code, error.message)
  }
  if (error instanceof AuthBadRequestError) {
    return new AuthServiceError(400, error.code, error.message)
  }
  return error
}

function mapJwtVerificationError(error, {
  defaultCode = "invalid_token",
  defaultMessage = "Authentication verification failed",
  clearCookies = false
} = {}) {
  if (!(error instanceof JwtVerificationError)) {
    return error
  }
  if (error.code === "jwks_unavailable" || error.code === "jwks_not_configured") {
    return new AuthServiceError(
      503,
      "service_unavailable",
      "Authentication service is temporarily unavailable",
      { retryAfterSeconds: 3 }
    )
  }
  return new AuthServiceError(
    401,
    defaultCode,
    defaultMessage,
    clearCookies ? { clearCookies: true } : {}
  )
}

function computeRemainingSeconds(expUnixSeconds, nowMs = Date.now()) {
  if (typeof expUnixSeconds !== "number" || !Number.isFinite(expUnixSeconds)) {
    throw new AuthServiceError(401, "invalid_token", "Access token expiration claim is required", {
      clearCookies: true
    })
  }
  const delta = Math.floor(expUnixSeconds - Math.floor(nowMs / 1000))
  if (delta <= 0) {
    throw new AuthServiceError(401, "access_token_expired", "Access token has expired")
  }
  return delta
}

function createAuthService({
  authRepository,
  supabaseClient = null,
  jwtVerifier = null,
  mailService = null,
  auditLogger = null,
  env = {},
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
} = {}) {
  if (!authRepository) {
    throw new TypeError("authRepository is required")
  }

  function getEncryptionSecret() {
    const secret = String(env.AUTH_TOKEN_ENCRYPTION_KEY || "")
    if (secret.length < 32) {
      throw new AuthServiceError(
        503,
        "auth_not_configured",
        "Authentication encryption configuration is unavailable"
      )
    }
    return secret
  }

  function getCsrfSecret() {
    const secret = typeof env.AUTH_CSRF_SECRET === "string" ? env.AUTH_CSRF_SECRET : ""
    if (secret.length < 32) {
      throw new AuthServiceError(
        503,
        "auth_not_configured",
        "Authentication CSRF secret configuration is unavailable"
      )
    }
    return secret
  }

  function assertSupabaseReady({ requireAdmin = false } = {}) {
    if (!supabaseClient || !jwtVerifier || !supabaseClient.isConfigured()) {
      throw new AuthServiceError(
        503,
        "auth_not_configured",
        "Authentication provider is not configured"
      )
    }
    if (requireAdmin && !supabaseClient.isAdminConfigured()) {
      throw new AuthServiceError(
        503,
        "auth_not_configured",
        "Authentication administrator capability is not configured"
      )
    }
  }

  async function writeAudit(entry) {
    if (!auditLogger) return
    await auditLogger.recordSafely(entry)
  }

  async function buildRateLimitScopes(email, ipAddress) {
    const ipKey = ipAddress ? `ip:${await sha256Hex(ipAddress)}` : null
    const pairKey = `ip_email:${await sha256Hex(`${ipAddress || "unknown"}:${email}`)}`
    return {
      ipKey,
      pairKey,
      allKeys: ipKey ? [ipKey, pairKey] : [pairKey]
    }
  }

  async function enforceLoginRateLimits(email, ipAddress) {
    const scopes = await buildRateLimitScopes(email, ipAddress)
    const rows = await authRepository.checkRateLimits(scopes.allKeys)
    const blocked = rows.find((row) => row.is_blocked)
    if (blocked) {
      await writeAudit({
        action: "auth.login_rate_limited",
        entityType: "auth_rate_limits",
        details: { scope: blocked.scope_key.split(":")[0] },
        ipAddress
      })
      throw new AuthServiceError(
        429,
        "too_many_attempts",
        "Too many authentication attempts. Please try again later."
      )
    }
    return scopes
  }

  async function recordFailedLoginAttempt(scopes) {
    await authRepository.recordRateLimitAttempt({
      scopeKey: scopes.pairKey,
      windowSeconds: IP_EMAIL_RATE_WINDOW_SECONDS,
      maxAttempts: IP_EMAIL_RATE_MAX_ATTEMPTS,
      blockSeconds: RATE_BLOCK_SECONDS
    })
    if (scopes.ipKey) {
      await authRepository.recordRateLimitAttempt({
        scopeKey: scopes.ipKey,
        windowSeconds: IP_RATE_WINDOW_SECONDS,
        maxAttempts: IP_RATE_MAX_ATTEMPTS,
        blockSeconds: RATE_BLOCK_SECONDS
      })
    }
  }

  async function enforceIpRateLimit(prefix, ipAddress, auditAction) {
    const scopeKey = `${prefix}:${await sha256Hex(ipAddress || "unknown")}`
    const rows = await authRepository.checkRateLimits([scopeKey])
    if (rows.some((row) => row.is_blocked)) {
      await writeAudit({
        action: auditAction,
        entityType: "auth_rate_limits",
        details: { scope: prefix },
        ipAddress
      })
      throw new AuthServiceError(
        429,
        "too_many_attempts",
        "Too many authentication attempts. Please try again later."
      )
    }
    return scopeKey
  }

  async function recordIpRateAttempt(scopeKey, maxAttempts) {
    await authRepository.recordRateLimitAttempt({
      scopeKey,
      windowSeconds: IP_RATE_WINDOW_SECONDS,
      maxAttempts,
      blockSeconds: RATE_BLOCK_SECONDS
    })
  }

  async function prepareEncryptedSessionArtifacts({ supabaseTokens, expectedSub }) {
    let claims
    try {
      claims = await jwtVerifier.verifyAccessToken(supabaseTokens.access_token)
    } catch (error) {
      throw mapJwtVerificationError(error)
    }
    if (!claims.sub || !claims.sessionId) {
      throw new AuthServiceError(401, "invalid_token", "Valid Supabase subject and session binding are required")
    }
    if (expectedSub && claims.sub !== expectedSub) {
      throw new AuthServiceError(401, "invalid_credentials", "Invalid email or password")
    }
    const encryptionKey = getEncryptionSecret()
    const csrfSecret = getCsrfSecret()
    const accessMaxAgeSeconds = computeRemainingSeconds(claims.exp)
    const sessionId = globalThis.crypto.randomUUID()
    const sessionToken = generateOpaqueToken(32)
    const csrfToken = await deriveSessionCsrfToken({
      rawToken: sessionToken,
      sessionId,
      secret: csrfSecret
    })
    const [
      tokenHash,
      csrfTokenHash,
      refreshTokenEnc,
      accessTokenEnc
    ] = await Promise.all([
      sha256Hex(sessionToken),
      sha256Hex(csrfToken),
      encryptSecret(supabaseTokens.refresh_token, encryptionKey),
      encryptSecret(supabaseTokens.access_token, encryptionKey)
    ])
    const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString()

    return {
      claims,
      sessionId,
      sessionToken,
      tokenHash,
      csrfToken,
      csrfTokenHash,
      refreshTokenEnc,
      accessTokenEnc,
      accessToken: supabaseTokens.access_token,
      accessMaxAgeSeconds,
      accessExpiresAt: claims.expiresAt,
      expiresAt
    }
  }

  async function syncBanWithSupabase({
    userId,
    supabaseUserId,
    isActive,
    currentAttempts = 0,
    activeTokens = [],
    actorUserId = null,
    ipAddress = null,
    userAgent = null
  }) {
    if (!supabaseUserId) {
      return authRepository.recordSupabaseSyncResult({
        userId,
        syncStatus: "failed",
        lastErrorCode: "missing_supabase_id",
        incrementAttempt: true
      })
    }
    if (!supabaseClient || !supabaseClient.isAdminConfigured()) {
      return authRepository.recordSupabaseSyncResult({
        userId,
        syncStatus: isActive ? "unban_pending" : "ban_pending",
        lastErrorCode: "supabase_admin_not_configured",
        incrementAttempt: true
      })
    }

    try {
      await supabaseClient.updateAdminUserById({
        userId: supabaseUserId,
        attributes: {
          ban_duration: isActive ? "none" : "876000h"
        }
      })

      if (!isActive && Array.isArray(activeTokens) && activeTokens.length > 0) {
        const encryptionKey = String(env.AUTH_TOKEN_ENCRYPTION_KEY || "")
        if (encryptionKey.length >= 32) {
          for (const row of activeTokens) {
            const jwt = await decryptSecret(row.supabase_access_token_enc, encryptionKey).catch(() => null)
            if (jwt) {
              await supabaseClient.logoutSession({
                accessToken: jwt,
                scope: "global",
                useAdminKey: true
              }).catch(() => {})
              break
            }
          }
        }
      }

      const updated = await authRepository.recordSupabaseSyncResult({
        userId,
        syncStatus: "synced",
        lastErrorCode: null,
        incrementAttempt: false
      })

      await writeAudit({
        userId: actorUserId,
        action: "admin.supabase_sync_succeeded",
        entityType: "user",
        entityId: userId,
        details: { targetActive: Boolean(isActive) },
        ipAddress,
        userAgent
      })
      return updated
    } catch (error) {
      const errorCode = error instanceof SupabaseAuthError
        ? error.code
        : "supabase_sync_error"
      const retryable = error instanceof SupabaseAuthError ? error.retryable : true
      const nextStatus = !retryable || currentAttempts + 1 >= MAX_AUTO_SYNC_ATTEMPTS
        ? "failed"
        : (isActive ? "unban_pending" : "ban_pending")

      const updated = await authRepository.recordSupabaseSyncResult({
        userId,
        syncStatus: nextStatus,
        lastErrorCode: errorCode,
        incrementAttempt: true
      })

      await writeAudit({
        userId: actorUserId,
        action: "admin.supabase_sync_failed",
        entityType: "user",
        entityId: userId,
        details: { syncStatus: nextStatus, errorCode },
        ipAddress,
        userAgent
      })
      return updated
    }
  }

  async function tryDecodeValidCommittedAccess(accessTokenEnc, expectedSub, expectedSessionId) {
    if (!accessTokenEnc || !expectedSub || !expectedSessionId) return null
    const encryptionKey = getEncryptionSecret()
    const accessToken = await decryptSecret(accessTokenEnc, encryptionKey).catch(() => null)
    if (!accessToken) return null
    try {
      const claims = await jwtVerifier.verifyAccessToken(accessToken)
      if (claims.sub !== expectedSub || claims.sessionId !== expectedSessionId) {
        return null
      }
      return {
        accessToken,
        accessMaxAgeSeconds: computeRemainingSeconds(claims.exp),
        expiresAt: claims.expiresAt
      }
    } catch {
      return null
    }
  }

  async function performUpstreamRefreshAndCommit({ sessionId, claim }) {
    const encryptionKey = getEncryptionSecret()
    const currentRefreshToken = await decryptSecret(claim.refreshTokenEnc, encryptionKey).catch(() => null)
    if (!currentRefreshToken) {
      await authRepository.revokeSessionById(sessionId, "missing_refresh_token").catch(() => {})
      throw new AuthServiceError(401, "session_expired", "Session has expired. Please sign in again.", {
        clearCookies: true
      })
    }

    let rotated
    try {
      rotated = await supabaseClient.refreshSession({ refreshToken: currentRefreshToken })
    } catch (error) {
      await authRepository.releaseRefreshLease({ sessionId, leaseId: claim.leaseId }).catch(() => {})
      if (error instanceof SupabaseAuthError && error.category === "invalid_grant") {
        await authRepository.revokeSessionById(sessionId, "upstream_refresh_revoked").catch(() => {})
        await writeAudit({
          userId: claim.userId || null,
          action: "auth.refresh_revoked",
          entityType: "user_session",
          entityId: sessionId,
          details: { reason: error.code }
        })
        throw new AuthServiceError(401, "session_expired", "Session has expired. Please sign in again.", {
          clearCookies: true
        })
      }
      throw new AuthServiceError(
        503,
        "service_unavailable",
        "Authentication service is temporarily unavailable",
        { retryAfterSeconds: 3 }
      )
    }

    if (!claim.supabaseUserId || !claim.supabaseSessionId) {
      await authRepository.revokeSessionById(sessionId, "missing_session_binding").catch(() => {})
      throw new AuthServiceError(401, "session_expired", "Session binding is missing or invalid", {
        clearCookies: true
      })
    }

    let claims
    try {
      claims = await jwtVerifier.verifyAccessToken(rotated.access_token)
    } catch (error) {
      if (error instanceof JwtVerificationError) {
        const mapped = mapJwtVerificationError(error, {
          defaultCode: "session_expired",
          defaultMessage: "Session verification failed",
          clearCookies: true
        })
        if (mapped.status === 503) {
          await authRepository.releaseRefreshLease({ sessionId, leaseId: claim.leaseId }).catch(() => {})
          throw mapped
        }
        await authRepository.revokeSessionById(sessionId, "invalid_rotated_jwt").catch(() => {})
        throw mapped
      }
      throw error
    }

    if (claims.sub !== claim.supabaseUserId || claims.sessionId !== claim.supabaseSessionId) {
      await authRepository.revokeSessionById(sessionId, "session_binding_mismatch").catch(() => {})
      await writeAudit({
        userId: claim.userId || null,
        action: "auth.refresh_binding_mismatch",
        entityType: "user_session",
        entityId: sessionId,
        details: {
          subMatched: claims.sub === claim.supabaseUserId,
          sessionMatched: claims.sessionId === claim.supabaseSessionId
        }
      })
      throw new AuthServiceError(401, "session_expired", "Session verification failed", {
        clearCookies: true
      })
    }

    const accessMaxAgeSeconds = computeRemainingSeconds(claims.exp)

    // Preserve rotated tokens in isolate memory across bounded persistence retries.
    const [newRefreshEnc, newAccessEnc] = await Promise.all([
      encryptSecret(rotated.refresh_token, encryptionKey),
      encryptSecret(rotated.access_token, encryptionKey)
    ])

    let lastPersistenceError = null
    for (let attempt = 0; attempt < COMMIT_RETRY_BACKOFFS_MS.length; attempt += 1) {
      try {
        const committed = await authRepository.commitRotatedSessionTokens({
          sessionId,
          leaseId: claim.leaseId,
          expectedGeneration: claim.tokenGeneration,
          refreshTokenEnc: newRefreshEnc,
          accessTokenEnc: newAccessEnc,
          accessTokenExpiresAt: claims.expiresAt,
          supabaseSessionId: claim.supabaseSessionId
        })

        if (committed) {
          return {
            accessToken: rotated.access_token,
            accessMaxAgeSeconds,
            expiresAt: claims.expiresAt,
            tokenGeneration: Number(committed.token_generation)
          }
        }

        // Row count 0 => fenced out by newer generation or revoked session; never overwrite.
        const snapshot = await authRepository.readSessionRefreshSnapshot(sessionId)
        if (!snapshot
          || snapshot.revoked_at
          || !snapshot.session_not_expired
          || !snapshot.is_active
          || snapshot.deactivated_at) {
          throw new AuthServiceError(401, "session_expired", "Session has been revoked", {
            clearCookies: true
          })
        }
        const adopted = await tryDecodeValidCommittedAccess(
          snapshot.supabase_access_token_enc,
          snapshot.supabase_user_id,
          snapshot.supabase_session_id
        )
        if (adopted) {
          return {
            ...adopted,
            tokenGeneration: Number(snapshot.token_generation)
          }
        }
        throw new AuthServiceError(503, "refresh_in_progress", "Session refresh is in progress", {
          retryAfterSeconds: 2
        })
      } catch (error) {
        if (error instanceof AuthServiceError) throw error
        lastPersistenceError = error
        if (attempt < COMMIT_RETRY_BACKOFFS_MS.length - 1) {
          await sleep(COMMIT_RETRY_BACKOFFS_MS[attempt])
        }
      }
    }

    await authRepository.releaseRefreshLease({ sessionId, leaseId: claim.leaseId }).catch(() => {})
    await writeAudit({
      userId: claim.userId || null,
      action: "auth.refresh_persistence_failed",
      entityType: "user_session",
      entityId: sessionId,
      details: { code: lastPersistenceError?.code || "db_error" }
    })
    throw new AuthServiceError(
      503,
      "session_persistence_unavailable",
      "Authentication service is temporarily unavailable",
      { retryAfterSeconds: 3 }
    )
  }

  async function refreshSessionAccessToken({ sessionId }) {
    assertSupabaseReady()

    for (let cycle = 0; cycle < 2; cycle += 1) {
      const leaseId = globalThis.crypto.randomUUID()
      let claim
      try {
        claim = await authRepository.inspectOrClaimRefreshLease({
          sessionId,
          leaseId,
          leaseSeconds: REFRESH_LEASE_SECONDS,
          freshMarginSeconds: 90
        })
      } catch {
        throw new AuthServiceError(
          503,
          "service_unavailable",
          "Authentication service is temporarily unavailable",
          { retryAfterSeconds: 3 }
        )
      }

      if (claim.status === "invalid_session") {
        throw new AuthServiceError(401, "session_expired", "Session has expired or been revoked", {
          clearCookies: true
        })
      }

      if (claim.status === "already_fresh") {
        const fresh = await tryDecodeValidCommittedAccess(
          claim.accessTokenEnc,
          claim.supabaseUserId,
          claim.supabaseSessionId
        )
        if (fresh) {
          return { ...fresh, tokenGeneration: claim.tokenGeneration }
        }
      }

      if (claim.status === "claimed") {
        return performUpstreamRefreshAndCommit({ sessionId, claim })
      }

      if (claim.status === "lease_busy") {
        let shouldRetryClaim = false
        for (const waitMs of REFRESH_FOLLOWER_WAITS_MS) {
          await sleep(waitMs)
          let snapshot
          try {
            snapshot = await authRepository.readSessionRefreshSnapshot(sessionId)
          } catch {
            continue
          }
          if (!snapshot
            || snapshot.revoked_at
            || !snapshot.session_not_expired
            || !snapshot.is_active
            || snapshot.deactivated_at) {
            throw new AuthServiceError(401, "session_expired", "Session has expired or been revoked", {
              clearCookies: true
            })
          }
          if (Number(snapshot.token_generation) > claim.tokenGeneration) {
            const committed = await tryDecodeValidCommittedAccess(
              snapshot.supabase_access_token_enc,
              snapshot.supabase_user_id,
              snapshot.supabase_session_id
            )
            if (committed) {
              return { ...committed, tokenGeneration: Number(snapshot.token_generation) }
            }
          }
          if (!snapshot.lease_active && cycle === 0) {
            shouldRetryClaim = true
            break
          }
        }
        if (shouldRetryClaim) continue
        throw new AuthServiceError(503, "refresh_in_progress", "Session refresh is in progress", {
          retryAfterSeconds: 2
        })
      }
    }

    throw new AuthServiceError(503, "refresh_in_progress", "Session refresh is in progress", {
      retryAfterSeconds: 2
    })
  }

  async function verifyOrphanOwnership({
    claimedInvitation,
    attemptId,
    supabaseUserId,
    email,
    allowPreviousReclaimedAttempt = false
  }) {
    if (!claimedInvitation || claimedInvitation.accepted_at || claimedInvitation.revoked_at) {
      return { safe: false, reason: "invitation_not_available" }
    }
    if (
      claimedInvitation.provisioned_supabase_user_id
      && claimedInvitation.provisioned_supabase_user_id !== supabaseUserId
    ) {
      return { safe: false, reason: "adopted_by_other_identity" }
    }

    const guard = await authRepository.checkInvitationAdoptionGuard({
      invitationId: claimedInvitation.id,
      attemptId,
      supabaseUserId,
      email
    })
    if (!guard.safeToDelete) {
      return { safe: false, reason: guard.reason }
    }

    if (!supabaseClient || !supabaseClient.isAdminConfigured()) {
      return { safe: false, reason: "supabase_admin_not_configured" }
    }

    const remote = await supabaseClient.getAdminUserById({ userId: supabaseUserId }).catch(() => null)
    if (!remote) {
      return { safe: false, reason: "remote_not_found" }
    }
    if (String(remote.email || "").trim().toLowerCase() !== String(email || "").trim().toLowerCase()) {
      return { safe: false, reason: "email_mismatch" }
    }
    if (remote.app_metadata?.sf_invitation_id !== claimedInvitation.id) {
      return { safe: false, reason: "unowned_invitation_metadata" }
    }

    const remoteAttemptId = remote.app_metadata?.sf_provisioning_attempt_id
    if (!remoteAttemptId) {
      return { safe: false, reason: "missing_remote_attempt_metadata" }
    }

    const matchesCurrent = remoteAttemptId === attemptId
    const matchesReclaimedPrevious = allowPreviousReclaimedAttempt
      && Boolean(claimedInvitation.previous_provisioning_attempt_id)
      && remoteAttemptId === claimedInvitation.previous_provisioning_attempt_id

    if (!matchesCurrent && !matchesReclaimedPrevious) {
      return { safe: false, reason: "adopted_by_other_attempt_in_supabase" }
    }

    return { safe: true, reason: "verified_owned_orphan", remote }
  }

  return {
    SESSION_TTL_SECONDS,

    async login({ email: rawEmail, password: rawPassword, ipAddress = null, userAgent = null }) {
      assertSupabaseReady()
      const email = normalizeEmail(rawEmail)
      const password = validatePasswordInput(rawPassword, { forVerification: true })
      const scopes = await enforceLoginRateLimits(email, ipAddress)

      let supabaseTokens
      try {
        supabaseTokens = await supabaseClient.signInWithPassword({ email, password })
      } catch (error) {
        if (error instanceof SupabaseAuthError && error.category === "invalid_grant") {
          const existingLocal = await authRepository.findUserForAuthByEmail(email)
          await recordFailedLoginAttempt(scopes)
          await writeAudit({
            userId: existingLocal?.id || null,
            action: "auth.login_failed",
            entityType: "user",
            entityId: existingLocal?.id || null,
            details: { reason: "invalid_credentials" },
            ipAddress,
            userAgent
          })
          throw new AuthServiceError(401, "invalid_credentials", "Invalid email or password")
        }
        throw new AuthServiceError(
          503,
          "service_unavailable",
          "Authentication service is temporarily unavailable",
          { retryAfterSeconds: 3 }
        )
      }

      let claims
      try {
        claims = await jwtVerifier.verifyAccessToken(supabaseTokens.access_token)
      } catch (error) {
        if (error instanceof JwtVerificationError) {
          const mapped = mapJwtVerificationError(error, {
            defaultCode: "invalid_credentials",
            defaultMessage: "Invalid email or password"
          })
          if (mapped.status === 401) {
            await writeAudit({
              action: "auth.login_jwt_rejected",
              entityType: "user",
              details: { reason: error.code },
              ipAddress,
              userAgent
            })
          }
          throw mapped
        }
        throw error
      }
      const userRow = await authRepository.findUserForAuthBySupabaseId(claims.sub)

      if (!userRow) {
        await supabaseClient.logoutSession({
          accessToken: supabaseTokens.access_token,
          scope: "local"
        }).catch(() => {})
        await recordFailedLoginAttempt(scopes)
        await writeAudit({
          action: "auth.login_unlinked_identity",
          entityType: "user",
          details: { emailDomain: email.split("@")[1] },
          ipAddress,
          userAgent
        })
        throw new AuthServiceError(401, "invalid_credentials", "Invalid email or password")
      }

      if (!userRow.is_active || userRow.deactivated_at) {
        await supabaseClient.logoutSession({
          accessToken: supabaseTokens.access_token,
          scope: "local"
        }).catch(() => {})
        if (userRow.supabase_sync_status === "ban_pending") {
          await syncBanWithSupabase({
            userId: userRow.id,
            supabaseUserId: claims.sub,
            isActive: false
          }).catch(() => {})
        }
        await recordFailedLoginAttempt(scopes)
        await writeAudit({
          userId: userRow.id,
          action: "auth.login_rejected_inactive",
          entityType: "user",
          entityId: userRow.id,
          details: { reason: "account_inactive" },
          ipAddress,
          userAgent
        })
        throw new AuthServiceError(401, "invalid_credentials", "Invalid email or password")
      }

      await authRepository.resetRateLimits(scopes.allKeys)
      const artifacts = await prepareEncryptedSessionArtifacts({
        supabaseTokens,
        expectedSub: userRow.supabase_user_id
      })
      const created = await authRepository.createSession({
        sessionId: artifacts.sessionId,
        userId: userRow.id,
        tokenHash: artifacts.tokenHash,
        csrfTokenHash: artifacts.csrfTokenHash,
        expiresAt: artifacts.expiresAt,
        ipAddress,
        userAgent,
        authProvider: "supabase",
        supabaseSessionId: artifacts.claims.sessionId,
        supabaseRefreshTokenEnc: artifacts.refreshTokenEnc,
        supabaseAccessTokenEnc: artifacts.accessTokenEnc,
        accessTokenExpiresAt: artifacts.accessExpiresAt
      })

      await writeAudit({
        userId: userRow.id,
        action: "auth.login_succeeded",
        entityType: "user_session",
        entityId: created.id,
        details: { roles: userRow.roles || [], authProvider: "supabase" },
        ipAddress,
        userAgent
      })

      return {
        user: serializeAuthUser(userRow),
        sessionToken: artifacts.sessionToken,
        accessToken: artifacts.accessToken,
        accessMaxAgeSeconds: artifacts.accessMaxAgeSeconds,
        csrfToken: artifacts.csrfToken,
        expiresAt: created.expires_at
      }
    },

    async authenticateRequest({ rawSessionToken, rawAccessToken = null, allowExpiredAccess = false }) {
      if (typeof rawSessionToken !== "string" || rawSessionToken.length < 16 || rawSessionToken.length > 256) {
        return { status: "unauthenticated" }
      }

      const tokenHash = await sha256Hex(rawSessionToken)
      const row = await authRepository.findSessionAuthByTokenHash(tokenHash)
      if (!row
        || row.revoked_at
        || !row.expires_at
        || new Date(row.expires_at).getTime() <= Date.now()
        || !row.is_active
        || row.deactivated_at) {
        return { status: "unauthenticated" }
      }

      let needsAccessRefresh = false
      if (row.session_auth_provider !== "supabase" || !row.supabase_user_id || !row.supabase_session_id) {
        return { status: "unauthenticated" }
      }
      if (!jwtVerifier) {
        return { status: "unauthenticated" }
      }
      if (!rawAccessToken) {
        if (!allowExpiredAccess) {
          return {
            status: "access_token_expired",
            sessionId: row.session_id,
            userId: row.user_id
          }
        }
        needsAccessRefresh = true
      } else {
        try {
          const claims = await jwtVerifier.verifyAccessToken(rawAccessToken)
          if (!claims.sub
            || !claims.sessionId
            || claims.sub !== row.supabase_user_id
            || claims.sessionId !== row.supabase_session_id) {
            return { status: "unauthenticated" }
          }
        } catch (error) {
          if (error instanceof JwtVerificationError && error.code === "access_token_expired") {
            if (!allowExpiredAccess) {
              return {
                status: "access_token_expired",
                sessionId: row.session_id,
                userId: row.user_id
              }
            }
            needsAccessRefresh = true
          } else {
            return { status: "unauthenticated" }
          }
        }
      }

      await authRepository.touchSession(row.session_id).catch(() => {})
      return {
        status: "authenticated",
        needsAccessRefresh,
        session: {
          sessionId: row.session_id,
          csrfTokenHash: row.csrf_token_hash,
          tokenGeneration: Number(row.token_generation || 1),
          supabaseSessionId: row.supabase_session_id,
          accessTokenExpiresAt: row.access_token_expires_at || null,
          user: serializeAuthUser(row)
        }
      }
    },

    async refreshSessionAccessToken({ sessionId }) {
      return refreshSessionAccessToken({ sessionId })
    },

    async getSessionCsrfToken({ sessionId, rawToken }) {
      return deriveSessionCsrfToken({
        rawToken,
        sessionId,
        secret: getCsrfSecret()
      })
    },

    async cleanupExpiredRateLimits(windowSeconds = IP_RATE_WINDOW_SECONDS) {
      if (typeof authRepository.cleanupExpiredRateLimits !== "function") return 0
      return authRepository.cleanupExpiredRateLimits(windowSeconds)
    },

    async logout({ rawToken, rawAccessToken = null, actorUserId = null, ipAddress = null, userAgent = null }) {
      if (typeof rawToken === "string" && rawToken.length > 0) {
        const tokenHash = await sha256Hex(rawToken)
        let upstreamAccessToken = rawAccessToken
        if (!upstreamAccessToken) {
          const existing = await authRepository.findSessionAuthByTokenHash(tokenHash).catch(() => null)
          if (existing?.supabase_access_token_enc && String(env.AUTH_TOKEN_ENCRYPTION_KEY || "").length >= 32) {
            upstreamAccessToken = await decryptSecret(
              existing.supabase_access_token_enc,
              String(env.AUTH_TOKEN_ENCRYPTION_KEY)
            ).catch(() => null)
          }
        }

        const revoked = await authRepository.revokeSessionByTokenHash(tokenHash, "logout")
        if (upstreamAccessToken && supabaseClient?.isConfigured()) {
          await supabaseClient.logoutSession({
            accessToken: upstreamAccessToken,
            scope: "local"
          }).catch(() => {})
        }
        if (revoked) {
          await writeAudit({
            userId: actorUserId || revoked.user_id,
            action: "auth.logout",
            entityType: "user_session",
            entityId: revoked.id,
            details: { reason: "logout", scope: "local" },
            ipAddress,
            userAgent
          })
        }
      }
      return { loggedOut: true }
    },

    async createInvitation({
      email: rawEmail,
      roleName: rawRoleName,
      actor,
      ipAddress = null,
      userAgent = null
    }) {
      const email = normalizeEmail(rawEmail)
      const requestedRole = typeof rawRoleName === "string" ? rawRoleName.trim() : ""
      if (!AUTHOR_ROLES.has(requestedRole)) {
        throw new AuthServiceError(
          400,
          "invalid_invitation_role",
          "Invitations can only assign 'author' or 'guest_author' contributor roles"
        )
      }

      const contributorType = requestedRole === "guest_author" ? "guest" : "internal"
      const rawToken = generateOpaqueToken(32)
      const tokenHash = await sha256Hex(rawToken)
      const expiresAt = new Date(Date.now() + INVITATION_TTL_HOURS * 60 * 60 * 1000).toISOString()

      let invitation
      try {
        invitation = await authRepository.createInvitation({
          email,
          roleName: requestedRole,
          contributorType,
          tokenHash,
          invitedByUserId: actor.id,
          expiresAt
        })
      } catch (error) {
        throw mapRepoError(error)
      }

      const allowDevPreview = env.AUTH_ALLOW_DEV_INVITE_LINK === "true"
        || (env.NODE_ENV && env.NODE_ENV !== "production" && env.STARTUPFLASH_WORKER !== "true")
      let deliveryMode = "manual_dev_only"
      let emailMessageId = null

      if (mailService && mailService.isConfigured()) {
        try {
          const sent = await mailService.sendContributorInvitation({
            toEmail: email,
            roleName: requestedRole,
            contributorType,
            rawToken,
            expiresAt: invitation.expires_at
          })
          deliveryMode = sent.provider
          emailMessageId = sent.messageId || null
        } catch (error) {
          await authRepository.revokeInvitation(invitation.id, actor.id).catch(() => {})
          await writeAudit({
            userId: actor.id,
            action: "invitation.email_delivery_failed",
            entityType: "invitation",
            entityId: invitation.id,
            details: {
              errorCode: error instanceof EmailDeliveryError ? error.code : "email_delivery_failed"
            },
            ipAddress,
            userAgent
          })
          throw new AuthServiceError(
            502,
            "email_delivery_failed",
            "Unable to deliver invitation email. Please try again."
          )
        }
      } else if (!allowDevPreview) {
        await authRepository.revokeInvitation(invitation.id, actor.id).catch(() => {})
        throw new AuthServiceError(
          503,
          "email_not_configured",
          "Invitation email delivery is not configured"
        )
      }

      await writeAudit({
        userId: actor.id,
        action: "invitation.created",
        entityType: "invitation",
        entityId: invitation.id,
        details: {
          invitedEmailDomain: email.split("@")[1],
          role: requestedRole,
          contributorType,
          deliveryMode
        },
        ipAddress,
        userAgent
      })

      const invitePath = `/accept-invitation#token=${encodeURIComponent(rawToken)}`

      return {
        invitation: {
          id: invitation.id,
          email: invitation.email,
          role: requestedRole,
          contributorType,
          expiresAt: invitation.expires_at,
          createdAt: invitation.created_at
        },
        deliveryMode,
        ...(emailMessageId ? { messageId: emailMessageId } : {}),
        ...(allowDevPreview ? { devInvitePath: invitePath } : {})
      }
    },

    async listInvitations() {
      const rows = await authRepository.listInvitations()
      return rows.map((row) => ({
        id: row.id,
        email: row.email,
        role: row.role_name,
        contributorType: row.contributor_type,
        expiresAt: row.expires_at,
        acceptedAt: row.accepted_at,
        revokedAt: row.revoked_at,
        revokedReason: row.revoked_reason,
        createdAt: row.created_at,
        invitedByName: row.invited_by_name || null
      }))
    },

    async revokeInvitation({ invitationId, actor, ipAddress = null, userAgent = null }) {
      validateUuid(invitationId, "invitation ID")
      const revoked = await authRepository.revokeInvitation(invitationId, actor.id)
      if (!revoked) {
        throw new AuthServiceError(404, "invitation_not_found", "Pending invitation not found")
      }
      await writeAudit({
        userId: actor.id,
        action: "invitation.revoked",
        entityType: "invitation",
        entityId: revoked.id,
        details: { invitedEmailDomain: String(revoked.email || "").split("@")[1] },
        ipAddress,
        userAgent
      })
      return { id: revoked.id, revoked: true }
    },

    async verifyInvitationToken(rawToken, { ipAddress = null } = {}) {
      const scopeKey = await enforceIpRateLimit(
        "invite_verify_ip",
        ipAddress,
        "invitation.verify_rate_limited"
      )
      if (typeof rawToken !== "string" || rawToken.length < 16 || rawToken.length > 256) {
        await recordIpRateAttempt(scopeKey, INVITE_VERIFY_MAX_ATTEMPTS)
        throw new AuthServiceError(400, "invalid_invitation", "Invitation token is invalid")
      }
      const tokenHash = await sha256Hex(rawToken)
      const invitation = await authRepository.findInvitationByTokenHash(tokenHash)
      if (!invitation || invitation.revoked_at || invitation.accepted_at) {
        await recordIpRateAttempt(scopeKey, INVITE_VERIFY_MAX_ATTEMPTS)
        throw new AuthServiceError(400, "invalid_invitation", "Invitation link is invalid or already used")
      }
      if (new Date(invitation.expires_at).getTime() <= Date.now()) {
        await recordIpRateAttempt(scopeKey, INVITE_VERIFY_MAX_ATTEMPTS)
        throw new AuthServiceError(400, "invitation_expired", "Invitation link has expired")
      }
      await authRepository.resetRateLimits([scopeKey])
      return {
        maskedEmail: maskEmail(invitation.email),
        role: invitation.role_name,
        contributorType: invitation.contributor_type,
        expiresAt: invitation.expires_at
      }
    },

    async acceptInvitation({
      token: rawToken,
      displayName: rawDisplayName,
      password: rawPassword,
      ipAddress = null,
      userAgent = null
    }) {
      assertSupabaseReady({ requireAdmin: true })
      const scopeKey = await enforceIpRateLimit(
        "invite_accept_ip",
        ipAddress,
        "invitation.accept_rate_limited"
      )
      if (typeof rawToken !== "string" || rawToken.length < 16 || rawToken.length > 256) {
        await recordIpRateAttempt(scopeKey, INVITE_ACCEPT_MAX_ATTEMPTS)
        throw new AuthServiceError(400, "invalid_invitation", "Invitation token is invalid")
      }
      const displayName = typeof rawDisplayName === "string" ? rawDisplayName.trim() : ""
      if (displayName.length < 2 || displayName.length > 120) {
        throw new AuthServiceError(400, "invalid_display_name", "Display name must be between 2 and 120 characters")
      }
      const password = validatePasswordInput(rawPassword, { field: "Password", forVerification: false })
      const tokenHash = await sha256Hex(rawToken)
      const attemptId = globalThis.crypto.randomUUID()

      let claimed
      try {
        claimed = await authRepository.claimInvitationProvisioning({
          tokenHash,
          attemptId,
          lockWindowSeconds: 60
        })
      } catch (error) {
        await recordIpRateAttempt(scopeKey, INVITE_ACCEPT_MAX_ATTEMPTS)
        throw mapRepoError(error)
      }

      let supabaseUserId = null
      let createdFreshInSupabase = false
      let supabaseTokens = null

      try {
        try {
          const createdIdentity = await supabaseClient.createAdminUser({
            email: claimed.email,
            password,
            emailConfirm: true,
            appMetadata: {
              sf_invitation_id: claimed.id,
              sf_provisioning_attempt_id: attemptId
            }
          })
          supabaseUserId = createdIdentity.id
          createdFreshInSupabase = true
        } catch (error) {
          if (!(error instanceof SupabaseAuthError) || error.category !== "conflict") {
            throw error
          }

          // Crash-recovery lookup when identity already exists in Supabase
          const existing = await supabaseClient.findAdminUserByEmail({ email: claimed.email })
          if (!existing) {
            throw new AuthServiceError(409, "user_already_exists", "An account with this email already exists")
          }

          const ownership = await verifyOrphanOwnership({
            claimedInvitation: claimed,
            attemptId,
            supabaseUserId: existing.id,
            email: claimed.email,
            allowPreviousReclaimedAttempt: true
          })
          if (!ownership.safe) {
            if (["unowned_invitation_metadata", "email_mismatch"].includes(ownership.reason)) {
              await writeAudit({
                action: "invitation.email_conflict_supabase",
                entityType: "invitation",
                entityId: claimed.id,
                details: { emailDomain: claimed.email.split("@")[1], reason: ownership.reason },
                ipAddress,
                userAgent
              })
              throw new AuthServiceError(409, "user_already_exists", "An account with this email already exists")
            }
            const status = ownership.reason === "invitation_already_accepted"
              ? "invitation_already_used"
              : "stale_provisioning_attempt"
            throw new AuthServiceError(409, status, "Invitation is no longer available for activation")
          }

          try {
            supabaseTokens = await supabaseClient.signInWithPassword({
              email: claimed.email,
              password
            })
            const preUpdateCheck = await verifyOrphanOwnership({
              claimedInvitation: claimed,
              attemptId,
              supabaseUserId: existing.id,
              email: claimed.email,
              allowPreviousReclaimedAttempt: true
            })
            if (!preUpdateCheck.safe) {
              throw new AuthServiceError(409, "stale_provisioning_attempt", "Invitation ownership changed concurrently")
            }
            await supabaseClient.updateAdminUserById({
              userId: existing.id,
              attributes: {
                app_metadata: {
                  sf_invitation_id: claimed.id,
                  sf_provisioning_attempt_id: attemptId
                }
              }
            })
            supabaseUserId = existing.id
          } catch (signInErr) {
            if (signInErr instanceof AuthServiceError) throw signInErr
            if (!(signInErr instanceof SupabaseAuthError) || signInErr.category !== "invalid_grant") {
              throw signInErr
            }
            // Password mismatch on verified unadopted orphan: re-verify full ownership & fence immediately before Admin update
            const preUpdateCheck = await verifyOrphanOwnership({
              claimedInvitation: claimed,
              attemptId,
              supabaseUserId: existing.id,
              email: claimed.email,
              allowPreviousReclaimedAttempt: true
            })
            if (!preUpdateCheck.safe) {
              throw new AuthServiceError(409, "stale_provisioning_attempt", "Invitation identity was adopted concurrently")
            }
            await supabaseClient.updateAdminUserById({
              userId: existing.id,
              attributes: {
                password,
                email_confirm: true,
                app_metadata: {
                  sf_invitation_id: claimed.id,
                  sf_provisioning_attempt_id: attemptId
                }
              }
            })
            supabaseUserId = existing.id
          }
        }

        // Persist Supabase ID checkpoint immediately (fenced by attemptId)
        const recorded = await authRepository.recordProvisionedSupabaseIdentity({
          invitationId: claimed.id,
          attemptId,
          supabaseUserId
        })
        if (!recorded) {
          throw new AuthServiceError(
            409,
            "stale_provisioning_attempt",
            "Invitation activation was superseded by a newer attempt"
          )
        }

        if (!supabaseTokens) {
          supabaseTokens = await supabaseClient.signInWithPassword({
            email: claimed.email,
            password
          })
        }

        const artifacts = await prepareEncryptedSessionArtifacts({
          supabaseTokens,
          expectedSub: supabaseUserId
        })

        const completed = await authRepository.completeSupabaseInvitationAcceptance({
          invitationId: claimed.id,
          attemptId,
          supabaseUserId,
          displayName,
          sessionId: artifacts.sessionId,
          tokenHash: artifacts.tokenHash,
          csrfTokenHash: artifacts.csrfTokenHash,
          expiresAt: artifacts.expiresAt,
          refreshTokenEnc: artifacts.refreshTokenEnc,
          accessTokenEnc: artifacts.accessTokenEnc,
          accessTokenExpiresAt: artifacts.accessExpiresAt,
          supabaseSessionId: artifacts.claims.sessionId,
          ipAddress,
          userAgent
        })

        await authRepository.resetRateLimits([scopeKey])
        const fullUser = await authRepository.findUserForAuthBySupabaseId(supabaseUserId)

        await writeAudit({
          userId: completed.user.id,
          action: "invitation.accepted",
          entityType: "invitation",
          entityId: completed.invitationId,
          details: {
            role: completed.roleName,
            contributorType: completed.author.contributor_type,
            authProvider: "supabase"
          },
          ipAddress,
          userAgent
        })

        return {
          user: serializeAuthUser(fullUser),
          sessionToken: artifacts.sessionToken,
          accessToken: artifacts.accessToken,
          accessMaxAgeSeconds: artifacts.accessMaxAgeSeconds,
          csrfToken: artifacts.csrfToken,
          expiresAt: completed.session.expires_at
        }
      } catch (error) {
        // Strict non-deletion adoption gate before any orphan cleanup
        let deletedFreshOrphan = false
        if (supabaseUserId && createdFreshInSupabase) {
          const orphanGuard = await verifyOrphanOwnership({
            claimedInvitation: claimed,
            attemptId,
            supabaseUserId,
            email: claimed.email,
            allowPreviousReclaimedAttempt: false
          }).catch(() => ({ safe: false, reason: "guard_check_failed" }))

          if (orphanGuard.safe) {
            const deleted = await supabaseClient.deleteAdminUserById({ userId: supabaseUserId })
              .then(() => true)
              .catch(() => false)
            if (deleted) {
              deletedFreshOrphan = true
            } else {
              await writeAudit({
                action: "invitation.orphan_reconciliation_required",
                entityType: "invitation",
                entityId: claimed.id,
                details: { supabaseUserId, reason: "delete_failed" },
                ipAddress,
                userAgent
              })
            }
          } else if (!["adopted_by_neon_user", "invitation_already_accepted"].includes(orphanGuard.reason)) {
            await writeAudit({
              action: "invitation.orphan_reconciliation_required",
              entityType: "invitation",
              entityId: claimed.id,
              details: { supabaseUserId, reason: orphanGuard.reason },
              ipAddress,
              userAgent
            })
          }
        }

        await authRepository.markInvitationProvisioningFailed({
          invitationId: claimed.id,
          attemptId,
          clearProvisionedIdentity: deletedFreshOrphan
        }).catch(() => {})

        await recordIpRateAttempt(scopeKey, INVITE_ACCEPT_MAX_ATTEMPTS).catch(() => {})
        if (error instanceof SupabaseAuthError) {
          throw new AuthServiceError(
            error.status >= 500 || error.retryable ? 503 : 400,
            error.retryable ? "service_unavailable" : error.code,
            error.message,
            error.retryable ? { retryAfterSeconds: 3 } : {}
          )
        }
        throw mapRepoError(error)
      }
    },

    async listUsers() {
      const rows = await authRepository.listUsers()
      return rows.map(serializeAuthUser)
    },

    async updateUserStatus({ targetUserId, isActive, actor, ipAddress = null, userAgent = null }) {
      validateUuid(targetUserId, "user ID")
      if (typeof isActive !== "boolean") {
        throw new AuthServiceError(400, "invalid_status", "isActive must be a boolean")
      }
      if (targetUserId === actor.id && isActive === false) {
        throw new AuthServiceError(400, "cannot_deactivate_self", "You cannot deactivate your own active account")
      }

      const target = await authRepository.findUserById(targetUserId)
      if (!target) {
        throw new AuthServiceError(404, "user_not_found", "User not found")
      }

      const actorPermissions = new Set(actor.permissions || [])
      const targetRoles = new Set(target.roles || [])
      if (targetRoles.has("admin") && !actorPermissions.has("roles.manage.super_admin")) {
        throw new AuthServiceError(403, "forbidden", "Only a Super Admin can modify a Super Admin account")
      }

      const activeTokens = !isActive && typeof authRepository.listActiveSupabaseAccessTokensForUser === "function"
        ? await authRepository.listActiveSupabaseAccessTokensForUser(targetUserId).catch(() => [])
        : []

      let result
      try {
        result = await authRepository.updateUserStatus(targetUserId, isActive)
      } catch (error) {
        throw mapRepoError(error)
      }

      await writeAudit({
        userId: actor.id,
        action: isActive ? "admin.user_activated" : "admin.user_deactivated",
        entityType: "user",
        entityId: targetUserId,
        details: { revokedSessions: result.revokedCount },
        ipAddress,
        userAgent
      })

      if (result.user?.supabase_user_id) {
        await syncBanWithSupabase({
          userId: targetUserId,
          supabaseUserId: result.user.supabase_user_id,
          isActive,
          currentAttempts: Number(target.supabase_sync_attempts || 0),
          activeTokens,
          actorUserId: actor.id,
          ipAddress,
          userAgent
        })
      }

      const refreshed = await authRepository.findUserById(targetUserId)
      return {
        user: serializeAuthUser(refreshed),
        revokedSessions: result.revokedCount
      }
    },

    async reconcileUserSupabaseSync({ targetUserId, actor, ipAddress = null, userAgent = null }) {
      validateUuid(targetUserId, "user ID")
      const target = await authRepository.findUserById(targetUserId)
      if (!target) {
        throw new AuthServiceError(404, "user_not_found", "User not found")
      }

      const actorPermissions = new Set(actor.permissions || [])
      const targetRoles = new Set(target.roles || [])
      if (targetRoles.has("admin") && !actorPermissions.has("roles.manage.super_admin")) {
        throw new AuthServiceError(403, "forbidden", "Only a Super Admin can synchronize a Super Admin account")
      }

      if (!target.supabase_user_id) {
        await authRepository.recordSupabaseSyncResult({
          userId: targetUserId,
          syncStatus: "failed",
          lastErrorCode: "missing_supabase_id",
          incrementAttempt: true
        })
        throw new AuthServiceError(409, "missing_supabase_id", "User is not linked to a Supabase identity")
      }

      assertSupabaseReady({ requireAdmin: true })
      await syncBanWithSupabase({
        userId: targetUserId,
        supabaseUserId: target.supabase_user_id,
        isActive: Boolean(target.is_active) && !target.deactivated_at,
        currentAttempts: Number(target.supabase_sync_attempts || 0),
        actorUserId: actor.id,
        ipAddress,
        userAgent
      })

      const refreshed = await authRepository.findUserById(targetUserId)
      return {
        user: serializeAuthUser(refreshed)
      }
    },

    async updateUserRoles({ targetUserId, roles: rawRoles, actor, ipAddress = null, userAgent = null }) {
      validateUuid(targetUserId, "user ID")
      if (!Array.isArray(rawRoles) || rawRoles.length === 0) {
        throw new AuthServiceError(400, "invalid_roles", "At least one valid role is required")
      }
      const uniqueRoles = [...new Set(rawRoles.map((r) => String(r || "").trim()))]
      if (uniqueRoles.some((r) => !ASSIGNABLE_ROLES.has(r))) {
        throw new AuthServiceError(400, "invalid_roles", "Requested roles include an unsupported role")
      }

      const target = await authRepository.findUserById(targetUserId)
      if (!target) {
        throw new AuthServiceError(404, "user_not_found", "User not found")
      }

      const actorPermissions = new Set(actor.permissions || [])
      const targetCurrentRoles = new Set(target.roles || [])
      const touchesAdmin = targetCurrentRoles.has("admin") || uniqueRoles.includes("admin")

      if (touchesAdmin && !actorPermissions.has("roles.manage.super_admin")) {
        await writeAudit({
          userId: actor.id,
          action: "admin.role_escalation_blocked",
          entityType: "user",
          entityId: targetUserId,
          details: { attemptedRoles: uniqueRoles },
          ipAddress,
          userAgent
        })
        throw new AuthServiceError(403, "forbidden", "Only a Super Admin can grant or modify Super Admin privileges")
      }

      if (targetUserId === actor.id && !actorPermissions.has("roles.manage.super_admin")) {
        await writeAudit({
          userId: actor.id,
          action: "admin.role_escalation_blocked",
          entityType: "user",
          entityId: targetUserId,
          details: { attemptedRoles: uniqueRoles, reason: "self_modification" },
          ipAddress,
          userAgent
        })
        throw new AuthServiceError(403, "forbidden", "You cannot modify your own roles")
      }

      if (targetUserId === actor.id && targetCurrentRoles.has("admin") && !uniqueRoles.includes("admin")) {
        throw new AuthServiceError(400, "cannot_demote_self", "Super Admins cannot remove their own admin role")
      }

      const contributorType = uniqueRoles.length === 1 && uniqueRoles[0] === "guest_author"
        ? "guest"
        : (uniqueRoles.some((r) => ["admin", "editor", "author"].includes(r)) ? "internal" : null)

      let updated
      try {
        updated = await authRepository.replaceUserRoles(targetUserId, uniqueRoles, { contributorType })
      } catch (error) {
        throw mapRepoError(error)
      }

      await writeAudit({
        userId: actor.id,
        action: "admin.user_roles_updated",
        entityType: "user",
        entityId: targetUserId,
        details: { previousRoles: target.roles || [], nextRoles: uniqueRoles },
        ipAddress,
        userAgent
      })

      return serializeAuthUser(updated)
    },

    async listAuditLogs({ limit = 40 } = {}) {
      if (typeof authRepository.listAuditLogs !== "function") return []
      const rows = await authRepository.listAuditLogs({ limit })
      return rows.map((row) => ({
        id: row.id,
        action: row.action,
        entityType: row.entity_type,
        entityId: row.entity_id,
        details: row.details || {},
        createdAt: row.created_at,
        actor: row.user_id
          ? {
              id: row.user_id,
              displayName: row.actor_display_name || null,
              email: row.actor_email || null
            }
          : null
      }))
    }
  }
}

module.exports = {
  ASSIGNABLE_ROLES,
  AUTHOR_ROLES,
  AuthServiceError,
  COMMIT_RETRY_BACKOFFS_MS,
  REFRESH_FOLLOWER_WAITS_MS,
  REFRESH_LEASE_SECONDS,
  SESSION_TTL_SECONDS,
  createAuthService
}
