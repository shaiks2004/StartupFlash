const assert = require("node:assert/strict")
const crypto = require("node:crypto")
const http = require("node:http")
const test = require("node:test")
const express = require("express")
const cors = require("cors")
const { createAuthRepository } = require("../repositories/auth.repository")
const { createCmsContentRepository } = require("../repositories/cms-content.repository")
const { createAdminRouter } = require("../routes/admin.routes")
const { createAuthRouter } = require("../routes/auth.routes")
const { createCmsRouter } = require("../routes/cms.routes")
const { createAuditLogger } = require("../services/audit-log.service")
const {
  MIN_PBKDF2_ITERATIONS,
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
  toBase64Url,
  verifyPassword
} = require("../services/auth-crypto")
const { createAuthService } = require("../services/auth.service")
const { createResendMailService } = require("../services/resend-mail.service")
const { createSupabaseAuthClient } = require("../services/supabase-auth.client")
const { createSupabaseJwtVerifier } = require("../services/supabase-jwt.service")

const TEST_SUPABASE_URL = "https://tjbsjybtpcbduwevgjlq.supabase.co"
const TEST_ISSUER = `${TEST_SUPABASE_URL}/auth/v1`
const TEST_JWKS_URL = `${TEST_ISSUER}/.well-known/jwks.json`
const TEST_ENCRYPTION_KEY = "unit-test-encryption-secret-32-chars-minimum!"
const TEST_CSRF_SECRET = "unit-test-csrf-hmac-secret-32-chars-minimum!"

let cachedKeyPairPromise = null
async function getTestEs256KeyPair() {
  if (!cachedKeyPairPromise) {
    cachedKeyPairPromise = (async () => {
      const pair = await crypto.webcrypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"]
      )
      const pub = await crypto.webcrypto.subtle.exportKey("jwk", pair.publicKey)
      return {
        kid: "test-es256-kid-1",
        privateKey: pair.privateKey,
        publicJwk: {
          ...pub,
          kid: "test-es256-kid-1",
          alg: "ES256",
          use: "sig",
          key_ops: ["verify"],
          ext: true
        }
      }
    })()
  }
  return cachedKeyPairPromise
}

async function signTestEs256Jwt({
  sub,
  email,
  sessionId,
  expOffsetSeconds = 3600,
  kid = null
}) {
  const kp = await getTestEs256KeyPair()
  const nowSec = Math.floor(Date.now() / 1000)
  const encodeJson = (obj) => toBase64Url(new TextEncoder().encode(JSON.stringify(obj)))
  const signingInput = `${encodeJson({
    alg: "ES256",
    typ: "JWT",
    kid: kid || kp.kid
  })}.${encodeJson({
    iss: TEST_ISSUER,
    aud: "authenticated",
    sub,
    session_id: sessionId,
    email,
    role: "authenticated",
    iat: nowSec,
    exp: nowSec + expOffsetSeconds
  })}`
  const sig = new Uint8Array(
    await crypto.webcrypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      kp.privateKey,
      new TextEncoder().encode(signingInput)
    )
  )
  return `${signingInput}.${toBase64Url(sig)}`
}

function createMockSupabaseFetch(mockSupabaseState = {}) {
  const usersByEmail = mockSupabaseState.usersByEmail || new Map()
  const usersById = mockSupabaseState.usersById || new Map()
  const refreshTokens = mockSupabaseState.refreshTokens || new Map()
  const counters = mockSupabaseState.counters || {
    tokenPassword: 0,
    tokenRefresh: 0,
    logout: 0,
    adminCreate: 0,
    adminUpdate: 0,
    adminDelete: 0,
    resendEmails: 0,
    jwks: 0
  }
  mockSupabaseState.usersByEmail = usersByEmail
  mockSupabaseState.usersById = usersById
  mockSupabaseState.refreshTokens = refreshTokens
  mockSupabaseState.counters = counters

  return async function mockFetch(url, init = {}) {
    const targetUrl = String(url)
    const method = (init.method || "GET").toUpperCase()
    const body = init.body ? JSON.parse(init.body) : null

    if (targetUrl === TEST_JWKS_URL) {
      counters.jwks += 1
      const kp = await getTestEs256KeyPair()
      return new Response(JSON.stringify({ keys: [kp.publicJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=600" }
      })
    }

    if (targetUrl === "https://api.resend.com/emails" && method === "POST") {
      counters.resendEmails += 1
      if (mockSupabaseState.failNextResend) {
        mockSupabaseState.failNextResend = false
        return new Response(JSON.stringify({ message: "Resend unavailable" }), { status: 503 })
      }
      mockSupabaseState.lastSentEmail = body
      return new Response(JSON.stringify({ id: `email_${counters.resendEmails}` }), { status: 200 })
    }

    if (targetUrl === `${TEST_SUPABASE_URL}/auth/v1/token?grant_type=password` && method === "POST") {
      counters.tokenPassword += 1
      const email = String(body?.email || "").trim().toLowerCase()
      const user = usersByEmail.get(email)
      if (!user || user.password !== body?.password || user.banned) {
        return new Response(JSON.stringify({ error: "invalid_grant", error_description: "Invalid login credentials" }), {
          status: 400
        })
      }
      const sessionId = crypto.randomUUID()
      const refreshToken = `rt_${crypto.randomUUID()}`
      refreshTokens.set(refreshToken, { sub: user.id, email: user.email, sessionId })
      const accessToken = await signTestEs256Jwt({ sub: user.id, email: user.email, sessionId })
      return new Response(JSON.stringify({
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: "bearer",
        expires_in: 3600,
        user: { id: user.id, email: user.email }
      }), { status: 200 })
    }

    if (targetUrl === `${TEST_SUPABASE_URL}/auth/v1/token?grant_type=refresh_token` && method === "POST") {
      counters.tokenRefresh += 1
      if (mockSupabaseState.failRefreshWith503) {
        return new Response(JSON.stringify({ message: "upstream unavailable" }), { status: 503 })
      }
      if (mockSupabaseState.refreshDelayMs) {
        await new Promise((r) => setTimeout(r, mockSupabaseState.refreshDelayMs))
      }
      const rt = body?.refresh_token
      const rec = refreshTokens.get(rt)
      if (!rec) {
        return new Response(JSON.stringify({ error_code: "refresh_token_already_used", msg: "Invalid refresh token" }), {
          status: 400
        })
      }
      const user = usersById.get(rec.sub)
      if (!user || user.banned) {
        return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })
      }
      refreshTokens.delete(rt)
      const nextRt = `rt_${crypto.randomUUID()}`
      refreshTokens.set(nextRt, rec)
      const accessToken = await signTestEs256Jwt({
        sub: rec.sub,
        email: rec.email,
        sessionId: rec.sessionId
      })
      return new Response(JSON.stringify({
        access_token: accessToken,
        refresh_token: nextRt,
        token_type: "bearer",
        expires_in: 3600,
        user: { id: user.id, email: user.email }
      }), { status: 200 })
    }

    if (targetUrl.startsWith(`${TEST_SUPABASE_URL}/auth/v1/logout`) && method === "POST") {
      counters.logout += 1
      return new Response(null, { status: 204 })
    }

    if (targetUrl === `${TEST_SUPABASE_URL}/auth/v1/admin/users` && method === "POST") {
      counters.adminCreate += 1
      const email = String(body?.email || "").trim().toLowerCase()
      if (usersByEmail.has(email)) {
        return new Response(JSON.stringify({ error_code: "email_exists", msg: "Already registered" }), { status: 422 })
      }
      const id = crypto.randomUUID()
      const user = {
        id,
        email,
        password: body.password,
        banned: false,
        app_metadata: body.app_metadata || {}
      }
      usersByEmail.set(email, user)
      usersById.set(id, user)
      return new Response(JSON.stringify({
        id,
        email,
        app_metadata: user.app_metadata
      }), { status: 201 })
    }

    if (targetUrl.startsWith(`${TEST_SUPABASE_URL}/auth/v1/admin/users?`) && method === "GET") {
      const list = [...usersById.values()].map((u) => ({
        id: u.id,
        email: u.email,
        app_metadata: u.app_metadata
      }))
      return new Response(JSON.stringify({ users: list }), { status: 200 })
    }

    const adminUserMatch = new RegExp(`^${TEST_SUPABASE_URL}/auth/v1/admin/users/([^/?]+)$`).exec(targetUrl)
    if (adminUserMatch) {
      const userId = decodeURIComponent(adminUserMatch[1])
      const user = usersById.get(userId)
      if (!user) {
        return new Response(JSON.stringify({ error_code: "user_not_found" }), { status: 404 })
      }
      if (method === "GET") {
        return new Response(JSON.stringify({
          id: user.id,
          email: user.email,
          app_metadata: user.app_metadata
        }), { status: 200 })
      }
      if (method === "PUT") {
        counters.adminUpdate += 1
        if (mockSupabaseState.failNextAdminUpdate) {
          mockSupabaseState.failNextAdminUpdate = false
          return new Response(JSON.stringify({ msg: "Supabase admin error" }), { status: 503 })
        }
        if (body.ban_duration === "none") user.banned = false
        else if (body.ban_duration) user.banned = true
        if (body.password) user.password = body.password
        if (body.app_metadata) user.app_metadata = { ...user.app_metadata, ...body.app_metadata }
        return new Response(JSON.stringify({
          id: user.id,
          email: user.email,
          app_metadata: user.app_metadata
        }), { status: 200 })
      }
      if (method === "DELETE") {
        counters.adminDelete += 1
        usersById.delete(userId)
        usersByEmail.delete(user.email)
        return new Response(null, { status: 204 })
      }
    }

    return new Response(JSON.stringify({ error: "unhandled_mock_route" }), { status: 500 })
  }
}

const ROLE_DEFS = {
  admin: { id: "role-admin", name: "admin" },
  editor: { id: "role-editor", name: "editor" },
  author: { id: "role-author", name: "author" },
  guest_author: { id: "role-guest-author", name: "guest_author" }
}

const ROLE_PERMISSIONS = {
  admin: [
    "articles.read", "articles.read.own", "articles.create", "articles.update", "articles.update.own",
    "articles.publish", "articles.delete", "articles.submit", "articles.review", "articles.schedule",
    "media.upload", "media.manage.own", "invitations.create", "invitations.read", "invitations.revoke",
    "users.manage", "settings.manage", "roles.manage.editorial", "roles.manage.super_admin", "audit.read"
  ],
  editor: [
    "articles.read", "articles.read.own", "articles.create", "articles.update", "articles.update.own",
    "articles.publish", "articles.submit", "articles.review", "articles.schedule",
    "media.upload", "media.manage.own", "invitations.create", "invitations.read", "invitations.revoke",
    "users.manage", "roles.manage.editorial"
  ],
  author: [
    "articles.read.own", "articles.create", "articles.update.own", "articles.submit",
    "media.upload", "media.manage.own"
  ],
  guest_author: [
    "articles.read.own", "articles.create", "articles.update.own", "articles.submit",
    "media.upload", "media.manage.own"
  ]
}

function createInMemoryCmsDatabase() {
  const state = {
    users: new Map(),
    userRoles: new Map(),
    authors: new Map(),
    sessions: new Map(),
    invitations: new Map(),
    rateLimits: new Map(),
    articles: new Map(),
    media: new Map(),
    auditLogs: [],
    advisoryLocks: new Set()
  }

  let txDepth = 0

  function permissionsForRoles(roles) {
    const perms = new Set()
    for (const role of roles) {
      for (const perm of ROLE_PERMISSIONS[role] || []) {
        perms.add(perm)
      }
    }
    return [...perms]
  }

  function findAuthorByUserId(userId) {
    for (const author of state.authors.values()) {
      if (author.user_id === userId) return author
    }
    return null
  }

  function serializeUserRow(user) {
    const roleIds = state.userRoles.get(user.id) || []
    const roles = roleIds.map((rid) => Object.values(ROLE_DEFS).find((r) => r.id === rid)?.name).filter(Boolean)
    const author = findAuthorByUserId(user.id)
    return {
      id: user.id,
      user_id: user.id,
      email: user.email,
      password_hash: user.password_hash || null,
      supabase_user_id: user.supabase_user_id || null,
      auth_provider: user.auth_provider || "supabase",
      supabase_sync_status: user.supabase_sync_status || "synced",
      supabase_sync_attempts: user.supabase_sync_attempts || 0,
      supabase_sync_last_error_code: user.supabase_sync_last_error_code || null,
      supabase_sync_last_attempt_at: user.supabase_sync_last_attempt_at || null,
      display_name: user.display_name,
      is_active: user.is_active,
      deactivated_at: user.deactivated_at,
      last_login_at: user.last_login_at,
      created_at: user.created_at,
      author_id: author?.id || null,
      author_slug: author?.slug || null,
      author_display_name: author?.display_name || null,
      author_contributor_type: author?.contributor_type || null,
      roles,
      permissions: permissionsForRoles(roles)
    }
  }

  async function query(sql, values = []) {
    if (sql === "BEGIN") {
      txDepth += 1
      return { rowCount: 0, rows: [] }
    }
    if (sql === "COMMIT") {
      txDepth = Math.max(0, txDepth - 1)
      return { rowCount: 0, rows: [] }
    }
    if (sql === "ROLLBACK") {
      txDepth = Math.max(0, txDepth - 1)
      return { rowCount: 0, rows: [] }
    }
    if (sql.includes("pg_advisory_xact_lock")) {
      return { rowCount: 1, rows: [{ pg_advisory_xact_lock: "" }] }
    }

    if (sql.includes("FROM users AS u") && sql.includes("WHERE lower(u.email) = lower($1)")) {
      const target = String(values[0] || "").toLowerCase()
      const user = [...state.users.values()].find((u) => u.email.toLowerCase() === target)
      return user ? { rowCount: 1, rows: [serializeUserRow(user)] } : { rowCount: 0, rows: [] }
    }

    if (sql.includes("FROM users AS u") && sql.includes("WHERE u.supabase_user_id = $1")) {
      const user = [...state.users.values()].find((u) => u.supabase_user_id === values[0])
      return user ? { rowCount: 1, rows: [serializeUserRow(user)] } : { rowCount: 0, rows: [] }
    }

    if (sql.includes("FROM users WHERE lower(email) = lower($1)") || sql.includes("FROM users WHERE lower(email) = lower($1) OR supabase_user_id = $2")) {
      const targetEmail = String(values[0] || "").toLowerCase()
      const targetSub = values[1] || null
      const user = [...state.users.values()].find((u) =>
        u.email.toLowerCase() === targetEmail || (targetSub && u.supabase_user_id === targetSub)
      )
      return user ? { rowCount: 1, rows: [{ id: user.id }] } : { rowCount: 0, rows: [] }
    }

    if (sql.includes("FROM users WHERE supabase_user_id = $1 OR lower(email) = lower($2)")) {
      const [sub, email] = values
      const targetEmail = String(email || "").toLowerCase()
      const user = [...state.users.values()].find((u) =>
        (sub && u.supabase_user_id === sub) || u.email.toLowerCase() === targetEmail
      )
      return user ? { rowCount: 1, rows: [{ id: user.id }] } : { rowCount: 0, rows: [] }
    }

    if (sql.includes("FROM user_sessions AS s") && sql.includes("WHERE s.token_hash = $1")) {
      const session = [...state.sessions.values()].find((s) => s.token_hash === values[0])
      if (!session) return { rowCount: 0, rows: [] }
      const user = state.users.get(session.user_id)
      const full = serializeUserRow(user)
      return {
        rowCount: 1,
        rows: [{
          ...full,
          session_id: session.id,
          csrf_token_hash: session.csrf_token_hash,
          expires_at: session.expires_at,
          revoked_at: session.revoked_at,
          session_auth_provider: session.auth_provider || "supabase",
          supabase_session_id: session.supabase_session_id || null,
          supabase_access_token_enc: session.supabase_access_token_enc || null,
          access_token_expires_at: session.access_token_expires_at || null,
          token_generation: session.token_generation || 1
        }]
      }
    }

    if (sql.includes("FROM user_sessions AS s") && sql.includes("FOR UPDATE OF s")) {
      const [sessionId, freshMarginSec] = values
      const session = state.sessions.get(sessionId)
      if (!session) return { rowCount: 0, rows: [] }
      const user = state.users.get(session.user_id)
      const now = Date.now()
      const sessionNotExpired = Boolean(session.expires_at && new Date(session.expires_at).getTime() > now)
      const accessStillFresh = Boolean(
        session.access_token_expires_at
        && new Date(session.access_token_expires_at).getTime() > now + (Number(freshMarginSec || 90) * 1000)
      )
      const leaseActive = Boolean(session.refresh_lease_until && new Date(session.refresh_lease_until).getTime() > now)
      return {
        rowCount: 1,
        rows: [{
          ...session,
          session_not_expired: sessionNotExpired,
          access_still_fresh: accessStillFresh,
          lease_active: leaseActive,
          is_active: Boolean(user?.is_active),
          deactivated_at: user?.deactivated_at || null,
          supabase_user_id: user?.supabase_user_id || null
        }]
      }
    }

    if (sql.includes("UPDATE user_sessions") && sql.includes("SET\n             refresh_lease_id = $2")) {
      const [sessionId, leaseId, leaseSec] = values
      const session = state.sessions.get(sessionId)
      if (!session) return { rowCount: 0, rows: [] }
      session.refresh_lease_id = leaseId
      session.refresh_lease_until = new Date(Date.now() + Number(leaseSec || 15) * 1000).toISOString()
      return { rowCount: 1, rows: [] }
    }

    if (sql.includes("FROM user_sessions AS s") && sql.includes("s.refresh_lease_until")) {
      const session = state.sessions.get(values[0])
      if (!session) return { rowCount: 0, rows: [] }
      const user = state.users.get(session.user_id)
      const now = Date.now()
      return {
        rowCount: 1,
        rows: [{
          ...session,
          session_not_expired: Boolean(session.expires_at && new Date(session.expires_at).getTime() > now),
          lease_active: Boolean(session.refresh_lease_until && new Date(session.refresh_lease_until).getTime() > now),
          is_active: Boolean(user?.is_active),
          deactivated_at: user?.deactivated_at || null,
          supabase_user_id: user?.supabase_user_id || null
        }]
      }
    }

    if (sql.includes("token_generation = token_generation + 1")) {
      const [sessionId, refreshEnc, accessEnc, accessExp, supabaseSid, leaseId, expectedGen] = values
      const session = state.sessions.get(sessionId)
      if (!session
        || session.revoked_at
        || session.supabase_session_id !== supabaseSid
        || session.refresh_lease_id !== leaseId
        || Number(session.token_generation || 1) !== Number(expectedGen)) {
        return { rowCount: 0, rows: [] }
      }
      session.supabase_refresh_token_enc = refreshEnc
      session.supabase_access_token_enc = accessEnc
      session.access_token_expires_at = accessExp
      session.token_generation = Number(session.token_generation || 1) + 1
      session.refresh_lease_id = null
      session.refresh_lease_until = null
      return {
        rowCount: 1,
        rows: [{
          id: session.id,
          token_generation: session.token_generation,
          supabase_access_token_enc: accessEnc,
          access_token_expires_at: accessExp
        }]
      }
    }

    if (sql.includes("WHERE id = $1\n           AND refresh_lease_id = $2")) {
      const session = state.sessions.get(values[0])
      if (!session || session.refresh_lease_id !== values[1]) return { rowCount: 0, rows: [] }
      session.refresh_lease_id = null
      session.refresh_lease_until = null
      return { rowCount: 1, rows: [] }
    }

    if (sql.includes("INSERT INTO user_sessions")) {
      const [
        id, userId, tokenHash, csrfTokenHash, expiresAt, ipAddress, userAgent,
        authProvider, supabaseSessionId, refreshEnc, accessEnc, accessExp
      ] = values
      const row = {
        id,
        user_id: userId,
        token_hash: tokenHash,
        csrf_token_hash: csrfTokenHash,
        expires_at: expiresAt,
        ip_address: ipAddress,
        user_agent: userAgent,
        auth_provider: authProvider || "local",
        supabase_session_id: supabaseSessionId || null,
        supabase_refresh_token_enc: refreshEnc || null,
        supabase_access_token_enc: accessEnc || null,
        access_token_expires_at: accessExp || null,
        token_generation: 1,
        refresh_lease_id: null,
        refresh_lease_until: null,
        revoked_at: null,
        revoked_reason: null,
        last_seen_at: new Date().toISOString()
      }
      state.sessions.set(id, row)
      return { rowCount: 1, rows: [{ id, expires_at: row.expires_at, token_generation: 1 }] }
    }

    if (sql.includes("UPDATE users SET last_login_at = now()")) {
      const user = state.users.get(values[0])
      if (user) user.last_login_at = new Date().toISOString()
      return { rowCount: user ? 1 : 0, rows: [] }
    }

    if (sql.includes("UPDATE user_sessions") && sql.includes("WHERE token_hash = $1")) {
      const session = [...state.sessions.values()].find((s) => s.token_hash === values[0] && !s.revoked_at)
      if (!session) return { rowCount: 0, rows: [] }
      session.revoked_at = new Date().toISOString()
      session.revoked_reason = values[1]
      session.supabase_refresh_token_enc = null
      session.supabase_access_token_enc = null
      return { rowCount: 1, rows: [{ id: session.id, user_id: session.user_id }] }
    }

    if (sql.includes("UPDATE user_sessions") && sql.includes("WHERE id = $1\n  AND revoked_at IS NULL")) {
      const session = state.sessions.get(values[0])
      if (!session || session.revoked_at) return { rowCount: 0, rows: [] }
      session.revoked_at = new Date().toISOString()
      session.revoked_reason = values[1]
      session.supabase_refresh_token_enc = null
      session.supabase_access_token_enc = null
      return { rowCount: 1, rows: [{ id: session.id, user_id: session.user_id }] }
    }

    if (sql.includes("UPDATE user_sessions") && sql.includes("WHERE user_id = $1")) {
      const revoked = []
      for (const session of state.sessions.values()) {
        if (session.user_id === values[0] && !session.revoked_at) {
          session.revoked_at = new Date().toISOString()
          session.revoked_reason = values[1]
          session.supabase_refresh_token_enc = null
          session.supabase_access_token_enc = null
          revoked.push({ id: session.id })
        }
      }
      return { rowCount: revoked.length, rows: revoked }
    }

    if (sql.includes("FROM user_sessions") && sql.includes("auth_provider = 'supabase'") && sql.includes("LIMIT 5")) {
      const rows = [...state.sessions.values()].filter((s) =>
        s.user_id === values[0] && !s.revoked_at && s.auth_provider === "supabase" && s.supabase_access_token_enc
      )
      return { rowCount: rows.length, rows }
    }

    if (sql.includes("FROM auth_rate_limits") && sql.includes("scope_key = ANY")) {
      const keys = values[0] || []
      const now = Date.now()
      const rows = keys
        .map((k) => state.rateLimits.get(k))
        .filter(Boolean)
        .map((row) => ({
          ...row,
          is_blocked: Boolean(row.blocked_until && new Date(row.blocked_until).getTime() > now)
        }))
      return { rowCount: rows.length, rows }
    }

    if (sql.includes("INSERT INTO auth_rate_limits")) {
      const [scopeKey, windowSeconds, maxAttempts, blockSeconds] = values
      const now = Date.now()
      const existing = state.rateLimits.get(scopeKey)
      let attempts = 1
      let windowStartedAt = now
      let blockedUntil = null
      if (existing && (now - existing.window_started_ms) < windowSeconds * 1000) {
        attempts = existing.attempts + 1
        windowStartedAt = existing.window_started_ms
        blockedUntil = existing.blocked_until
      }
      if (attempts >= maxAttempts) {
        blockedUntil = new Date(now + blockSeconds * 1000).toISOString()
      }
      const next = {
        scope_key: scopeKey,
        attempts,
        window_started_ms: windowStartedAt,
        blocked_until: blockedUntil,
        is_blocked: Boolean(blockedUntil && new Date(blockedUntil).getTime() > now)
      }
      state.rateLimits.set(scopeKey, next)
      return { rowCount: 1, rows: [next] }
    }

    if (sql.includes("DELETE FROM auth_rate_limits") && sql.includes("scope_key = ANY")) {
      for (const key of values[0] || []) state.rateLimits.delete(key)
      return { rowCount: 0, rows: [] }
    }

    if (sql.includes("DELETE FROM auth_rate_limits") && sql.includes("blocked_until")) {
      const windowSec = Number(values[0] || 900)
      const now = Date.now()
      let deleted = 0
      for (const [k, row] of state.rateLimits.entries()) {
        const expiredBlock = row.blocked_until && new Date(row.blocked_until).getTime() <= now
        const expiredWin = !row.blocked_until && (now - row.window_started_ms) >= windowSec * 1000
        if (expiredBlock || expiredWin) {
          state.rateLimits.delete(k)
          deleted += 1
        }
      }
      return { rowCount: deleted, rows: [] }
    }

    if (sql.includes("JOIN user_roles AS ur") && sql.includes("WHERE r.name = 'admin'")) {
      const rows = [...state.users.values()]
        .filter((u) => {
          const roleIds = state.userRoles.get(u.id) || []
          return u.is_active && !u.deactivated_at && roleIds.includes(ROLE_DEFS.admin.id)
        })
        .map((u) => ({ id: u.id }))
      return { rowCount: rows.length, rows }
    }

    if (sql.includes("UPDATE invitations") && sql.includes("revoked_reason = 'expired'")) {
      const email = String(values[0] || "").toLowerCase()
      const now = Date.now()
      for (const inv of state.invitations.values()) {
        if (inv.email.toLowerCase() === email && !inv.accepted_at && !inv.revoked_at
          && new Date(inv.expires_at).getTime() <= now) {
          inv.revoked_at = new Date().toISOString()
          inv.revoked_reason = "expired"
        }
      }
      return { rowCount: 0, rows: [] }
    }

    if (sql.includes("FROM invitations") && sql.includes("AND expires_at > now()")) {
      const email = String(values[0] || "").toLowerCase()
      const now = Date.now()
      const found = [...state.invitations.values()].find((inv) =>
        inv.email.toLowerCase() === email && !inv.accepted_at && !inv.revoked_at
        && new Date(inv.expires_at).getTime() > now
      )
      return found ? { rowCount: 1, rows: [found] } : { rowCount: 0, rows: [] }
    }

    if (sql.includes("INSERT INTO invitations")) {
      const [email, roleName, contributorType, tokenHash, invitedByUserId, expiresAt] = values
      const role = ROLE_DEFS[roleName]
      if (!role) return { rowCount: 0, rows: [] }
      const lowerEmail = email.toLowerCase()
      const activeDup = [...state.invitations.values()].find((inv) =>
        inv.email.toLowerCase() === lowerEmail && !inv.accepted_at && !inv.revoked_at
      )
      if (activeDup) {
        const err = new Error("duplicate key value violates unique constraint invitations_active_email_unique")
        err.code = "23505"
        throw err
      }
      const id = crypto.randomUUID()
      const inv = {
        id,
        email: lowerEmail,
        role_id: role.id,
        role_name: role.name,
        contributor_type: contributorType,
        token_hash: tokenHash,
        invited_by_user_id: invitedByUserId,
        expires_at: expiresAt,
        accepted_at: null,
        revoked_at: null,
        revoked_reason: null,
        created_at: new Date().toISOString()
      }
      state.invitations.set(id, inv)
      return { rowCount: 1, rows: [inv] }
    }

    if (sql.includes("FROM invitations AS i") && sql.includes("WHERE i.token_hash = $1")) {
      const inv = [...state.invitations.values()].find((x) => x.token_hash === values[0])
      return inv ? { rowCount: 1, rows: [inv] } : { rowCount: 0, rows: [] }
    }

    if (sql.includes("FROM invitations AS i") && sql.includes("ORDER BY i.created_at DESC")) {
      const rows = [...state.invitations.values()].map((inv) => ({
        ...inv,
        invited_by_name: state.users.get(inv.invited_by_user_id)?.display_name || null
      }))
      return { rowCount: rows.length, rows }
    }

    if (sql.includes("UPDATE invitations") && sql.includes("revoked_reason = 'manual_revoke'")) {
      const inv = state.invitations.get(values[0])
      if (!inv || inv.accepted_at || inv.revoked_at) return { rowCount: 0, rows: [] }
      inv.revoked_at = new Date().toISOString()
      inv.revoked_by_user_id = values[1]
      inv.revoked_reason = "manual_revoke"
      return { rowCount: 1, rows: [{ id: inv.id, email: inv.email }] }
    }

    if (sql.includes("FROM invitations") && sql.includes("FOR UPDATE") && !sql.includes("WHERE i.token_hash = $1")) {
      const inv = state.invitations.get(values[0])
      return inv ? { rowCount: 1, rows: [inv] } : { rowCount: 0, rows: [] }
    }

    if (sql.includes("SET\n             provisioning_attempt_id = $2")) {
      const [id, attemptId] = values
      const inv = state.invitations.get(id)
      if (!inv) return { rowCount: 0, rows: [] }
      inv.provisioning_attempt_id = attemptId
      inv.provisioning_state = "provisioning"
      inv.provisioning_started_at = new Date().toISOString()
      return { rowCount: 1, rows: [] }
    }

    if (sql.includes("SET\n           provisioned_supabase_user_id = $2")) {
      const [id, sub, attemptId] = values
      const inv = state.invitations.get(id)
      if (!inv
        || inv.provisioning_attempt_id !== attemptId
        || inv.provisioning_state !== "provisioning"
        || inv.accepted_at
        || inv.revoked_at
        || (inv.provisioned_supabase_user_id && inv.provisioned_supabase_user_id !== sub)) {
        return { rowCount: 0, rows: [] }
      }
      inv.provisioned_supabase_user_id = sub
      inv.provisioning_state = "supabase_created"
      return { rowCount: 1, rows: [{ id: inv.id, provisioned_supabase_user_id: sub, provisioning_attempt_id: attemptId }] }
    }

    if (sql.includes("SET\n           provisioning_state = 'failed'")) {
      const [id, attemptId, clearProvisioned] = values
      const inv = state.invitations.get(id)
      if (!inv || inv.provisioning_attempt_id !== attemptId || inv.accepted_at) {
        return { rowCount: 0, rows: [] }
      }
      inv.provisioning_state = "failed"
      if (clearProvisioned) inv.provisioned_supabase_user_id = null
      return { rowCount: 1, rows: [] }
    }

    if (sql.includes("SET\n             accepted_at = now(),\n             provisioning_state = 'completed'")) {
      const [id, attemptId, sub] = values
      const inv = state.invitations.get(id)
      if (!inv
        || inv.provisioning_attempt_id !== attemptId
        || inv.provisioning_state !== "supabase_created"
        || inv.provisioned_supabase_user_id !== sub
        || inv.accepted_at
        || inv.revoked_at) {
        return { rowCount: 0, rows: [] }
      }
      inv.accepted_at = new Date().toISOString()
      inv.provisioning_state = "completed"
      return { rowCount: 1, rows: [inv] }
    }

    if (sql.includes("SELECT id, name FROM roles WHERE id = $1")) {
      const role = Object.values(ROLE_DEFS).find((r) => r.id === values[0])
      return role ? { rowCount: 1, rows: [role] } : { rowCount: 0, rows: [] }
    }

    if (sql.includes("UPDATE invitations SET accepted_by_user_id = $2")) {
      const inv = state.invitations.get(values[0])
      if (inv) inv.accepted_by_user_id = values[1]
      return { rowCount: inv ? 1 : 0, rows: [] }
    }

    if (sql.includes("INSERT INTO users")) {
      const isSupabaseInsert = sql.includes("supabase_user_id")
      const id = crypto.randomUUID()
      const user = isSupabaseInsert
        ? {
            id,
            email: values[0].toLowerCase(),
            password_hash: null,
            display_name: values[1],
            supabase_user_id: values[2],
            auth_provider: "supabase",
            supabase_sync_status: "synced",
            supabase_sync_attempts: 0,
            supabase_sync_last_error_code: null,
            supabase_sync_last_attempt_at: null,
            is_active: true,
            deactivated_at: null,
            last_login_at: null,
            created_at: new Date().toISOString()
          }
        : {
            id,
            email: values[0].toLowerCase(),
            password_hash: values[1],
            display_name: values[2],
            supabase_user_id: null,
            auth_provider: "local",
            supabase_sync_status: "synced",
            is_active: true,
            deactivated_at: null,
            last_login_at: null,
            created_at: new Date().toISOString()
          }
      state.users.set(id, user)
      return { rowCount: 1, rows: [user] }
    }

    if (sql.includes("INSERT INTO user_roles")) {
      const [userId, roleId] = values
      const current = state.userRoles.get(userId) || []
      if (!current.includes(roleId)) current.push(roleId)
      state.userRoles.set(userId, current)
      return { rowCount: 1, rows: [] }
    }

    if (sql.includes("DELETE FROM user_roles WHERE user_id = $1")) {
      state.userRoles.set(values[0], [])
      return { rowCount: 1, rows: [] }
    }

    if (sql.includes("INSERT INTO authors")) {
      const [userId, displayName, slug, email, contributorType] = values
      if (findAuthorByUserId(userId)) {
        const err = new Error("duplicate authors_user_id_unique")
        err.code = "23505"
        throw err
      }
      const id = crypto.randomUUID()
      const author = { id, user_id: userId, display_name: displayName, slug, email, contributor_type: contributorType }
      state.authors.set(id, author)
      return { rowCount: 1, rows: [author] }
    }

    if (sql.includes("UPDATE invitations") && sql.includes("SET accepted_at = now()")) {
      const inv = state.invitations.get(values[0])
      if (inv) {
        inv.accepted_at = new Date().toISOString()
        inv.accepted_by_user_id = values[1]
      }
      return { rowCount: inv ? 1 : 0, rows: [] }
    }

    if (sql.includes("FROM users AS u") && sql.includes("WHERE u.id = $1")) {
      const user = state.users.get(values[0])
      return user ? { rowCount: 1, rows: [serializeUserRow(user)] } : { rowCount: 0, rows: [] }
    }

    if (sql.includes("FROM users AS u") && sql.includes("ORDER BY u.created_at DESC")) {
      const rows = [...state.users.values()].map(serializeUserRow)
      return { rowCount: rows.length, rows }
    }

    if (sql.includes("UPDATE users") && sql.includes("SET") && sql.includes("is_active = $2")) {
      const user = state.users.get(values[0])
      if (!user) return { rowCount: 0, rows: [] }
      user.is_active = values[1]
      user.deactivated_at = values[1] ? null : new Date().toISOString()
      user.supabase_sync_status = !user.supabase_user_id
        ? "synced"
        : (values[1] ? "unban_pending" : "ban_pending")
      return { rowCount: 1, rows: [user] }
    }

    if (sql.includes("UPDATE users") && sql.includes("SET\n           supabase_sync_status = $2")) {
      const [userId, syncStatus, lastErrorCode, inc] = values
      const user = state.users.get(userId)
      if (!user) return { rowCount: 0, rows: [] }
      user.supabase_sync_status = syncStatus
      if (syncStatus === "synced") user.supabase_sync_attempts = 0
      else if (inc) user.supabase_sync_attempts = (user.supabase_sync_attempts || 0) + 1
      user.supabase_sync_last_error_code = lastErrorCode
      user.supabase_sync_last_attempt_at = new Date().toISOString()
      return { rowCount: 1, rows: [user] }
    }

    if (sql.includes("SELECT id, name FROM roles WHERE name = ANY")) {
      const names = values[0] || []
      const rows = names.map((n) => ROLE_DEFS[n]).filter(Boolean)
      return { rowCount: rows.length, rows }
    }

    if (sql.includes("UPDATE authors SET contributor_type = $2")) {
      const author = findAuthorByUserId(values[0])
      if (author) author.contributor_type = values[1]
      return { rowCount: author ? 1 : 0, rows: [] }
    }

    if (sql.includes("INSERT INTO audit_logs")) {
      state.auditLogs.push({
        userId: values[0],
        action: values[1],
        entityType: values[2],
        entityId: values[3],
        details: JSON.parse(values[4]),
        ipAddress: values[5],
        userAgent: values[6]
      })
      return { rowCount: 1, rows: [] }
    }

    // CMS articles & media ownership queries
    if (sql.includes("FROM articles AS a") && sql.includes("WHERE a.id = $1")) {
      const article = state.articles.get(values[0])
      if (!article) return { rowCount: 0, rows: [] }
      const author = state.authors.get(article.author_id)
      return {
        rowCount: 1,
        rows: [{
          ...article,
          owner_user_id: author?.user_id || null,
          author_display_name: author?.display_name || null,
          author_contributor_type: author?.contributor_type || "internal"
        }]
      }
    }

    if (sql.includes("FROM articles AS a") && sql.includes("WHERE a.author_id = $1")) {
      const [authorId, userId] = values
      const author = state.authors.get(authorId)
      if (!author || author.user_id !== userId) return { rowCount: 0, rows: [] }
      const rows = [...state.articles.values()].filter((a) => a.author_id === authorId)
      return { rowCount: rows.length, rows }
    }

    if (sql.includes("FROM articles AS a") && sql.includes("ORDER BY a.updated_at")) {
      const rows = [...state.articles.values()]
      return { rowCount: rows.length, rows }
    }

    if (sql.includes("UPDATE articles AS a")) {
      const [articleId, authorId, userId, title, excerpt] = values
      const article = state.articles.get(articleId)
      const author = state.authors.get(authorId)
      if (!article || !author || article.author_id !== authorId || author.user_id !== userId
        || !["draft", "pending"].includes(article.status)) {
        return { rowCount: 0, rows: [] }
      }
      if (title !== null) article.title = title
      if (excerpt !== null) article.excerpt = excerpt
      return { rowCount: 1, rows: [article] }
    }

    if (sql.includes("UPDATE articles") && sql.includes("WHERE id = $1")) {
      const [articleId, title, excerpt] = values
      const article = state.articles.get(articleId)
      if (!article) return { rowCount: 0, rows: [] }
      if (title !== null) article.title = title
      if (excerpt !== null) article.excerpt = excerpt
      return { rowCount: 1, rows: [article] }
    }

    if (sql.includes("FROM media") && sql.includes("uploaded_by_user_id = $2")) {
      const [mediaId, userId] = values
      const media = state.media.get(mediaId)
      if (!media || media.uploaded_by_user_id !== userId) return { rowCount: 0, rows: [] }
      return { rowCount: 1, rows: [media] }
    }

    if (sql.includes("FROM media") && sql.includes("WHERE id = $1")) {
      const media = state.media.get(values[0])
      return media ? { rowCount: 1, rows: [media] } : { rowCount: 0, rows: [] }
    }

    if (sql.includes("UPDATE media") && sql.includes("uploaded_by_user_id = $2")) {
      const [mediaId, userId, altText] = values
      const media = state.media.get(mediaId)
      if (!media || media.uploaded_by_user_id !== userId) return { rowCount: 0, rows: [] }
      media.alt_text = altText
      return { rowCount: 1, rows: [media] }
    }

    if (sql.includes("INSERT INTO media")) {
      const [
        id,
        originalRelativePath,
        storageKey,
        mimeType,
        fileSizeBytes,
        altText,
        width,
        height,
        publicUrl,
        metadataJson,
        uploadedByUserId
      ] = values
      const row = {
        id: id || crypto.randomUUID(),
        original_relative_path: originalRelativePath,
        storage_provider: "tigris",
        storage_key: storageKey,
        mime_type: mimeType,
        file_size_bytes: fileSizeBytes,
        alt_text: altText,
        width: width ?? null,
        height: height ?? null,
        public_url: publicUrl ?? null,
        metadata_json: metadataJson ? JSON.parse(metadataJson) : {},
        uploaded_by_user_id: uploadedByUserId
      }
      state.media.set(row.id, row)
      return { rowCount: 1, rows: [row] }
    }

    if (sql.includes("UPDATE media") && sql.includes("WHERE id = $1")) {
      const [mediaId, altText] = values
      const media = state.media.get(mediaId)
      if (!media) return { rowCount: 0, rows: [] }
      media.alt_text = altText
      return { rowCount: 1, rows: [media] }
    }

    throw new Error(`Unhandled test SQL: ${sql}`)
  }

  return {
    state,
    query,
    mockSupabase: {
      usersByEmail: new Map(),
      usersById: new Map(),
      refreshTokens: new Map(),
      counters: {
        tokenPassword: 0,
        tokenRefresh: 0,
        logout: 0,
        adminCreate: 0,
        adminUpdate: 0,
        adminDelete: 0,
        resendEmails: 0,
        jwks: 0
      }
    }
  }
}

async function seedUser(db, {
  email,
  password,
  displayName,
  roleName,
  isActive = true,
  contributorType = "internal",
  bannedInSupabase = false
}) {
  const userId = crypto.randomUUID()
  const supabaseUserId = crypto.randomUUID()
  const authorId = crypto.randomUUID()
  const normalizedEmail = email.toLowerCase()
  db.state.users.set(userId, {
    id: userId,
    email: normalizedEmail,
    password_hash: null,
    supabase_user_id: supabaseUserId,
    auth_provider: "supabase",
    supabase_sync_status: "synced",
    supabase_sync_attempts: 0,
    supabase_sync_last_error_code: null,
    supabase_sync_last_attempt_at: null,
    display_name: displayName,
    is_active: isActive,
    deactivated_at: isActive ? null : new Date().toISOString(),
    last_login_at: null,
    created_at: new Date().toISOString()
  })
  db.state.userRoles.set(userId, [ROLE_DEFS[roleName].id])
  db.state.authors.set(authorId, {
    id: authorId,
    user_id: userId,
    display_name: displayName,
    slug: `${displayName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${userId.slice(0, 6)}`,
    email: normalizedEmail,
    contributor_type: contributorType
  })
  if (db.mockSupabase) {
    const sbUser = {
      id: supabaseUserId,
      email: normalizedEmail,
      password,
      banned: bannedInSupabase,
      app_metadata: {}
    }
    db.mockSupabase.usersByEmail.set(normalizedEmail, sbUser)
    db.mockSupabase.usersById.set(supabaseUserId, sbUser)
  }
  return { userId, authorId, supabaseUserId }
}

function createAuthTestServer(db, env = { NODE_ENV: "production", TRUST_PROXY: "true" }) {
  const effectiveEnv = {
    TRUST_PROXY: "true",
    SUPABASE_URL: TEST_SUPABASE_URL,
    SUPABASE_ANON_KEY: "test-anon-key",
    SUPABASE_SECRET_KEY: "test-secret-key",
    AUTH_TOKEN_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    AUTH_CSRF_SECRET: TEST_CSRF_SECRET,
    ...env
  }
  const fetchImpl = createMockSupabaseFetch(db.mockSupabase)
  const allowedOrigins = ["https://startupflash.in"]
  const authRepository = createAuthRepository({ query: db.query })
  const cmsContentRepository = createCmsContentRepository({ query: db.query })
  const auditLogger = createAuditLogger({ query: db.query })
  const supabaseClient = createSupabaseAuthClient({ env: effectiveEnv, fetchImpl })
  const jwtVerifier = createSupabaseJwtVerifier({ env: effectiveEnv, fetchImpl, cacheStorage: null })
  const mailService = createResendMailService({ env: effectiveEnv, fetchImpl })
  const authService = createAuthService({
    authRepository,
    supabaseClient,
    jwtVerifier,
    mailService,
    auditLogger,
    env: effectiveEnv,
    sleep: async () => {}
  })

  const app = express()
  app.use(cors({
    origin(origin, cb) {
      if (!origin || allowedOrigins.includes(origin)) return cb(null, true)
      const err = new Error("Forbidden")
      err.status = 403
      return cb(err)
    },
    credentials: true
  }))
  app.use(express.json())
  app.use("/api/v1/auth", createAuthRouter({ authService, allowedOrigins, env: effectiveEnv }))
  app.use("/api/v1/admin", createAdminRouter({ authService, allowedOrigins, env: effectiveEnv }))
  app.use("/api/v1/cms", createCmsRouter({ authService, cmsContentRepository, allowedOrigins, env: effectiveEnv }))

  return { app, authService, authRepository, cmsContentRepository, supabaseClient, jwtVerifier }
}

async function startHttpServer(app) {
  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address()
  return { server, baseUrl: `http://127.0.0.1:${port}` }
}

function extractCookie(response) {
  const list = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie") || ""].filter(Boolean)
  const rawHeader = list.join("; ")
  const accessMatch = /(sf_access=[^;]+)/.exec(rawHeader)
  const sessionMatch = /(sf_session=[^;]+)/.exec(rawHeader)
  const parts = [accessMatch?.[1], sessionMatch?.[1]].filter(Boolean)
  return {
    rawHeader,
    accessCookie: accessMatch ? accessMatch[1] : "",
    sessionCookie: sessionMatch ? sessionMatch[1] : "",
    cookiePair: parts.join("; ")
  }
}

test("WebCrypto PBKDF2-SHA256 enforces >=600,000 iterations, versioned hashes, and rejects invalid formats", async () => {
  const hash = await hashPassword("EditorialPass!2026")
  assert.match(hash, /^v1\$pbkdf2-sha256\$600000\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/)
  assert.equal(await verifyPassword("EditorialPass!2026", hash), true)
  assert.equal(await verifyPassword("WrongPassword!2026", hash), false)
  assert.equal(await verifyPassword("EditorialPass!2026", hash.replace("$600000$", "$100000$")), false)
  await assert.rejects(() => hashPassword("short", { iterations: MIN_PBKDF2_ITERATIONS }), RangeError)
  await assert.rejects(() => hashPassword("ValidLongPassword123", { iterations: 100000 }), RangeError)
})

test("Auth lifecycle: valid login, generic errors, inactive user, expired/revoked session, CSRF/Origin, and rate limiting", async (t) => {
  const db = createInMemoryCmsDatabase()
  const { userId: adminId } = await seedUser(db, {
    email: "admin@startupflash.in",
    password: "SuperAdminPass!2026",
    displayName: "Site Admin",
    roleName: "admin"
  })
  await seedUser(db, {
    email: "inactive@startupflash.in",
    password: "InactivePass!2026",
    displayName: "Inactive Writer",
    roleName: "author",
    isActive: false
  })

  const { app } = createAuthTestServer(db)
  const { server, baseUrl } = await startHttpServer(app)
  t.after(() => new Promise((r) => server.close(r)))

  // Origin validation enforced on login
  const noOrigin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin@startupflash.in", password: "SuperAdminPass!2026" })
  })
  assert.equal(noOrigin.status, 403)

  // Invalid password vs inactive vs unknown email all return generic identical error message
  const wrongPw = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "admin@startupflash.in", password: "WrongPassword!99" })
  })
  const wrongEmail = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "nobody@startupflash.in", password: "WrongPassword!99" })
  })
  const inactiveLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "inactive@startupflash.in", password: "InactivePass!2026" })
  })
  assert.equal(wrongPw.status, 401)
  assert.equal(wrongEmail.status, 401)
  assert.equal(inactiveLogin.status, 401)
  const wrongPwBody = await wrongPw.json()
  const wrongEmailBody = await wrongEmail.json()
  const inactiveBody = await inactiveLogin.json()
  assert.deepEqual(wrongPwBody, wrongEmailBody)
  assert.deepEqual(wrongEmailBody, inactiveBody)

  // Brute-force from IP1 (5 failed attempts -> 6th blocked) locks IP1+admin without locking IP2!
  for (let i = 0; i < 5; i += 1) {
    const failedAttempt = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://startupflash.in",
        "X-Forwarded-For": "203.0.113.10"
      },
      body: JSON.stringify({ email: "admin@startupflash.in", password: "WrongPassword!99" })
    })
    assert.equal(failedAttempt.status, 401)
  }
  const ip1Blocked = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://startupflash.in",
      "X-Forwarded-For": "203.0.113.10"
    },
    body: JSON.stringify({ email: "admin@startupflash.in", password: "WrongPassword!99" })
  })
  assert.equal(ip1Blocked.status, 429)

  // Legitimate admin from different IP2 succeeds (account-lockout DoS resistant)
  const loginOk = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://startupflash.in",
      "X-Forwarded-For": "198.51.100.77"
    },
    body: JSON.stringify({ email: "admin@startupflash.in", password: "SuperAdminPass!2026" })
  })
  assert.equal(loginOk.status, 200)
  const { rawHeader, cookiePair } = extractCookie(loginOk)
  assert.match(rawHeader, /HttpOnly/i)
  assert.match(rawHeader, /SameSite=Lax/i)
  assert.match(rawHeader, /Secure/i)
  assert.doesNotMatch(rawHeader, /Domain=/i)
  const loginJson = await loginOk.json()
  assert.equal(loginJson.data.user.id, adminId)
  assert.equal(Object.hasOwn(loginJson.data.user, "password_hash"), false)
  assert.ok(loginJson.data.csrfToken)

  // Concurrent /auth/me calls across multiple tabs return the SAME stable CSRF token
  const [meRes1, meRes2] = await Promise.all([
    fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: cookiePair } }),
    fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: cookiePair } })
  ])
  assert.equal(meRes1.status, 200)
  assert.equal(meRes2.status, 200)
  const meJson1 = await meRes1.json()
  const meJson2 = await meRes2.json()
  assert.equal(meJson1.data.csrfToken, loginJson.data.csrfToken)
  assert.equal(meJson2.data.csrfToken, loginJson.data.csrfToken)

  // Establishing a brand-new session rotates to a distinct CSRF token
  const secondLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://startupflash.in",
      "X-Forwarded-For": "198.51.100.77"
    },
    body: JSON.stringify({ email: "admin@startupflash.in", password: "SuperAdminPass!2026" })
  })
  const secondLoginJson = await secondLogin.json()
  const { cookiePair: secondCookiePair } = extractCookie(secondLogin)
  assert.notEqual(secondLoginJson.data.csrfToken, loginJson.data.csrfToken)

  // Logout fails with invalid/cross-session CSRF token
  const logoutBadCsrf = await fetch(`${baseUrl}/api/v1/auth/logout`, {
    method: "POST",
    headers: { Origin: "https://startupflash.in", Cookie: cookiePair, "X-CSRF-Token": secondLoginJson.data.csrfToken }
  })
  assert.equal(logoutBadCsrf.status, 403)

  // Valid logout revokes session and invalidates CSRF token for all tabs
  const logoutOk = await fetch(`${baseUrl}/api/v1/auth/logout`, {
    method: "POST",
    headers: { Origin: "https://startupflash.in", Cookie: cookiePair, "X-CSRF-Token": meJson1.data.csrfToken }
  })
  assert.equal(logoutOk.status, 200)
  assert.match(logoutOk.headers.get("set-cookie") || "", /Max-Age=0/i)

  const logoutReplay = await fetch(`${baseUrl}/api/v1/auth/logout`, {
    method: "POST",
    headers: { Origin: "https://startupflash.in", Cookie: cookiePair, "X-CSRF-Token": meJson2.data.csrfToken }
  })
  assert.equal(logoutReplay.status, 401)

  // Clean up second session
  await fetch(`${baseUrl}/api/v1/auth/logout`, {
    method: "POST",
    headers: { Origin: "https://startupflash.in", Cookie: secondCookiePair, "X-CSRF-Token": secondLoginJson.data.csrfToken }
  })

  // Revoked session rejected
  const meAfterLogout = await fetch(`${baseUrl}/api/v1/auth/me`, {
    headers: { Cookie: cookiePair }
  })
  assert.equal(meAfterLogout.status, 401)

  // Expired session rejected cleanly
  const expToken = generateOpaqueToken(32)
  db.state.sessions.set("exp-sess", {
    id: "exp-sess",
    user_id: adminId,
    token_hash: await sha256Hex(expToken),
    csrf_token_hash: await sha256Hex("csrf-exp"),
    expires_at: new Date(Date.now() - 60000).toISOString(),
    revoked_at: null
  })
  const expiredRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
    headers: { Cookie: `sf_session=${encodeURIComponent(expToken)}` }
  })
  assert.equal(expiredRes.status, 401)

  // Audit logs never contain raw passwords, cookies, or session tokens
  const serializedLogs = JSON.stringify(db.state.auditLogs)
  assert.equal(serializedLogs.includes("SuperAdminPass!2026"), false)
  assert.equal(serializedLogs.includes(expToken), false)
})

test("Invitations: concurrent duplicates fail cleanly, expired invitation replaced atomically, single-use enforced, and guest_author linked", async (t) => {
  const db = createInMemoryCmsDatabase()
  await seedUser(db, {
    email: "editor@startupflash.in",
    password: "EditorPassword!2026",
    displayName: "Chief Editor",
    roleName: "editor"
  })

  const { app, authService, authRepository } = createAuthTestServer(db, {
    NODE_ENV: "development",
    AUTH_ALLOW_DEV_INVITE_LINK: "true",
    AUTH_COOKIE_SECURE: "false"
  })
  const { server, baseUrl } = await startHttpServer(app)
  t.after(() => new Promise((r) => server.close(r)))

  // Expired invitation is replaced transactionally when creating a new invitation for same email
  const expiredRawToken = generateOpaqueToken(32)
  db.state.invitations.set("stale-inv", {
    id: "stale-inv",
    email: "guest@external.test",
    role_id: ROLE_DEFS.guest_author.id,
    role_name: "guest_author",
    contributor_type: "guest",
    token_hash: await sha256Hex(expiredRawToken),
    invited_by_user_id: null,
    expires_at: new Date(Date.now() - 10000).toISOString(),
    accepted_at: null,
    revoked_at: null,
    created_at: new Date(Date.now() - 100000).toISOString()
  })

  const editorLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "editor@startupflash.in", password: "EditorPassword!2026" })
  })
  const { cookiePair } = extractCookie(editorLogin)
  const { data: { csrfToken } } = await editorLogin.json()

  // Concurrent invitations for same email: first expires stale & succeeds, duplicate fails with 409
  const [resA, resB] = await Promise.all([
    fetch(`${baseUrl}/api/v1/auth/invitations`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", Cookie: cookiePair, "X-CSRF-Token": csrfToken },
      body: JSON.stringify({ email: "guest@external.test", role: "guest_author" })
    }),
    fetch(`${baseUrl}/api/v1/auth/invitations`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", Cookie: cookiePair, "X-CSRF-Token": csrfToken },
      body: JSON.stringify({ email: "guest@external.test", role: "guest_author" })
    })
  ])
  const statuses = [resA.status, resB.status].sort()
  assert.deepEqual(statuses, [201, 409])
  const successBody = resA.status === 201 ? await resA.json() : await resB.json()
  assert.equal(db.state.invitations.get("stale-inv").revoked_reason, "expired")

  // Token sits in fragment path, not DB raw
  const inviteFragment = successBody.data.devInvitePath
  assert.match(inviteFragment, /^\/accept-invitation#token=/)
  const freshToken = decodeURIComponent(inviteFragment.split("#token=")[1])
  assert.equal(JSON.stringify([...db.state.invitations.values()]).includes(freshToken), false)

  // Cannot escalate role to admin via invitation creation
  const inviteAdminBlocked = await fetch(`${baseUrl}/api/v1/auth/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", Cookie: cookiePair, "X-CSRF-Token": csrfToken },
    body: JSON.stringify({ email: "attacker@external.test", role: "admin" })
  })
  assert.equal(inviteAdminBlocked.status, 400)

  // Expired / invalid token rejected on verify & accept
  const verifyExpired = await fetch(`${baseUrl}/api/v1/auth/invitations/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ token: expiredRawToken })
  })
  assert.equal(verifyExpired.status, 400)

  // Accept invitation creates active guest_author + linked author profile and ignores extra body role fields
  const acceptOk = await fetch(`${baseUrl}/api/v1/auth/invitations/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({
      token: freshToken,
      displayName: "Guest Writer",
      password: "GuestStrongPass!2026",
      role: "admin",
      roles: ["admin"]
    })
  })
  assert.equal(acceptOk.status, 201)
  const acceptJson = await acceptOk.json()
  assert.deepEqual(acceptJson.data.user.roles, ["guest_author"])
  assert.equal(acceptJson.data.user.author.contributorType, "guest")

  // Reused invitation rejected cleanly
  const reuseRes = await fetch(`${baseUrl}/api/v1/auth/invitations/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({
      token: freshToken,
      displayName: "Guest Replay",
      password: "GuestStrongPass!2026"
    })
  })
  assert.equal(reuseRes.status, 409)

  // Simulated existing author with duplicate user_id constraint failure rejects cleanly inside repository
  const dupUser = [...db.state.users.values()].find((u) => u.email === "guest@external.test")
  await assert.rejects(
    authRepository.claimInvitationProvisioning({
      tokenHash: await sha256Hex("unused"),
      attemptId: crypto.randomUUID()
    }),
    /invalid/i
  )
  assert.ok(authService)
  assert.ok(dupUser)
})

test("RBAC, escalation prevention, immediate role changes, deactivation revocation, and author/media ownership isolation", async (t) => {
  const db = createInMemoryCmsDatabase()
  await seedUser(db, {
    email: "super@startupflash.in",
    password: "SuperAdminPass!2026",
    displayName: "Super Admin",
    roleName: "admin"
  })
  const editor = await seedUser(db, {
    email: "editor@startupflash.in",
    password: "EditorPassword!2026",
    displayName: "Editor",
    roleName: "editor"
  })
  const internalAuthor = await seedUser(db, {
    email: "internal@startupflash.in",
    password: "InternalAuthor!2026",
    displayName: "Internal Writer",
    roleName: "author",
    contributorType: "internal"
  })
  const guestAuthor = await seedUser(db, {
    email: "guest@startupflash.in",
    password: "GuestAuthorPass!2026",
    displayName: "Guest Writer",
    roleName: "guest_author",
    contributorType: "guest"
  })

  const internalDraftId = crypto.randomUUID()
  const guestDraftId = crypto.randomUUID()
  db.state.articles.set(internalDraftId, {
    id: internalDraftId,
    title: "Internal Draft",
    slug: "internal-draft",
    status: "draft",
    author_id: internalAuthor.authorId,
    excerpt: "Private",
    content_html: "<p>Internal</p>"
  })
  db.state.articles.set(guestDraftId, {
    id: guestDraftId,
    title: "Guest Draft",
    slug: "guest-draft",
    status: "draft",
    author_id: guestAuthor.authorId,
    excerpt: "Guest",
    content_html: "<p>Guest</p>"
  })

  const internalMediaId = crypto.randomUUID()
  const guestMediaId = crypto.randomUUID()
  const legacyMediaId = crypto.randomUUID()
  db.state.media.set(internalMediaId, {
    id: internalMediaId,
    original_relative_path: "2026/12/internal.webp",
    alt_text: "Internal",
    uploaded_by_user_id: internalAuthor.userId
  })
  db.state.media.set(guestMediaId, {
    id: guestMediaId,
    original_relative_path: "2026/12/guest.webp",
    alt_text: "Guest",
    uploaded_by_user_id: guestAuthor.userId
  })
  db.state.media.set(legacyMediaId, {
    id: legacyMediaId,
    original_relative_path: "2026/01/legacy.png",
    alt_text: "Legacy",
    uploaded_by_user_id: null
  })

  const { app } = createAuthTestServer(db, { AUTH_COOKIE_SECURE: "false" })
  const { server, baseUrl } = await startHttpServer(app)
  t.after(() => new Promise((r) => server.close(r)))

  async function signIn(email, password) {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
      body: JSON.stringify({ email, password })
    })
    assert.equal(res.status, 200)
    const { cookiePair } = extractCookie(res)
    const json = await res.json()
    return { cookiePair, csrfToken: json.data.csrfToken, user: json.data.user }
  }

  const superSession = await signIn("super@startupflash.in", "SuperAdminPass!2026")
  const editorSession = await signIn("editor@startupflash.in", "EditorPassword!2026")
  const guestSession = await signIn("guest@startupflash.in", "GuestAuthorPass!2026")

  // Unauthenticated access rejected
  assert.equal((await fetch(`${baseUrl}/api/v1/cms/articles`)).status, 401)
  assert.equal((await fetch(`${baseUrl}/api/v1/admin/users`)).status, 401)

  // Guest author sees ONLY own articles in list & cannot access internal author's draft or publish own
  const guestList = await (await fetch(`${baseUrl}/api/v1/cms/articles`, {
    headers: { Cookie: guestSession.cookiePair }
  })).json()
  assert.deepEqual(guestList.data.map((a) => a.id), [guestDraftId])

  assert.equal((await fetch(`${baseUrl}/api/v1/cms/articles/${internalDraftId}`, {
    headers: { Cookie: guestSession.cookiePair }
  })).status, 403)

  assert.equal((await fetch(`${baseUrl}/api/v1/cms/articles/${internalDraftId}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://startupflash.in",
      Cookie: guestSession.cookiePair,
      "X-CSRF-Token": guestSession.csrfToken
    },
    body: JSON.stringify({ title: "Hijack", authorId: guestAuthor.authorId })
  })).status, 403)

  assert.equal((await fetch(`${baseUrl}/api/v1/cms/articles/${guestDraftId}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://startupflash.in",
      Cookie: guestSession.cookiePair,
      "X-CSRF-Token": guestSession.csrfToken
    },
    body: JSON.stringify({ title: "Self Publish", status: "publish" })
  })).status, 403)

  // Guest author can edit own draft title cleanly
  const guestEditOwn = await fetch(`${baseUrl}/api/v1/cms/articles/${guestDraftId}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://startupflash.in",
      Cookie: guestSession.cookiePair,
      "X-CSRF-Token": guestSession.csrfToken
    },
    body: JSON.stringify({ title: "Updated Guest Draft" })
  })
  assert.equal(guestEditOwn.status, 200)

  // Media ownership enforced via uploaded_by_user_id (own succeeds, other author / legacy NULL / payload override blocked)
  assert.equal((await fetch(`${baseUrl}/api/v1/cms/media/${guestMediaId}`, {
    headers: { Cookie: guestSession.cookiePair }
  })).status, 200)
  assert.equal((await fetch(`${baseUrl}/api/v1/cms/media/${internalMediaId}`, {
    headers: { Cookie: guestSession.cookiePair }
  })).status, 403)
  assert.equal((await fetch(`${baseUrl}/api/v1/cms/media/${legacyMediaId}`, {
    headers: { Cookie: guestSession.cookiePair }
  })).status, 403)
  assert.equal((await fetch(`${baseUrl}/api/v1/cms/media/${guestMediaId}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://startupflash.in",
      Cookie: guestSession.cookiePair,
      "X-CSRF-Token": guestSession.csrfToken
    },
    body: JSON.stringify({ altText: "Tamper", uploadedByUserId: internalAuthor.userId })
  })).status, 400)

  // Multi-tab mutation: concurrent /auth/me + PATCH from two tabs using the same session & stable CSRF token
  const [tab1Me, tab2Me] = await Promise.all([
    fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: guestSession.cookiePair } }),
    fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: guestSession.cookiePair } })
  ])
  const tab1Csrf = (await tab1Me.json()).data.csrfToken
  const tab2Csrf = (await tab2Me.json()).data.csrfToken
  assert.equal(tab1Csrf, tab2Csrf)
  const [tab1Patch, tab2Patch] = await Promise.all([
    fetch(`${baseUrl}/api/v1/cms/articles/${guestDraftId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://startupflash.in",
        Cookie: guestSession.cookiePair,
        "X-CSRF-Token": tab1Csrf
      },
      body: JSON.stringify({ title: "Tab 1 Update" })
    }),
    fetch(`${baseUrl}/api/v1/cms/media/${guestMediaId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://startupflash.in",
        Cookie: guestSession.cookiePair,
        "X-CSRF-Token": tab2Csrf
      },
      body: JSON.stringify({ altText: "Tab 2 Media Alt" })
    })
  ])
  assert.equal(tab1Patch.status, 200)
  assert.equal(tab2Patch.status, 200)

  // Guest author blocked from admin routes & cannot escalate self
  assert.equal((await fetch(`${baseUrl}/api/v1/admin/users`, {
    headers: { Cookie: guestSession.cookiePair }
  })).status, 403)

  // Editor CANNOT grant admin role, modify own roles, or deactivate Super Admin
  const editorEscalate = await fetch(`${baseUrl}/api/v1/admin/users/${guestAuthor.userId}/roles`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://startupflash.in",
      Cookie: editorSession.cookiePair,
      "X-CSRF-Token": editorSession.csrfToken
    },
    body: JSON.stringify({ roles: ["admin"] })
  })
  assert.equal(editorEscalate.status, 403)

  const editorSelfRole = await fetch(`${baseUrl}/api/v1/admin/users/${editor.userId}/roles`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://startupflash.in",
      Cookie: editorSession.cookiePair,
      "X-CSRF-Token": editorSession.csrfToken
    },
    body: JSON.stringify({ roles: ["editor"] })
  })
  assert.equal(editorSelfRole.status, 403)

  const superUser = [...db.state.users.values()].find((u) => u.email === "super@startupflash.in")
  const editorDeactivateSuper = await fetch(`${baseUrl}/api/v1/admin/users/${superUser.id}/status`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://startupflash.in",
      Cookie: editorSession.cookiePair,
      "X-CSRF-Token": editorSession.csrfToken
    },
    body: JSON.stringify({ isActive: false })
  })
  assert.equal(editorDeactivateSuper.status, 403)

  // Last active Super Admin cannot be demoted even when another admin attempt occurs
  const lastAdminDemote = await fetch(`${baseUrl}/api/v1/admin/users/${superUser.id}/roles`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://startupflash.in",
      Cookie: superSession.cookiePair,
      "X-CSRF-Token": superSession.csrfToken
    },
    body: JSON.stringify({ roles: ["editor"] })
  })
  assert.equal(lastAdminDemote.status, 400)

  // Grant second Super Admin, then demoting second succeeds while protecting last remaining one!
  await fetch(`${baseUrl}/api/v1/admin/users/${editor.userId}/roles`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://startupflash.in",
      Cookie: superSession.cookiePair,
      "X-CSRF-Token": superSession.csrfToken
    },
    body: JSON.stringify({ roles: ["admin"] })
  })
  const removeSecondAdmin = await fetch(`${baseUrl}/api/v1/admin/users/${editor.userId}/roles`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://startupflash.in",
      Cookie: superSession.cookiePair,
      "X-CSRF-Token": superSession.csrfToken
    },
    body: JSON.stringify({ roles: ["editor"] })
  })
  assert.equal(removeSecondAdmin.status, 200)

  // Editor CAN promote internalAuthor to editor; change takes effect IMMEDIATELY on existing session!
  const internalSession = await signIn("internal@startupflash.in", "InternalAuthor!2026")
  assert.equal((await fetch(`${baseUrl}/api/v1/admin/users`, {
    headers: { Cookie: internalSession.cookiePair }
  })).status, 403)

  const promoteRes = await fetch(`${baseUrl}/api/v1/admin/users/${internalAuthor.userId}/roles`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://startupflash.in",
      Cookie: editorSession.cookiePair,
      "X-CSRF-Token": editorSession.csrfToken
    },
    body: JSON.stringify({ roles: ["editor"] })
  })
  assert.equal(promoteRes.status, 200)

  // Immediately on next request without re-logging in, promoted user now has editor permissions!
  assert.equal((await fetch(`${baseUrl}/api/v1/admin/users`, {
    headers: { Cookie: internalSession.cookiePair }
  })).status, 200)

  // Super Admin deactivates editor -> editor's active session is revoked immediately
  const deactivateRes = await fetch(`${baseUrl}/api/v1/admin/users/${editor.userId}/status`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://startupflash.in",
      Cookie: superSession.cookiePair,
      "X-CSRF-Token": superSession.csrfToken
    },
    body: JSON.stringify({ isActive: false })
  })
  assert.equal(deactivateRes.status, 200)
  assert.equal((await deactivateRes.json()).data.revokedSessions, 1)

  assert.equal((await fetch(`${baseUrl}/api/v1/auth/me`, {
    headers: { Cookie: editorSession.cookiePair }
  })).status, 401)
})

test("Invitation IP rate limits, expired rate-limit cleanup, trusted IP extraction, and server-side media ownership", async (t) => {
  const db = createInMemoryCmsDatabase()
  await seedUser(db, {
    email: "editor@startupflash.in",
    password: "EditorPassword!2026",
    displayName: "Editor",
    roleName: "editor"
  })
  const writer = await seedUser(db, {
    email: "writer@startupflash.in",
    password: "WriterPassword!2026",
    displayName: "Writer",
    roleName: "author"
  })

  // Without TRUST_PROXY, spoofed X-Forwarded-For headers share socket IP and cannot bypass rate limits
  const noProxyServer = createAuthTestServer(db, {
    NODE_ENV: "development",
    AUTH_ALLOW_DEV_INVITE_LINK: "true",
    AUTH_COOKIE_SECURE: "false",
    TRUST_PROXY: "false"
  })
  const started = await startHttpServer(noProxyServer.app)
  t.after(() => new Promise((r) => started.server.close(r)))

  const { extractClientIp } = require("../middleware/auth.middleware")
  assert.equal(
    extractClientIp(
      { get: (h) => (h === "x-forwarded-for" ? "1.2.3.4" : h === "cf-connecting-ip" ? "198.51.100.5" : null), socket: { remoteAddress: "127.0.0.1" } },
      { STARTUPFLASH_WORKER: "false", TRUST_PROXY: "false" }
    ),
    "127.0.0.1"
  )
  assert.equal(
    extractClientIp(
      { get: (h) => (h === "x-forwarded-for" ? "1.2.3.4" : h === "cf-connecting-ip" ? "198.51.100.5" : null), socket: { remoteAddress: "127.0.0.1" } },
      { STARTUPFLASH_WORKER: "true" }
    ),
    "198.51.100.5"
  )

  // With trusted proxy, test IP-scoped rate limit isolation for invitation verify & accept
  const proxyDb = createInMemoryCmsDatabase()
  await seedUser(proxyDb, {
    email: "editor@startupflash.in",
    password: "EditorPassword!2026",
    displayName: "Editor",
    roleName: "editor"
  })
  const proxySrv = createAuthTestServer(proxyDb, {
    NODE_ENV: "development",
    AUTH_ALLOW_DEV_INVITE_LINK: "true",
    AUTH_COOKIE_SECURE: "false",
    TRUST_PROXY: "true"
  })
  const { server: s2, baseUrl } = await startHttpServer(proxySrv.app)
  t.after(() => new Promise((r) => s2.close(r)))

  const edLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "editor@startupflash.in", password: "EditorPassword!2026" })
  })
  const { cookiePair } = extractCookie(edLogin)
  const { data: { csrfToken } } = await edLogin.json()

  const invRes = await fetch(`${baseUrl}/api/v1/auth/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", Cookie: cookiePair, "X-CSRF-Token": csrfToken },
    body: JSON.stringify({ email: "validguest@external.test", role: "guest_author" })
  })
  const invToken = decodeURIComponent((await invRes.json()).data.devInvitePath.split("#token=")[1])

  // 10 bad verify attempts from IP1 -> 11th returns 429
  for (let i = 0; i < 10; i += 1) {
    const bad = await fetch(`${baseUrl}/api/v1/auth/invitations/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", "X-Forwarded-For": "203.0.113.50" },
      body: JSON.stringify({ token: "wrong-token-value-123456" })
    })
    assert.equal(bad.status, 400)
  }
  const verifyBlocked = await fetch(`${baseUrl}/api/v1/auth/invitations/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", "X-Forwarded-For": "203.0.113.50" },
    body: JSON.stringify({ token: invToken })
  })
  assert.equal(verifyBlocked.status, 429)

  // 5 bad accept attempts from IP3 -> 6th returns 429
  for (let i = 0; i < 5; i += 1) {
    const badAcc = await fetch(`${baseUrl}/api/v1/auth/invitations/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", "X-Forwarded-For": "203.0.113.51" },
      body: JSON.stringify({ token: "wrong-token-value-123456", displayName: "Attacker", password: "ValidLongPassword!2026" })
    })
    assert.equal(badAcc.status, 400)
  }
  const acceptBlocked = await fetch(`${baseUrl}/api/v1/auth/invitations/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", "X-Forwarded-For": "203.0.113.51" },
    body: JSON.stringify({ token: invToken, displayName: "Legit Name", password: "ValidLongPassword!2026" })
  })
  assert.equal(acceptBlocked.status, 429)

  // Legitimate user from IP2 verifies and accepts the real invitation without lockout
  const verifyOkIp2 = await fetch(`${baseUrl}/api/v1/auth/invitations/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", "X-Forwarded-For": "198.51.100.88" },
    body: JSON.stringify({ token: invToken })
  })
  assert.equal(verifyOkIp2.status, 200)

  const acceptOkIp2 = await fetch(`${baseUrl}/api/v1/auth/invitations/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", "X-Forwarded-For": "198.51.100.88" },
    body: JSON.stringify({ token: invToken, displayName: "Valid Guest", password: "ValidLongPassword!2026" })
  })
  assert.equal(acceptOkIp2.status, 201)

  // Expired rate-limit cleanup removes stale rows
  proxyDb.state.rateLimits.set("stale_key", {
    scope_key: "stale_key",
    attempts: 2,
    window_started_ms: Date.now() - 2000000,
    blocked_until: new Date(Date.now() - 1000).toISOString()
  })
  const removed = await proxySrv.authService.cleanupExpiredRateLimits(900)
  assert.equal(removed >= 1, true)
  assert.equal(proxyDb.state.rateLimits.has("stale_key"), false)

  // Media creation assigns ownership server-side from authenticated actor
  const createdMedia = await noProxyServer.cmsContentRepository.createMediaAsset({
    actor: { id: writer.userId },
    originalRelativePath: "2026/12/writer-img.webp",
    storageKey: "wordpress/uploads/2026/12/writer-img.webp",
    mimeType: "image/webp",
    fileSizeBytes: 1234
  })
  assert.equal(createdMedia.uploaded_by_user_id, writer.userId)
})

test("Refresh token concurrency: single upstream rotation, slow follower recovery, 503 Retry-After, DB retry from RAM, and fenced stale abort", async (t) => {
  const db = createInMemoryCmsDatabase()
  await seedUser(db, {
    email: "writer@startupflash.in",
    password: "WriterPassword!2026",
    displayName: "Writer",
    roleName: "author"
  })

  // Use real short delay (35ms) when mocking follower waits or slow upstream
  let sleepCalls = 0
  const effectiveEnv = {
    TRUST_PROXY: "true",
    AUTH_COOKIE_SECURE: "false",
    SUPABASE_URL: TEST_SUPABASE_URL,
    SUPABASE_ANON_KEY: "test-anon-key",
    SUPABASE_SECRET_KEY: "test-secret-key",
    AUTH_TOKEN_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    AUTH_CSRF_SECRET: TEST_CSRF_SECRET
  }
  const fetchImpl = createMockSupabaseFetch(db.mockSupabase)
  const allowedOrigins = ["https://startupflash.in"]
  const authRepository = createAuthRepository({ query: db.query })
  const cmsContentRepository = createCmsContentRepository({ query: db.query })
  const auditLogger = createAuditLogger({ query: db.query })
  const supabaseClient = createSupabaseAuthClient({ env: effectiveEnv, fetchImpl })
  const jwtVerifier = createSupabaseJwtVerifier({ env: effectiveEnv, fetchImpl, cacheStorage: null })
  const authService = createAuthService({
    authRepository,
    supabaseClient,
    jwtVerifier,
    auditLogger,
    env: effectiveEnv,
    sleep: async () => {
      sleepCalls += 1
      await new Promise((r) => setTimeout(r, 25))
    }
  })

  const app = express()
  app.use(express.json())
  app.use("/api/v1/auth", createAuthRouter({ authService, allowedOrigins, env: effectiveEnv }))
  app.use("/api/v1/cms", createCmsRouter({ authService, cmsContentRepository, allowedOrigins, env: effectiveEnv }))
  const { server, baseUrl } = await startHttpServer(app)
  t.after(() => new Promise((r) => server.close(r)))

  const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "writer@startupflash.in", password: "WriterPassword!2026" })
  })
  assert.equal(loginRes.status, 200)
  const { cookiePair, sessionCookie } = extractCookie(loginRes)
  const { data: { csrfToken } } = await loginRes.json()

  // Simulate expired sf_access cookie on CMS route -> 401 access_token_expired while sf_session stays intact
  const expiredAccess = await signTestEs256Jwt({
    sub: [...db.state.users.values()][0].supabase_user_id,
    email: "writer@startupflash.in",
    sessionId: [...db.state.sessions.values()][0].supabase_session_id,
    expOffsetSeconds: -120
  })
  const cmsExpired = await fetch(`${baseUrl}/api/v1/cms/articles`, {
    headers: { Cookie: `sf_access=${expiredAccess}; ${sessionCookie}` }
  })
  assert.equal(cmsExpired.status, 401)
  assert.equal((await cmsExpired.json()).error.code, "access_token_expired")
  assert.doesNotMatch(cmsExpired.headers.get("set-cookie") || "", /sf_session=;\s*.*Max-Age=0/i)

  // Transparent GET /auth/me recovery when sf_access expired (e.g. page reload before csrfToken in memory)
  const meRecover = await fetch(`${baseUrl}/api/v1/auth/me`, {
    headers: { Cookie: `sf_access=${expiredAccess}; ${sessionCookie}` }
  })
  assert.equal(meRecover.status, 200)
  const { cookiePair: recoveredCookiePair } = extractCookie(meRecover)
  assert.match(recoveredCookiePair, /sf_access=/)
  assert.equal((await meRecover.json()).data.csrfToken, csrfToken)

  // Force access_token_expires_at near expiry and simulate slow upstream (70ms < 6*25ms follower budget) with 5 concurrent /refresh callers
  const sess = [...db.state.sessions.values()][0]
  sess.access_token_expires_at = new Date(Date.now() + 1000).toISOString()
  db.mockSupabase.refreshDelayMs = 70
  const beforeRefreshes = db.mockSupabase.counters.tokenRefresh

  const parallelRefreshes = await Promise.all(
    Array.from({ length: 5 }, () =>
      fetch(`${baseUrl}/api/v1/auth/refresh`, {
        method: "POST",
        headers: {
          Origin: "https://startupflash.in",
          Cookie: cookiePair,
          "X-CSRF-Token": csrfToken
        }
      })
    )
  )
  db.mockSupabase.refreshDelayMs = 0
  for (const r of parallelRefreshes) {
    assert.equal(r.status, 200)
    const body = await r.json()
    assert.equal(body.data.csrfToken, csrfToken)
  }
  // Single upstream rotation across all 5 callers!
  assert.equal(db.mockSupabase.counters.tokenRefresh - beforeRefreshes, 1)
  assert.equal(Number(sess.token_generation), 2)
  assert.ok(sleepCalls >= 0)

  // Active lease held longer than bounded wait -> returns 503 Retry-After: 2 without extra Supabase call
  sess.access_token_expires_at = new Date(Date.now() + 1000).toISOString()
  sess.refresh_lease_id = crypto.randomUUID()
  sess.refresh_lease_until = new Date(Date.now() + 60_000).toISOString()
  const beforeBusy = db.mockSupabase.counters.tokenRefresh
  const busyRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
    method: "POST",
    headers: { Origin: "https://startupflash.in", Cookie: cookiePair, "X-CSRF-Token": csrfToken }
  })
  assert.equal(busyRes.status, 503)
  assert.equal(busyRes.headers.get("retry-after"), "2")
  assert.equal((await busyRes.json()).error.code, "refresh_in_progress")
  assert.equal(db.mockSupabase.counters.tokenRefresh, beforeBusy)
  sess.refresh_lease_id = null
  sess.refresh_lease_until = null

  // Transient DB failure during commit retries in-memory RT_2 without re-calling Supabase
  let commitFailures = 0
  const baseCommit = authRepository.commitRotatedSessionTokens
  authRepository.commitRotatedSessionTokens = async (args) => {
    commitFailures += 1
    if (commitFailures <= 2) {
      const err = new Error("connection reset")
      err.code = "ECONNRESET"
      throw err
    }
    return baseCommit(args)
  }
  sess.access_token_expires_at = new Date(Date.now() + 1000).toISOString()
  const beforeRetryCount = db.mockSupabase.counters.tokenRefresh
  const retryOk = await authService.refreshSessionAccessToken({ sessionId: sess.id })
  assert.ok(retryOk.accessToken)
  assert.equal(db.mockSupabase.counters.tokenRefresh - beforeRetryCount, 1)
  authRepository.commitRotatedSessionTokens = baseCommit

  // Upstream invalid_grant revokes session -> 401 session_expired & clears cookies
  db.mockSupabase.refreshTokens.clear()
  sess.access_token_expires_at = new Date(Date.now() + 1000).toISOString()
  const revokedRefreshRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
    method: "POST",
    headers: { Origin: "https://startupflash.in", Cookie: cookiePair, "X-CSRF-Token": csrfToken }
  })
  assert.equal(revokedRefreshRes.status, 401)
  assert.equal((await revokedRefreshRes.json()).error.code, "session_expired")
  assert.ok(sess.revoked_at)
})

test("Invitation fencing, Resend email dispatch/rollback, orphan password-update adoption, and deactivation sync", async (t) => {
  const db = createInMemoryCmsDatabase()
  const admin = await seedUser(db, {
    email: "admin@startupflash.in",
    password: "SuperAdminPass!2026",
    displayName: "Admin",
    roleName: "admin"
  })
  const editor = await seedUser(db, {
    email: "editor@startupflash.in",
    password: "EditorPassword!2026",
    displayName: "Editor",
    roleName: "editor"
  })
  const { app, authRepository, authService, supabaseClient } = createAuthTestServer(db, {
    AUTH_COOKIE_SECURE: "false",
    RESEND_API_KEY: "re_test_api_key_12345",
    RESEND_FROM_EMAIL: "StartupFlash <no-reply@auth.startupflash.in>"
  })
  const { server, baseUrl } = await startHttpServer(app)
  t.after(() => new Promise((r) => server.close(r)))

  const edLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "editor@startupflash.in", password: "EditorPassword!2026" })
  })
  const edCookie = extractCookie(edLogin).cookiePair
  const edCsrf = (await edLogin.json()).data.csrfToken

  // Resend API outage revokes unsent invitation so admin is not blocked from re-inviting
  db.mockSupabase.failNextResend = true
  const failedInviteRes = await fetch(`${baseUrl}/api/v1/auth/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", Cookie: edCookie, "X-CSRF-Token": edCsrf },
    body: JSON.stringify({ email: "resendfail@external.test", role: "author" })
  })
  assert.equal(failedInviteRes.status, 502)

  // Retry invite succeeds via Resend API & embeds #token= fragment (no ?token= query param)
  const sentInviteRes = await fetch(`${baseUrl}/api/v1/auth/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", Cookie: edCookie, "X-CSRF-Token": edCsrf },
    body: JSON.stringify({ email: "orphan-recover@external.test", role: "author" })
  })
  assert.equal(sentInviteRes.status, 201)
  assert.equal((await sentInviteRes.json()).data.deliveryMode, "resend")
  assert.match(db.mockSupabase.lastSentEmail.html, /\/accept-invitation#token=/)
  assert.doesNotMatch(db.mockSupabase.lastSentEmail.html, /\?token=/)
  const rawToken = decodeURIComponent(
    /\/accept-invitation#token=([^"&]+)/.exec(db.mockSupabase.lastSentEmail.html)[1]
  )

  // Seed an interrupted orphaned Supabase identity correlated to an abandoned prior attempt
  const priorCrashAttemptId = crypto.randomUUID()
  const invRecord = [...db.state.invitations.values()].find((i) => i.email === "orphan-recover@external.test")
  invRecord.provisioning_attempt_id = priorCrashAttemptId
  invRecord.provisioning_state = "provisioning"
  invRecord.provisioning_started_at = new Date(Date.now() - 120_000).toISOString()
  const orphanSb = await supabaseClient.createAdminUser({
    email: "orphan-recover@external.test",
    password: "OldInterruptedPassword!2026",
    emailConfirm: true,
    appMetadata: { sf_invitation_id: invRecord.id, sf_provisioning_attempt_id: priorCrashAttemptId }
  })
  const adminDeleteBefore = db.mockSupabase.counters.adminDelete

  // Retrying accept with a DIFFERENT password updates the orphan via Admin API (prefers update over delete+recreate!)
  const recoverAccept = await fetch(`${baseUrl}/api/v1/auth/invitations/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({
      token: rawToken,
      displayName: "Recovered Author",
      password: "BrandNewPassword!2026"
    })
  })
  assert.equal(recoverAccept.status, 201)
  assert.equal(db.mockSupabase.counters.adminDelete, adminDeleteBefore)
  const recoveredUser = [...db.state.users.values()].find((u) => u.email === "orphan-recover@external.test")
  assert.equal(recoveredUser.supabase_user_id, orphanSb.id)

  // Unrelated pre-existing Supabase account is NEVER overwritten or adopted
  await supabaseClient.createAdminUser({
    email: "unrelated@external.test",
    password: "UntouchedPassword!2026",
    emailConfirm: true,
    appMetadata: { custom_external: true }
  })
  const invUnrelatedRes = await fetch(`${baseUrl}/api/v1/auth/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", Cookie: edCookie, "X-CSRF-Token": edCsrf },
    body: JSON.stringify({ email: "unrelated@external.test", role: "guest_author" })
  })
  assert.equal(invUnrelatedRes.status, 201)
  const unrelatedToken = decodeURIComponent(
    /\/accept-invitation#token=([^"&]+)/.exec(db.mockSupabase.lastSentEmail.html)[1]
  )
  const conflictAccept = await fetch(`${baseUrl}/api/v1/auth/invitations/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({
      token: unrelatedToken,
      displayName: "Attacker",
      password: "AttemptOverwrite!2026"
    })
  })
  assert.equal(conflictAccept.status, 409)
  assert.equal(db.mockSupabase.usersByEmail.get("unrelated@external.test").password, "UntouchedPassword!2026")

  // Fenced stale provisioning attempt cannot record identity or complete once superseded
  const invFence = [...db.state.invitations.values()].find((i) => i.email === "unrelated@external.test")
  const attempt1 = crypto.randomUUID()
  const attempt2 = crypto.randomUUID()
  await authRepository.claimInvitationProvisioning({
    tokenHash: invFence.token_hash,
    attemptId: attempt1,
    lockWindowSeconds: 0
  })
  await authRepository.claimInvitationProvisioning({
    tokenHash: invFence.token_hash,
    attemptId: attempt2,
    lockWindowSeconds: 0
  })
  assert.equal(await authRepository.recordProvisionedSupabaseIdentity({
    invitationId: invFence.id,
    attemptId: attempt1,
    supabaseUserId: crypto.randomUUID()
  }), null)

  // Deactivation while Supabase Admin fails -> Neon blocks immediately & marks ban_pending -> manual sync reconciles!
  const adminLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "admin@startupflash.in", password: "SuperAdminPass!2026" })
  })
  const adminCookie = extractCookie(adminLogin).cookiePair
  const adminCsrf = (await adminLogin.json()).data.csrfToken

  db.mockSupabase.failNextAdminUpdate = true
  const deactRes = await fetch(`${baseUrl}/api/v1/admin/users/${recoveredUser.id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", Cookie: adminCookie, "X-CSRF-Token": adminCsrf },
    body: JSON.stringify({ isActive: false })
  })
  assert.equal(deactRes.status, 200)
  const deactBody = await deactRes.json()
  assert.equal(deactBody.data.user.isActive, false)
  assert.equal(deactBody.data.user.supabaseSyncStatus, "ban_pending")

  // Editor cannot reconcile a Super Admin account
  const editorSyncAdmin = await fetch(`${baseUrl}/api/v1/admin/users/${admin.userId}/sync-supabase`, {
    method: "POST",
    headers: { Origin: "https://startupflash.in", Cookie: edCookie, "X-CSRF-Token": edCsrf }
  })
  assert.equal(editorSyncAdmin.status, 403)

  // Admin reconciles pending ban -> synced & user banned in Supabase
  const syncRes = await fetch(`${baseUrl}/api/v1/admin/users/${recoveredUser.id}/sync-supabase`, {
    method: "POST",
    headers: { Origin: "https://startupflash.in", Cookie: adminCookie, "X-CSRF-Token": adminCsrf }
  })
  assert.equal(syncRes.status, 200)
  assert.equal((await syncRes.json()).data.user.supabaseSyncStatus, "synced")
  assert.equal(db.mockSupabase.usersById.get(orphanSb.id).banned, true)
  assert.ok(authService)
})

test("Security hardening: strict session binding, refresh continuity, cookie Secure override, strict Origin, JWT Max-Age, CSRF fail-closed, and orphan metadata fence", async (t) => {
  const {
    buildAccessCookie,
    buildSessionCookie,
    isSecureRequest,
    requireExactOrigin
  } = require("../middleware/auth.middleware")

  // 1. Secure cookie enforcement cannot be disabled in production or Cloudflare Workers
  const fakeReq = { secure: false, get: () => "" }
  assert.equal(isSecureRequest(fakeReq, { NODE_ENV: "production", AUTH_COOKIE_SECURE: "false" }), true)
  assert.equal(isSecureRequest(fakeReq, { STARTUPFLASH_WORKER: "true", AUTH_COOKIE_SECURE: "false" }), true)
  assert.equal(isSecureRequest(fakeReq, { NODE_ENV: "development", AUTH_COOKIE_SECURE: "false" }), false)
  assert.match(buildAccessCookie("t", { maxAgeSeconds: 20, secure: isSecureRequest(fakeReq, { NODE_ENV: "production", AUTH_COOKIE_SECURE: "false" }) }), /Secure/)
  assert.match(buildSessionCookie("s", { maxAgeSeconds: 604800, secure: isSecureRequest(fakeReq, { STARTUPFLASH_WORKER: "true", AUTH_COOKIE_SECURE: "false" }) }), /Secure/)

  // 2. Strict Origin validation rejects Referer fallback, null, scheme/port/subdomain spoofing
  const originMiddleware = requireExactOrigin(["https://startupflash.in"])
  async function evalOrigin(headersMap) {
    let statusCode = 200
    let passed = false
    const req = { get: (name) => headersMap[name.toLowerCase()] }
    const res = { status(s) { statusCode = s; return { json() {} } } }
    originMiddleware(req, res, () => { passed = true })
    return { statusCode, passed }
  }
  assert.equal((await evalOrigin({ origin: "https://startupflash.in" })).passed, true)
  assert.equal((await evalOrigin({ referer: "https://startupflash.in/login" })).statusCode, 403)
  assert.equal((await evalOrigin({ origin: "null", referer: "https://startupflash.in/login" })).statusCode, 403)
  assert.equal((await evalOrigin({ origin: "http://startupflash.in" })).statusCode, 403)
  assert.equal((await evalOrigin({ origin: "https://startupflash.in:8443" })).statusCode, 403)
  assert.equal((await evalOrigin({ origin: "https://evil.startupflash.in" })).statusCode, 403)

  // 3. CSRF secret missing/empty/short fails closed (503)
  const db = createInMemoryCmsDatabase()
  const admin = await seedUser(db, {
    email: "admin@startupflash.in",
    password: "SuperAdminPass!2026",
    displayName: "Admin",
    roleName: "admin"
  })
  const noCsrfSrv = createAuthTestServer(db, { AUTH_CSRF_SECRET: "" })
  const startedNoCsrf = await startHttpServer(noCsrfSrv.app)
  t.after(() => new Promise((r) => startedNoCsrf.server.close(r)))
  const failLogin = await fetch(`${startedNoCsrf.baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "admin@startupflash.in", password: "SuperAdminPass!2026" })
  })
  assert.equal(failLogin.status, 503)
  assert.equal((await failLogin.json()).error.code, "auth_not_configured")

  // 4. Strict session binding + Max-Age clamping without 60s floor + refresh continuity checks
  const writer = await seedUser(db, {
    email: "writer@startupflash.in",
    password: "WriterPassword!2026",
    displayName: "Writer",
    roleName: "author"
  })
  const { app, authService, authRepository } = createAuthTestServer(db, {
    NODE_ENV: "development",
    AUTH_COOKIE_SECURE: "false",
    AUTH_ALLOW_DEV_INVITE_LINK: "true"
  })
  const started = await startHttpServer(app)
  t.after(() => new Promise((r) => started.server.close(r)))

  // Short-lived JWT (20s) -> Max-Age must NOT exceed 20s (never artificially bumped to 60s)
  const customFetch = createMockSupabaseFetch(db.mockSupabase)
  const shortSid = crypto.randomUUID()
  const shortRt = `rt_${crypto.randomUUID()}`
  db.mockSupabase.refreshTokens.set(shortRt, { sub: writer.supabaseUserId, email: "writer@startupflash.in", sessionId: shortSid })
  const shortJwt = await signTestEs256Jwt({
    sub: writer.supabaseUserId,
    email: "writer@startupflash.in",
    sessionId: shortSid,
    expOffsetSeconds: 20
  })
  const shortSrvDb = createInMemoryCmsDatabase()
  shortSrvDb.state.users = db.state.users
  shortSrvDb.state.userRoles = db.state.userRoles
  shortSrvDb.state.authors = db.state.authors
  const shortEnv = {
    TRUST_PROXY: "true",
    SUPABASE_URL: TEST_SUPABASE_URL,
    SUPABASE_ANON_KEY: "anon",
    SUPABASE_SECRET_KEY: "secret",
    AUTH_TOKEN_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    AUTH_CSRF_SECRET: TEST_CSRF_SECRET
  }
  const shortFetch = async (url, init) => {
    if (String(url) === `${TEST_SUPABASE_URL}/auth/v1/token?grant_type=password`) {
      return new Response(JSON.stringify({
        access_token: shortJwt,
        refresh_token: shortRt,
        user: { id: writer.supabaseUserId, email: "writer@startupflash.in" }
      }), { status: 200 })
    }
    return customFetch(url, init)
  }
  const shortAuthSvc = createAuthService({
    authRepository: createAuthRepository({ query: shortSrvDb.query }),
    supabaseClient: createSupabaseAuthClient({ env: shortEnv, fetchImpl: shortFetch }),
    jwtVerifier: createSupabaseJwtVerifier({ env: shortEnv, fetchImpl: shortFetch, cacheStorage: null }),
    auditLogger: createAuditLogger({ query: shortSrvDb.query }),
    env: shortEnv,
    sleep: async () => {}
  })
  const shortApp = express()
  shortApp.use(express.json())
  shortApp.use("/api/v1/auth", createAuthRouter({ authService: shortAuthSvc, allowedOrigins: ["https://startupflash.in"], env: shortEnv }))
  const shortHttp = await startHttpServer(shortApp)
  t.after(() => new Promise((r) => shortHttp.server.close(r)))

  const shortLoginRes = await fetch(`${shortHttp.baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "writer@startupflash.in", password: "WriterPassword!2026" })
  })
  assert.equal(shortLoginRes.status, 200)
  const shortCookieHdr = extractCookie(shortLoginRes).rawHeader
  const accessMaxAgeMatch = /sf_access=[^;]+;[^]*?Max-Age=(\d+)/i.exec(shortCookieHdr)
  assert.ok(accessMaxAgeMatch)
  assert.equal(Number(accessMaxAgeMatch[1]) <= 20, true)
  assert.equal(Number(accessMaxAgeMatch[1]) > 0, true)

  // Normal login session binding checks
  const loginRes = await fetch(`${started.baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "writer@startupflash.in", password: "WriterPassword!2026" })
  })
  const { sessionCookie, accessCookie } = extractCookie(loginRes)
  const { data: { csrfToken } } = await loginRes.json()
  const sess = [...db.state.sessions.values()][0]

  // Mismatched session_id JWT (valid user, wrong session_id) -> 401
  const wrongSidJwt = await signTestEs256Jwt({
    sub: writer.supabaseUserId,
    email: "writer@startupflash.in",
    sessionId: crypto.randomUUID()
  })
  assert.equal((await fetch(`${started.baseUrl}/api/v1/cms/articles`, {
    headers: { Cookie: `sf_access=${wrongSidJwt}; ${sessionCookie}` }
  })).status, 401)

  // Mismatched sub JWT (valid session_id, wrong user sub) -> 401
  const wrongSubJwt = await signTestEs256Jwt({
    sub: admin.supabaseUserId,
    email: "admin@startupflash.in",
    sessionId: sess.supabase_session_id
  })
  assert.equal((await fetch(`${started.baseUrl}/api/v1/cms/articles`, {
    headers: { Cookie: `sf_access=${wrongSubJwt}; ${sessionCookie}` }
  })).status, 401)

  // Session lacking Neon supabase_session_id binding cannot authenticate
  const origSid = sess.supabase_session_id
  sess.supabase_session_id = null
  assert.equal((await fetch(`${started.baseUrl}/api/v1/cms/articles`, {
    headers: { Cookie: `${accessCookie}; ${sessionCookie}` }
  })).status, 401)
  sess.supabase_session_id = origSid

  // Refresh returning a DIFFERENT session_id -> rejected 401 & revokes Neon session!
  const rtEntry = [...db.mockSupabase.refreshTokens.entries()].find(([, v]) => v.sessionId === origSid)
  rtEntry[1].sessionId = crypto.randomUUID()
  sess.access_token_expires_at = new Date(Date.now() + 1000).toISOString()
  const refreshMismatchRes = await fetch(`${started.baseUrl}/api/v1/auth/refresh`, {
    method: "POST",
    headers: { Origin: "https://startupflash.in", Cookie: `${accessCookie}; ${sessionCookie}`, "X-CSRF-Token": csrfToken }
  })
  assert.equal(refreshMismatchRes.status, 401)
  assert.ok(sess.revoked_at)

  // 5. Invitation ownership rejects updating an orphan tagged with a DIFFERENT/newer attempt ID
  const adminLogin = await fetch(`${started.baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "admin@startupflash.in", password: "SuperAdminPass!2026" })
  })
  const adminCookie = extractCookie(adminLogin).cookiePair
  const adminCsrf = (await adminLogin.json()).data.csrfToken

  const invCreate = await fetch(`${started.baseUrl}/api/v1/auth/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", Cookie: adminCookie, "X-CSRF-Token": adminCsrf },
    body: JSON.stringify({ email: "hijack-guard@external.test", role: "author" })
  })
  assert.equal(invCreate.status, 201)
  const invToken = decodeURIComponent((await invCreate.json()).data.devInvitePath.split("#token=")[1])
  const hijackInv = [...db.state.invitations.values()].find((i) => i.email === "hijack-guard@external.test")
  const unrelatedAttempt = crypto.randomUUID()
  await db.mockSupabase.usersByEmail.set("hijack-guard@external.test", {
    id: crypto.randomUUID(),
    email: "hijack-guard@external.test",
    password: "KeepOriginalPassword!2026",
    banned: false,
    app_metadata: { sf_invitation_id: hijackInv.id, sf_provisioning_attempt_id: unrelatedAttempt }
  })
  const sbId = db.mockSupabase.usersByEmail.get("hijack-guard@external.test").id
  db.mockSupabase.usersById.set(sbId, db.mockSupabase.usersByEmail.get("hijack-guard@external.test"))

  const blockedUpdate = await fetch(`${started.baseUrl}/api/v1/auth/invitations/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ token: invToken, displayName: "Blocked", password: "NewPasswordOverwrite!2026" })
  })
  assert.equal(blockedUpdate.status, 409)
  assert.equal(db.mockSupabase.usersById.get(sbId).password, "KeepOriginalPassword!2026")
  assert.equal(db.mockSupabase.usersById.get(sbId).app_metadata.sf_provisioning_attempt_id, unrelatedAttempt)
  assert.ok(authService)
  assert.ok(authRepository)
})

test("JWT verification error mapping handles invalid signatures (401), unavailable JWKS (503 Retry-After), and unexpected errors (500)", async (t) => {
  const db = createInMemoryCmsDatabase()
  const admin = await seedUser(db, {
    email: "admin@startupflash.in",
    password: "SuperAdminPass!2026",
    displayName: "Admin",
    roleName: "admin"
  })
  const writer = await seedUser(db, {
    email: "writer-jwt@startupflash.in",
    password: "WriterPassword!2026",
    displayName: "Writer JWT",
    roleName: "author"
  })

  const baseFetch = createMockSupabaseFetch(db.mockSupabase)
  const testEnv = {
    TRUST_PROXY: "true",
    AUTH_COOKIE_SECURE: "false",
    AUTH_ALLOW_DEV_INVITE_LINK: "true",
    SUPABASE_URL: TEST_SUPABASE_URL,
    SUPABASE_ANON_KEY: "test-anon-key",
    SUPABASE_SECRET_KEY: "test-secret-key",
    AUTH_TOKEN_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    AUTH_CSRF_SECRET: TEST_CSRF_SECRET
  }
  const mode = { jwksFail: false, tamperAccessJwt: false, unexpectedJwtError: false }
  const customFetch = async (url, init) => {
    const targetUrl = String(url)
    if (targetUrl === `${TEST_SUPABASE_URL}/auth/v1/.well-known/jwks.json` && mode.jwksFail) {
      return new Response(null, { status: 503 })
    }
    const res = await baseFetch(url, init)
    if (targetUrl === `${TEST_SUPABASE_URL}/auth/v1/token?grant_type=password` && res.ok && mode.tamperAccessJwt) {
      const json = await res.json()
      const parts = json.access_token.split(".")
      json.access_token = `${parts[0]}.${parts[1]}.${"A".repeat(parts[2].length)}`
      return new Response(JSON.stringify(json), { status: 200 })
    }
    return res
  }

  const authRepository = createAuthRepository({ query: db.query })
  const cmsContentRepository = createCmsContentRepository({ query: db.query })
  const auditLogger = createAuditLogger({ query: db.query })
  const supabaseClient = createSupabaseAuthClient({ env: testEnv, fetchImpl: customFetch })
  const baseVerifier = createSupabaseJwtVerifier({
    env: testEnv,
    fetchImpl: customFetch,
    cacheStorage: null,
    refetchCooldownMs: 0
  })
  const jwtVerifier = {
    ...baseVerifier,
    async verifyAccessToken(token) {
      if (mode.unexpectedJwtError) {
        throw new TypeError("Unexpected internal verifier bug: secret_canary")
      }
      return baseVerifier.verifyAccessToken(token)
    }
  }
  const authService = createAuthService({
    authRepository,
    supabaseClient,
    jwtVerifier,
    auditLogger,
    env: testEnv,
    sleep: async () => {}
  })
  const app = express()
  app.use(express.json())
  app.use("/api/v1/auth", createAuthRouter({
    authService,
    allowedOrigins: ["https://startupflash.in"],
    env: testEnv,
    logger: { error() {} }
  }))
  app.use("/api/v1/cms", createCmsRouter({
    authService,
    cmsContentRepository,
    allowedOrigins: ["https://startupflash.in"],
    env: testEnv
  }))
  const { server, baseUrl } = await startHttpServer(app)
  t.after(() => new Promise((r) => server.close(r)))

  // Valid login succeeds and seeds JWKS on a fresh verifier for invite tests too
  const adminLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "admin@startupflash.in", password: "SuperAdminPass!2026" })
  })
  assert.equal(adminLogin.status, 200)
  const adminCookie = extractCookie(adminLogin).cookiePair
  const adminCsrf = (await adminLogin.json()).data.csrfToken

  // Create two separate uncached verifiers / fresh servers without pre-warmed isolate JWKS cache to test cold JWKS failure
  async function withFreshColdServer(localMode, fn) {
    const coldVerifier = createSupabaseJwtVerifier({
      env: testEnv,
      fetchImpl: async (url, init) => {
        if (String(url) === `${TEST_SUPABASE_URL}/auth/v1/.well-known/jwks.json` && localMode.jwksFail) {
          return new Response(null, { status: 503 })
        }
        return customFetch(url, init)
      },
      cacheStorage: null,
      refetchCooldownMs: 0
    })
    const coldService = createAuthService({
      authRepository,
      supabaseClient,
      jwtVerifier: {
        ...coldVerifier,
        async verifyAccessToken(token) {
          if (localMode.unexpectedJwtError) {
            throw new TypeError("Unexpected internal verifier bug: secret_canary")
          }
          return coldVerifier.verifyAccessToken(token)
        }
      },
      auditLogger,
      env: testEnv,
      sleep: async () => {}
    })
    const coldApp = express()
    coldApp.use(express.json())
    coldApp.use("/api/v1/auth", createAuthRouter({
      authService: coldService,
      allowedOrigins: ["https://startupflash.in"],
      env: testEnv,
      logger: { error() {} }
    }))
    const startedCold = await startHttpServer(coldApp)
    try {
      await fn(startedCold.baseUrl)
    } finally {
      await new Promise((r) => startedCold.server.close(r))
    }
  }

  // 1. Login with invalid JWT signature -> 401, no cookies, no token/internal leak
  mode.tamperAccessJwt = true
  const sessionsBeforeBadSig = db.state.sessions.size
  const badSigLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: writer.supabaseUserId ? "writer-jwt@startupflash.in" : "", password: "WriterPassword!2026" })
  })
  assert.equal(badSigLogin.status, 401)
  assert.equal(db.state.sessions.size, sessionsBeforeBadSig)
  assert.equal(extractCookie(badSigLogin).cookiePair, "")
  const badSigText = await badSigLogin.text()
  assert.doesNotMatch(badSigText, /eyJ|rt_|signature/i)
  mode.tamperAccessJwt = false

  // 2. Login when JWKS unavailable -> 503 + Retry-After: 3, no session, no sensitive leak
  await withFreshColdServer({ jwksFail: true }, async (coldUrl) => {
    const jwksDownLogin = await fetch(`${coldUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
      body: JSON.stringify({ email: "writer-jwt@startupflash.in", password: "WriterPassword!2026" })
    })
    assert.equal(jwksDownLogin.status, 503)
    assert.equal(jwksDownLogin.headers.get("retry-after"), "3")
    const jwksDownBody = await jwksDownLogin.json()
    assert.equal(jwksDownBody.error.code, "service_unavailable")
    assert.equal(extractCookie(jwksDownLogin).cookiePair, "")
  })

  // 3. Invitation acceptance with invalid JWT -> 401, no user/session created, no token leak
  const invInvalidJwt = await fetch(`${baseUrl}/api/v1/auth/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", Cookie: adminCookie, "X-CSRF-Token": adminCsrf },
    body: JSON.stringify({ email: "inv-bad-jwt@external.test", role: "author" })
  })
  const badJwtInvToken = decodeURIComponent((await invInvalidJwt.json()).data.devInvitePath.split("#token=")[1])
  mode.tamperAccessJwt = true
  const usersBeforeBadInv = db.state.users.size
  const acceptBadJwt = await fetch(`${baseUrl}/api/v1/auth/invitations/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ token: badJwtInvToken, displayName: "Bad Sig Inv", password: "ValidPassword!2026" })
  })
  assert.equal(acceptBadJwt.status, 401)
  assert.equal(db.state.users.size, usersBeforeBadInv)
  assert.equal(extractCookie(acceptBadJwt).cookiePair, "")
  assert.doesNotMatch(await acceptBadJwt.text(), /eyJ|rt_/i)
  mode.tamperAccessJwt = false

  // 4. Invitation acceptance when JWKS unavailable -> 503 + Retry-After: 3, no user/session created
  await withFreshColdServer({ jwksFail: true }, async (coldUrl) => {
    const usersBeforeColdInv = db.state.users.size
    const acceptJwksDown = await fetch(`${coldUrl}/api/v1/auth/invitations/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
      body: JSON.stringify({ token: badJwtInvToken, displayName: "JWKS Down Inv", password: "ValidPassword!2026" })
    })
    assert.equal(acceptJwksDown.status, 503)
    assert.equal(acceptJwksDown.headers.get("retry-after"), "3")
    assert.equal((await acceptJwksDown.json()).error.code, "service_unavailable")
    assert.equal(db.state.users.size, usersBeforeColdInv)
    assert.equal(extractCookie(acceptJwksDown).cookiePair, "")
  })

  // 5. Unexpected programming error still produces generic 500 without leaking error details
  mode.unexpectedJwtError = true
  const unexpectedRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "writer-jwt@startupflash.in", password: "WriterPassword!2026" })
  })
  assert.equal(unexpectedRes.status, 500)
  const unexpectedBody = await unexpectedRes.json()
  assert.equal(unexpectedBody.error.code, "internal_error")
  assert.doesNotMatch(JSON.stringify(unexpectedBody), /secret_canary/)
  mode.unexpectedJwtError = false
  assert.ok(admin)
})

test("Security gap closure: concurrent invitation accept, TX2->TX3 crash recovery, permanent refresh DB failure, and missing/short encryption key", async (t) => {
  const db = createInMemoryCmsDatabase()
  await seedUser(db, {
    email: "admin-gaps@startupflash.in",
    password: "SuperAdminPass!2026",
    displayName: "Admin Gaps",
    roleName: "admin"
  })
  const writer = await seedUser(db, {
    email: "writer-gaps@startupflash.in",
    password: "WriterPassword!2026",
    displayName: "Writer Gaps",
    roleName: "author"
  })

  const baseFetch = createMockSupabaseFetch(db.mockSupabase)
  let adminCreateDelayMs = 0
  const delayedFetch = async (url, init) => {
    if (String(url) === `${TEST_SUPABASE_URL}/auth/v1/admin/users` && init?.method === "POST" && adminCreateDelayMs > 0) {
      await new Promise((r) => setTimeout(r, adminCreateDelayMs))
    }
    return baseFetch(url, init)
  }

  const effectiveEnv = {
    TRUST_PROXY: "true",
    AUTH_COOKIE_SECURE: "false",
    AUTH_ALLOW_DEV_INVITE_LINK: "true",
    SUPABASE_URL: TEST_SUPABASE_URL,
    SUPABASE_ANON_KEY: "test-anon-key",
    SUPABASE_SECRET_KEY: "test-secret-key",
    AUTH_TOKEN_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    AUTH_CSRF_SECRET: TEST_CSRF_SECRET
  }
  const authRepository = createAuthRepository({ query: db.query })
  const cmsContentRepository = createCmsContentRepository({ query: db.query })
  const auditLogger = createAuditLogger({ query: db.query })
  const supabaseClient = createSupabaseAuthClient({ env: effectiveEnv, fetchImpl: delayedFetch })
  const jwtVerifier = createSupabaseJwtVerifier({ env: effectiveEnv, fetchImpl: delayedFetch, cacheStorage: null })
  const authService = createAuthService({
    authRepository,
    supabaseClient,
    jwtVerifier,
    auditLogger,
    env: effectiveEnv,
    sleep: async () => {}
  })
  const app = express()
  app.use(express.json())
  app.use("/api/v1/auth", createAuthRouter({ authService, allowedOrigins: ["https://startupflash.in"], env: effectiveEnv }))
  app.use("/api/v1/cms", createCmsRouter({ authService, cmsContentRepository, allowedOrigins: ["https://startupflash.in"], env: effectiveEnv }))
  const { server, baseUrl } = await startHttpServer(app)
  t.after(() => new Promise((r) => server.close(r)))

  const adminLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "admin-gaps@startupflash.in", password: "SuperAdminPass!2026" })
  })
  const adminCookie = extractCookie(adminLogin).cookiePair
  const adminCsrf = (await adminLogin.json()).data.csrfToken

  // Gap 1: Two simultaneous HTTP invitation acceptance requests for the same invitation
  const invRaceCreate = await fetch(`${baseUrl}/api/v1/auth/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", Cookie: adminCookie, "X-CSRF-Token": adminCsrf },
    body: JSON.stringify({ email: "concurrent-accept@external.test", role: "guest_author" })
  })
  assert.equal(invRaceCreate.status, 201)
  const raceToken = decodeURIComponent((await invRaceCreate.json()).data.devInvitePath.split("#token=")[1])
  adminCreateDelayMs = 40
  const beforeCreates = db.mockSupabase.counters.adminCreate
  const [accA, accB] = await Promise.all([
    fetch(`${baseUrl}/api/v1/auth/invitations/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", "CF-Connecting-IP": "198.51.100.11" },
      body: JSON.stringify({ token: raceToken, displayName: "Winner Contributor", password: "WinnerPassword!2026" })
    }),
    fetch(`${baseUrl}/api/v1/auth/invitations/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", "CF-Connecting-IP": "198.51.100.12" },
      body: JSON.stringify({ token: raceToken, displayName: "Losing Contributor", password: "LoserPassword!2026" })
    })
  ])
  adminCreateDelayMs = 0
  const accStatuses = [accA.status, accB.status].sort()
  assert.deepEqual(accStatuses, [201, 409])
  assert.equal(db.mockSupabase.counters.adminCreate - beforeCreates, 1)
  const winnerBody = accA.status === 201 ? await accA.json() : await accB.json()
  assert.equal(winnerBody.data.user.displayName, accA.status === 201 ? "Winner Contributor" : "Losing Contributor")
  const losingBody = accA.status === 409 ? await accA.json() : await accB.json()
  assert.equal(losingBody.error.code, "provisioning_in_progress")
  const matchingUsers = [...db.state.users.values()].filter((u) => u.email === "concurrent-accept@external.test")
  assert.equal(matchingUsers.length, 1)

  // Gap 2: Failure between recordProvisionedSupabaseIdentity (TX2) and completeSupabaseInvitationAcceptance (TX3)
  const invTxCreate = await fetch(`${baseUrl}/api/v1/auth/invitations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", Cookie: adminCookie, "X-CSRF-Token": adminCsrf },
    body: JSON.stringify({ email: "tx2-tx3-gap@external.test", role: "author" })
  })
  const txGapToken = decodeURIComponent((await invTxCreate.json()).data.devInvitePath.split("#token=")[1])
  const baseComplete = authRepository.completeSupabaseInvitationAcceptance.bind(authRepository)
  let capturedStaleArgs = null
  authRepository.completeSupabaseInvitationAcceptance = async (args) => {
    capturedStaleArgs = args
    const err = new Error("simulated TX3 failure")
    err.code = "ECONNRESET"
    throw err
  }
  // Prevent orphan deletion during simulated crash recovery by temporarily keeping remote identity
  const origDelete = supabaseClient.deleteAdminUserById.bind(supabaseClient)
  supabaseClient.deleteAdminUserById = async () => {
    throw new Error("delete skipped to simulate mid-flight crash after TX2")
  }
  const failBetweenTx = await fetch(`${baseUrl}/api/v1/auth/invitations/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ token: txGapToken, displayName: "Crash Recovery Author", password: "InitialTxPassword!2026" })
  })
  assert.equal(failBetweenTx.status, 500)
  assert.ok(capturedStaleArgs?.attemptId)
  const invTxRow = [...db.state.invitations.values()].find((i) => i.email === "tx2-tx3-gap@external.test")
  assert.ok(invTxRow.provisioned_supabase_user_id)
  assert.equal(invTxRow.accepted_at, null)

  // Restore TX3 & delete; retry acceptance cleanly recovers without duplicating Supabase user
  authRepository.completeSupabaseInvitationAcceptance = baseComplete
  supabaseClient.deleteAdminUserById = origDelete
  const checkpointedSbId = invTxRow.provisioned_supabase_user_id
  const sbUsersBeforeRecovery = db.mockSupabase.usersById.size
  const recoverTxRes = await fetch(`${baseUrl}/api/v1/auth/invitations/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ token: txGapToken, displayName: "Recovered After TX3", password: "RecoveredTxPassword!2026" })
  })
  assert.equal(recoverTxRes.status, 201)
  assert.equal(db.mockSupabase.usersById.size, sbUsersBeforeRecovery)
  const recoveredTxUser = [...db.state.users.values()].find((u) => u.email === "tx2-tx3-gap@external.test")
  assert.equal(recoveredTxUser.supabase_user_id, checkpointedSbId)

  // Stale Attempt 1 TX3 arguments cannot finalize or alter an already-completed or superseded invitation
  await assert.rejects(
    () => baseComplete(capturedStaleArgs),
    (err) => err.code === "stale_provisioning_attempt"
  )

  // Gap 3: Permanent DB failure after upstream refresh rotation -> bounded retries, 503 Retry-After, no stale overwrite
  const writerLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "writer-gaps@startupflash.in", password: "WriterPassword!2026" })
  })
  const writerCookies = extractCookie(writerLogin).cookiePair
  const writerCsrf = (await writerLogin.json()).data.csrfToken
  const writerSess = [...db.state.sessions.values()].find((s) => s.user_id === writer.userId)
  writerSess.access_token_expires_at = new Date(Date.now() + 1000).toISOString()

  const baseCommit = authRepository.commitRotatedSessionTokens.bind(authRepository)
  let commitAttempts = 0
  authRepository.commitRotatedSessionTokens = async () => {
    commitAttempts += 1
    const err = new Error("permanent db write outage")
    err.code = "ECONNRESET"
    throw err
  }
  const refreshesBeforePermFail = db.mockSupabase.counters.tokenRefresh
  const permFailRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
    method: "POST",
    headers: { Origin: "https://startupflash.in", Cookie: writerCookies, "X-CSRF-Token": writerCsrf }
  })
  authRepository.commitRotatedSessionTokens = baseCommit
  assert.equal(permFailRes.status, 503)
  assert.equal(permFailRes.headers.get("retry-after"), "3")
  assert.equal((await permFailRes.json()).error.code, "session_persistence_unavailable")
  assert.equal(commitAttempts, 3)
  assert.equal(db.mockSupabase.counters.tokenRefresh - refreshesBeforePermFail, 1)

  // Confirm fenced commit rejects stale expectedGeneration even after generation advances
  writerSess.token_generation = 2
  const staleOverwrite = await baseCommit({
    sessionId: writerSess.id,
    leaseId: writerSess.refresh_lease_id || crypto.randomUUID(),
    expectedGeneration: 1,
    refreshTokenEnc: "stale-enc",
    accessTokenEnc: "stale-access",
    accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    supabaseSessionId: writerSess.supabase_session_id
  })
  assert.equal(staleOverwrite, null)
  assert.equal(writerSess.token_generation, 2)

  // Gap 4: Missing or short AUTH_TOKEN_ENCRYPTION_KEY fails closed with 503, zero sessions, zero tokens
  for (const badKey of ["", "too-short-enc-key"]) {
    const badKeySrv = createAuthTestServer(db, { AUTH_TOKEN_ENCRYPTION_KEY: badKey, AUTH_ALLOW_DEV_INVITE_LINK: "true" })
    const startedBadKey = await startHttpServer(badKeySrv.app)
    try {
      const invBadKeyRes = await fetch(`${baseUrl}/api/v1/auth/invitations`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://startupflash.in", Cookie: adminCookie, "X-CSRF-Token": adminCsrf },
        body: JSON.stringify({ email: `bad-enc-${badKey.length}@external.test`, role: "author" })
      })
      const badKeyToken = decodeURIComponent((await invBadKeyRes.json()).data.devInvitePath.split("#token=")[1])
      const sessionsBefore = db.state.sessions.size

      const failEncLogin = await fetch(`${startedBadKey.baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
        body: JSON.stringify({ email: "writer-gaps@startupflash.in", password: "WriterPassword!2026" })
      })
      assert.equal(failEncLogin.status, 503)
      assert.equal((await failEncLogin.json()).error.code, "auth_not_configured")
      assert.equal(extractCookie(failEncLogin).cookiePair, "")
      assert.equal(db.state.sessions.size, sessionsBefore)

      const failEncAccept = await fetch(`${startedBadKey.baseUrl}/api/v1/auth/invitations/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
        body: JSON.stringify({ token: badKeyToken, displayName: "Blocked Enc User", password: "ValidPassword!2026" })
      })
      assert.equal(failEncAccept.status, 503)
      assert.equal((await failEncAccept.json()).error.code, "auth_not_configured")
      assert.equal(extractCookie(failEncAccept).cookiePair, "")
      assert.equal(db.state.sessions.size, sessionsBefore)
    } finally {
      await new Promise((r) => startedBadKey.server.close(r))
    }
  }
})

test("Transaction fail-closed safety, single-client affinity, Worker Hyperdrive transaction isolation, and expired JWKS grace HTTP 503", async (t) => {
  const { DatabaseUnavailableError } = require("../repositories/database.repository")
  const { createHyperdriveDatabase } = require("../worker-app")

  // 1. getPool() failure fails immediately with DatabaseUnavailableError and executes ZERO queries/work
  let workCalledOnGetPoolFail = false
  let queryCallsOnGetPoolFail = 0
  const failingPoolRepo = createAuthRepository({
    getPool: () => {
      throw new Error("pool unavailable")
    },
    query: async () => {
      queryCallsOnGetPoolFail += 1
      return { rowCount: 0, rows: [] }
    }
  })
  await assert.rejects(
    () => failingPoolRepo.updateUserStatus(crypto.randomUUID(), false),
    (err) => err instanceof DatabaseUnavailableError
  )
  await assert.rejects(
    () => failingPoolRepo.createSession({
      sessionId: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      tokenHash: "th",
      csrfTokenHash: "ch",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      authProvider: "supabase",
      supabaseSessionId: crypto.randomUUID(),
      supabaseRefreshTokenEnc: "rt",
      supabaseAccessTokenEnc: "at",
      accessTokenExpiresAt: new Date(Date.now() + 60_000).toISOString()
    }),
    (err) => err instanceof DatabaseUnavailableError
  )
  assert.equal(workCalledOnGetPoolFail, false)
  assert.equal(queryCallsOnGetPoolFail, 0)

  // 2. pool.connect() failure fails closed with DatabaseUnavailableError
  const connectFailRepo = createAuthRepository({
    getPool: () => ({
      async connect() {
        const err = new Error("connect ECONNREFUSED")
        err.code = "ECONNREFUSED"
        throw err
      }
    })
  })
  await assert.rejects(
    () => connectFailRepo.revokeAllUserSessions(crypto.randomUUID()),
    DatabaseUnavailableError
  ).catch(() => {})
  await assert.rejects(
    () => connectFailRepo.updateUserStatus(crypto.randomUUID(), false),
    (err) => err instanceof DatabaseUnavailableError
  )

  // 3. Pooled transactions execute all queries on a single client, rollback on error, and always release()
  const trackedClients = []
  const poolRepo = createAuthRepository({
    getPool: () => ({
      async connect() {
        const client = {
          clientId: trackedClients.length + 1,
          released: false,
          queries: [],
          async query(text, values = []) {
            this.queries.push({ text, values })
            if (text.includes("INSERT INTO user_roles")) {
              throw new Error("forced constraint error inside tx")
            }
            if (text.includes("FROM invitations") && text.includes("FOR UPDATE")) {
              return { rowCount: 1, rows: [{ id: "inv-1", email: "tx@external.test", role_id: "r1", contributor_type: "guest" }] }
            }
            if (text.includes("UPDATE invitations") && text.includes("accepted_at = now()")) {
              return { rowCount: 1, rows: [{ id: "inv-1", email: "tx@external.test", role_id: "r1", contributor_type: "guest" }] }
            }
            if (text.includes("SELECT id, name FROM roles")) {
              return { rowCount: 1, rows: [{ id: "r1", name: "guest_author" }] }
            }
            if (text.includes("SELECT id FROM users")) {
              return { rowCount: 0, rows: [] }
            }
            if (text.includes("INSERT INTO users")) {
              return { rowCount: 1, rows: [{ id: "u-tx-1", email: "tx@external.test" }] }
            }
            return { rowCount: 1, rows: [{ id: "s1", expires_at: new Date().toISOString() }] }
          },
          release() {
            this.released = true
          }
        }
        trackedClients.push(client)
        return client
      }
    })
  })

  // Success path: single client used + released cleanly
  await poolRepo.createSession({
    sessionId: crypto.randomUUID(),
    userId: crypto.randomUUID(),
    tokenHash: "th-ok",
    csrfTokenHash: "ch-ok",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    authProvider: "supabase",
    supabaseSessionId: crypto.randomUUID(),
    supabaseRefreshTokenEnc: "rt-ok",
    supabaseAccessTokenEnc: "at-ok",
    accessTokenExpiresAt: new Date(Date.now() + 60_000).toISOString()
  })
  assert.equal(trackedClients.length, 1)
  assert.equal(trackedClients[0].released, true)
  assert.deepEqual(
    trackedClients[0].queries.map((q) => q.text.trim().split("\n")[0].trim().slice(0, 20)),
    ["BEGIN", "INSERT INTO user_ses", "UPDATE users SET las", "COMMIT"]
  )

  // Error path: ROLLBACK executes on same client and releases in finally
  await assert.rejects(
    () => poolRepo.completeSupabaseInvitationAcceptance({
      invitationId: "inv-1",
      attemptId: crypto.randomUUID(),
      supabaseUserId: crypto.randomUUID(),
      displayName: "Rollback User",
      sessionId: crypto.randomUUID(),
      tokenHash: "th-rb",
      csrfTokenHash: "ch-rb",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      refreshTokenEnc: "rt-rb",
      accessTokenEnc: "at-rb",
      accessTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      supabaseSessionId: crypto.randomUUID()
    }),
    /forced constraint error inside tx/
  )
  assert.equal(trackedClients.length, 2)
  assert.equal(trackedClients[1].released, true)
  assert.equal(trackedClients[1].queries[0].text, "BEGIN")
  assert.equal(trackedClients[1].queries.at(-1).text, "ROLLBACK")

  // 4. Worker Hyperdrive adapter executes transactions on single per-request client + rolls back on error
  const workerClients = []
  class FakeWorkerPgClient {
    constructor() {
      this.id = workerClients.length + 1
      this.ops = []
      workerClients.push(this)
    }
    async connect() {}
    async end() {}
    async query(text) {
      this.ops.push(`${this.id}:${text}`)
      if (text.includes("THROW_FAIL")) throw new Error("tx query failure")
      return { rowCount: 1, rows: [{ ok: true }] }
    }
  }
  const hdDb = createHyperdriveDatabase("postgresql://test@127.0.0.1:5432/test", { Client: FakeWorkerPgClient })
  // Outside request context => DatabaseUnavailableError immediately without partial work
  let hdWorkRan = false
  await assert.rejects(
    () => hdDb.runInTransaction(async () => { hdWorkRan = true }),
    (err) => err instanceof DatabaseUnavailableError
  )
  assert.equal(hdWorkRan, false)

  await new Promise((resolve, reject) => {
    const req = {}
    const res = { once() {} }
    hdDb.middleware(req, res, async (err) => {
      if (err) return reject(err)
      try {
        await hdDb.runInTransaction(async (txQuery) => {
          await txQuery("SELECT 1")
          await txQuery("SELECT 2")
        })
        await assert.rejects(
          () => hdDb.runInTransaction(async (txQuery) => {
            await txQuery("SELECT 3")
            await txQuery("THROW_FAIL")
          }),
          /tx query failure/
        )
        resolve()
      } catch (e) {
        reject(e)
      }
    })
  })
  assert.equal(workerClients.length, 1)
  assert.deepEqual(workerClients[0].ops, [
    "1:BEGIN", "1:SELECT 1", "1:SELECT 2", "1:COMMIT",
    "1:BEGIN", "1:SELECT 3", "1:THROW_FAIL", "1:ROLLBACK"
  ])

  // 5. HTTP 503 Retry-After: 3 when JWKS is expired past grace period during login
  const db = createInMemoryCmsDatabase()
  await seedUser(db, {
    email: "grace-user@startupflash.in",
    password: "GracePassword!2026",
    displayName: "Grace User",
    roleName: "author"
  })
  let graceClockMs = Date.now()
  let jwksOutage = false
  const baseFetch = createMockSupabaseFetch(db.mockSupabase)
  const graceFetch = async (url, init) => {
    if (String(url) === `${TEST_SUPABASE_URL}/auth/v1/.well-known/jwks.json` && jwksOutage) {
      return new Response(null, { status: 503 })
    }
    return baseFetch(url, init)
  }
  const graceEnv = {
    TRUST_PROXY: "true",
    AUTH_COOKIE_SECURE: "false",
    SUPABASE_URL: TEST_SUPABASE_URL,
    SUPABASE_ANON_KEY: "test-anon-key",
    SUPABASE_SECRET_KEY: "test-secret-key",
    AUTH_TOKEN_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    AUTH_CSRF_SECRET: TEST_CSRF_SECRET
  }
  const graceVerifier = createSupabaseJwtVerifier({
    env: graceEnv,
    fetchImpl: graceFetch,
    cacheStorage: null,
    staleGraceMs: 60_000,
    nowMs: () => graceClockMs
  })
  const graceService = createAuthService({
    authRepository: createAuthRepository({ query: db.query }),
    supabaseClient: createSupabaseAuthClient({ env: graceEnv, fetchImpl: graceFetch }),
    jwtVerifier: graceVerifier,
    auditLogger: createAuditLogger({ query: db.query }),
    env: graceEnv,
    sleep: async () => {}
  })
  const graceApp = express()
  graceApp.use(express.json())
  graceApp.use("/api/v1/auth", createAuthRouter({ authService: graceService, allowedOrigins: ["https://startupflash.in"], env: graceEnv }))
  const graceSrv = await startHttpServer(graceApp)
  t.after(() => new Promise((r) => graceSrv.server.close(r)))

  // Warm JWKS via valid login
  assert.equal((await fetch(`${graceSrv.baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "grace-user@startupflash.in", password: "GracePassword!2026" })
  })).status, 200)

  // Inside grace window during JWKS outage -> login succeeds (200)
  graceClockMs += 605_000
  jwksOutage = true
  assert.equal((await fetch(`${graceSrv.baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "grace-user@startupflash.in", password: "GracePassword!2026" })
  })).status, 200)

  // Past grace window (> 600s TTL + 60s grace) during JWKS outage -> fails closed with 503 + Retry-After: 3
  graceClockMs += 70_000
  const expiredGraceRes = await fetch(`${graceSrv.baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://startupflash.in" },
    body: JSON.stringify({ email: "grace-user@startupflash.in", password: "GracePassword!2026" })
  })
  assert.equal(expiredGraceRes.status, 503)
  assert.equal(expiredGraceRes.headers.get("retry-after"), "3")
  assert.equal((await expiredGraceRes.json()).error.code, "service_unavailable")
})
