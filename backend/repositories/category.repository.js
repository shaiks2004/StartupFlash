const { createDatabaseQuery } = require("./database.repository")

const LIST_CATEGORIES_SQL = `
SELECT
  c.id,
  c.legacy_wp_term_id,
  c.name,
  c.slug,
  c.description,
  COUNT(a.id)::bigint AS article_count
FROM categories AS c
LEFT JOIN article_categories AS ac ON ac.category_id = c.id
LEFT JOIN articles AS a
  ON a.id = ac.article_id
  AND a.status = 'publish'
  AND a.content_type = 'post'
  AND (a.published_at IS NULL OR a.published_at <= NOW())
GROUP BY c.id, c.legacy_wp_term_id, c.name, c.slug, c.description
ORDER BY c.name ASC, c.id ASC
`

function createCategoryRepository(options = {}) {
  const query = createDatabaseQuery(options)

  return {
    async listCategories() {
      const result = await query(LIST_CATEGORIES_SQL, [])
      return result.rows
    }
  }
}

const categoryRepository = createCategoryRepository()

module.exports = {
  LIST_CATEGORIES_SQL,
  categoryRepository,
  createCategoryRepository
}
