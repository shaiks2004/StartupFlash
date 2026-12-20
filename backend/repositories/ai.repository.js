const crypto = require("node:crypto")
const { createDatabaseQuery, DatabaseUnavailableError } = require("./database.repository")

const DEFAULT_AI_PROVIDER = "google_gemini"

function isVectorUnavailableError(error) {
  const code = error?.code
  const msg = String(error?.message || "").toLowerCase()
  return ["42704", "42883", "42P01", "42703", "0A000"].includes(code)
    || msg.includes("type \"vector\" does not exist")
    || msg.includes("operator does not exist")
}

function isMissingAiTableError(error) {
  return error?.code === "42P01"
}

function createAiRepository(options = {}) {
  const query = createDatabaseQuery(options)

  return {
    async recordUsage({
      requestId = null,
      provider = DEFAULT_AI_PROVIDER,
      feature,
      userId = null,
      articleId = null,
      model,
      inputTokens = 0,
      outputTokens = 0,
      estimatedCostUsd = 0,
      status = "succeeded",
      errorCategory = null,
      latencyMs = null
    }) {
      try {
        await query(
          `INSERT INTO ai_usage_logs (
             request_id,
             provider,
             feature,
             user_id,
             article_id,
             model,
             input_tokens,
             output_tokens,
             estimated_cost_usd,
             status,
             error_category,
             latency_ms
           )
           VALUES ($1::uuid, $2, $3, $4::uuid, $5::uuid, $6, $7, $8, $9, $10, $11, $12)`,
          [
            requestId || crypto.randomUUID(),
            provider || DEFAULT_AI_PROVIDER,
            feature,
            userId || null,
            articleId || null,
            model,
            Math.max(0, Math.round(Number(inputTokens) || 0)),
            Math.max(0, Math.round(Number(outputTokens) || 0)),
            estimatedCostUsd === null || estimatedCostUsd === undefined ? 0 : Number(estimatedCostUsd),
            status,
            errorCategory || null,
            latencyMs === null || latencyMs === undefined ? null : Math.max(0, Math.round(Number(latencyMs)))
          ]
        )
      } catch (error) {
        if (isMissingAiTableError(error)) return
        throw error
      }
    },

    async getUsageSummary({ days = 30, limit = 25 } = {}) {
      const safeDays = Math.min(365, Math.max(1, Number(days) || 30))
      const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25))
      try {
        const totalsRes = await query(
          `SELECT
             provider,
             feature,
             model,
             COUNT(*)::int AS request_count,
             COUNT(*) FILTER (WHERE status = 'succeeded')::int AS succeeded_count,
             COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
             COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
             COALESCE(SUM(estimated_cost_usd), 0)::numeric(12, 8) AS estimated_cost_usd
           FROM ai_usage_logs
           WHERE created_at >= now() - ($1::int * interval '1 day')
           GROUP BY provider, feature, model
           ORDER BY request_count DESC`,
          [safeDays]
        )
        const recentRes = await query(
          `SELECT
             l.id,
             l.provider,
             l.feature,
             l.model,
             l.input_tokens,
             l.output_tokens,
             l.estimated_cost_usd,
             l.status,
             l.error_category,
             l.latency_ms,
             l.created_at,
             u.display_name AS actor_name
           FROM ai_usage_logs AS l
           LEFT JOIN users AS u ON u.id = l.user_id
           ORDER BY l.created_at DESC
           LIMIT $1`,
          [safeLimit]
        )
        return {
          byFeature: totalsRes.rows.map((r) => ({
            provider: r.provider || DEFAULT_AI_PROVIDER,
            feature: r.feature,
            model: r.model,
            requestCount: Number(r.request_count || 0),
            succeededCount: Number(r.succeeded_count || 0),
            inputTokens: Number(r.input_tokens || 0),
            outputTokens: Number(r.output_tokens || 0),
            estimatedCostUsd: r.estimated_cost_usd !== null ? Number(r.estimated_cost_usd) : 0
          })),
          recent: recentRes.rows.map((r) => ({
            id: r.id,
            provider: r.provider || DEFAULT_AI_PROVIDER,
            feature: r.feature,
            model: r.model,
            inputTokens: Number(r.input_tokens || 0),
            outputTokens: Number(r.output_tokens || 0),
            estimatedCostUsd: r.estimated_cost_usd !== null ? Number(r.estimated_cost_usd) : 0,
            status: r.status,
            errorCategory: r.error_category || null,
            latencyMs: r.latency_ms ?? null,
            actorName: r.actor_name || "System",
            createdAt: r.created_at
          }))
        }
      } catch (error) {
        if (isMissingAiTableError(error)) {
          return { byFeature: [], recent: [] }
        }
        throw error
      }
    },

    async enforceRateLimit({ scopeKey, maxAttempts, windowSeconds }) {
      const result = await query(
        `INSERT INTO auth_rate_limits (scope_key, attempts, window_started_at, updated_at)
         VALUES ($1, 1, now(), now())
         ON CONFLICT (scope_key) DO UPDATE
         SET
           attempts = CASE
             WHEN auth_rate_limits.window_started_at < now() - ($2::int * interval '1 second')
             THEN 1
             ELSE auth_rate_limits.attempts + 1
           END,
           window_started_at = CASE
             WHEN auth_rate_limits.window_started_at < now() - ($2::int * interval '1 second')
             THEN now()
             ELSE auth_rate_limits.window_started_at
           END,
           updated_at = now()
         RETURNING attempts`,
        [scopeKey, windowSeconds]
      )
      const attempts = Number(result.rows[0]?.attempts || 1)
      return {
        allowed: attempts <= maxAttempts,
        attempts,
        remaining: Math.max(0, maxAttempts - attempts)
      }
    },

    async isSlugAvailable({ slug, excludeArticleId = null }) {
      const res = await query(
        `SELECT id, slug, status
         FROM articles
         WHERE lower(slug) = lower($1)
           AND ($2::uuid IS NULL OR id <> $2::uuid)
         LIMIT 1`,
        [slug, excludeArticleId || null]
      )
      return {
        available: !res.rows[0],
        conflict: res.rows[0] || null
      }
    },

    async listAllTags() {
      const res = await query(
        `SELECT id, name, slug
         FROM tags
         ORDER BY lower(name) ASC
         LIMIT 500`,
        []
      )
      return res.rows
    },

    async findAuthorizedLinkCandidates({
      actor,
      excludeArticleId = null,
      keywords = [],
      embeddingLiteral = null,
      provider = DEFAULT_AI_PROVIDER,
      model = null,
      dimensions = 1536,
      limit = 15
    }) {
      const safeLimit = Math.min(30, Math.max(1, Number(limit) || 15))
      const keywordPatterns = (Array.isArray(keywords) ? keywords : [])
        .map((k) => String(k || "").trim().toLowerCase())
        .filter((k) => k.length >= 2)
        .slice(0, 8)
        .map((k) => `%${k}%`)

      // Public internal links only ever suggest publicly published articles so
      // unpublished drafts can never accidentally leak into published articles.
      if (embeddingLiteral && model) {
        try {
          const vecRes = await query(
            `SELECT
               a.id,
               a.title,
               a.slug,
               a.excerpt,
               a.published_at,
               (1 - (ae.embedding <=> $1::vector))::float AS cosine_similarity
             FROM articles AS a
             JOIN article_embeddings AS ae
               ON ae.article_id = a.id
               AND ae.embedding_provider = $6
               AND ae.embedding_model = $2
               AND ae.embedding_dimensions = $3
               AND ae.indexing_status = 'ready'
               AND ae.embedding IS NOT NULL
             WHERE a.status = 'publish'
               AND a.content_type IN ('post', 'page')
               AND (a.published_at IS NULL OR a.published_at <= NOW())
               AND ($4::uuid IS NULL OR a.id <> $4::uuid)
             ORDER BY ae.embedding <=> $1::vector ASC, a.published_at DESC NULLS LAST
             LIMIT $5`,
            [embeddingLiteral, model, dimensions, excludeArticleId || null, safeLimit, provider]
          )
          if (vecRes.rows.length > 0) {
            return vecRes.rows
          }
        } catch (error) {
          if (!isVectorUnavailableError(error)) throw error
        }
      }

      const fallbackRes = await query(
        `SELECT
           a.id,
           a.title,
           a.slug,
           a.excerpt,
           a.published_at,
           0::float AS cosine_similarity
         FROM articles AS a
         WHERE a.status = 'publish'
           AND a.content_type = 'post'
           AND (a.published_at IS NULL OR a.published_at <= NOW())
           AND ($1::uuid IS NULL OR a.id <> $1::uuid)
           AND (
             cardinality($2::text[]) = 0
             OR lower(a.title || ' ' || COALESCE(a.excerpt, '')) LIKE ANY($2::text[])
           )
         ORDER BY a.published_at DESC NULLS LAST, a.id ASC
         LIMIT $3`,
        [excludeArticleId || null, keywordPatterns, safeLimit]
      )
      if (fallbackRes.rows.length > 0 || keywordPatterns.length === 0) {
        return fallbackRes.rows
      }

      const recentRes = await query(
        `SELECT id, title, slug, excerpt, published_at, 0::float AS cosine_similarity
         FROM articles
         WHERE status = 'publish'
           AND content_type = 'post'
           AND (published_at IS NULL OR published_at <= NOW())
           AND ($1::uuid IS NULL OR id <> $1::uuid)
         ORDER BY published_at DESC NULLS LAST, id ASC
         LIMIT $2`,
        [excludeArticleId || null, safeLimit]
      )
      return recentRes.rows
    },

    async findDuplicateCandidates({
      actor,
      excludeArticleId = null,
      keywords = [],
      embeddingLiteral = null,
      provider = DEFAULT_AI_PROVIDER,
      model = null,
      dimensions = 1536,
      limit = 8
    }) {
      const permissions = new Set(actor?.permissions || [])
      const canReadAll = permissions.has("articles.read")
      const safeLimit = Math.min(20, Math.max(1, Number(limit) || 8))
      const keywordPatterns = (Array.isArray(keywords) ? keywords : [])
        .map((k) => String(k || "").trim().toLowerCase())
        .filter((k) => k.length >= 3)
        .slice(0, 6)
        .map((k) => `%${k}%`)

      if (embeddingLiteral && model) {
        try {
          const vecRes = await query(
            `SELECT
               a.id,
               a.title,
               a.slug,
               a.status,
               a.published_at,
               (1 - (ae.embedding <=> $1::vector))::float AS cosine_similarity
             FROM articles AS a
             JOIN article_embeddings AS ae
               ON ae.article_id = a.id
               AND ae.embedding_provider = $8
               AND ae.embedding_model = $2
               AND ae.embedding_dimensions = $3
               AND ae.indexing_status = 'ready'
               AND ae.embedding IS NOT NULL
             LEFT JOIN authors AS au ON au.id = a.author_id
             WHERE a.content_type = 'post'
               AND a.status <> 'trash'
               AND a.status <> 'auto-draft'
               AND ($4::uuid IS NULL OR a.id <> $4::uuid)
               AND (
                 (a.status = 'publish' AND (a.published_at IS NULL OR a.published_at <= NOW()))
                 OR $5::boolean
                 OR au.user_id = $6::uuid
               )
             ORDER BY ae.embedding <=> $1::vector ASC
             LIMIT $7`,
            [embeddingLiteral, model, dimensions, excludeArticleId || null, canReadAll, actor?.id || null, safeLimit, provider]
          )
          if (vecRes.rows.length > 0) {
            return vecRes.rows
          }
        } catch (error) {
          if (!isVectorUnavailableError(error)) throw error
        }
      }

      const fallbackRes = await query(
        `SELECT
           a.id,
           a.title,
           a.slug,
           a.status,
           a.published_at,
           0::float AS cosine_similarity
         FROM articles AS a
         LEFT JOIN authors AS au ON au.id = a.author_id
         WHERE a.content_type = 'post'
           AND a.status NOT IN ('trash', 'auto-draft')
           AND ($1::uuid IS NULL OR a.id <> $1::uuid)
           AND (
             (a.status = 'publish' AND (a.published_at IS NULL OR a.published_at <= NOW()))
             OR $2::boolean
             OR au.user_id = $3::uuid
           )
           AND (
             cardinality($4::text[]) = 0
             OR lower(a.title) LIKE ANY($4::text[])
           )
         ORDER BY a.updated_at DESC NULLS LAST
         LIMIT $5`,
        [excludeArticleId || null, canReadAll, actor?.id || null, keywordPatterns, safeLimit]
      )
      return fallbackRes.rows
    },

    async getArticleForIndexing(articleId) {
      const res = await query(
        `SELECT
           a.id,
           a.title,
           a.slug,
           a.excerpt,
           a.content_html,
           a.content_type,
           a.status,
           a.published_at,
           a.updated_at,
           au.display_name AS author_name,
           COALESCE(cats.names, ARRAY[]::text[]) AS category_names,
           COALESCE(tgs.names, ARRAY[]::text[]) AS tag_names
         FROM articles AS a
         LEFT JOIN authors AS au ON au.id = a.author_id
         LEFT JOIN LATERAL (
           SELECT ARRAY_AGG(c.name ORDER BY c.name) AS names
           FROM article_categories AS ac
           JOIN categories AS c ON c.id = ac.category_id
           WHERE ac.article_id = a.id
         ) AS cats ON TRUE
         LEFT JOIN LATERAL (
           SELECT ARRAY_AGG(t.name ORDER BY t.name) AS names
           FROM article_tags AS at
           JOIN tags AS t ON t.id = at.tag_id
           WHERE at.article_id = a.id
         ) AS tgs ON TRUE
         WHERE a.id = $1
         LIMIT 1`,
        [articleId]
      )
      return res.rows[0] || null
    },

    async getEmbeddingRecord(articleId, { provider = DEFAULT_AI_PROVIDER, model, dimensions }) {
      try {
        const res = await query(
          `SELECT id, article_id, embedding_provider, embedding_model, embedding_dimensions, content_hash,
                  indexing_status, indexing_error, attempt_count, indexed_at, updated_at
           FROM article_embeddings
           WHERE article_id = $1
             AND embedding_provider = $2
             AND embedding_model = $3
             AND embedding_dimensions = $4
           LIMIT 1`,
          [articleId, provider, model, dimensions]
        )
        return res.rows[0] || null
      } catch (error) {
        if (isMissingAiTableError(error) || error?.code === "42703") return null
        throw error
      }
    },

    async markArticleEmbeddingPending({
      articleId,
      provider = DEFAULT_AI_PROVIDER,
      model,
      dimensions,
      contentHash,
      sourceUpdatedAt = null
    }) {
      try {
        const res = await query(
          `INSERT INTO article_embeddings (
             article_id,
             embedding_provider,
             embedding_model,
             embedding_dimensions,
             content_hash,
             source_article_updated_at,
             indexing_status
           )
           VALUES ($1, $2, $3, $4, $5, $6, 'pending')
           ON CONFLICT (article_id, embedding_provider, embedding_model, embedding_dimensions) DO UPDATE
           SET
             indexing_status = CASE
               WHEN article_embeddings.content_hash = EXCLUDED.content_hash
                 AND article_embeddings.indexing_status = 'ready'
               THEN 'ready'
               WHEN article_embeddings.indexing_status = 'ready'
               THEN 'stale'
               ELSE 'pending'
             END,
             content_hash = EXCLUDED.content_hash,
             source_article_updated_at = COALESCE(EXCLUDED.source_article_updated_at, article_embeddings.source_article_updated_at),
             updated_at = now()
           RETURNING id, indexing_status`,
          [articleId, provider, model, dimensions, contentHash, sourceUpdatedAt]
        )
        return res.rows[0] || null
      } catch (error) {
        if (isMissingAiTableError(error) || error?.code === "42703") return null
        throw error
      }
    },

    async claimArticleForIndexing({
      articleId,
      provider = DEFAULT_AI_PROVIDER,
      model,
      dimensions,
      contentHash,
      sourceUpdatedAt = null,
      lockToken,
      staleLockSeconds = 120,
      force = false
    }) {
      const res = await query(
        `INSERT INTO article_embeddings (
           article_id,
           embedding_provider,
           embedding_model,
           embedding_dimensions,
           content_hash,
           source_article_updated_at,
           indexing_status,
           attempt_count,
           indexing_lock_token,
           indexing_started_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, 'indexing', 1, $7::uuid, now())
         ON CONFLICT (article_id, embedding_provider, embedding_model, embedding_dimensions) DO UPDATE
         SET
           indexing_status = 'indexing',
           content_hash = EXCLUDED.content_hash,
           source_article_updated_at = EXCLUDED.source_article_updated_at,
           attempt_count = article_embeddings.attempt_count + 1,
           indexing_lock_token = $7::uuid,
           indexing_started_at = now(),
           indexing_error = NULL,
           updated_at = now()
         WHERE
           (
             $9::boolean
             OR article_embeddings.indexing_status IN ('pending', 'stale', 'failed')
             OR article_embeddings.content_hash <> EXCLUDED.content_hash
           )
           AND (
             article_embeddings.indexing_status <> 'indexing'
             OR article_embeddings.indexing_started_at IS NULL
             OR article_embeddings.indexing_started_at < now() - ($8::int * interval '1 second')
           )
         RETURNING id, article_id, content_hash, indexing_status, attempt_count`,
        [articleId, provider, model, dimensions, contentHash, sourceUpdatedAt, lockToken, staleLockSeconds, Boolean(force)]
      )
      return res.rows[0] || null
    },

    async saveArticleEmbeddingReady({
      articleId,
      provider = DEFAULT_AI_PROVIDER,
      model,
      dimensions,
      lockToken,
      contentHash,
      embeddingLiteral,
      sourceUpdatedAt = null
    }) {
      const res = await query(
        `UPDATE article_embeddings
         SET
           embedding = $1::vector,
           indexing_status = 'ready',
           indexing_error = NULL,
           indexed_at = now(),
           source_article_updated_at = COALESCE($2, source_article_updated_at),
           indexing_lock_token = NULL,
           indexing_started_at = NULL,
           updated_at = now()
         WHERE article_id = $3
           AND embedding_provider = $4
           AND embedding_model = $5
           AND embedding_dimensions = $6
           AND indexing_lock_token = $7::uuid
           AND content_hash = $8
         RETURNING id, article_id, indexing_status, indexed_at`,
        [embeddingLiteral, sourceUpdatedAt, articleId, provider, model, dimensions, lockToken, contentHash]
      )
      return res.rows[0] || null
    },

    async markArticleEmbeddingFailed({ articleId, provider = DEFAULT_AI_PROVIDER, model, dimensions, lockToken, errorCode }) {
      const res = await query(
        `UPDATE article_embeddings
         SET
           indexing_status = 'failed',
           indexing_error = $1,
           indexing_lock_token = NULL,
           indexing_started_at = NULL,
           updated_at = now()
         WHERE article_id = $2
           AND embedding_provider = $3
           AND embedding_model = $4
           AND embedding_dimensions = $5
           AND indexing_lock_token = $6::uuid
         RETURNING id, indexing_status`,
        [String(errorCode || "embedding_failed").slice(0, 120), articleId, provider, model, dimensions, lockToken]
      )
      return res.rows[0] || null
    },

    async markArticleEmbeddingStale({ articleId, provider = null }) {
      try {
        await query(
          `UPDATE article_embeddings
           SET indexing_status = 'stale', indexing_lock_token = NULL, updated_at = now()
           WHERE article_id = $1
             AND ($2::text IS NULL OR embedding_provider = $2)
             AND indexing_status IN ('ready', 'pending')`,
          [articleId, provider || null]
        )
      } catch (error) {
        if (!isMissingAiTableError(error) && error?.code !== "42703") throw error
      }
    },

    async getIndexingStats({ provider = DEFAULT_AI_PROVIDER, model, dimensions }) {
      try {
        const res = await query(
          `SELECT
             COUNT(*) FILTER (WHERE a.status = 'publish' AND a.content_type IN ('post', 'page') AND (a.published_at IS NULL OR a.published_at <= NOW()))::int AS total_published,
             COUNT(*) FILTER (WHERE a.status = 'publish' AND a.content_type IN ('post', 'page') AND (a.published_at IS NULL OR a.published_at <= NOW()) AND ae.indexing_status = 'ready')::int AS ready_count,
             COUNT(*) FILTER (WHERE a.status = 'publish' AND a.content_type IN ('post', 'page') AND (a.published_at IS NULL OR a.published_at <= NOW()) AND ae.indexing_status = 'pending')::int AS pending_count,
             COUNT(*) FILTER (WHERE a.status = 'publish' AND a.content_type IN ('post', 'page') AND (a.published_at IS NULL OR a.published_at <= NOW()) AND ae.indexing_status = 'stale')::int AS stale_count,
             COUNT(*) FILTER (WHERE a.status = 'publish' AND a.content_type IN ('post', 'page') AND (a.published_at IS NULL OR a.published_at <= NOW()) AND ae.indexing_status = 'failed')::int AS failed_count,
             COUNT(*) FILTER (WHERE a.status = 'publish' AND a.content_type IN ('post', 'page') AND (a.published_at IS NULL OR a.published_at <= NOW()) AND ae.id IS NULL)::int AS unindexed_count
           FROM articles AS a
           LEFT JOIN article_embeddings AS ae
             ON ae.article_id = a.id
             AND ae.embedding_provider = $1
             AND ae.embedding_model = $2
             AND ae.embedding_dimensions = $3`,
          [provider, model, dimensions]
        )
        const r = res.rows[0] || {}
        return {
          provider,
          model,
          dimensions,
          totalPublished: Number(r.total_published || 0),
          ready: Number(r.ready_count || 0),
          pending: Number(r.pending_count || 0),
          stale: Number(r.stale_count || 0),
          failed: Number(r.failed_count || 0),
          unindexed: Number(r.unindexed_count || 0)
        }
      } catch (error) {
        if (isMissingAiTableError(error) || error?.code === "42703") {
          return { provider, model, dimensions, totalPublished: 0, ready: 0, pending: 0, stale: 0, failed: 0, unindexed: 0 }
        }
        throw error
      }
    },

    async listArticlesNeedingIndexing({
      provider = DEFAULT_AI_PROVIDER,
      model,
      dimensions,
      limit = 10,
      retryFailed = false,
      forceReindex = false
    }) {
      const safeLimit = Math.min(100, Math.max(1, Number(limit) || 10))
      const res = await query(
        `SELECT a.id, a.slug, a.title, ae.indexing_status
         FROM articles AS a
         LEFT JOIN article_embeddings AS ae
           ON ae.article_id = a.id
           AND ae.embedding_provider = $1
           AND ae.embedding_model = $2
           AND ae.embedding_dimensions = $3
         WHERE a.status = 'publish'
           AND a.content_type IN ('post', 'page')
           AND (a.published_at IS NULL OR a.published_at <= NOW())
           AND (
             $5::boolean
             OR ae.id IS NULL
             OR ae.indexing_status IN ('pending', 'stale')
             OR ($4::boolean AND ae.indexing_status = 'failed')
           )
         ORDER BY a.published_at DESC NULLS LAST, a.id ASC
         LIMIT $6`,
        [provider, model, dimensions, Boolean(retryFailed), Boolean(forceReindex), safeLimit]
      )
      return res.rows
    },

    async findPublishedArticleContextBySlug(slug) {
      const res = await query(
        `SELECT
           a.id,
           a.title,
           a.slug,
           a.published_at,
           COALESCE(cats.slugs, ARRAY[]::text[]) AS category_slugs,
           COALESCE(tgs.slugs, ARRAY[]::text[]) AS tag_slugs
         FROM articles AS a
         LEFT JOIN LATERAL (
           SELECT ARRAY_AGG(c.slug ORDER BY c.slug) AS slugs
           FROM article_categories AS ac
           JOIN categories AS c ON c.id = ac.category_id
           WHERE ac.article_id = a.id
         ) AS cats ON TRUE
         LEFT JOIN LATERAL (
           SELECT ARRAY_AGG(t.slug ORDER BY t.slug) AS slugs
           FROM article_tags AS at
           JOIN tags AS t ON t.id = at.tag_id
           WHERE at.article_id = a.id
         ) AS tgs ON TRUE
         WHERE a.slug = $1
           AND a.status = 'publish'
           AND a.content_type IN ('post', 'page')
           AND (a.published_at IS NULL OR a.published_at <= NOW())
         LIMIT 1`,
        [slug]
      )
      return res.rows[0] || null
    },

    async findRelatedVectorCandidates({
      excludeArticleId,
      provider = DEFAULT_AI_PROVIDER,
      model,
      dimensions,
      limit = 24
    }) {
      const safeLimit = Math.min(40, Math.max(5, Number(limit) || 24))
      try {
        const res = await query(
          `WITH target AS (
             SELECT embedding
             FROM article_embeddings
             WHERE article_id = $1
               AND embedding_provider = $2
               AND embedding_model = $3
               AND embedding_dimensions = $4
               AND indexing_status = 'ready'
               AND embedding IS NOT NULL
             LIMIT 1
           )
           SELECT
             a.id,
             a.legacy_wp_id,
             a.title,
             a.slug,
             a.excerpt,
             a.published_at,
             a.modified_at,
             (1 - (ae.embedding <=> target.embedding))::float AS cosine_similarity,
             CASE
               WHEN author.id IS NULL THEN NULL
               ELSE jsonb_build_object(
                 'id', author.id,
                 'legacyWpUserId', author.legacy_wp_user_id,
                 'displayName', author.display_name,
                 'slug', author.slug,
                 'bio', author.bio,
                 'websiteUrl', author.website_url
               )
             END AS author,
             COALESCE(category_data.categories, '[]'::jsonb) AS categories,
             COALESCE(tag_data.slugs, ARRAY[]::text[]) AS tag_slugs,
             CASE
               WHEN featured.id IS NULL THEN NULL
               ELSE jsonb_build_object(
                 'id', featured.id,
                 'legacyWpAttachmentId', featured.legacy_wp_attachment_id,
                 'originalRelativePath', featured.original_relative_path,
                 'mimeType', featured.mime_type,
                 'fileSizeBytes', featured.file_size_bytes,
                 'altText', featured.alt_text,
                 'width', featured.width,
                 'height', featured.height,
                 'publicUrl', featured.public_url,
                 'mediaUrl', CASE
                   WHEN featured.storage_provider = 'tigris'
                     AND featured.storage_key LIKE 'wordpress/uploads/%'
                     AND featured.legacy_wp_attachment_id IS NOT NULL
                   THEN '/api/v1/media/attachments/' || featured.legacy_wp_attachment_id::text
                   WHEN featured.storage_provider = 'tigris'
                     AND (featured.storage_key LIKE 'media/cms/uploads/%' OR featured.storage_key LIKE 'cms/uploads/%')
                   THEN '/api/v1/media/assets/' || featured.id::text
                   ELSE NULL
                 END,
                 'variants', '[]'::jsonb
               )
             END AS featured_image
           FROM target
           JOIN article_embeddings AS ae
             ON ae.embedding_provider = $2
             AND ae.embedding_model = $3
             AND ae.embedding_dimensions = $4
             AND ae.indexing_status = 'ready'
             AND ae.embedding IS NOT NULL
             AND ae.article_id <> $1
           JOIN articles AS a ON a.id = ae.article_id
           LEFT JOIN authors AS author ON author.id = a.author_id
           LEFT JOIN media AS featured ON featured.id = a.featured_media_id
           LEFT JOIN LATERAL (
             SELECT jsonb_agg(
               jsonb_build_object('id', c.id, 'legacyWpTermId', c.legacy_wp_term_id, 'name', c.name, 'slug', c.slug)
               ORDER BY c.name, c.id
             ) AS categories
             FROM article_categories AS ac
             JOIN categories AS c ON c.id = ac.category_id
             WHERE ac.article_id = a.id
           ) AS category_data ON TRUE
           LEFT JOIN LATERAL (
             SELECT ARRAY_AGG(t.slug ORDER BY t.slug) AS slugs
             FROM article_tags AS at
             JOIN tags AS t ON t.id = at.tag_id
             WHERE at.article_id = a.id
           ) AS tag_data ON TRUE
           WHERE a.status = 'publish'
             AND a.content_type = 'post'
             AND (a.published_at IS NULL OR a.published_at <= NOW())
           ORDER BY ae.embedding <=> target.embedding ASC, a.published_at DESC NULLS LAST
           LIMIT $5`,
          [excludeArticleId, provider, model, dimensions, safeLimit]
        )
        return { vectorAvailable: true, rows: res.rows }
      } catch (error) {
        if (isVectorUnavailableError(error)) {
          return { vectorAvailable: false, rows: [] }
        }
        throw error
      }
    },

    async findRelatedFallbackCandidates({ excludeArticleId, categorySlugs = [], tagSlugs = [], limit = 20 }) {
      const safeLimit = Math.min(40, Math.max(5, Number(limit) || 20))
      const res = await query(
        `SELECT
           a.id,
           a.legacy_wp_id,
           a.title,
           a.slug,
           a.excerpt,
           a.published_at,
           a.modified_at,
           NULL::float AS cosine_similarity,
           CASE
             WHEN author.id IS NULL THEN NULL
             ELSE jsonb_build_object(
               'id', author.id,
               'legacyWpUserId', author.legacy_wp_user_id,
               'displayName', author.display_name,
               'slug', author.slug,
               'bio', author.bio,
               'websiteUrl', author.website_url
             )
           END AS author,
           COALESCE(category_data.categories, '[]'::jsonb) AS categories,
           COALESCE(tag_data.slugs, ARRAY[]::text[]) AS tag_slugs,
           CASE
             WHEN featured.id IS NULL THEN NULL
             ELSE jsonb_build_object(
               'id', featured.id,
               'legacyWpAttachmentId', featured.legacy_wp_attachment_id,
               'originalRelativePath', featured.original_relative_path,
               'mimeType', featured.mime_type,
               'fileSizeBytes', featured.file_size_bytes,
               'altText', featured.alt_text,
               'width', featured.width,
               'height', featured.height,
               'publicUrl', featured.public_url,
               'mediaUrl', CASE
                 WHEN featured.storage_provider = 'tigris'
                   AND featured.storage_key LIKE 'wordpress/uploads/%'
                   AND featured.legacy_wp_attachment_id IS NOT NULL
                 THEN '/api/v1/media/attachments/' || featured.legacy_wp_attachment_id::text
                 WHEN featured.storage_provider = 'tigris'
                   AND (featured.storage_key LIKE 'media/cms/uploads/%' OR featured.storage_key LIKE 'cms/uploads/%')
                 THEN '/api/v1/media/assets/' || featured.id::text
                 ELSE NULL
               END,
               'variants', '[]'::jsonb
             )
           END AS featured_image
         FROM articles AS a
         LEFT JOIN authors AS author ON author.id = a.author_id
         LEFT JOIN media AS featured ON featured.id = a.featured_media_id
         LEFT JOIN LATERAL (
           SELECT jsonb_agg(
             jsonb_build_object('id', c.id, 'legacyWpTermId', c.legacy_wp_term_id, 'name', c.name, 'slug', c.slug)
             ORDER BY c.name, c.id
           ) AS categories
           FROM article_categories AS ac
           JOIN categories AS c ON c.id = ac.category_id
           WHERE ac.article_id = a.id
         ) AS category_data ON TRUE
         LEFT JOIN LATERAL (
           SELECT ARRAY_AGG(t.slug ORDER BY t.slug) AS slugs
           FROM article_tags AS at
           JOIN tags AS t ON t.id = at.tag_id
           WHERE at.article_id = a.id
         ) AS tag_data ON TRUE
         WHERE a.id <> $1
           AND a.status = 'publish'
           AND a.content_type = 'post'
           AND (a.published_at IS NULL OR a.published_at <= NOW())
         ORDER BY
           CASE
             WHEN EXISTS (
               SELECT 1 FROM article_categories ac2
               JOIN categories c2 ON c2.id = ac2.category_id
               WHERE ac2.article_id = a.id AND c2.slug = ANY($2::text[])
             ) OR EXISTS (
               SELECT 1 FROM article_tags at2
               JOIN tags t2 ON t2.id = at2.tag_id
               WHERE at2.article_id = a.id AND t2.slug = ANY($3::text[])
             ) THEN 0 ELSE 1
           END ASC,
           a.published_at DESC NULLS LAST,
           a.id ASC
         LIMIT $4`,
        [excludeArticleId, categorySlugs, tagSlugs, safeLimit]
      )
      return res.rows
    }
  }
}

module.exports = {
  DEFAULT_AI_PROVIDER,
  DatabaseUnavailableError,
  createAiRepository,
  isVectorUnavailableError
}
