const { normalizeInetAddress } = require("../services/audit-log.service")
const { sha256Hex, timingSafeEqualStrings } = require("../services/auth-crypto")

const ACCESS_COOKIE_NAME = "sf_access"
const SESSION_COOKIE_NAME = "sf_session"

function parseCookies(cookieHeader) {
  const cookies = {}
  if (typeof cookieHeader !== "string" || !cookieHeader) return cookies
  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=")
    if (eqIndex <= 0) continue
    const name = part.slice(0, eqIndex).trim()
    const rawValue = part.slice(eqIndex + 1).trim()
    if (!name) continue
    try {
      cookies[name] = decodeURIComponent(rawValue)
    } catch {
      cookies[name] = rawValue
    }
  }
  return cookies
}

function isSecureRequest(req, env = {}) {
  const isWorker = env.STARTUPFLASH_WORKER === "true" || process.env.STARTUPFLASH_WORKER === "true"
  const isProduction = env.NODE_ENV === "production"
  if (isProduction || isWorker) {
    return true
  }
  if (env.AUTH_COOKIE_SECURE === "false") return false
  if (env.AUTH_COOKIE_SECURE === "true") return true
  if (req?.secure === true) return true
  const proto = String(req?.get?.("x-forwarded-proto") || "").toLowerCase()
  return proto === "https"
}

function buildNamedCookie(name, value, { maxAgeSeconds = 0, secure = false } = {}) {
  const encoded = value ? encodeURIComponent(value) : ""
  const parts = [
    `${name}=${encoded}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`
  ]
  if (secure) parts.push("Secure")
  return parts.join("; ")
}

function buildAccessCookie(token, { maxAgeSeconds = 3600, secure = false } = {}) {
  return buildNamedCookie(ACCESS_COOKIE_NAME, token, { maxAgeSeconds, secure })
}

function buildSessionCookie(token, { maxAgeSeconds, secure }) {
  return buildNamedCookie(SESSION_COOKIE_NAME, token, { maxAgeSeconds, secure })
}

function clearAccessCookie({ secure = false } = {}) {
  return buildNamedCookie(ACCESS_COOKIE_NAME, "", { maxAgeSeconds: 0, secure })
}

function clearSessionCookie({ secure = false } = {}) {
  return buildNamedCookie(SESSION_COOKIE_NAME, "", { maxAgeSeconds: 0, secure })
}

function clearAuthCookies(res, { secure = false } = {}) {
  res.append("Set-Cookie", clearAccessCookie({ secure }))
  res.append("Set-Cookie", clearSessionCookie({ secure }))
}

function extractClientIp(req, env = {}) {
  const isWorker = env.STARTUPFLASH_WORKER === "true" || process.env.STARTUPFLASH_WORKER === "true"
  if (isWorker) {
    return normalizeInetAddress(req?.get?.("cf-connecting-ip") || req?.ip)
  }
  const trustProxy = env.TRUST_PROXY === "true" || req?.app?.get?.("trust proxy") === true
  if (trustProxy) {
    const candidate = req?.get?.("cf-connecting-ip")
      || req?.get?.("x-forwarded-for")
      || req?.ip
      || req?.socket?.remoteAddress
    return normalizeInetAddress(candidate)
  }
  return normalizeInetAddress(req?.socket?.remoteAddress || req?.ip)
}

function requireExactOrigin(allowedOrigins = []) {
  const allowed = new Set(Array.isArray(allowedOrigins) ? allowedOrigins : [])
  return function verifyOriginMiddleware(req, res, next) {
    const rawOrigin = req.get("origin")
    if (typeof rawOrigin !== "string" || !rawOrigin || rawOrigin === "null" || !allowed.has(rawOrigin)) {
      return res.status(403).json({
        error: {
          code: "origin_not_allowed",
          message: "Request origin is not permitted"
        }
      })
    }
    return next()
  }
}

function authenticateSession(authService, { env = {}, allowExpiredAccess = false } = {}) {
  if (!authService || typeof authService.authenticateRequest !== "function") {
    throw new TypeError("authService with authenticateRequest is required")
  }
  return async function attachAuthSession(req, res, next) {
    try {
      const cookies = parseCookies(req.get("cookie"))
      const rawSessionToken = cookies[SESSION_COOKIE_NAME]
      const rawAccessToken = cookies[ACCESS_COOKIE_NAME] || null

      if (!rawSessionToken) {
        req.auth = null
        req.authError = null
        return next()
      }

      const outcome = await authService.authenticateRequest({
        rawSessionToken,
        rawAccessToken,
        allowExpiredAccess
      })

      if (outcome.status === "unauthenticated") {
        req.auth = null
        req.authError = null
        clearAuthCookies(res, { secure: isSecureRequest(req, env) })
        return next()
      }

      if (outcome.status === "access_token_expired") {
        req.auth = null
        req.authError = {
          code: "access_token_expired",
          message: "Access token expired; refresh required"
        }
        return next()
      }

      req.auth = {
        ...outcome.session,
        rawToken: rawSessionToken,
        rawAccessToken,
        needsAccessRefresh: Boolean(outcome.needsAccessRefresh)
      }
      req.authError = null
      return next()
    } catch (error) {
      return next(error)
    }
  }
}

function requireAuth(req, res, next) {
  if (!req.auth || !req.auth.user) {
    return res.status(401).json({
      error: {
        code: req.authError?.code || "authentication_required",
        message: req.authError?.message || "Authentication is required"
      }
    })
  }
  return next()
}

async function requireCsrf(req, res, next) {
  if (!req.auth) {
    return res.status(401).json({
      error: {
        code: req.authError?.code || "authentication_required",
        message: req.authError?.message || "Authentication is required"
      }
    })
  }
  const token = req.get("x-csrf-token")
  if (typeof token !== "string" || token.length < 16 || token.length > 256) {
    return res.status(403).json({
      error: {
        code: "csrf_token_invalid",
        message: "Invalid CSRF token"
      }
    })
  }
  const tokenHash = await sha256Hex(token)
  if (!timingSafeEqualStrings(tokenHash, req.auth.csrfTokenHash)) {
    return res.status(403).json({
      error: {
        code: "csrf_token_invalid",
        message: "Invalid CSRF token"
      }
    })
  }
  return next()
}

function requirePermission(permission) {
  return function checkPermission(req, res, next) {
    if (!req.auth?.user) {
      return res.status(401).json({
        error: { code: "authentication_required", message: "Authentication is required" }
      })
    }
    const permissions = req.auth.user.permissions || []
    if (!permissions.includes(permission)) {
      return res.status(403).json({
        error: { code: "forbidden", message: "You do not have permission to perform this action" }
      })
    }
    return next()
  }
}

function requireAnyPermission(requiredPermissions = []) {
  return function checkAnyPermission(req, res, next) {
    if (!req.auth?.user) {
      return res.status(401).json({
        error: { code: "authentication_required", message: "Authentication is required" }
      })
    }
    const granted = new Set(req.auth.user.permissions || [])
    if (!requiredPermissions.some((perm) => granted.has(perm))) {
      return res.status(403).json({
        error: { code: "forbidden", message: "You do not have permission to perform this action" }
      })
    }
    return next()
  }
}

function requireRole(allowedRoles = []) {
  const allowed = new Set(Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles])
  return function checkRole(req, res, next) {
    if (!req.auth?.user) {
      return res.status(401).json({
        error: { code: "authentication_required", message: "Authentication is required" }
      })
    }
    const userRoles = req.auth.user.roles || []
    if (!userRoles.some((role) => allowed.has(role))) {
      return res.status(403).json({
        error: { code: "forbidden", message: "Your role does not permit this operation" }
      })
    }
    return next()
  }
}

function requireOwnershipOrPermission({ bypassPermission, verifyOwnership }) {
  return async function checkOwnershipOrPermission(req, res, next) {
    if (!req.auth?.user) {
      return res.status(401).json({
        error: { code: "authentication_required", message: "Authentication is required" }
      })
    }
    const permissions = req.auth.user.permissions || []
    if (bypassPermission && permissions.includes(bypassPermission)) {
      return next()
    }
    try {
      const outcome = await verifyOwnership(req)
      if (outcome === "not_found") {
        return res.status(404).json({
          error: { code: "not_found", message: "Resource not found" }
        })
      }
      if (!outcome) {
        return res.status(403).json({
          error: { code: "forbidden", message: "You do not own this resource" }
        })
      }
      return next()
    } catch (error) {
      return next(error)
    }
  }
}

module.exports = {
  ACCESS_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  authenticateSession,
  buildAccessCookie,
  buildSessionCookie,
  clearAccessCookie,
  clearAuthCookies,
  clearSessionCookie,
  extractClientIp,
  isSecureRequest,
  parseCookies,
  requireAnyPermission,
  requireAuth,
  requireCsrf,
  requireExactOrigin,
  requireOwnershipOrPermission,
  requirePermission,
  requireRole
}
