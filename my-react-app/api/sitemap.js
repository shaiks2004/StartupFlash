const CANONICAL_ORIGIN = "https://startupflash.in"
const PAGE_LIMIT = 50
const MAX_PAGE = 1000
const FETCH_TIMEOUT_MS = 8000
const PAGE_CONCURRENCY = 8

const STATIC_PATHS = [
  "/",
  "/flash-view",
  "/metrics",
  "/funding",
  "/founders",
  "/companies",
  "/library",
  "/search",
  "/get-featured",
  "/about-us",
  "/contact",
  "/advertise",
  "/privacy",
  "/cookies",
  "/editorial-policy",
  "/disclaimer",
  "/terms"
]

function getApiOrigin(value) {
  if (typeof value !== "string" || value.trim() !== value || !value) {
    throw new Error("Sitemap API origin is not configured")
  }
  const parsed = new URL(value)
  if (parsed.protocol !== "https:"
    || !parsed.hostname
    || parsed.username
    || parsed.password
    || !["", "/"].includes(parsed.pathname)
    || parsed.search
    || parsed.hash) {
    throw new Error("Sitemap API origin is invalid")
  }
  return parsed.origin
}

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

function validArticleSlug(slug) {
  return typeof slug === "string"
    && slug.length > 0
    && slug !== "."
    && slug !== ".."
    && !slug.includes("/")
    && !slug.includes("\\")
    && !/[\s?#]/u.test(slug)
    && !Array.from(slug).some((character) => {
      const code = character.charCodeAt(0)
      return code <= 0x1f || code === 0x7f
    })
}

function validLastModified(value) {
  if (typeof value !== "string"
    || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) {
    return null
  }
  const timestamp = Date.parse(value)
  return Number.isNaN(timestamp) ? null : new Date(timestamp).toISOString()
}

async function fetchPage(apiOrigin, page, fetchImpl) {
  const url = new URL("/api/v1/articles", apiOrigin)
  url.searchParams.set("page", String(page))
  url.searchParams.set("limit", String(PAGE_LIMIT))

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  let response
  let payload
  try {
    response = await fetchImpl(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal
    })
    if (!response.ok) throw new Error("Public article API request failed")
    payload = await response.json()
  } finally {
    clearTimeout(timeout)
  }

  const pagination = payload?.pagination
  if (!Array.isArray(payload?.data)
    || !pagination
    || pagination.page !== page
    || !Number.isInteger(pagination.totalPages)
    || typeof pagination.hasMore !== "boolean") {
    throw new Error("Public article API response is invalid")
  }
  return { articles: payload.data, pagination }
}

export async function collectSitemapArticles(apiOriginValue, fetchImpl = fetch) {
  const apiOrigin = getApiOrigin(apiOriginValue)
  const first = await fetchPage(apiOrigin, 1, fetchImpl)
  const totalPages = first.pagination.totalPages
  if (totalPages < 0 || totalPages > MAX_PAGE) {
    throw new Error("Public article count exceeds sitemap pagination limits")
  }

  const pages = [first]
  for (let start = 2; start <= totalPages; start += PAGE_CONCURRENCY) {
    const pageNumbers = Array.from(
      { length: Math.min(PAGE_CONCURRENCY, totalPages - start + 1) },
      (_value, index) => start + index
    )
    pages.push(...await Promise.all(
      pageNumbers.map((page) => fetchPage(apiOrigin, page, fetchImpl))
    ))
  }

  const seen = new Set()
  const articles = []
  for (let index = 0; index < pages.length; index += 1) {
    const { articles: pageArticles, pagination } = pages[index]
    const pageNumber = index + 1
    if (pagination.totalPages !== totalPages
      || (pageNumber < totalPages && !pagination.hasMore)
      || (pageNumber >= totalPages && pagination.hasMore)) {
      throw new Error("Public article pagination changed during sitemap generation")
    }

    for (const article of pageArticles) {
      if (!validArticleSlug(article?.slug)) {
        throw new Error("Public article API returned an invalid slug")
      }
      if (seen.has(article.slug)) continue
      seen.add(article.slug)
      articles.push({
        slug: article.slug,
        lastModified: validLastModified(article.modifiedAt)
      })
    }
  }
  return articles
}

export function createSitemapXml(articles) {
  const entries = [
    ...STATIC_PATHS.map((path) => ({ path, lastModified: null })),
    ...articles.map((article) => ({
      path: `/article/${encodeURIComponent(article.slug)}`,
      lastModified: article.lastModified
    }))
  ]

  const urls = entries.map(({ path, lastModified }) => {
    const lastmod = lastModified
      ? `\n    <lastmod>${xmlEscape(lastModified)}</lastmod>`
      : ""
    return `  <url>\n    <loc>${xmlEscape(`${CANONICAL_ORIGIN}${path}`)}</loc>${lastmod}\n  </url>`
  })

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`
}

export default async function sitemapHandler(_request, response) {
  try {
    const articles = await collectSitemapArticles(
      globalThis.process?.env?.STARTUPFLASH_API_BASE_URL
    )
    response.setHeader("Content-Type", "application/xml; charset=UTF-8")
    response.setHeader(
      "Cache-Control",
      "public, max-age=300, s-maxage=300, stale-while-revalidate=600"
    )
    return response.status(200).send(createSitemapXml(articles))
  } catch {
    response.setHeader("Content-Type", "text/plain; charset=UTF-8")
    response.setHeader("Cache-Control", "no-store")
    return response.status(503).send("Sitemap temporarily unavailable")
  }
}
