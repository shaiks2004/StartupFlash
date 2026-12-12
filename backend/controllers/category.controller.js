const { DatabaseUnavailableError } = require("../repositories/database.repository")
const { categoryService } = require("../services/category.service")

function createCategoryController(service = categoryService, logger = console) {
  return {
    async list(_req, res) {
      try {
        const categories = await service.listCategories()
        return res.status(200).json({ data: categories })
      } catch (error) {
        if (error instanceof DatabaseUnavailableError) {
          logger.error("Public category database unavailable", { code: error.code })
          return res.status(503).json({
            error: {
              code: "service_unavailable",
              message: "Category service is temporarily unavailable"
            }
          })
        }

        const code = typeof error.code === "string" && /^[A-Z0-9_-]{1,32}$/.test(error.code)
          ? error.code
          : "UNKNOWN"
        logger.error("Public category request failed", { code })
        return res.status(500).json({
          error: {
            code: "internal_error",
            message: "An unexpected error occurred"
          }
        })
      }
    }
  }
}

module.exports = { createCategoryController }
