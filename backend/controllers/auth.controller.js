const { DatabaseUnavailableError } = require("../repositories/database.repository")
const {
  buildAccessCookie,
  buildSessionCookie,
  clearAuthCookies,
  extractClientIp,
  isSecureRequest
} = require("../middleware/auth.middleware")
const { AuthServiceError } = require("../services/auth.service")

function respondWithAuthError(error, res, logger, label, { req = null, env = {} } = {}) {
  res.set("Cache-Control", "no-store")
  if (error instanceof AuthServiceError) {
    if (error.clearCookies && req) {
      clearAuthCookies(res, { secure: isSecureRequest(req, env) })
    }
    if (error.retryAfterSeconds) {
      res.set("Retry-After", String(error.retryAfterSeconds))
    }
    return res.status(error.status).json({
      error: {
        code: error.code,
        message: error.message
      }
    })
  }
  if (error instanceof DatabaseUnavailableError) {
    logger.error(`${label} database unavailable`, { code: error.code })
    res.set("Retry-After", "3")
    return res.status(503).json({
      error: {
        code: "service_unavailable",
        message: "Authentication service is temporarily unavailable"
      }
    })
  }
  logger.error(`${label} failed`, {
    code: typeof error?.code === "string" ? error.code : "UNKNOWN"
  })
  return res.status(500).json({
    error: {
      code: "internal_error",
      message: "An unexpected error occurred"
    }
  })
}

function appendAuthCookies(res, req, env, { sessionToken, sessionMaxAge, accessToken, accessMaxAge }) {
  const secure = isSecureRequest(req, env)
  if (accessToken) {
    res.append("Set-Cookie", buildAccessCookie(accessToken, {
      maxAgeSeconds: accessMaxAge,
      secure
    }))
  }
  if (sessionToken) {
    res.append("Set-Cookie", buildSessionCookie(sessionToken, {
      maxAgeSeconds: sessionMaxAge,
      secure
    }))
  }
}

function createAuthController(authService, { env = {}, logger = console } = {}) {
  return {
    async login(req, res) {
      try {
        const result = await authService.login({
          email: req.body?.email,
          password: req.body?.password,
          ipAddress: extractClientIp(req, env),
          userAgent: req.get("user-agent")
        })
        res.set("Cache-Control", "no-store")
        appendAuthCookies(res, req, env, {
          sessionToken: result.sessionToken,
          sessionMaxAge: authService.SESSION_TTL_SECONDS,
          accessToken: result.accessToken,
          accessMaxAge: result.accessMaxAgeSeconds
        })
        return res.status(200).json({
          data: {
            user: result.user,
            csrfToken: result.csrfToken,
            expiresAt: result.expiresAt
          }
        })
      } catch (error) {
        return respondWithAuthError(error, res, logger, "Auth login", { req, env })
      }
    },

    async logout(req, res) {
      try {
        await authService.logout({
          rawToken: req.auth?.rawToken,
          rawAccessToken: req.auth?.rawAccessToken,
          actorUserId: req.auth?.user?.id || null,
          ipAddress: extractClientIp(req, env),
          userAgent: req.get("user-agent")
        })
        res.set("Cache-Control", "no-store")
        clearAuthCookies(res, { secure: isSecureRequest(req, env) })
        return res.status(200).json({ data: { loggedOut: true } })
      } catch (error) {
        return respondWithAuthError(error, res, logger, "Auth logout", { req, env })
      }
    },

    async me(req, res) {
      try {
        let expiresAt = req.auth.accessTokenExpiresAt || null
        if (req.auth.needsAccessRefresh) {
          const refreshed = await authService.refreshSessionAccessToken({
            sessionId: req.auth.sessionId
          })
          expiresAt = refreshed.expiresAt
          appendAuthCookies(res, req, env, {
            accessToken: refreshed.accessToken,
            accessMaxAge: refreshed.accessMaxAgeSeconds
          })
        }
        const csrfToken = await authService.getSessionCsrfToken({
          sessionId: req.auth.sessionId,
          rawToken: req.auth.rawToken
        })
        res.set("Cache-Control", "no-store")
        return res.status(200).json({
          data: {
            user: req.auth.user,
            csrfToken,
            ...(expiresAt ? { expiresAt } : {})
          }
        })
      } catch (error) {
        return respondWithAuthError(error, res, logger, "Auth me", { req, env })
      }
    },

    async refresh(req, res) {
      try {
        const refreshed = await authService.refreshSessionAccessToken({
          sessionId: req.auth.sessionId
        })
        const csrfToken = await authService.getSessionCsrfToken({
          sessionId: req.auth.sessionId,
          rawToken: req.auth.rawToken
        })
        res.set("Cache-Control", "no-store")
        appendAuthCookies(res, req, env, {
          accessToken: refreshed.accessToken,
          accessMaxAge: refreshed.accessMaxAgeSeconds
        })
        return res.status(200).json({
          data: {
            user: req.auth.user,
            csrfToken,
            expiresAt: refreshed.expiresAt
          }
        })
      } catch (error) {
        return respondWithAuthError(error, res, logger, "Auth refresh", { req, env })
      }
    },

    async createInvitation(req, res) {
      try {
        const result = await authService.createInvitation({
          email: req.body?.email,
          roleName: req.body?.role,
          actor: req.auth.user,
          ipAddress: extractClientIp(req, env),
          userAgent: req.get("user-agent")
        })
        res.set("Cache-Control", "no-store")
        return res.status(201).json({ data: result })
      } catch (error) {
        return respondWithAuthError(error, res, logger, "Create invitation", { req, env })
      }
    },

    async listInvitations(_req, res) {
      try {
        const invitations = await authService.listInvitations()
        res.set("Cache-Control", "no-store")
        return res.status(200).json({ data: invitations })
      } catch (error) {
        return respondWithAuthError(error, res, logger, "List invitations", { env })
      }
    },

    async revokeInvitation(req, res) {
      try {
        const result = await authService.revokeInvitation({
          invitationId: req.params.id,
          actor: req.auth.user,
          ipAddress: extractClientIp(req, env),
          userAgent: req.get("user-agent")
        })
        res.set("Cache-Control", "no-store")
        return res.status(200).json({ data: result })
      } catch (error) {
        return respondWithAuthError(error, res, logger, "Revoke invitation", { req, env })
      }
    },

    async verifyInvitation(req, res) {
      try {
        const result = await authService.verifyInvitationToken(req.body?.token, {
          ipAddress: extractClientIp(req, env),
          userAgent: req.get("user-agent")
        })
        res.set("Cache-Control", "no-store")
        return res.status(200).json({ data: result })
      } catch (error) {
        return respondWithAuthError(error, res, logger, "Verify invitation", { req, env })
      }
    },

    async acceptInvitation(req, res) {
      try {
        const result = await authService.acceptInvitation({
          token: req.body?.token,
          displayName: req.body?.displayName,
          password: req.body?.password,
          ipAddress: extractClientIp(req, env),
          userAgent: req.get("user-agent")
        })
        res.set("Cache-Control", "no-store")
        appendAuthCookies(res, req, env, {
          sessionToken: result.sessionToken,
          sessionMaxAge: authService.SESSION_TTL_SECONDS,
          accessToken: result.accessToken,
          accessMaxAge: result.accessMaxAgeSeconds
        })
        return res.status(201).json({
          data: {
            user: result.user,
            csrfToken: result.csrfToken,
            expiresAt: result.expiresAt
          }
        })
      } catch (error) {
        return respondWithAuthError(error, res, logger, "Accept invitation", { req, env })
      }
    },

    async listUsers(_req, res) {
      try {
        const users = await authService.listUsers()
        res.set("Cache-Control", "no-store")
        return res.status(200).json({ data: users })
      } catch (error) {
        return respondWithAuthError(error, res, logger, "Admin list users", { env })
      }
    },

    async updateUserStatus(req, res) {
      try {
        const result = await authService.updateUserStatus({
          targetUserId: req.params.id,
          isActive: req.body?.isActive,
          actor: req.auth.user,
          ipAddress: extractClientIp(req, env),
          userAgent: req.get("user-agent")
        })
        res.set("Cache-Control", "no-store")
        return res.status(200).json({ data: result })
      } catch (error) {
        return respondWithAuthError(error, res, logger, "Admin update status", { req, env })
      }
    },

    async updateUserRoles(req, res) {
      try {
        const user = await authService.updateUserRoles({
          targetUserId: req.params.id,
          roles: req.body?.roles,
          actor: req.auth.user,
          ipAddress: extractClientIp(req, env),
          userAgent: req.get("user-agent")
        })
        res.set("Cache-Control", "no-store")
        return res.status(200).json({ data: user })
      } catch (error) {
        return respondWithAuthError(error, res, logger, "Admin update roles", { req, env })
      }
    },

    async reconcileSupabaseSync(req, res) {
      try {
        const result = await authService.reconcileUserSupabaseSync({
          targetUserId: req.params.id,
          actor: req.auth.user,
          ipAddress: extractClientIp(req, env),
          userAgent: req.get("user-agent")
        })
        res.set("Cache-Control", "no-store")
        return res.status(200).json({ data: result })
      } catch (error) {
        return respondWithAuthError(error, res, logger, "Admin sync Supabase", { req, env })
      }
    },

    async listAuditLogs(req, res) {
      try {
        const logs = await authService.listAuditLogs({ limit: req.query?.limit })
        res.set("Cache-Control", "no-store")
        return res.status(200).json({ data: logs })
      } catch (error) {
        return respondWithAuthError(error, res, logger, "Admin list audit logs", { req, env })
      }
    }
  }
}

module.exports = { createAuthController, respondWithAuthError }
