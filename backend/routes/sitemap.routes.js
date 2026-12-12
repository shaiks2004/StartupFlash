const express = require("express")
const { DatabaseUnavailableError } = require("../repositories/database.repository")
const { sitemapService } = require("../services/sitemap.service")

function createSitemapRouter(service = sitemapService, logger = console) {
  const router = express.Router()
  router.get("/", async (_req, res) => {
    try {
      const xml = await service.generateXml()
      res.set("Cache-Control", "public, max-age=900")
      return res.type("application/xml").status(200).send(xml)
    } catch (error) {
      if (error instanceof DatabaseUnavailableError) {
        logger.error("Sitemap database unavailable", { code: error.code })
        return res.status(503).json({
          error: { code: "service_unavailable", message: "Sitemap is temporarily unavailable" }
        })
      }
      logger.error("Sitemap request failed", {
        code: typeof error.code === "string" ? error.code : "UNKNOWN"
      })
      return res.status(500).json({
        error: { code: "internal_error", message: "An unexpected error occurred" }
      })
    }
  })
  return router
}

module.exports = { createSitemapRouter }
