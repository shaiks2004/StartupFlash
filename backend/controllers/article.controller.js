const { DatabaseUnavailableError } = require("../repositories/article.repository")
const { ArticleRequestError, articleService, validateSlug } = require("../services/article.service")

function safeErrorCode(error) {
  return typeof error.code === "string" && /^[A-Z0-9_-]{1,32}$/.test(error.code)
    ? error.code
    : "UNKNOWN"
}

function createArticleController(service = articleService, logger = console, { recommendationService = null } = {}) {
  function respondWithError(error, res) {
    if (error instanceof ArticleRequestError) {
      return res.status(400).json({
        error: {
          code: error.code,
          message: error.message
        }
      })
    }
    if (error instanceof DatabaseUnavailableError) {
      logger.error("Public article database unavailable", { code: error.code })
      return res.status(503).json({
        error: {
          code: "service_unavailable",
          message: "Article service is temporarily unavailable"
        }
      })
    }
    logger.error("Public article request failed", { code: safeErrorCode(error) })
    return res.status(500).json({
      error: {
        code: "internal_error",
        message: "An unexpected error occurred"
      }
    })
  }

  return {
    async list(req, res) {
      try {
        return res.status(200).json(await service.listArticles(req.query))
      } catch (error) {
        return respondWithError(error, res)
      }
    },

    async getBySlug(req, res) {
      try {
        const article = await service.getArticleBySlug(req.params.slug)
        if (!article) {
          return res.status(404).json({
            error: {
              code: "article_not_found",
              message: "Article not found"
            }
          })
        }
        return res.status(200).json({ data: article })
      } catch (error) {
        return respondWithError(error, res)
      }
    },

    async getRelated(req, res) {
      try {
        if (!recommendationService) {
          return res.status(503).json({
            error: {
              code: "service_unavailable",
              message: "Related article service is temporarily unavailable"
            }
          })
        }
        const slug = validateSlug(req.params.slug)
        const requestedLimit = Number(req.query?.limit || 4)
        const limit = Number.isInteger(requestedLimit) && requestedLimit >= 3 && requestedLimit <= 5
          ? requestedLimit
          : 4

        const result = await recommendationService.getRelatedArticles(slug, { limit })
        if (!result) {
          return res.status(404).json({
            error: {
              code: "article_not_found",
              message: "Article not found"
            }
          })
        }
        res.set("Cache-Control", "public, max-age=60, s-maxage=300, stale-while-revalidate=600")
        return res.status(200).json({
          data: result.items,
          meta: {
            strategy: result.strategy,
            count: result.items.length
          }
        })
      } catch (error) {
        return respondWithError(error, res)
      }
    }
  }
}

module.exports = { createArticleController }
