const crypto = require("node:crypto")
const { buildEmbeddingDocument, formatPgVectorLiteral } = require("./ai-text")
const { GeminiClientError, GeminiRateLimitError } = require("./gemini.client")

function createAiEmbeddingService({
  geminiClient,
  aiRepository,
  onIndexed = null,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  logger = console
}) {
  if (!geminiClient || !aiRepository) {
    throw new TypeError("geminiClient and aiRepository are required")
  }

  function getModelSpec() {
    const cfg = geminiClient.getConfig()
    return {
      provider: cfg.provider || "google_gemini",
      model: cfg.embeddingModel,
      dimensions: cfg.embeddingDimensions,
      isConfigured: cfg.isConfigured
    }
  }

  async function markPendingForArticle(articleId) {
    if (!articleId) return null
    const spec = getModelSpec()
    const article = await aiRepository.getArticleForIndexing(articleId)
    if (!article) return null

    if (article.status !== "publish" || !["post", "page"].includes(article.content_type)) {
      await aiRepository.markArticleEmbeddingStale({ articleId })
      return { status: "stale", articleId }
    }

    const doc = buildEmbeddingDocument({
      title: article.title,
      excerpt: article.excerpt,
      contentHtml: article.content_html,
      categories: article.category_names,
      tags: article.tag_names,
      authorName: article.author_name,
      provider: spec.provider,
      model: spec.model,
      dimensions: spec.dimensions
    })

    return aiRepository.markArticleEmbeddingPending({
      articleId: article.id,
      provider: spec.provider,
      model: spec.model,
      dimensions: spec.dimensions,
      contentHash: doc.contentHash,
      sourceUpdatedAt: article.updated_at || article.published_at || null
    })
  }

  async function indexArticle(articleId, { force = false, actorUserId = null } = {}) {
    const spec = getModelSpec()
    const article = await aiRepository.getArticleForIndexing(articleId)
    if (!article) {
      return { status: "skipped", reason: "article_not_found", articleId }
    }

    const isPublished = article.status === "publish"
      && ["post", "page"].includes(article.content_type)
      && (!article.published_at || new Date(article.published_at).getTime() <= Date.now())

    if (!isPublished) {
      await aiRepository.markArticleEmbeddingStale({ articleId: article.id })
      return { status: "skipped", reason: "article_not_published", articleId: article.id }
    }

    const doc = buildEmbeddingDocument({
      title: article.title,
      excerpt: article.excerpt,
      contentHtml: article.content_html,
      categories: article.category_names,
      tags: article.tag_names,
      authorName: article.author_name,
      provider: spec.provider,
      model: spec.model,
      dimensions: spec.dimensions
    })

    const existing = await aiRepository.getEmbeddingRecord(article.id, spec)
    if (!force && existing?.indexing_status === "ready" && existing.content_hash === doc.contentHash) {
      return { status: "unchanged", articleId: article.id, contentHash: doc.contentHash }
    }

    const lockToken = crypto.randomUUID()
    const claimed = await aiRepository.claimArticleForIndexing({
      articleId: article.id,
      provider: spec.provider,
      model: spec.model,
      dimensions: spec.dimensions,
      contentHash: doc.contentHash,
      sourceUpdatedAt: article.updated_at || article.published_at || null,
      lockToken,
      force
    })

    if (!claimed) {
      return { status: "skipped", reason: "already_claimed_or_current", articleId: article.id }
    }

    const startedAt = Date.now()
    const requestId = crypto.randomUUID()

    try {
      const result = await geminiClient.createEmbedding({
        input: doc.canonicalText,
        taskType: "RETRIEVAL_DOCUMENT",
        modelOverride: spec.model,
        dimensionsOverride: spec.dimensions
      })
      const embeddingLiteral = formatPgVectorLiteral(result.embedding)

      const saved = await aiRepository.saveArticleEmbeddingReady({
        articleId: article.id,
        provider: spec.provider,
        model: spec.model,
        dimensions: spec.dimensions,
        lockToken,
        contentHash: doc.contentHash,
        embeddingLiteral,
        sourceUpdatedAt: article.updated_at || article.published_at || null
      })

      await aiRepository.recordUsage({
        requestId,
        provider: result.provider || spec.provider,
        feature: "embedding_index",
        userId: actorUserId,
        articleId: article.id,
        model: result.model || spec.model,
        inputTokens: result.usage?.inputTokens || 0,
        outputTokens: 0,
        estimatedCostUsd: result.usage?.estimatedCostUsd ?? 0,
        status: "succeeded",
        latencyMs: Date.now() - startedAt
      }).catch(() => {})

      if (!saved) {
        return { status: "stale_aborted", reason: "superseded_during_generation", articleId: article.id }
      }

      if (typeof onIndexed === "function") {
        await Promise.resolve(onIndexed({ articleId: article.id, slug: article.slug })).catch(() => {})
      }

      return {
        status: "ready",
        provider: spec.provider,
        model: spec.model,
        dimensions: spec.dimensions,
        articleId: article.id,
        slug: article.slug,
        contentHash: doc.contentHash
      }
    } catch (error) {
      const errorCode = error instanceof GeminiClientError ? error.code : "embedding_failed"
      const category = error instanceof GeminiClientError ? error.category : "unexpected_error"
      const quotaExhausted = error instanceof GeminiRateLimitError

      await aiRepository.markArticleEmbeddingFailed({
        articleId: article.id,
        provider: spec.provider,
        model: spec.model,
        dimensions: spec.dimensions,
        lockToken,
        errorCode
      }).catch(() => {})

      await aiRepository.recordUsage({
        requestId,
        provider: spec.provider,
        feature: "embedding_index",
        userId: actorUserId,
        articleId: article.id,
        model: spec.model,
        estimatedCostUsd: 0,
        status: quotaExhausted ? "rate_limited" : "failed",
        errorCategory: category,
        latencyMs: Date.now() - startedAt
      }).catch(() => {})

      logger.error("Article embedding generation failed", { articleId: article.id, errorCode })
      return {
        status: "failed",
        articleId: article.id,
        errorCode,
        quotaExhausted,
        retryAfterSeconds: error?.retryAfterSeconds ?? null
      }
    }
  }

  async function getStatus() {
    const spec = getModelSpec()
    const stats = await aiRepository.getIndexingStats({
      provider: spec.provider,
      model: spec.model,
      dimensions: spec.dimensions
    })
    return {
      ...stats,
      configured: spec.isConfigured
    }
  }

  async function processPendingBatch({
    limit = 10,
    dryRun = false,
    retryFailed = false,
    forceReindex = false,
    delayMs = 1000,
    actorUserId = null,
    onProgress = null
  } = {}) {
    const spec = getModelSpec()
    const stats = await aiRepository.getIndexingStats({
      provider: spec.provider,
      model: spec.model,
      dimensions: spec.dimensions
    })
    const candidates = await aiRepository.listArticlesNeedingIndexing({
      provider: spec.provider,
      model: spec.model,
      dimensions: spec.dimensions,
      limit,
      retryFailed,
      forceReindex
    })

    if (dryRun) {
      return {
        dryRun: true,
        stats,
        candidateCount: candidates.length,
        candidates: candidates.map((c) => ({
          id: c.id,
          slug: c.slug,
          title: c.title,
          indexingStatus: c.indexing_status || "unindexed"
        }))
      }
    }

    const summary = {
      dryRun: false,
      provider: spec.provider,
      model: spec.model,
      statsBefore: stats,
      processed: 0,
      succeeded: 0,
      unchanged: 0,
      skipped: 0,
      failed: 0,
      stoppedEarlyReason: null,
      errors: []
    }

    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i]
      const outcome = await indexArticle(candidate.id, { force: forceReindex, actorUserId })
      summary.processed += 1
      if (outcome.status === "ready") summary.succeeded += 1
      else if (outcome.status === "unchanged") summary.unchanged += 1
      else if (outcome.status === "failed") {
        summary.failed += 1
        summary.errors.push({ articleId: candidate.id, slug: candidate.slug, errorCode: outcome.errorCode })
      } else {
        summary.skipped += 1
      }
      if (typeof onProgress === "function") {
        onProgress({ index: i + 1, total: candidates.length, outcome, candidate })
      }
      if (outcome.quotaExhausted) {
        summary.stoppedEarlyReason = "free_tier_quota_exhausted"
        break
      }
      if (i < candidates.length - 1 && delayMs > 0) {
        await sleep(delayMs)
      }
    }

    return summary
  }

  return {
    getModelSpec,
    getStatus,
    indexArticle,
    markPendingForArticle,
    processPendingBatch
  }
}

module.exports = { createAiEmbeddingService }
