const express = require("express")
const { createMediaController } = require("../controllers/media.controller")

function createMediaRouter(service, logger = console) {
  const router = express.Router()
  const controller = createMediaController(service, logger)

  router.get("/attachments/:attachmentId", controller.byAttachmentId)
  router.get("/assets/:assetId", controller.byAssetId)
  router.get("/by-path", controller.byRelativePath)
  router.use((_req, res) => res.status(404).json({
    error: { code: "not_found", message: "Not found" }
  }))

  return router
}

module.exports = { createMediaRouter }
