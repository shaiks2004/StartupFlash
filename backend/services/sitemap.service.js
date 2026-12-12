const { createDatabaseQuery } = require("../repositories/database.repository")

const CANONICAL_ORIGIN = "https://startupflash.in"
const SITEMAP_SQL = `
SELECT slug, published_at, modified_at
FROM articles
WHERE status = 'publish'
  AND content_type IN ('post', 'page')
  AND (published_at IS NULL OR published_at <= NOW())
ORDER BY published_at DESC NULLS LAST, id ASC
`
const CATEGORY_SITEMAP_SQL = `
SELECT c.slug, MAX(a.modified_at) AS modified_at
FROM categories AS c
JOIN article_categories AS ac ON ac.category_id = c.id
JOIN articles AS a ON a.id = ac.article_id
WHERE a.status = 'publish'
  AND a.content_type IN ('post', 'page')
  AND (a.published_at IS NULL OR a.published_at <= NOW())
GROUP BY c.id, c.slug
ORDER BY c.slug
`

function xmlEscape(value) {
  return String(value).replace(/[<>&"']/g, (character) => ({
    "<": "&lt;",
    ">": "&gt;",
    "&": "&amp;",
    '"': "&quot;",
    "'": "&apos;"
  })[character])
}

function createSitemapService(options = {}) {
  const query = createDatabaseQuery(options)
  return {
    async generateXml() {
      const [articles, categories] = await Promise.all([
        query(SITEMAP_SQL),
        query(CATEGORY_SITEMAP_SQL)
      ])
      const urls = [
        { loc: `${CANONICAL_ORIGIN}/`, lastmod: null },
        ...categories.rows.map((category) => ({
          loc: `${CANONICAL_ORIGIN}/category/${encodeURIComponent(category.slug)}`,
          lastmod: category.modified_at
        })),
        ...articles.rows.map((article) => ({
          loc: `${CANONICAL_ORIGIN}/article/${encodeURIComponent(article.slug)}`,
          lastmod: article.modified_at || article.published_at
        }))
      ]
      const entries = urls.map(({ loc, lastmod }) =>
        `  <url><loc>${xmlEscape(loc)}</loc>${lastmod ? `<lastmod>${new Date(lastmod).toISOString()}</lastmod>` : ""}</url>`
      ).join("\n")
      return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>`
    }
  }
}

const sitemapService = createSitemapService()

module.exports = {
  CANONICAL_ORIGIN,
  CATEGORY_SITEMAP_SQL,
  SITEMAP_SQL,
  createSitemapService,
  sitemapService,
  xmlEscape
}
