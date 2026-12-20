const express = require("express")
const { createArticleController } = require("../controllers/article.controller")
const { articleService } = require("../services/article.service")

function createArticleRouter(service = articleService, logger = console, options = {}) {
  const router = express.Router()
  const controller = createArticleController(service, logger, options)

  router.get("/", controller.list)
  router.get("/:slug/related", controller.getRelated)
  router.get("/:slug", controller.getBySlug)
  router.use((_req, res) => res.status(404).json({
    error: {
      code: "not_found",
      message: "Not found"
    }
  }))

  return router
}

module.exports = { createArticleRouter }
