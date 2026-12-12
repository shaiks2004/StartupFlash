const express = require("express")
const { createCategoryController } = require("../controllers/category.controller")
const { categoryService } = require("../services/category.service")

function createCategoryRouter(service = categoryService, logger = console) {
  const router = express.Router()
  const controller = createCategoryController(service, logger)

  router.get("/", controller.list)
  router.use((_req, res) => res.status(404).json({
    error: {
      code: "not_found",
      message: "Not found"
    }
  }))

  return router
}

module.exports = { createCategoryRouter }
