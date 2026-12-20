const { mapArticleSummary } = require("./article.service")
const { jaccardSimilarity, tokenizeTitleForSimilarity } = require("./ai-text")

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000
const MAX_CACHE_ENTRIES = 200
const COSINE_CALIBRATION_FLOOR = 0.12

function setOverlapRatio(listA = [], listB = []) {
  const a = new Set((Array.isArray(listA) ? listA : []).map((x) => String(x || "").toLowerCase()).filter(Boolean))
  const b = new Set((Array.isArray(listB) ? listB : []).map((x) => String(x || "").toLowerCase()).filter(Boolean))
  if (a.size === 0 || b.size === 0) return 0
  let common = 0
  for (const item of a) {
    if (b.has(item)) common += 1
  }
  return common / Math.max(1, Math.min(a.size, b.size))
}

function recencyScore(publishedAt, nowMs = Date.now()) {
  if (!publishedAt) return 0.15
  const pubMs = new Date(publishedAt).getTime()
  if (!Number.isFinite(pubMs)) return 0.15
  const ageDays = Math.max(0, (nowMs - pubMs) / (1000 * 60 * 60 * 24))
  return 1 / (1 + ageDays / 180)
}

function scoreCandidate({
  candidate,
  targetCategorySlugs,
  targetTagSlugs,
  targetTitleTokens,
  hasSemanticBaseline,
  nowMs
}) {
  const categorySlugs = Array.isArray(candidate.categories)
    ? candidate.categories.map((c) => c?.slug).filter(Boolean)
    : []
  const tagSlugs = Array.isArray(candidate.tag_slugs) ? candidate.tag_slugs : []
  const candidateTitleTokens = tokenizeTitleForSimilarity(candidate.title)

  const catOverlap = setOverlapRatio(targetCategorySlugs, categorySlugs)
  const tagOverlap = setOverlapRatio(targetTagSlugs, tagSlugs)
  const titleOverlap = jaccardSimilarity(targetTitleTokens, candidateTitleTokens)
  const recency = recencyScore(candidate.published_at, nowMs)

  const rawCosine = candidate.cosine_similarity === null || candidate.cosine_similarity === undefined
    ? null
    : Number(candidate.cosine_similarity)
  const calibratedSemantic = rawCosine !== null && Number.isFinite(rawCosine)
    ? Math.max(0, rawCosine - COSINE_CALIBRATION_FLOOR) / (1 - COSINE_CALIBRATION_FLOOR)
    : 0

  const score = hasSemanticBaseline
    ? (0.62 * calibratedSemantic) + (0.18 * catOverlap) + (0.10 * tagOverlap) + (0.05 * titleOverlap) + (0.05 * recency)
    : (0.48 * catOverlap) + (0.26 * tagOverlap) + (0.14 * titleOverlap) + (0.12 * recency)

  return {
    candidate,
    categorySlugs,
    primaryCategorySlug: categorySlugs[0] || "",
    titleTokens: candidateTitleTokens,
    score
  }
}

function selectDiverseRecommendations(scoredItems, limit = 4) {
  const sorted = [...scoredItems].sort((a, b) => b.score - a.score)
  const selected = []
  const deferred = []
  const categoryCounts = new Map()

  for (const item of sorted) {
    if (selected.length >= limit) break

    const isNearDuplicateTitle = selected.some((picked) =>
      jaccardSimilarity(item.titleTokens, picked.titleTokens) >= 0.6
    )
    const primaryCat = item.primaryCategorySlug
    const sameCatCount = primaryCat ? (categoryCounts.get(primaryCat) || 0) : 0

    if (isNearDuplicateTitle) {
      continue
    }
    if (sameCatCount >= 2 && sorted.length > limit) {
      deferred.push(item)
      continue
    }

    selected.push(item)
    if (primaryCat) categoryCounts.set(primaryCat, sameCatCount + 1)
  }

  for (const item of deferred) {
    if (selected.length >= limit) break
    selected.push(item)
  }

  return selected
}

function createAiRecommendationService({
  aiRepository,
  geminiClient,
  env = process.env,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS
}) {
  if (!aiRepository) {
    throw new TypeError("aiRepository is required")
  }

  const cache = new Map()

  function getModelSpec() {
    if (geminiClient && typeof geminiClient.getConfig === "function") {
      const cfg = geminiClient.getConfig()
      return {
        provider: cfg.provider || "google_gemini",
        model: cfg.embeddingModel,
        dimensions: cfg.embeddingDimensions
      }
    }
    return {
      provider: "google_gemini",
      model: env?.GEMINI_EMBEDDING_MODEL || process.env.GEMINI_EMBEDDING_MODEL || "gemini-embedding-001",
      dimensions: Number(env?.GEMINI_EMBEDDING_DIMENSIONS || process.env.GEMINI_EMBEDDING_DIMENSIONS || 1536)
    }
  }

  function invalidateCache(slug = null) {
    if (!slug) {
      cache.clear()
      return
    }
    const prefix = `${slug}:`
    for (const key of cache.keys()) {
      if (key.startsWith(prefix)) cache.delete(key)
    }
  }

  async function getRelatedArticles(slug, { limit = 4 } = {}) {
    const safeLimit = Math.min(5, Math.max(3, Number(limit) || 4))
    const cacheKey = `${slug}:${safeLimit}`
    const cached = cache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value
    }

    const current = await aiRepository.findPublishedArticleContextBySlug(slug)
    if (!current) {
      return null
    }

    const spec = getModelSpec()
    const vectorResult = await aiRepository.findRelatedVectorCandidates({
      excludeArticleId: current.id,
      provider: spec.provider,
      model: spec.model,
      dimensions: spec.dimensions,
      limit: 24
    })

    const hasVectorCandidates = vectorResult.vectorAvailable && vectorResult.rows.length > 0
    const mergedById = new Map()
    for (const row of vectorResult.rows) {
      mergedById.set(row.id, row)
    }

    // Backfill with metadata candidates whenever corpus embeddings are incomplete
    if (mergedById.size < 12) {
      const fallbackRows = await aiRepository.findRelatedFallbackCandidates({
        excludeArticleId: current.id,
        categorySlugs: current.category_slugs || [],
        tagSlugs: current.tag_slugs || [],
        limit: 20
      })
      for (const row of fallbackRows) {
        if (!mergedById.has(row.id)) {
          mergedById.set(row.id, row)
        }
      }
    }

    const nowMs = Date.now()
    const targetTitleTokens = tokenizeTitleForSimilarity(current.title)
    const scored = [...mergedById.values()].map((candidate) =>
      scoreCandidate({
        candidate,
        targetCategorySlugs: current.category_slugs || [],
        targetTagSlugs: current.tag_slugs || [],
        targetTitleTokens,
        hasSemanticBaseline: hasVectorCandidates && candidate.cosine_similarity !== null,
        nowMs
      })
    )

    const picked = selectDiverseRecommendations(scored, safeLimit)
    const items = picked.map((entry) => {
      const summary = mapArticleSummary(entry.candidate, env)
      return {
        id: summary.id,
        title: summary.title,
        slug: summary.slug,
        excerpt: summary.excerpt,
        publishedAt: summary.publishedAt,
        author: summary.author ? { displayName: summary.author.displayName, slug: summary.author.slug } : null,
        categories: summary.categories,
        featuredImage: summary.featuredImage
      }
    })

    const responseValue = {
      items,
      strategy: hasVectorCandidates ? "hybrid_semantic" : "metadata_fallback"
    }

    if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value
      if (oldestKey) cache.delete(oldestKey)
    }
    cache.set(cacheKey, {
      value: responseValue,
      expiresAt: Date.now() + cacheTtlMs
    })

    return responseValue
  }

  return {
    getRelatedArticles,
    invalidateCache
  }
}

module.exports = {
  createAiRecommendationService,
  recencyScore,
  scoreCandidate,
  selectDiverseRecommendations
}
