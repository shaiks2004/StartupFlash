const express = require("express")
const { createAuthController } = require("../controllers/auth.controller")
const {
  authenticateSession,
  requireAnyPermission,
  requireAuth,
  requireCsrf,
  requireExactOrigin,
  requirePermission
} = require("../middleware/auth.middleware")

function createAdminRouter({ authService, allowedOrigins = [], env = {}, logger = console }) {
  const router = express.Router()
  const controller = createAuthController(authService, { env, logger })
  const verifyOrigin = requireExactOrigin(allowedOrigins)
  const attachSession = authenticateSession(authService, { env, allowExpiredAccess: false })

  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store")
    next()
  })
  router.use(attachSession)
  router.use(requireAuth)

  router.get("/users", requirePermission("users.manage"), controller.listUsers)
  router.patch(
    "/users/:id/status",
    verifyOrigin,
    requireCsrf,
    requirePermission("users.manage"),
    controller.updateUserStatus
  )
  router.patch(
    "/users/:id/roles",
    verifyOrigin,
    requireCsrf,
    requireAnyPermission(["roles.manage.editorial", "roles.manage.super_admin"]),
    controller.updateUserRoles
  )
  router.post(
    "/users/:id/sync-supabase",
    verifyOrigin,
    requireCsrf,
    requirePermission("users.manage"),
    controller.reconcileSupabaseSync
  )
  router.get(
    "/audit-logs",
    requirePermission("audit.read"),
    controller.listAuditLogs
  )

  return router
}

module.exports = { createAdminRouter }
