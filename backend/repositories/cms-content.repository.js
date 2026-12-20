const crypto = require("node:crypto")
const { createDatabaseQuery, DatabaseUnavailableError, isConnectionFailure } = require("./database.repository")

const FIND_CMS_ARTICLE_BY_ID_SQL = `
SELECT
  a.id,
  a.title,
  a.slug,
  a.status,
  a.author_id,
  a.featured_media_id,
  a.excerpt,
  a.content_html,
  a.published_at,
  a.modified_at,
  a.created_at,
  a.updated_at,
  au.user_id AS owner_user_id,
  au.display_name AS author_display_name,
  au.contributor_type AS author_contributor_type
FROM articles AS a
LEFT JOIN authors AS au ON au.id = a.author_id
WHERE a.id = $1
LIMIT 1
`

const LIST_CMS_ARTICLES_ALL_SQL = `
SELECT
  a.id,
  a.title,
  a.slug,
  a.status,
  a.author_id,
  a.featured_media_id,
  a.excerpt,
  a.published_at,
  a.created_at,
  a.updated_at,
  au.user_id AS owner_user_id,
  au.display_name AS author_display_name,
  au.contributor_type AS author_contributor_type
FROM articles AS a
LEFT JOIN authors AS au ON au.id = a.author_id
ORDER BY a.updated_at DESC NULLS LAST, a.id ASC
LIMIT 50
`

const LIST_CMS_ARTICLES_BY_AUTHOR_SQL = `
SELECT
  a.id,
  a.title,
  a.slug,
  a.status,
  a.author_id,
  a.featured_media_id,
  a.excerpt,
  a.published_at,
  a.created_at,
  a.updated_at,
  au.user_id AS owner_user_id,
  au.display_name AS author_display_name,
  au.contributor_type AS author_contributor_type
FROM articles AS a
JOIN authors AS au ON au.id = a.author_id
WHERE a.author_id = $1
  AND au.user_id = $2
ORDER BY a.updated_at DESC NULLS LAST, a.id ASC
LIMIT 50
`

const UPDATE_OWN_DRAFT_ARTICLE_SQL = `
UPDATE articles AS a
SET
  title = COALESCE($4, a.title),
  excerpt = COALESCE($5, a.excerpt),
  updated_at = now()
FROM authors AS au
WHERE a.id = $1
  AND a.author_id = $2
  AND a.author_id = au.id
  AND au.user_id = $3
  AND a.status IN ('draft', 'pending')
RETURNING a.id, a.title, a.slug, a.status, a.excerpt, a.updated_at
`

const UPDATE_ANY_ARTICLE_BY_ID_SQL = `
UPDATE articles
SET
  title = COALESCE($2, title),
  excerpt = COALESCE($3, excerpt),
  updated_at = now()
WHERE id = $1
RETURNING id, title, slug, status, excerpt, updated_at
`

const FIND_CMS_MEDIA_BY_ID_SQL = `
SELECT
  id,
  original_relative_path,
  storage_key,
  mime_type,
  file_size_bytes,
  alt_text,
  width,
  height,
  public_url,
  metadata,
  legacy_wp_attachment_id,
  uploaded_by_user_id,
  created_at,
  updated_at
FROM media
WHERE id = $1
LIMIT 1
`

const FIND_OWN_CMS_MEDIA_BY_ID_SQL = `
SELECT
  id,
  original_relative_path,
  storage_key,
  mime_type,
  file_size_bytes,
  alt_text,
  width,
  height,
  public_url,
  metadata,
  legacy_wp_attachment_id,
  uploaded_by_user_id,
  created_at,
  updated_at
FROM media
WHERE id = $1
  AND uploaded_by_user_id = $2
LIMIT 1
`

const UPDATE_OWN_CMS_MEDIA_ALT_SQL = `
UPDATE media
SET
  alt_text = $3,
  updated_at = now()
WHERE id = $1
  AND uploaded_by_user_id = $2
RETURNING id, original_relative_path, alt_text, uploaded_by_user_id, updated_at
`

const UPDATE_ANY_CMS_MEDIA_ALT_SQL = `
UPDATE media
SET
  alt_text = $2,
  updated_at = now()
WHERE id = $1
RETURNING id, original_relative_path, alt_text, uploaded_by_user_id, updated_at
`

class CmsConflictError extends Error {
  constructor(code, message) {
    super(message)
    this.name = "CmsConflictError"
    this.code = code
    this.status = 409
  }
}

class CmsBadRequestError extends Error {
  constructor(code, message) {
    super(message)
    this.name = "CmsBadRequestError"
    this.code = code
    this.status = 400
  }
}

function isCmsMediaStorageKey(storageKey) {
  return typeof storageKey === "string"
    && (storageKey.startsWith("media/cms/uploads/") || storageKey.startsWith("cms/uploads/"))
}

function buildMediaUrlFromRow(row) {
  if (!row) return null
  if (row.storage_key && String(row.storage_key).startsWith("wordpress/uploads/") && row.legacy_wp_attachment_id) {
    return `/api/v1/media/attachments/${row.legacy_wp_attachment_id}`
  }
  if (row.storage_key && isCmsMediaStorageKey(String(row.storage_key)) && row.id) {
    return `/api/v1/media/assets/${row.id}`
  }
  return row.mediaUrl || null
}

function deriveWorkflowStatus(dbStatus, latestEditorialAction) {
  switch (dbStatus) {
    case "publish":
      return "published"
    case "future":
      return "scheduled"
    case "private":
      return "approved"
    case "pending":
      return "in_review"
    case "trash":
      return latestEditorialAction === "article.rejected" ? "rejected" : "archived"
    case "draft":
      return latestEditorialAction === "article.changes_requested" ? "changes_requested" : "draft"
    default:
      return dbStatus || "draft"
  }
}

function serializeMediaRow(row) {
  if (!row) return null
  return {
    id: row.id,
    originalRelativePath: row.original_relative_path,
    storageKey: row.storage_key,
    mimeType: row.mime_type,
    fileSizeBytes: row.file_size_bytes === null || row.file_size_bytes === undefined
      ? null
      : Number(row.file_size_bytes),
    altText: row.alt_text || "",
    caption: row.metadata?.caption || "",
    width: row.width ?? null,
    height: row.height ?? null,
    legacyWpAttachmentId: row.legacy_wp_attachment_id ?? null,
    uploadedByUserId: row.uploaded_by_user_id || null,
    mediaUrl: buildMediaUrlFromRow(row),
    associatedArticles: Number(row.associated_articles || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function createCmsContentRepository(options = {}) {
  const query = createDatabaseQuery(options)
  const getPool = typeof options.getPool === "function" ? options.getPool : null
  const externalTransaction = typeof options.runInTransaction === "function" ? options.runInTransaction : null

  async function withTransaction(work) {
    if (getPool) {
      let pool
      try {
        pool = getPool()
      } catch {
        throw new DatabaseUnavailableError()
      }
      if (!pool || typeof pool.connect !== "function") {
        throw new DatabaseUnavailableError()
      }
      const client = await pool.connect()
      const txQuery = async (text, values) => {
        try {
          return await client.query(text, values)
        } catch (error) {
          if (isConnectionFailure(error)) throw new DatabaseUnavailableError()
          throw error
        }
      }
      try {
        await txQuery("BEGIN")
        const result = await work(txQuery)
        await txQuery("COMMIT")
        return result
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {})
        throw error
      } finally {
        client.release()
      }
    }

    if (externalTransaction) {
      return externalTransaction(work)
    }

    await query("BEGIN")
    try {
      const result = await work(query)
      await query("COMMIT")
      return result
    } catch (error) {
      await query("ROLLBACK").catch(() => {})
      throw error
    }
  }

  async function loadRichArticleById(articleId, queryFn = query) {
    const baseRes = await queryFn(
      `SELECT
         a.id,
         a.legacy_wp_id,
         a.content_type,
         a.title,
         a.slug,
         a.status,
         a.author_id,
         a.featured_media_id,
         a.excerpt,
         a.content_html,
         a.published_at,
         a.modified_at,
         a.created_at,
         a.updated_at,
         au.user_id AS owner_user_id,
         au.display_name AS author_display_name,
         au.slug AS author_slug,
         au.contributor_type AS author_contributor_type,
         m.id AS media_id,
         m.legacy_wp_attachment_id AS media_legacy_wp_attachment_id,
         m.storage_key AS media_storage_key,
         m.mime_type AS media_mime_type,
         m.alt_text AS media_alt_text,
         m.width AS media_width,
         m.height AS media_height,
         seo.seo_title,
         seo.meta_description,
         seo.canonical_url,
         seo.og_title,
         seo.og_description
       FROM articles AS a
       LEFT JOIN authors AS au ON au.id = a.author_id
       LEFT JOIN media AS m ON m.id = a.featured_media_id
       LEFT JOIN seo_metadata AS seo ON seo.article_id = a.id
       WHERE a.id = $1
       LIMIT 1`,
      [articleId]
    )
    const row = baseRes.rows[0]
    if (!row) return null

    const [catRes, tagRes, histRes] = await Promise.all([
      queryFn(
        `SELECT c.id, c.name, c.slug
         FROM article_categories AS ac
         JOIN categories AS c ON c.id = ac.category_id
         WHERE ac.article_id = $1
         ORDER BY c.name ASC`,
        [articleId]
      ),
      queryFn(
        `SELECT t.id, t.name, t.slug
         FROM article_tags AS at
         JOIN tags AS t ON t.id = at.tag_id
         WHERE at.article_id = $1
         ORDER BY t.name ASC`,
        [articleId]
      ),
      queryFn(
        `SELECT
           al.id,
           al.action,
           al.details,
           al.created_at,
           u.display_name AS actor_display_name,
           u.email AS actor_email
         FROM audit_logs AS al
         LEFT JOIN users AS u ON u.id = al.user_id
         WHERE al.entity_type = 'article'
           AND al.entity_id = $1
         ORDER BY al.created_at DESC
         LIMIT 25`,
        [articleId]
      )
    ])

    const reviewHistory = histRes.rows.map((h) => ({
      id: h.id,
      action: h.action,
      comment: h.details?.comment || "",
      details: h.details || {},
      createdAt: h.created_at,
      actorName: h.actor_display_name || "System"
    }))

    const latestEditorial = reviewHistory.find((h) => [
      "article.submitted",
      "article.changes_requested",
      "article.approved",
      "article.rejected",
      "article.archived",
      "article.published",
      "article.scheduled",
      "article.restored_draft"
    ].includes(h.action))

    return {
      id: row.id,
      legacy_wp_id: row.legacy_wp_id,
      title: row.title,
      slug: row.slug,
      status: row.status,
      workflowStatus: deriveWorkflowStatus(row.status, latestEditorial?.action),
      author_id: row.author_id,
      owner_user_id: row.owner_user_id,
      author_display_name: row.author_display_name,
      author_contributor_type: row.author_contributor_type,
      featured_media_id: row.featured_media_id,
      featuredMediaId: row.featured_media_id,
      featuredImage: row.media_id
        ? {
            id: row.media_id,
            altText: row.media_alt_text || "",
            mimeType: row.media_mime_type,
            width: row.media_width,
            height: row.media_height,
            mediaUrl: buildMediaUrlFromRow({
              id: row.media_id,
              storage_key: row.media_storage_key,
              legacy_wp_attachment_id: row.media_legacy_wp_attachment_id
            })
          }
        : null,
      excerpt: row.excerpt || "",
      content_html: row.content_html || "",
      contentHtml: row.content_html || "",
      published_at: row.published_at,
      publishedAt: row.published_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
      categories: catRes.rows,
      tags: tagRes.rows,
      seo: {
        seoTitle: row.seo_title || "",
        metaDescription: row.meta_description || "",
        canonicalUrl: row.canonical_url || "",
        ogTitle: row.og_title || "",
        ogDescription: row.og_description || ""
      },
      latestFeedback: latestEditorial || null,
      reviewHistory
    }
  }

  return {
    // Phase 1 compatible method (exact SQL paths kept intact for legacy unit tests)
    async listArticlesForUser(user) {
      const permissions = new Set(user?.permissions || [])
      if (permissions.has("articles.read")) {
        const result = await query(LIST_CMS_ARTICLES_ALL_SQL, [])
        return result.rows
      }
      if (!user?.author?.id || !user?.id) return []
      const result = await query(LIST_CMS_ARTICLES_BY_AUTHOR_SQL, [user.author.id, user.id])
      return result.rows
    },

    async listArticlesPaged(user, {
      page = 1,
      limit = 20,
      search = "",
      status = "all",
      category = "",
      authorId = "",
      sort = "updated_desc"
    } = {}) {
      const permissions = new Set(user?.permissions || [])
      const canReadAll = permissions.has("articles.read")
      if (!canReadAll && (!user?.author?.id || !user?.id)) {
        return { rows: [], total: 0, page: 1, limit }
      }

      const safePage = Math.max(1, Number(page) || 1)
      const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20))
      const offset = (safePage - 1) * safeLimit
      const normalizedSearch = typeof search === "string" && search.trim() ? search.trim() : null
      const normalizedCategory = typeof category === "string" && category.trim() ? category.trim() : null
      const effectiveAuthorId = canReadAll
        ? (typeof authorId === "string" && authorId.trim() ? authorId.trim() : null)
        : user.author.id
      const normalizedStatus = typeof status === "string" ? status.trim().toLowerCase() : "all"

      const orderMap = {
        updated_desc: "a.updated_at DESC NULLS LAST, a.id ASC",
        updated_asc: "a.updated_at ASC NULLS LAST, a.id ASC",
        published_desc: "a.published_at DESC NULLS LAST, a.updated_at DESC NULLS LAST",
        title_asc: "lower(a.title) ASC, a.id ASC"
      }
      const orderBy = orderMap[sort] || orderMap.updated_desc

      let statusSql = ""
      if (normalizedStatus === "published") statusSql = "AND a.status = 'publish'"
      else if (normalizedStatus === "scheduled") statusSql = "AND a.status = 'future'"
      else if (normalizedStatus === "approved") statusSql = "AND a.status = 'private'"
      else if (normalizedStatus === "in_review" || normalizedStatus === "pending") statusSql = "AND a.status = 'pending'"
      else if (normalizedStatus === "draft") {
        statusSql = `AND a.status = 'draft' AND COALESCE(latest_ed.action, '') <> 'article.changes_requested'`
      } else if (normalizedStatus === "changes_requested") {
        statusSql = `AND a.status = 'draft' AND latest_ed.action = 'article.changes_requested'`
      } else if (normalizedStatus === "rejected") {
        statusSql = `AND a.status = 'trash' AND latest_ed.action = 'article.rejected'`
      } else if (normalizedStatus === "archived") {
        statusSql = `AND a.status = 'trash' AND COALESCE(latest_ed.action, '') <> 'article.rejected'`
      } else {
        statusSql = "AND a.status <> 'auto-draft'"
      }

      const sql = `
        WITH latest_ed AS (
          SELECT DISTINCT ON (entity_id)
            entity_id,
            action,
            details,
            created_at
          FROM audit_logs
          WHERE entity_type = 'article'
            AND action IN (
              'article.submitted',
              'article.changes_requested',
              'article.approved',
              'article.rejected',
              'article.archived',
              'article.published',
              'article.scheduled',
              'article.restored_draft'
            )
          ORDER BY entity_id, created_at DESC
        ),
        filtered AS (
          SELECT a.id
          FROM articles AS a
          LEFT JOIN authors AS au ON au.id = a.author_id
          LEFT JOIN latest_ed ON latest_ed.entity_id = a.id
          WHERE ($1::uuid IS NULL OR a.author_id = $1)
            AND ($2::boolean OR au.user_id = $3)
            AND ($4::text IS NULL OR strpos(lower(a.title), lower($4)) > 0 OR strpos(lower(a.slug), lower($4)) > 0)
            AND (
              $5::text IS NULL
              OR EXISTS (
                SELECT 1
                FROM article_categories AS ac
                JOIN categories AS c ON c.id = ac.category_id
                WHERE ac.article_id = a.id AND (c.slug = $5 OR c.id::text = $5)
              )
            )
            ${statusSql}
        )
        SELECT
          (SELECT COUNT(*)::int FROM filtered) AS total_count,
          a.id,
          a.title,
          a.slug,
          a.status,
          a.author_id,
          a.featured_media_id,
          a.excerpt,
          a.published_at,
          a.created_at,
          a.updated_at,
          au.user_id AS owner_user_id,
          au.display_name AS author_display_name,
          au.contributor_type AS author_contributor_type,
          m.id AS media_id,
          m.legacy_wp_attachment_id AS media_legacy_wp_attachment_id,
          m.storage_key AS media_storage_key,
          m.alt_text AS media_alt_text,
          latest_ed.action AS latest_editorial_action,
          latest_ed.details AS latest_editorial_details,
          latest_ed.created_at AS latest_editorial_at,
          COALESCE(cats.categories, '[]'::jsonb) AS categories
        FROM filtered AS f
        JOIN articles AS a ON a.id = f.id
        LEFT JOIN authors AS au ON au.id = a.author_id
        LEFT JOIN media AS m ON m.id = a.featured_media_id
        LEFT JOIN latest_ed ON latest_ed.entity_id = a.id
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'slug', c.slug) ORDER BY c.name) AS categories
          FROM article_categories AS ac
          JOIN categories AS c ON c.id = ac.category_id
          WHERE ac.article_id = a.id
        ) AS cats ON TRUE
        ORDER BY ${orderBy}
        LIMIT $6 OFFSET $7
      `

      const result = await query(sql, [
        effectiveAuthorId,
        canReadAll,
        user.id,
        normalizedSearch,
        normalizedCategory,
        safeLimit,
        offset
      ])

      const total = result.rows[0]?.total_count ?? 0
      const rows = result.rows.map((row) => ({
        id: row.id,
        title: row.title,
        slug: row.slug,
        status: row.status,
        workflowStatus: deriveWorkflowStatus(row.status, row.latest_editorial_action),
        author_id: row.author_id,
        owner_user_id: row.owner_user_id,
        author_display_name: row.author_display_name,
        author_contributor_type: row.author_contributor_type,
        featured_media_id: row.featured_media_id,
        featuredImage: row.media_id
          ? {
              id: row.media_id,
              altText: row.media_alt_text || "",
              mediaUrl: buildMediaUrlFromRow({
                id: row.media_id,
                storage_key: row.media_storage_key,
                legacy_wp_attachment_id: row.media_legacy_wp_attachment_id
              })
            }
          : null,
        excerpt: row.excerpt || "",
        categories: Array.isArray(row.categories) ? row.categories : [],
        latestFeedback: row.latest_editorial_action
          ? {
              action: row.latest_editorial_action,
              comment: row.latest_editorial_details?.comment || "",
              createdAt: row.latest_editorial_at
            }
          : null,
        published_at: row.published_at,
        created_at: row.created_at,
        updated_at: row.updated_at
      }))

      return { rows, total, page: safePage, limit: safeLimit }
    },

    async getDashboardSummary(user) {
      const permissions = new Set(user?.permissions || [])
      const canReadAll = permissions.has("articles.read")

      const statsSql = `
        WITH latest_ed AS (
          SELECT DISTINCT ON (entity_id)
            entity_id,
            action
          FROM audit_logs
          WHERE entity_type = 'article'
            AND action IN (
              'article.submitted',
              'article.changes_requested',
              'article.approved',
              'article.rejected',
              'article.archived',
              'article.published',
              'article.scheduled',
              'article.restored_draft'
            )
          ORDER BY entity_id, created_at DESC
        )
        SELECT
          COUNT(*) FILTER (WHERE a.status <> 'auto-draft')::int AS total_articles,
          COUNT(*) FILTER (WHERE a.status = 'publish')::int AS published_articles,
          COUNT(*) FILTER (WHERE a.status = 'draft' AND COALESCE(latest_ed.action, '') <> 'article.changes_requested')::int AS draft_articles,
          COUNT(*) FILTER (WHERE a.status = 'draft' AND latest_ed.action = 'article.changes_requested')::int AS changes_requested_articles,
          COUNT(*) FILTER (WHERE a.status = 'pending')::int AS in_review_articles,
          COUNT(*) FILTER (WHERE a.status = 'private')::int AS approved_articles,
          COUNT(*) FILTER (WHERE a.status = 'future')::int AS scheduled_articles,
          COUNT(*) FILTER (WHERE a.status = 'trash')::int AS archived_articles
        FROM articles AS a
        LEFT JOIN authors AS au ON au.id = a.author_id
        LEFT JOIN latest_ed ON latest_ed.entity_id = a.id
        WHERE ($1::boolean OR au.user_id = $2)
      `
      const statsRes = await query(statsSql, [canReadAll, user.id])
      const counts = statsRes.rows[0] || {}

      let extra = {
        totalContributors: null,
        pendingInvitations: null
      }
      if (permissions.has("users.manage")) {
        const contribRes = await query("SELECT COUNT(*)::int AS cnt FROM users WHERE is_active = TRUE")
        extra.totalContributors = contribRes.rows[0]?.cnt ?? 0
      }
      if (permissions.has("invitations.read")) {
        const invRes = await query(
          "SELECT COUNT(*)::int AS cnt FROM invitations WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()"
        )
        extra.pendingInvitations = invRes.rows[0]?.cnt ?? 0
      }

      const recentRes = await this.listArticlesPaged(user, { page: 1, limit: 8, sort: "updated_desc" })
      const pendingRes = canReadAll
        ? await this.listArticlesPaged(user, { page: 1, limit: 6, status: "in_review", sort: "updated_desc" })
        : await this.listArticlesPaged(user, { page: 1, limit: 6, status: "changes_requested", sort: "updated_desc" })

      const feedbackRes = await query(
        `SELECT
           al.id,
           al.action,
           al.entity_id,
           al.details,
           al.created_at,
           a.title AS article_title,
           u.display_name AS actor_display_name
         FROM audit_logs AS al
         LEFT JOIN articles AS a ON a.id = al.entity_id
         LEFT JOIN authors AS au ON au.id = a.author_id
         LEFT JOIN users AS u ON u.id = al.user_id
         WHERE al.entity_type = 'article'
           AND ($1::boolean OR au.user_id = $2)
         ORDER BY al.created_at DESC
         LIMIT 12`,
        [canReadAll, user.id]
      )

      return {
        counts: {
          totalArticles: counts.total_articles || 0,
          publishedArticles: counts.published_articles || 0,
          draftArticles: counts.draft_articles || 0,
          changesRequestedArticles: counts.changes_requested_articles || 0,
          inReviewArticles: counts.in_review_articles || 0,
          approvedArticles: counts.approved_articles || 0,
          scheduledArticles: counts.scheduled_articles || 0,
          archivedArticles: counts.archived_articles || 0,
          ...extra
        },
        recentArticles: recentRes.rows,
        priorityQueue: pendingRes.rows,
        recentActivity: feedbackRes.rows.map((r) => ({
          id: r.id,
          action: r.action,
          articleId: r.entity_id,
          articleTitle: r.article_title || "",
          comment: r.details?.comment || "",
          actorName: r.actor_display_name || "System",
          createdAt: r.created_at
        }))
      }
    },

    async findArticleById(articleId) {
      const result = await query(FIND_CMS_ARTICLE_BY_ID_SQL, [articleId])
      return result.rows[0] || null
    },

    async findFullArticleById(articleId) {
      return loadRichArticleById(articleId)
    },

    async createArticle({
      actor,
      title,
      slug,
      excerpt = "",
      contentHtml = "",
      featuredMediaId = null,
      authorId = null,
      categoryIds = [],
      tagIds = [],
      seo = {},
      submitForReview = false
    }) {
      return withTransaction(async (txQuery) => {
        const permissions = new Set(actor?.permissions || [])
        const canAssignOtherAuthor = permissions.has("articles.update")
        let targetAuthorId = actor?.author?.id || null

        if (authorId && canAssignOtherAuthor) {
          const auCheck = await txQuery("SELECT id FROM authors WHERE id = $1 LIMIT 1", [authorId])
          if (!auCheck.rows[0]) {
            throw new CmsBadRequestError("invalid_author", "Selected author does not exist")
          }
          targetAuthorId = authorId
        }
        if (!targetAuthorId) {
          throw new CmsBadRequestError("missing_author_profile", "Your user account has no linked author profile")
        }

        const initialStatus = submitForReview && permissions.has("articles.submit")
          ? "pending"
          : "draft"

        let created
        try {
          const insertRes = await txQuery(
            `INSERT INTO articles (
               content_type,
               title,
               slug,
               content_html,
               excerpt,
               author_id,
               featured_media_id,
               status
             )
             VALUES ('post', $1, $2, $3, $4, $5, $6, $7)
             RETURNING id`,
            [title, slug, contentHtml, excerpt, targetAuthorId, featuredMediaId || null, initialStatus]
          )
          created = insertRes.rows[0]
        } catch (error) {
          if (error?.code === "23505") {
            throw new CmsConflictError("slug_already_exists", "An article with this slug already exists")
          }
          if (error?.code === "23503") {
            throw new CmsBadRequestError("invalid_reference", "Featured media or author reference is invalid")
          }
          throw error
        }

        if (Array.isArray(categoryIds) && categoryIds.length > 0) {
          for (const catId of categoryIds) {
            await txQuery(
              "INSERT INTO article_categories (article_id, category_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
              [created.id, catId]
            )
          }
        }
        if (Array.isArray(tagIds) && tagIds.length > 0) {
          for (const tagId of tagIds) {
            await txQuery(
              "INSERT INTO article_tags (article_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
              [created.id, tagId]
            )
          }
        }

        await txQuery(
          `INSERT INTO seo_metadata (
             article_id,
             seo_title,
             meta_description,
             canonical_url,
             og_title,
             og_description
           )
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            created.id,
            seo?.seoTitle || null,
            seo?.metaDescription || null,
            seo?.canonicalUrl || null,
            seo?.ogTitle || seo?.seoTitle || null,
            seo?.ogDescription || seo?.metaDescription || null
          ]
        )

        await txQuery(
          `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details)
           VALUES ($1, $2, 'article', $3, $4::jsonb)`,
          [
            actor.id,
            initialStatus === "pending" ? "article.submitted" : "article.created",
            created.id,
            JSON.stringify({ title, slug })
          ]
        )

        return loadRichArticleById(created.id, txQuery)
      })
    },

    // Preserves simple Phase 1 signature AND handles full metadata/content updates cleanly
    async updateArticle({
      articleId,
      user,
      title = null,
      slug = null,
      excerpt = null,
      contentHtml = null,
      featuredMediaId = undefined,
      categoryIds = undefined,
      tagIds = undefined,
      seo = undefined,
      publishedAt = undefined
    }) {
      const permissions = new Set(user?.permissions || [])
      const isSimpleTitleExcerptOnly = slug === null
        && contentHtml === null
        && featuredMediaId === undefined
        && categoryIds === undefined
        && tagIds === undefined
        && seo === undefined
        && publishedAt === undefined

      if (isSimpleTitleExcerptOnly) {
        if (permissions.has("articles.update")) {
          const result = await query(UPDATE_ANY_ARTICLE_BY_ID_SQL, [articleId, title, excerpt])
          return result.rows[0] || null
        }
        if (!user?.author?.id || !user?.id) return null
        const result = await query(UPDATE_OWN_DRAFT_ARTICLE_SQL, [
          articleId,
          user.author.id,
          user.id,
          title,
          excerpt
        ])
        return result.rows[0] || null
      }

      return withTransaction(async (txQuery) => {
        const canUpdateAny = permissions.has("articles.update")
        if (!canUpdateAny && (!user?.author?.id || !user?.id)) return null

        let updatedRow
        try {
          if (canUpdateAny) {
            const res = await txQuery(
              `UPDATE articles
               SET
                 title = COALESCE($2, title),
                 slug = COALESCE($3, slug),
                 excerpt = COALESCE($4, excerpt),
                 content_html = COALESCE($5, content_html),
                 featured_media_id = CASE WHEN $6::boolean THEN $7::uuid ELSE featured_media_id END,
                 published_at = CASE WHEN $8::boolean THEN $9::timestamptz ELSE published_at END,
                 modified_at = now(),
                 updated_at = now()
               WHERE id = $1
               RETURNING id`,
              [
                articleId,
                title,
                slug,
                excerpt,
                contentHtml,
                featuredMediaId !== undefined,
                featuredMediaId || null,
                publishedAt !== undefined,
                publishedAt || null
              ]
            )
            updatedRow = res.rows[0]
          } else {
            const res = await txQuery(
              `UPDATE articles AS a
               SET
                 title = COALESCE($4, a.title),
                 slug = COALESCE($5, a.slug),
                 excerpt = COALESCE($6, a.excerpt),
                 content_html = COALESCE($7, a.content_html),
                 featured_media_id = CASE WHEN $8::boolean THEN $9::uuid ELSE a.featured_media_id END,
                 updated_at = now()
               FROM authors AS au
               WHERE a.id = $1
                 AND a.author_id = $2
                 AND a.author_id = au.id
                 AND au.user_id = $3
                 AND a.status IN ('draft', 'pending')
               RETURNING a.id`,
              [
                articleId,
                user.author.id,
                user.id,
                title,
                slug,
                excerpt,
                contentHtml,
                featuredMediaId !== undefined,
                featuredMediaId || null
              ]
            )
            updatedRow = res.rows[0]
          }
        } catch (error) {
          if (error?.code === "23505") {
            throw new CmsConflictError("slug_already_exists", "An article with this slug already exists")
          }
          if (error?.code === "23503") {
            throw new CmsBadRequestError("invalid_reference", "Featured media reference is invalid")
          }
          throw error
        }

        if (!updatedRow) return null

        if (Array.isArray(categoryIds)) {
          await txQuery("DELETE FROM article_categories WHERE article_id = $1", [articleId])
          for (const catId of categoryIds) {
            await txQuery(
              "INSERT INTO article_categories (article_id, category_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
              [articleId, catId]
            )
          }
        }

        if (Array.isArray(tagIds)) {
          await txQuery("DELETE FROM article_tags WHERE article_id = $1", [articleId])
          for (const tagId of tagIds) {
            await txQuery(
              "INSERT INTO article_tags (article_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
              [articleId, tagId]
            )
          }
        }

        if (seo && typeof seo === "object") {
          await txQuery(
            `INSERT INTO seo_metadata (
               article_id,
               seo_title,
               meta_description,
               canonical_url,
               og_title,
               og_description,
               updated_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, now())
             ON CONFLICT (article_id) DO UPDATE
             SET
               seo_title = EXCLUDED.seo_title,
               meta_description = EXCLUDED.meta_description,
               canonical_url = EXCLUDED.canonical_url,
               og_title = EXCLUDED.og_title,
               og_description = EXCLUDED.og_description,
               updated_at = now()`,
            [
              articleId,
              seo.seoTitle || null,
              seo.metaDescription || null,
              seo.canonicalUrl || null,
              seo.ogTitle || seo.seoTitle || null,
              seo.ogDescription || seo.metaDescription || null
            ]
          )
        }

        return loadRichArticleById(articleId, txQuery)
      })
    },

    async transitionArticleWorkflow({
      articleId,
      actor,
      action,
      comment = "",
      publishedAt = null
    }) {
      return withTransaction(async (txQuery) => {
        const lockedRes = await txQuery(
          `SELECT a.id, a.status, a.author_id, au.user_id AS owner_user_id
           FROM articles AS a
           LEFT JOIN authors AS au ON au.id = a.author_id
           WHERE a.id = $1
           FOR UPDATE OF a`,
          [articleId]
        )
        const current = lockedRes.rows[0]
        if (!current) return null

        let nextStatus = current.status
        let auditAction = ""
        if (action === "submit") {
          if (!["draft", "pending"].includes(current.status)) {
            throw new CmsConflictError("invalid_transition", "Only draft or revision articles can be submitted for review")
          }
          nextStatus = "pending"
          auditAction = "article.submitted"
        } else if (action === "request_changes") {
          nextStatus = "draft"
          auditAction = "article.changes_requested"
        } else if (action === "approve") {
          nextStatus = "private"
          auditAction = "article.approved"
        } else if (action === "reject") {
          nextStatus = "trash"
          auditAction = "article.rejected"
        } else if (action === "archive") {
          nextStatus = "trash"
          auditAction = "article.archived"
        } else if (action === "restore_draft") {
          nextStatus = "draft"
          auditAction = "article.restored_draft"
        } else if (action === "publish") {
          nextStatus = "publish"
          auditAction = "article.published"
        } else if (action === "schedule") {
          nextStatus = "future"
          auditAction = "article.scheduled"
        } else {
          throw new CmsBadRequestError("invalid_workflow_action", "Unsupported editorial workflow action")
        }

        await txQuery(
          `UPDATE articles
           SET
             status = $2,
             published_at = CASE
               WHEN $2 = 'publish' THEN COALESCE($3::timestamptz, published_at, now())
               WHEN $2 = 'future' THEN $3::timestamptz
               ELSE published_at
             END,
             modified_at = CASE WHEN $2 = 'publish' THEN now() ELSE modified_at END,
             updated_at = now()
           WHERE id = $1`,
          [articleId, nextStatus, publishedAt || null]
        )

        const cleanComment = typeof comment === "string" ? comment.trim().slice(0, 1000) : ""
        await txQuery(
          `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details)
           VALUES ($1, $2, 'article', $3, $4::jsonb)`,
          [
            actor.id,
            auditAction,
            articleId,
            JSON.stringify({
              previousStatus: current.status,
              nextStatus,
              ...(cleanComment ? { comment: cleanComment } : {}),
              ...(publishedAt ? { publishedAt } : {})
            })
          ]
        )

        return loadRichArticleById(articleId, txQuery)
      })
    },

    async listAuthors() {
      const result = await query(
        `SELECT id, user_id, display_name, slug, contributor_type, email
         FROM authors
         ORDER BY display_name ASC`,
        []
      )
      return result.rows.map((r) => ({
        id: r.id,
        userId: r.user_id || null,
        displayName: r.display_name,
        slug: r.slug,
        contributorType: r.contributor_type || "internal",
        email: r.email || null
      }))
    },

    async listCategoriesWithCounts() {
      const result = await query(
        `SELECT
           c.id,
           c.legacy_wp_term_id,
           c.name,
           c.slug,
           c.description,
           COUNT(ac.article_id)::int AS article_count
         FROM categories AS c
         LEFT JOIN article_categories AS ac ON ac.category_id = c.id
         GROUP BY c.id
         ORDER BY c.name ASC, c.id ASC`,
        []
      )
      return result.rows.map((r) => ({
        id: r.id,
        legacyWpTermId: r.legacy_wp_term_id,
        name: r.name,
        slug: r.slug,
        description: r.description || "",
        articleCount: r.article_count
      }))
    },

    async createCategory({ name, slug, description = "" }) {
      try {
        const result = await query(
          `INSERT INTO categories (name, slug, description)
           VALUES ($1, $2, $3)
           RETURNING id, legacy_wp_term_id, name, slug, description`,
          [name, slug, description]
        )
        const row = result.rows[0]
        return {
          id: row.id,
          legacyWpTermId: row.legacy_wp_term_id,
          name: row.name,
          slug: row.slug,
          description: row.description || "",
          articleCount: 0
        }
      } catch (error) {
        if (error?.code === "23505") {
          throw new CmsConflictError("category_slug_exists", "A category with this slug already exists")
        }
        throw error
      }
    },

    async updateCategory({ id, name, slug, description }) {
      try {
        const result = await query(
          `UPDATE categories
           SET
             name = COALESCE($2, name),
             slug = COALESCE($3, slug),
             description = COALESCE($4, description),
             updated_at = now()
           WHERE id = $1
           RETURNING id, legacy_wp_term_id, name, slug, description`,
          [id, name ?? null, slug ?? null, description ?? null]
        )
        const row = result.rows[0]
        if (!row) return null
        return {
          id: row.id,
          legacyWpTermId: row.legacy_wp_term_id,
          name: row.name,
          slug: row.slug,
          description: row.description || ""
        }
      } catch (error) {
        if (error?.code === "23505") {
          throw new CmsConflictError("category_slug_exists", "A category with this slug already exists")
        }
        throw error
      }
    },

    async listTags() {
      const result = await query(
        `SELECT
           t.id,
           t.legacy_wp_term_id,
           t.name,
           t.slug,
           COUNT(at.article_id)::int AS article_count
         FROM tags AS t
         LEFT JOIN article_tags AS at ON at.tag_id = t.id
         GROUP BY t.id
         ORDER BY t.name ASC, t.id ASC`,
        []
      )
      return result.rows.map((r) => ({
        id: r.id,
        legacyWpTermId: r.legacy_wp_term_id,
        name: r.name,
        slug: r.slug,
        articleCount: r.article_count
      }))
    },

    async createTag({ name, slug }) {
      try {
        const result = await query(
          `INSERT INTO tags (name, slug)
           VALUES ($1, $2)
           RETURNING id, legacy_wp_term_id, name, slug`,
          [name, slug]
        )
        const row = result.rows[0]
        return {
          id: row.id,
          legacyWpTermId: row.legacy_wp_term_id,
          name: row.name,
          slug: row.slug,
          articleCount: 0
        }
      } catch (error) {
        if (error?.code === "23505") {
          throw new CmsConflictError("tag_slug_exists", "A tag with this slug already exists")
        }
        throw error
      }
    },

    async listMediaLibraryForUser(user, {
      page = 1,
      limit = 24,
      search = "",
      mimeType = ""
    } = {}) {
      const roles = new Set(user?.roles || [])
      const permissions = new Set(user?.permissions || [])
      const canSeeAll = roles.has("admin") || permissions.has("settings.manage")
      if (!canSeeAll && !user?.id) {
        return { rows: [], total: 0, page: 1, limit }
      }
      const safePage = Math.max(1, Number(page) || 1)
      const safeLimit = Math.min(48, Math.max(1, Number(limit) || 24))
      const offset = (safePage - 1) * safeLimit
      const normalizedSearch = typeof search === "string" && search.trim() ? search.trim() : null
      const normalizedMime = typeof mimeType === "string" && mimeType.trim() ? mimeType.trim() : null

      const sql = `
        WITH filtered AS (
          SELECT m.id
          FROM media AS m
          WHERE m.storage_provider = 'tigris'
            AND ($1::boolean OR m.uploaded_by_user_id = $2)
            AND ($3::text IS NULL OR strpos(lower(COALESCE(m.alt_text, '') || ' ' || COALESCE(m.original_relative_path, '')), lower($3)) > 0)
            AND ($4::text IS NULL OR m.mime_type = $4)
        )
        SELECT
          (SELECT COUNT(*)::int FROM filtered) AS total_count,
          m.*,
          (
            SELECT COUNT(*)::int
            FROM articles AS a
            WHERE a.featured_media_id = m.id
          ) AS associated_articles
        FROM filtered AS f
        JOIN media AS m ON m.id = f.id
        ORDER BY m.created_at DESC NULLS LAST, m.id ASC
        LIMIT $5 OFFSET $6
      `

      const result = await query(sql, [
        canSeeAll,
        user.id,
        normalizedSearch,
        normalizedMime,
        safeLimit,
        offset
      ])
      const total = result.rows[0]?.total_count ?? 0
      return {
        rows: result.rows.map(serializeMediaRow),
        total,
        page: safePage,
        limit: safeLimit
      }
    },

    async findMediaByIdForUser(mediaId, user) {
      const roles = new Set(user?.roles || [])
      if (roles.has("admin")) {
        const result = await query(FIND_CMS_MEDIA_BY_ID_SQL, [mediaId])
        return result.rows[0] ? { ...result.rows[0], ...serializeMediaRow(result.rows[0]) } : null
      }
      if (!user?.id) return null
      const result = await query(FIND_OWN_CMS_MEDIA_BY_ID_SQL, [mediaId, user.id])
      return result.rows[0] ? { ...result.rows[0], ...serializeMediaRow(result.rows[0]) } : null
    },

    async updateMediaAltText({ mediaId, user, altText, caption = undefined }) {
      const roles = new Set(user?.roles || [])
      if (caption === undefined) {
        if (roles.has("admin")) {
          const result = await query(UPDATE_ANY_CMS_MEDIA_ALT_SQL, [mediaId, altText])
          return result.rows[0] || null
        }
        if (!user?.id) return null
        const result = await query(UPDATE_OWN_CMS_MEDIA_ALT_SQL, [mediaId, user.id, altText])
        return result.rows[0] || null
      }

      const sql = roles.has("admin")
        ? `UPDATE media
           SET
             alt_text = COALESCE($2, alt_text),
             metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{caption}', to_jsonb($3::text), true),
             updated_at = now()
           WHERE id = $1
           RETURNING *`
        : `UPDATE media
           SET
             alt_text = COALESCE($3, alt_text),
             metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{caption}', to_jsonb($4::text), true),
             updated_at = now()
           WHERE id = $1 AND uploaded_by_user_id = $2
           RETURNING *`

      const params = roles.has("admin")
        ? [mediaId, altText, String(caption || "")]
        : [mediaId, user.id, altText, String(caption || "")]
      const res = await query(sql, params)
      return res.rows[0] ? serializeMediaRow(res.rows[0]) : null
    },

    async createMediaAsset({
      actor,
      id = null,
      originalRelativePath,
      storageKey,
      mimeType,
      fileSizeBytes,
      altText = "",
      caption = "",
      width = null,
      height = null
    }) {
      if (!actor?.id) {
        throw new TypeError("Authenticated actor user ID is required to assign media ownership")
      }
      const assetId = id || crypto.randomUUID()
      const publicUrl = isCmsMediaStorageKey(storageKey)
        ? `/api/v1/media/assets/${assetId}`
        : null
      const metadata = caption ? { caption } : {}
      const result = await query(
        `INSERT INTO media (
           id,
           original_relative_path,
           storage_provider,
           storage_key,
           mime_type,
           file_size_bytes,
           alt_text,
           width,
           height,
           public_url,
           metadata,
           uploaded_by_user_id
         )
         VALUES ($1, $2, 'tigris', $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)
         RETURNING id, original_relative_path, storage_key, mime_type, file_size_bytes, alt_text, width, height, public_url, metadata, uploaded_by_user_id, created_at, updated_at`,
        [
          assetId,
          originalRelativePath,
          storageKey,
          mimeType,
          fileSizeBytes,
          altText,
          width,
          height,
          publicUrl,
          JSON.stringify(metadata),
          actor.id
        ]
      )
      const row = result.rows[0]
      return {
        ...row,
        ...serializeMediaRow(row),
        uploaded_by_user_id: row.uploaded_by_user_id
      }
    },

    async deleteMediaAsset({ mediaId, user }) {
      const roles = new Set(user?.roles || [])
      const isAdmin = roles.has("admin")
      if (!isAdmin && !user?.id) return null

      const refCheck = await query(
        `SELECT COUNT(*)::int AS cnt
         FROM articles
         WHERE featured_media_id = $1`,
        [mediaId]
      )
      if ((refCheck.rows[0]?.cnt || 0) > 0) {
        throw new CmsConflictError("media_in_use", "Media asset is currently featured on an article")
      }

      const sql = isAdmin
        ? `DELETE FROM media WHERE id = $1 AND (storage_key LIKE 'media/cms/uploads/%' OR storage_key LIKE 'cms/uploads/%') RETURNING id, storage_key`
        : `DELETE FROM media WHERE id = $1 AND uploaded_by_user_id = $2 AND (storage_key LIKE 'media/cms/uploads/%' OR storage_key LIKE 'cms/uploads/%') RETURNING id, storage_key`
      const res = await query(sql, isAdmin ? [mediaId] : [mediaId, user.id])
      return res.rows[0] || null
    }
  }
}

module.exports = {
  CmsBadRequestError,
  CmsConflictError,
  FIND_CMS_ARTICLE_BY_ID_SQL,
  FIND_OWN_CMS_MEDIA_BY_ID_SQL,
  LIST_CMS_ARTICLES_BY_AUTHOR_SQL,
  UPDATE_OWN_CMS_MEDIA_ALT_SQL,
  UPDATE_OWN_DRAFT_ARTICLE_SQL,
  createCmsContentRepository
}
