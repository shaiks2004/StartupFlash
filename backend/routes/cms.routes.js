const crypto = require("node:crypto")
const express = require("express")
const { DatabaseUnavailableError } = require("../repositories/database.repository")
const { CmsBadRequestError, CmsConflictError } = require("../repositories/cms-content.repository")
const {
  authenticateSession,
  requireAnyPermission,
  requireAuth,
  requireCsrf,
  requireExactOrigin,
  requireOwnershipOrPermission,
  requirePermission
} = require("../middleware/auth.middleware")
const { MediaRequestError, CMS_UPLOAD_KEY_PREFIX } = require("../services/tigris-media.core")

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024

const MIME_TO_EXT = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/avif": "avif"
}

function slugifyText(input) {
  return String(input || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 140)
}

function detectImageSignature(bytes, claimedMime) {
  if (!bytes || bytes.length < 12) return false
  if (claimedMime === "image/png") {
    return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  }
  if (claimedMime === "image/jpeg") {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  }
  if (claimedMime === "image/webp") {
    return bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
      && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  }
  if (claimedMime === "image/avif") {
    return bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
  }
  return false
}

function sanitizeOptionalUuidList(list) {
  if (list === undefined) return undefined
  if (!Array.isArray(list)) {
    throw new CmsBadRequestError("invalid_input", "Expected an array of valid IDs")
  }
  const unique = [...new Set(list.map((v) => String(v || "").trim()).filter(Boolean))]
  if (unique.some((id) => !UUID_REGEX.test(id))) {
    throw new CmsBadRequestError("invalid_id", "One or more referenced IDs are invalid")
  }
  return unique
}

function validateOptionalCanonical(urlValue) {
  if (!urlValue) return ""
  const trimmed = String(urlValue).trim()
  if (!trimmed) return ""
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new CmsBadRequestError("invalid_canonical_url", "Canonical URL must be a valid https://startupflash.in URL")
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "startupflash.in") {
    throw new CmsBadRequestError("invalid_canonical_url", "Canonical URL must use https://startupflash.in")
  }
  return parsed.href
}

function createCmsRouter({
  authService,
  cmsContentRepository,
  mediaService = null,
  onArticleLifecycleEvent = null,
  allowedOrigins = [],
  env = {},
  logger = console
}) {
  if (!authService || !cmsContentRepository) {
    throw new TypeError("authService and cmsContentRepository are required")
  }

  const router = express.Router()
  const verifyOrigin = requireExactOrigin(allowedOrigins)
  const attachSession = authenticateSession(authService, { env })

  const checkArticleOwnership = requireOwnershipOrPermission({
    bypassPermission: "articles.read",
    async verifyOwnership(req) {
      const article = await cmsContentRepository.findArticleById(req.params.id)
      if (!article) return "not_found"
      const actorAuthorId = req.auth?.user?.author?.id
      return Boolean(
        actorAuthorId
        && article.author_id
        && article.author_id === actorAuthorId
        && article.owner_user_id === req.auth.user.id
      )
    }
  })

  const checkArticleWriteOwnership = requireOwnershipOrPermission({
    bypassPermission: "articles.update",
    async verifyOwnership(req) {
      const article = await cmsContentRepository.findArticleById(req.params.id)
      if (!article) return "not_found"
      const actorAuthorId = req.auth?.user?.author?.id
      return Boolean(
        actorAuthorId
        && article.author_id
        && article.author_id === actorAuthorId
        && article.owner_user_id === req.auth.user.id
      )
    }
  })

  const checkMediaOwnership = requireOwnershipOrPermission({
    bypassPermission: "settings.manage",
    async verifyOwnership(req) {
      const media = await cmsContentRepository.findMediaByIdForUser(req.params.id, {
        ...req.auth.user,
        roles: []
      })
      if (media) return true
      const anyMedia = await cmsContentRepository.findMediaByIdForUser(req.params.id, {
        ...req.auth.user,
        roles: ["admin"]
      })
      return anyMedia ? false : "not_found"
    }
  })

  function validateIdParam(req, res, next) {
    if (!UUID_REGEX.test(String(req.params.id || ""))) {
      return res.status(400).json({
        error: { code: "invalid_id", message: "A valid resource ID is required" }
      })
    }
    return next()
  }

  function handleError(error, res, label) {
    if (error instanceof CmsConflictError || error instanceof CmsBadRequestError) {
      return res.status(error.status).json({
        error: { code: error.code, message: error.message }
      })
    }
    if (error instanceof MediaRequestError) {
      return res.status(error.status).json({
        error: { code: error.code, message: error.message }
      })
    }
    if (error instanceof DatabaseUnavailableError) {
      return res.status(503).json({
        error: { code: "service_unavailable", message: "CMS service is temporarily unavailable" }
      })
    }
    logger.error(`${label} failed`, {
      code: typeof error?.code === "string" ? error.code : "UNKNOWN"
    })
    return res.status(500).json({
      error: { code: "internal_error", message: "An unexpected error occurred" }
    })
  }

  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store")
    next()
  })
  router.use(attachSession)
  router.use(requireAuth)

  // Dashboard summary
  router.get(
    "/dashboard",
    requireAnyPermission(["articles.read", "articles.read.own"]),
    async (req, res) => {
      try {
        const summary = await cmsContentRepository.getDashboardSummary(req.auth.user)
        return res.status(200).json({ data: summary })
      } catch (error) {
        return handleError(error, res, "CMS dashboard")
      }
    }
  )

  // Articles listing (keeps { data: rows } array shape compatible with Phase 1 tests + adds pagination)
  router.get(
    "/articles",
    requireAnyPermission(["articles.read", "articles.read.own"]),
    async (req, res) => {
      try {
        const hasFilters = Boolean(
          req.query?.page
          || req.query?.limit
          || req.query?.search
          || req.query?.status
          || req.query?.category
          || req.query?.authorId
          || req.query?.sort
        )
        if (!hasFilters || typeof cmsContentRepository.listArticlesPaged !== "function") {
          const rows = await cmsContentRepository.listArticlesForUser(req.auth.user)
          return res.status(200).json({ data: rows })
        }
        const paged = await cmsContentRepository.listArticlesPaged(req.auth.user, {
          page: req.query.page,
          limit: req.query.limit,
          search: req.query.search,
          status: req.query.status,
          category: req.query.category,
          authorId: req.query.authorId,
          sort: req.query.sort
        })
        const totalPages = paged.total === 0 ? 0 : Math.ceil(paged.total / paged.limit)
        return res.status(200).json({
          data: paged.rows,
          pagination: {
            page: paged.page,
            limit: paged.limit,
            total: paged.total,
            totalPages
          }
        })
      } catch (error) {
        return handleError(error, res, "CMS list articles")
      }
    }
  )

  router.post(
    "/articles",
    verifyOrigin,
    requireCsrf,
    requirePermission("articles.create"),
    async (req, res) => {
      try {
        const title = typeof req.body?.title === "string" ? req.body.title.trim() : ""
        if (title.length < 3 || title.length > 250) {
          throw new CmsBadRequestError("invalid_title", "Article title must be between 3 and 250 characters")
        }
        const rawSlug = typeof req.body?.slug === "string" ? req.body.slug.trim().toLowerCase() : ""
        const slug = rawSlug || slugifyText(title)
        if (!slug || !SLUG_REGEX.test(slug) || slug.length > 180) {
          throw new CmsBadRequestError("invalid_slug", "Slug must use lowercase letters, numbers, and hyphens")
        }
        const excerpt = typeof req.body?.excerpt === "string" ? req.body.excerpt.trim().slice(0, 2000) : ""
        const contentHtml = typeof req.body?.contentHtml === "string" ? req.body.contentHtml : ""
        if (contentHtml.length > 500000) {
          throw new CmsBadRequestError("content_too_large", "Article body exceeds maximum allowed size")
        }
        const featuredMediaId = req.body?.featuredMediaId || null
        if (featuredMediaId && !UUID_REGEX.test(String(featuredMediaId))) {
          throw new CmsBadRequestError("invalid_id", "Invalid featured media ID")
        }
        const categoryIds = sanitizeOptionalUuidList(req.body?.categoryIds || [])
        const tagIds = sanitizeOptionalUuidList(req.body?.tagIds || [])
        const authorId = req.body?.authorId || null
        if (authorId && !UUID_REGEX.test(String(authorId))) {
          throw new CmsBadRequestError("invalid_id", "Invalid author ID")
        }
        const seoInput = req.body?.seo && typeof req.body.seo === "object" ? req.body.seo : {}
        const canonicalUrl = validateOptionalCanonical(seoInput.canonicalUrl)

        const created = await cmsContentRepository.createArticle({
          actor: req.auth.user,
          title,
          slug,
          excerpt,
          contentHtml,
          featuredMediaId,
          authorId,
          categoryIds,
          tagIds,
          seo: {
            seoTitle: typeof seoInput.seoTitle === "string" ? seoInput.seoTitle.trim().slice(0, 200) : "",
            metaDescription: typeof seoInput.metaDescription === "string" ? seoInput.metaDescription.trim().slice(0, 500) : "",
            canonicalUrl,
            ogTitle: typeof seoInput.ogTitle === "string" ? seoInput.ogTitle.trim().slice(0, 200) : "",
            ogDescription: typeof seoInput.ogDescription === "string" ? seoInput.ogDescription.trim().slice(0, 500) : ""
          },
          submitForReview: Boolean(req.body?.submitForReview)
        })
        return res.status(201).json({ data: created })
      } catch (error) {
        return handleError(error, res, "CMS create article")
      }
    }
  )

  router.get(
    "/articles/:id",
    validateIdParam,
    requireAnyPermission(["articles.read", "articles.read.own"]),
    checkArticleOwnership,
    async (req, res) => {
      try {
        const article = typeof cmsContentRepository.findFullArticleById === "function"
          ? await cmsContentRepository.findFullArticleById(req.params.id)
          : await cmsContentRepository.findArticleById(req.params.id)
        if (!article) {
          return res.status(404).json({ error: { code: "not_found", message: "Article not found" } })
        }
        return res.status(200).json({ data: article })
      } catch (error) {
        return handleError(error, res, "CMS get article")
      }
    }
  )

  router.patch(
    "/articles/:id",
    verifyOrigin,
    requireCsrf,
    validateIdParam,
    requireAnyPermission(["articles.update", "articles.update.own"]),
    checkArticleWriteOwnership,
    async (req, res) => {
      try {
        const ownershipOverrideFields = ["authorId", "author_id", "ownerUserId", "owner_user_id", "userId", "user_id"]
        if (ownershipOverrideFields.some((key) => Object.hasOwn(req.body || {}, key))) {
          return res.status(400).json({
            error: { code: "invalid_input", message: "Article ownership fields cannot be modified via request payload" }
          })
        }
        const permissions = new Set(req.auth.user.permissions || [])
        if (req.body?.status === "publish" && !permissions.has("articles.publish")) {
          return res.status(403).json({
            error: { code: "forbidden", message: "You do not have permission to publish articles" }
          })
        }

        const title = typeof req.body?.title === "string" ? req.body.title.trim() : null
        if (title !== null && (title.length < 3 || title.length > 250)) {
          throw new CmsBadRequestError("invalid_title", "Article title must be between 3 and 250 characters")
        }
        let slug = null
        if (Object.hasOwn(req.body || {}, "slug")) {
          slug = typeof req.body.slug === "string" ? req.body.slug.trim().toLowerCase() : ""
          if (!slug || !SLUG_REGEX.test(slug) || slug.length > 180) {
            throw new CmsBadRequestError("invalid_slug", "Slug must use lowercase letters, numbers, and hyphens")
          }
        }
        const excerpt = typeof req.body?.excerpt === "string" ? req.body.excerpt.trim().slice(0, 2000) : null
        const contentHtml = typeof req.body?.contentHtml === "string" ? req.body.contentHtml : null
        if (contentHtml !== null && contentHtml.length > 500000) {
          throw new CmsBadRequestError("content_too_large", "Article body exceeds maximum allowed size")
        }
        let featuredMediaId
        if (Object.hasOwn(req.body || {}, "featuredMediaId")) {
          featuredMediaId = req.body.featuredMediaId || null
          if (featuredMediaId && !UUID_REGEX.test(String(featuredMediaId))) {
            throw new CmsBadRequestError("invalid_id", "Invalid featured media ID")
          }
        }
        const categoryIds = sanitizeOptionalUuidList(req.body?.categoryIds)
        const tagIds = sanitizeOptionalUuidList(req.body?.tagIds)
        let seo
        if (req.body?.seo && typeof req.body.seo === "object") {
          seo = {
            seoTitle: typeof req.body.seo.seoTitle === "string" ? req.body.seo.seoTitle.trim().slice(0, 200) : "",
            metaDescription: typeof req.body.seo.metaDescription === "string" ? req.body.seo.metaDescription.trim().slice(0, 500) : "",
            canonicalUrl: validateOptionalCanonical(req.body.seo.canonicalUrl),
            ogTitle: typeof req.body.seo.ogTitle === "string" ? req.body.seo.ogTitle.trim().slice(0, 200) : "",
            ogDescription: typeof req.body.seo.ogDescription === "string" ? req.body.seo.ogDescription.trim().slice(0, 500) : ""
          }
        }

        const updated = await cmsContentRepository.updateArticle({
          articleId: req.params.id,
          user: req.auth.user,
          title,
          slug,
          excerpt,
          contentHtml,
          featuredMediaId,
          categoryIds,
          tagIds,
          seo
        })
        if (!updated) {
          return res.status(403).json({
            error: { code: "forbidden", message: "Article cannot be modified in its current state" }
          })
        }
        if (typeof onArticleLifecycleEvent === "function") {
          await Promise.resolve(onArticleLifecycleEvent({
            articleId: updated.id,
            status: updated.status,
            workflowStatus: updated.workflowStatus,
            slug: updated.slug,
            action: "update"
          })).catch(() => {})
        }
        return res.status(200).json({ data: updated })
      } catch (error) {
        return handleError(error, res, "CMS update article")
      }
    }
  )

  // Author workflow: submit own draft/revision for review
  router.post(
    "/articles/:id/submit",
    verifyOrigin,
    requireCsrf,
    validateIdParam,
    requirePermission("articles.submit"),
    checkArticleWriteOwnership,
    async (req, res) => {
      try {
        const updated = await cmsContentRepository.transitionArticleWorkflow({
          articleId: req.params.id,
          actor: req.auth.user,
          action: "submit",
          comment: typeof req.body?.comment === "string" ? req.body.comment : ""
        })
        if (!updated) {
          return res.status(404).json({ error: { code: "not_found", message: "Article not found" } })
        }
        return res.status(200).json({ data: updated })
      } catch (error) {
        return handleError(error, res, "CMS submit article")
      }
    }
  )

  // Editorial review actions: approve, request_changes, reject, archive, restore_draft
  router.post(
    "/articles/:id/review",
    verifyOrigin,
    requireCsrf,
    validateIdParam,
    requirePermission("articles.review"),
    async (req, res) => {
      try {
        const action = typeof req.body?.action === "string" ? req.body.action.trim() : ""
        const comment = typeof req.body?.comment === "string" ? req.body.comment.trim() : ""
        if (!["approve", "request_changes", "reject", "archive", "restore_draft"].includes(action)) {
          throw new CmsBadRequestError("invalid_workflow_action", "Unsupported editorial review action")
        }
        if ((action === "request_changes" || action === "reject") && comment.length < 5) {
          throw new CmsBadRequestError("comment_required", "Please provide editorial feedback (minimum 5 characters)")
        }
        const existing = await cmsContentRepository.findArticleById(req.params.id)
        if (!existing) {
          return res.status(404).json({ error: { code: "not_found", message: "Article not found" } })
        }
        const isSelfArticle = existing.owner_user_id === req.auth.user.id
        const canSelfApprove = (req.auth.user.roles || []).includes("admin")
        if (isSelfArticle && action === "approve" && !canSelfApprove) {
          return res.status(403).json({
            error: { code: "forbidden", message: "Contributors cannot approve their own submissions" }
          })
        }

        const updated = await cmsContentRepository.transitionArticleWorkflow({
          articleId: req.params.id,
          actor: req.auth.user,
          action,
          comment
        })
        if (updated && typeof onArticleLifecycleEvent === "function") {
          await Promise.resolve(onArticleLifecycleEvent({
            articleId: updated.id,
            status: updated.status,
            workflowStatus: updated.workflowStatus,
            slug: updated.slug,
            action
          })).catch(() => {})
        }
        return res.status(200).json({ data: updated })
      } catch (error) {
        return handleError(error, res, "CMS review article")
      }
    }
  )

  router.post(
    "/articles/:id/publish",
    verifyOrigin,
    requireCsrf,
    validateIdParam,
    requirePermission("articles.publish"),
    async (req, res) => {
      try {
        const publishedAt = req.body?.publishedAt ? new Date(req.body.publishedAt) : null
        if (publishedAt && Number.isNaN(publishedAt.getTime())) {
          throw new CmsBadRequestError("invalid_date", "Valid publishedAt date is required")
        }
        const updated = await cmsContentRepository.transitionArticleWorkflow({
          articleId: req.params.id,
          actor: req.auth.user,
          action: "publish",
          comment: typeof req.body?.comment === "string" ? req.body.comment : "",
          publishedAt: publishedAt ? publishedAt.toISOString() : null
        })
        if (!updated) {
          return res.status(404).json({ error: { code: "not_found", message: "Article not found" } })
        }
        if (typeof onArticleLifecycleEvent === "function") {
          await Promise.resolve(onArticleLifecycleEvent({
            articleId: updated.id,
            status: updated.status,
            workflowStatus: updated.workflowStatus,
            slug: updated.slug,
            action: "publish"
          })).catch(() => {})
        }
        return res.status(200).json({ data: updated })
      } catch (error) {
        return handleError(error, res, "CMS publish article")
      }
    }
  )

  router.post(
    "/articles/:id/schedule",
    verifyOrigin,
    requireCsrf,
    validateIdParam,
    requirePermission("articles.schedule"),
    async (req, res) => {
      try {
        const scheduledAt = req.body?.publishedAt ? new Date(req.body.publishedAt) : null
        if (!scheduledAt || Number.isNaN(scheduledAt.getTime()) || scheduledAt.getTime() <= Date.now()) {
          throw new CmsBadRequestError("invalid_schedule_date", "Scheduled publication date must be in the future")
        }
        const updated = await cmsContentRepository.transitionArticleWorkflow({
          articleId: req.params.id,
          actor: req.auth.user,
          action: "schedule",
          comment: typeof req.body?.comment === "string" ? req.body.comment : "",
          publishedAt: scheduledAt.toISOString()
        })
        if (!updated) {
          return res.status(404).json({ error: { code: "not_found", message: "Article not found" } })
        }
        if (typeof onArticleLifecycleEvent === "function") {
          await Promise.resolve(onArticleLifecycleEvent({
            articleId: updated.id,
            status: updated.status,
            workflowStatus: updated.workflowStatus,
            slug: updated.slug,
            action: "schedule"
          })).catch(() => {})
        }
        return res.status(200).json({ data: updated })
      } catch (error) {
        return handleError(error, res, "CMS schedule article")
      }
    }
  )

  // Authors, categories & tags
  router.get(
    "/authors",
    requirePermission("articles.read"),
    async (_req, res) => {
      try {
        return res.status(200).json({ data: await cmsContentRepository.listAuthors() })
      } catch (error) {
        return handleError(error, res, "CMS list authors")
      }
    }
  )

  router.get(
    "/categories",
    requireAnyPermission(["articles.read", "articles.read.own", "articles.create"]),
    async (_req, res) => {
      try {
        return res.status(200).json({ data: await cmsContentRepository.listCategoriesWithCounts() })
      } catch (error) {
        return handleError(error, res, "CMS list categories")
      }
    }
  )

  router.post(
    "/categories",
    verifyOrigin,
    requireCsrf,
    requireAnyPermission(["articles.publish", "settings.manage"]),
    async (req, res) => {
      try {
        const name = typeof req.body?.name === "string" ? req.body.name.trim() : ""
        if (name.length < 2 || name.length > 100) {
          throw new CmsBadRequestError("invalid_name", "Category name must be between 2 and 100 characters")
        }
        const slug = (typeof req.body?.slug === "string" ? req.body.slug.trim().toLowerCase() : "") || slugifyText(name)
        if (!slug || !SLUG_REGEX.test(slug)) {
          throw new CmsBadRequestError("invalid_slug", "Category slug must use lowercase letters, numbers, and hyphens")
        }
        const description = typeof req.body?.description === "string" ? req.body.description.trim().slice(0, 500) : ""
        const created = await cmsContentRepository.createCategory({ name, slug, description })
        return res.status(201).json({ data: created })
      } catch (error) {
        return handleError(error, res, "CMS create category")
      }
    }
  )

  router.patch(
    "/categories/:id",
    verifyOrigin,
    requireCsrf,
    validateIdParam,
    requireAnyPermission(["articles.publish", "settings.manage"]),
    async (req, res) => {
      try {
        const name = typeof req.body?.name === "string" ? req.body.name.trim() : undefined
        if (name !== undefined && (name.length < 2 || name.length > 100)) {
          throw new CmsBadRequestError("invalid_name", "Category name must be between 2 and 100 characters")
        }
        let slug
        if (Object.hasOwn(req.body || {}, "slug")) {
          slug = typeof req.body.slug === "string" ? req.body.slug.trim().toLowerCase() : ""
          if (!slug || !SLUG_REGEX.test(slug)) {
            throw new CmsBadRequestError("invalid_slug", "Category slug must use lowercase letters, numbers, and hyphens")
          }
        }
        const description = typeof req.body?.description === "string" ? req.body.description.trim().slice(0, 500) : undefined
        const updated = await cmsContentRepository.updateCategory({
          id: req.params.id,
          name,
          slug,
          description
        })
        if (!updated) {
          return res.status(404).json({ error: { code: "not_found", message: "Category not found" } })
        }
        return res.status(200).json({ data: updated })
      } catch (error) {
        return handleError(error, res, "CMS update category")
      }
    }
  )

  router.get(
    "/tags",
    requireAnyPermission(["articles.read", "articles.read.own", "articles.create"]),
    async (_req, res) => {
      try {
        return res.status(200).json({ data: await cmsContentRepository.listTags() })
      } catch (error) {
        return handleError(error, res, "CMS list tags")
      }
    }
  )

  router.post(
    "/tags",
    verifyOrigin,
    requireCsrf,
    requireAnyPermission(["articles.create", "articles.update"]),
    async (req, res) => {
      try {
        const name = typeof req.body?.name === "string" ? req.body.name.trim() : ""
        if (name.length < 2 || name.length > 80) {
          throw new CmsBadRequestError("invalid_name", "Tag name must be between 2 and 80 characters")
        }
        const slug = (typeof req.body?.slug === "string" ? req.body.slug.trim().toLowerCase() : "") || slugifyText(name)
        if (!slug || !SLUG_REGEX.test(slug)) {
          throw new CmsBadRequestError("invalid_slug", "Tag slug must use lowercase letters, numbers, and hyphens")
        }
        const created = await cmsContentRepository.createTag({ name, slug })
        return res.status(201).json({ data: created })
      } catch (error) {
        return handleError(error, res, "CMS create tag")
      }
    }
  )

  // Media library & secure Tigris upload
  router.get(
    "/media",
    requireAnyPermission(["media.manage.own", "media.upload", "settings.manage"]),
    async (req, res) => {
      try {
        const paged = await cmsContentRepository.listMediaLibraryForUser(req.auth.user, {
          page: req.query?.page,
          limit: req.query?.limit,
          search: req.query?.search,
          mimeType: req.query?.mimeType
        })
        const totalPages = paged.total === 0 ? 0 : Math.ceil(paged.total / paged.limit)
        return res.status(200).json({
          data: paged.rows,
          pagination: {
            page: paged.page,
            limit: paged.limit,
            total: paged.total,
            totalPages
          }
        })
      } catch (error) {
        return handleError(error, res, "CMS list media")
      }
    }
  )

  router.post(
    "/media/upload",
    verifyOrigin,
    requireCsrf,
    requirePermission("media.upload"),
    express.raw({
      type: ["image/png", "image/jpeg", "image/webp", "image/avif"],
      limit: MAX_UPLOAD_BYTES
    }),
    async (req, res) => {
      try {
        if (!mediaService || typeof mediaService.uploadCmsObject !== "function") {
          throw new MediaRequestError(503, "media_unavailable", "Media upload storage is not configured")
        }
        const rawMime = String(req.get("content-type") || "").split(";")[0].trim().toLowerCase()
        const ext = MIME_TO_EXT[rawMime]
        if (!ext) {
          throw new CmsBadRequestError("unsupported_media_type", "Only PNG, JPEG, WebP, and AVIF images are supported")
        }
        const bodyBytes = Buffer.isBuffer(req.body)
          ? new Uint8Array(req.body)
          : (req.body instanceof Uint8Array ? req.body : null)
        if (!bodyBytes || bodyBytes.byteLength === 0 || bodyBytes.byteLength > MAX_UPLOAD_BYTES) {
          throw new CmsBadRequestError("invalid_media_file", "A valid non-empty image file up to 5MB is required")
        }
        if (!detectImageSignature(bodyBytes, rawMime)) {
          throw new CmsBadRequestError("invalid_media_signature", "Image binary header does not match declared MIME type")
        }

        const ownershipOverrideHeaders = ["x-uploaded-by-user-id", "x-user-id"]
        if (ownershipOverrideHeaders.some((h) => req.get(h))) {
          throw new CmsBadRequestError("invalid_input", "Media ownership cannot be specified by client")
        }

        const rawAlt = req.get("x-media-alt-text") || ""
        const rawCaption = req.get("x-media-caption") || ""
        const altText = decodeURIComponent(String(rawAlt)).trim().slice(0, 500)
        const caption = decodeURIComponent(String(rawCaption)).trim().slice(0, 500)
        const rawWidth = Number(req.get("x-media-width"))
        const rawHeight = Number(req.get("x-media-height"))
        const width = Number.isInteger(rawWidth) && rawWidth > 0 && rawWidth <= 20000 ? rawWidth : null
        const height = Number.isInteger(rawHeight) && rawHeight > 0 && rawHeight <= 20000 ? rawHeight : null

        const now = new Date()
        const yyyy = String(now.getUTCFullYear())
        const mm = String(now.getUTCMonth() + 1).padStart(2, "0")
        const assetId = crypto.randomUUID()
        const storageKey = `${CMS_UPLOAD_KEY_PREFIX}${yyyy}/${mm}/${assetId}.${ext}`
        const originalRelativePath = `${yyyy}/${mm}/${assetId}.${ext}`

        await mediaService.uploadCmsObject({
          key: storageKey,
          body: bodyBytes,
          mimeType: rawMime
        })

        const created = await cmsContentRepository.createMediaAsset({
          actor: req.auth.user,
          id: assetId,
          originalRelativePath,
          storageKey,
          mimeType: rawMime,
          fileSizeBytes: bodyBytes.byteLength,
          altText,
          caption,
          width,
          height
        })
        return res.status(201).json({ data: created })
      } catch (error) {
        return handleError(error, res, "CMS upload media")
      }
    }
  )

  router.get(
    "/media/:id",
    validateIdParam,
    requireAnyPermission(["media.manage.own", "settings.manage"]),
    checkMediaOwnership,
    async (req, res) => {
      try {
        const media = await cmsContentRepository.findMediaByIdForUser(req.params.id, req.auth.user)
        if (!media) {
          return res.status(404).json({ error: { code: "not_found", message: "Media asset not found" } })
        }
        return res.status(200).json({ data: media })
      } catch (error) {
        return handleError(error, res, "CMS get media")
      }
    }
  )

  router.patch(
    "/media/:id",
    verifyOrigin,
    requireCsrf,
    validateIdParam,
    requireAnyPermission(["media.manage.own", "settings.manage"]),
    checkMediaOwnership,
    async (req, res) => {
      try {
        const ownershipOverrideFields = ["uploadedByUserId", "uploaded_by_user_id", "userId", "user_id", "ownerId", "owner_id"]
        if (ownershipOverrideFields.some((key) => Object.hasOwn(req.body || {}, key))) {
          return res.status(400).json({
            error: { code: "invalid_input", message: "Media ownership fields cannot be set via request payload" }
          })
        }
        const altText = typeof req.body?.altText === "string" ? req.body.altText.trim().slice(0, 500) : null
        const hasCaption = Object.hasOwn(req.body || {}, "caption")
        const caption = hasCaption ? String(req.body.caption || "").trim().slice(0, 500) : undefined
        if (altText === null && !hasCaption) {
          return res.status(400).json({
            error: { code: "invalid_input", message: "altText or caption is required" }
          })
        }
        const updated = await cmsContentRepository.updateMediaAltText({
          mediaId: req.params.id,
          user: req.auth.user,
          altText,
          caption
        })
        if (!updated) {
          return res.status(404).json({ error: { code: "not_found", message: "Media asset not found" } })
        }
        return res.status(200).json({ data: updated })
      } catch (error) {
        return handleError(error, res, "CMS update media")
      }
    }
  )

  router.delete(
    "/media/:id",
    verifyOrigin,
    requireCsrf,
    validateIdParam,
    requireAnyPermission(["media.manage.own", "settings.manage"]),
    checkMediaOwnership,
    async (req, res) => {
      try {
        const deleted = await cmsContentRepository.deleteMediaAsset({
          mediaId: req.params.id,
          user: req.auth.user
        })
        if (!deleted) {
          return res.status(404).json({ error: { code: "not_found", message: "Media asset not found or cannot be deleted" } })
        }
        return res.status(200).json({ data: { id: deleted.id, deleted: true } })
      } catch (error) {
        return handleError(error, res, "CMS delete media")
      }
    }
  )

  return router
}

module.exports = { createCmsRouter }
