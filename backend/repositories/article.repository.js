const { createDatabaseQuery, DatabaseUnavailableError } = require("./database.repository")

const ARTICLE_FILTER = `
  a.status = 'publish'
  AND a.content_type IN ('post', 'page')
  AND (a.published_at IS NULL OR a.published_at <= NOW())
`

const CATEGORY_FILTER = `
  AND (
    $1::text IS NULL
    OR EXISTS (
      SELECT 1
      FROM article_categories AS filter_ac
      JOIN categories AS filter_c ON filter_c.id = filter_ac.category_id
      WHERE filter_ac.article_id = a.id
        AND filter_c.slug = $1
    )
  )
`

  const SEARCH_FILTER = `
    AND (
      $4::text IS NULL
      OR strpos(lower(a.title), lower($4)) > 0
      OR strpos(lower(a.excerpt), lower($4)) > 0
      OR strpos(lower(a.content_html), lower($4)) > 0
    )
  `

function buildArticleColumns(includeVariants = true) {
  const variantsField = includeVariants
    ? `,
      'variants', COALESCE(featured_variants.variants, '[]'::jsonb)`
    : ""

  return `
  a.id,
  a.legacy_wp_id,
  a.title,
  a.slug,
  a.excerpt,
  a.published_at,
  a.modified_at,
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
          AND (
            featured.storage_key LIKE 'media/cms/uploads/%'
            OR featured.storage_key LIKE 'cms/uploads/%'
          )
        THEN '/api/v1/media/assets/' || featured.id::text
        ELSE NULL
      END${variantsField}
    )
  END AS featured_image
`
}

const ARTICLE_COLUMNS = buildArticleColumns(true)

const CATEGORY_AGGREGATION = `
LEFT JOIN LATERAL (
  SELECT jsonb_agg(
    jsonb_build_object(
      'id', c.id,
      'legacyWpTermId', c.legacy_wp_term_id,
      'name', c.name,
      'slug', c.slug
    )
    ORDER BY c.name, c.id
  ) AS categories
  FROM article_categories AS ac
  JOIN categories AS c ON c.id = ac.category_id
  WHERE ac.article_id = a.id
) AS category_data ON TRUE
`

const FEATURED_VARIANTS_JOIN = `
LEFT JOIN LATERAL (
  SELECT jsonb_agg(
    jsonb_build_object(
      'width', mv.width,
      'height', mv.height,
      'format', mv.format,
      'fileSizeBytes', mv.file_size_bytes,
      'version', mv.variant_version
    )
    ORDER BY mv.width ASC, mv.format ASC
  ) AS variants
  FROM media_variants AS mv
  WHERE mv.media_id = featured.id
    AND mv.status = 'ready'
) AS featured_variants ON TRUE
`

function buildArticleJoins(includeVariants = true) {
  return `
LEFT JOIN authors AS author ON author.id = a.author_id
LEFT JOIN media AS featured ON featured.id = a.featured_media_id
${includeVariants ? FEATURED_VARIANTS_JOIN : ""}
${CATEGORY_AGGREGATION}
`
}

function buildListArticlesSql(includeVariants = true) {
  return `
WITH filtered_articles AS MATERIALIZED (
  SELECT a.id, a.published_at
  FROM articles AS a
  WHERE ${ARTICLE_FILTER}
  ${CATEGORY_FILTER}
  ${SEARCH_FILTER}
),
article_count AS MATERIALIZED (
  SELECT COUNT(*)::bigint AS total
  FROM filtered_articles
),
page_articles AS MATERIALIZED (
  SELECT filtered_articles.id, filtered_articles.published_at
  FROM filtered_articles
  CROSS JOIN article_count
  -- Return only the count row when OFFSET is already beyond the result set.
  WHERE $3::bigint < article_count.total
  ORDER BY filtered_articles.published_at DESC NULLS LAST, filtered_articles.id ASC
  LIMIT $2 OFFSET $3
)
SELECT
  article_count.total,
  ${buildArticleColumns(includeVariants)}
FROM article_count
LEFT JOIN page_articles ON TRUE
LEFT JOIN articles AS a ON a.id = page_articles.id
${buildArticleJoins(includeVariants)}
ORDER BY page_articles.published_at DESC NULLS LAST, page_articles.id ASC
`
}

function buildArticleBySlugSql(includeVariants = true) {
  return `
SELECT
  ${buildArticleColumns(includeVariants)},
  a.content_html,
  seo.seo_title,
  seo.meta_description,
  seo.canonical_url,
  seo.og_title,
  seo.og_description,
  seo.og_image_url,
  seo.robots_directives
FROM articles AS a
${buildArticleJoins(includeVariants)}
LEFT JOIN seo_metadata AS seo ON seo.article_id = a.id
WHERE ${ARTICLE_FILTER}
  AND a.slug = $1
LIMIT 1
`
}

const LIST_ARTICLES_SQL = buildListArticlesSql(true)
const LIST_ARTICLES_LEGACY_SQL = buildListArticlesSql(false)
const ARTICLE_BY_SLUG_SQL = buildArticleBySlugSql(true)
const ARTICLE_BY_SLUG_LEGACY_SQL = buildArticleBySlugSql(false)

function createArticleRepository(options = {}) {
  const query = createDatabaseQuery(options)

  async function queryWithVariantFallback(primarySql, fallbackSql, values) {
    try {
      return await query(primarySql, values)
    } catch (error) {
      if (error?.code === "42P01") {
        return query(fallbackSql, values)
      }
      throw error
    }
  }

  return {
    async listPublishedArticles({ category, limit, offset, search = null }) {
      const result = await queryWithVariantFallback(
        LIST_ARTICLES_SQL,
        LIST_ARTICLES_LEGACY_SQL,
        [category, limit, offset, search]
      )
      const total = Number(result.rows[0]?.total ?? 0)
      return {
        total,
        rows: result.rows.filter((row) => row.id !== null)
      }
    },

    async findPublishedArticleBySlug(slug) {
      const result = await queryWithVariantFallback(
        ARTICLE_BY_SLUG_SQL,
        ARTICLE_BY_SLUG_LEGACY_SQL,
        [slug]
      )
      return result.rows[0] || null
    }
  }
}

const articleRepository = createArticleRepository()

module.exports = {
  ARTICLE_BY_SLUG_SQL,
  SEARCH_FILTER,
  DatabaseUnavailableError,
  LIST_ARTICLES_SQL,
  articleRepository,
  createArticleRepository
}
