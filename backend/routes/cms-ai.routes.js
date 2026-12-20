const express = require("express")
const { DatabaseUnavailableError } = require("../repositories/database.repository")
const {
  authenticateSession,
  extractClientIp,
  requireAnyPermission,
  requireAuth,
  requireCsrf,
  requireExactOrigin
} = require("../middleware/auth.middleware")
const { AiEditorialError } = require("../services/ai-editorial.service")
const { GeminiClientError } = require("../services/gemini.client")

function createCmsAiRouter({
  authService,
  aiEditorialService,
  aiEmbeddingService = null,
  aiRepository = null,
  allowedOrigins = [],
  env = {},
  logger = console
}) {
  if (!authService || !aiEditorialService) {
    throw new TypeError("authService and aiEditorialService are required")
  }

  const router = express.Router()
  const verifyOrigin = requireExactOrigin(allowedOrigins)
  const attachSession = authenticateSession(authService, { env })

  router.use(express.json({ limit: "128kb" }))
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store")
    next()
  })
  router.use(attachSession)
  router.use(requireAuth)

  const requireAuthorOrEditor = requireAnyPermission([
    "articles.create",
    "articles.update.own",
    "articles.update"
  ])

  function handleError(error, res, contextLabel) {
    if (error instanceof AiEditorialError || error instanceof GeminiClientError) {
      if (error.retryAfterSeconds) {
        res.set("Retry-After", String(error.retryAfterSeconds))
      }
      return res.status(error.status).json({
        error: { code: error.code, message: error.message }
      })
    }
    if (error instanceof DatabaseUnavailableError) {
      return res.status(503).json({
        error: { code: "service_unavailable", message: "AI service database access is unavailable" }
      })
    }
    logger.error(`${contextLabel} failed`, { code: error?.code || "UNKNOWN" })
    return res.status(500).json({
      error: { code: "internal_error", message: "Unable to process AI request" }
    })
  }

  function validateStringInput(value, maxLen) {
    return typeof value === "string" ? value.slice(0, maxLen) : ""
  }

  router.post("/headlines", verifyOrigin, requireCsrf, requireAuthorOrEditor, async (req, res) => {
    try {
      const data = await aiEditorialService.suggestHeadlines({
        actor: req.auth.user,
        articleId: req.body?.articleId || null,
        title: validateStringInput(req.body?.title, 400),
        excerpt: validateStringInput(req.body?.excerpt, 2000),
        contentHtml: validateStringInput(req.body?.contentHtml, 100000),
        ipAddress: extractClientIp(req, env)
      })
      return res.status(200).json({ data })
    } catch (error) {
      return handleError(error, res, "CMS AI headlines")
    }
  })

  router.post("/slug", verifyOrigin, requireCsrf, requireAuthorOrEditor, async (req, res) => {
    try {
      const mode = req.body?.mode === "deterministic" ? "deterministic" : "ai"
      const data = await aiEditorialService.suggestSlug({
        actor: req.auth.user,
        articleId: req.body?.articleId || null,
        title: validateStringInput(req.body?.title, 400),
        excerpt: validateStringInput(req.body?.excerpt, 2000),
        currentSlug: validateStringInput(req.body?.currentSlug, 200),
        mode,
        ipAddress: extractClientIp(req, env)
      })
      return res.status(200).json({ data })
    } catch (error) {
      return handleError(error, res, "CMS AI slug")
    }
  })

  router.post("/tags", verifyOrigin, requireCsrf, requireAuthorOrEditor, async (req, res) => {
    try {
      const data = await aiEditorialService.suggestTags({
        actor: req.auth.user,
        articleId: req.body?.articleId || null,
        title: validateStringInput(req.body?.title, 400),
        excerpt: validateStringInput(req.body?.excerpt, 2000),
        contentHtml: validateStringInput(req.body?.contentHtml, 100000),
        ipAddress: extractClientIp(req, env)
      })
      return res.status(200).json({ data })
    } catch (error) {
      return handleError(error, res, "CMS AI tags")
    }
  })

  router.post("/seo", verifyOrigin, requireCsrf, requireAuthorOrEditor, async (req, res) => {
    try {
      const data = await aiEditorialService.suggestSeo({
        actor: req.auth.user,
        articleId: req.body?.articleId || null,
        title: validateStringInput(req.body?.title, 400),
        excerpt: validateStringInput(req.body?.excerpt, 2000),
        contentHtml: validateStringInput(req.body?.contentHtml, 100000),
        ipAddress: extractClientIp(req, env)
      })
      return res.status(200).json({ data })
    } catch (error) {
      return handleError(error, res, "CMS AI SEO")
    }
  })

  router.post("/analyze", verifyOrigin, requireCsrf, requireAuthorOrEditor, async (req, res) => {
    try {
      const data = await aiEditorialService.analyzeArticle({
        actor: req.auth.user,
        articleId: req.body?.articleId || null,
        title: validateStringInput(req.body?.title, 400),
        excerpt: validateStringInput(req.body?.excerpt, 2000),
        contentHtml: validateStringInput(req.body?.contentHtml, 100000),
        featuredMediaId: req.body?.featuredMediaId || null,
        ipAddress: extractClientIp(req, env)
      })
      return res.status(200).json({ data })
    } catch (error) {
      return handleError(error, res, "CMS AI analyze")
    }
  })

  router.post("/internal-links", verifyOrigin, requireCsrf, requireAuthorOrEditor, async (req, res) => {
    try {
      const data = await aiEditorialService.suggestInternalLinks({
        actor: req.auth.user,
        articleId: req.body?.articleId || null,
        title: validateStringInput(req.body?.title, 400),
        excerpt: validateStringInput(req.body?.excerpt, 2000),
        contentHtml: validateStringInput(req.body?.contentHtml, 100000),
        ipAddress: extractClientIp(req, env)
      })
      return res.status(200).json({ data })
    } catch (error) {
      return handleError(error, res, "CMS AI internal links")
    }
  })

  router.get(
    "/embeddings/status",
    requireAnyPermission(["articles.publish", "settings.manage"]),
    async (_req, res) => {
      try {
        if (!aiEmbeddingService) {
          return res.status(503).json({ error: { code: "service_unavailable", message: "Embedding service unavailable" } })
        }
        const stats = await aiEmbeddingService.getStatus()
        return res.status(200).json({ data: stats })
      } catch (error) {
        return handleError(error, res, "CMS AI embeddings status")
      }
    }
  )

  router.post(
    "/embeddings/reindex",
    verifyOrigin,
    requireCsrf,
    requireAnyPermission(["articles.publish", "settings.manage"]),
    async (req, res) => {
      try {
        if (!aiEmbeddingService) {
          return res.status(503).json({ error: { code: "service_unavailable", message: "Embedding service unavailable" } })
        }
        const articleId = typeof req.body?.articleId === "string" ? req.body.articleId.trim() : null
        if (articleId) {
          const outcome = await aiEmbeddingService.indexArticle(articleId, {
            force: Boolean(req.body?.force),
            actorUserId: req.auth.user.id
          })
          return res.status(200).json({ data: outcome })
        }
        const limit = Math.min(10, Math.max(1, Number(req.body?.limit) || 5))
        const batch = await aiEmbeddingService.processPendingBatch({
          limit,
          retryFailed: Boolean(req.body?.retryFailed),
          forceReindex: Boolean(req.body?.force),
          actorUserId: req.auth.user.id
        })
        return res.status(200).json({ data: batch })
      } catch (error) {
        return handleError(error, res, "CMS AI reindex")
      }
    }
  )

  router.get(
    "/usage",
    requireAnyPermission(["audit.read", "settings.manage"]),
    async (req, res) => {
      try {
        if (!aiRepository) {
          return res.status(503).json({ error: { code: "service_unavailable", message: "AI repository unavailable" } })
        }
        const summary = await aiRepository.getUsageSummary({
          days: req.query?.days,
          limit: req.query?.limit
        })
        return res.status(200).json({ data: summary })
      } catch (error) {
        return handleError(error, res, "CMS AI usage")
      }
    }
  )

  return router
}

module.exports = { createCmsAiRouter }
