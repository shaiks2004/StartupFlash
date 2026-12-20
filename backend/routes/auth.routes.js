const express = require("express")
const { createAuthController } = require("../controllers/auth.controller")
const {
  authenticateSession,
  requireAuth,
  requireCsrf,
  requireExactOrigin,
  requirePermission
} = require("../middleware/auth.middleware")

function createAuthRouter({ authService, allowedOrigins = [], env = {}, logger = console }) {
  const router = express.Router()
  const controller = createAuthController(authService, { env, logger })
  const verifyOrigin = requireExactOrigin(allowedOrigins)
  const attachStrictSession = authenticateSession(authService, { env, allowExpiredAccess: false })
  const attachRefreshableSession = authenticateSession(authService, { env, allowExpiredAccess: true })

  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store")
    next()
  })

  router.post("/login", verifyOrigin, controller.login)
  router.post("/invitations/verify", verifyOrigin, controller.verifyInvitation)
  router.post("/invitations/accept", verifyOrigin, controller.acceptInvitation)

  router.get("/me", attachRefreshableSession, requireAuth, controller.me)
  router.post("/refresh", verifyOrigin, attachRefreshableSession, requireAuth, requireCsrf, controller.refresh)
  router.post("/logout", verifyOrigin, attachRefreshableSession, requireAuth, requireCsrf, controller.logout)

  router.use(attachStrictSession)

  router.get(
    "/invitations",
    requireAuth,
    requirePermission("invitations.read"),
    controller.listInvitations
  )
  router.post(
    "/invitations",
    verifyOrigin,
    requireAuth,
    requireCsrf,
    requirePermission("invitations.create"),
    controller.createInvitation
  )
  router.delete(
    "/invitations/:id",
    verifyOrigin,
    requireAuth,
    requireCsrf,
    requirePermission("invitations.revoke"),
    controller.revokeInvitation
  )

  return router
}

module.exports = { createAuthRouter }
