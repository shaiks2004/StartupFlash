const { isIP, BlockList } = require("node:net")
const { articleRepository } = require("../repositories/article.repository")

const MAX_LIMIT = 50
const DEFAULT_LIMIT = 10
// With the maximum limit, this caps OFFSET at 49,950 rows.
const MAX_PAGE = 1000
const CANONICAL_ORIGIN = "https://startupflash.in"
const IPV4_NON_PUBLIC_RANGES = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4]
]
const IPV6_NON_PUBLIC_RANGES = [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20]
]
const INTERNAL_HOST_SUFFIXES = [
  ".localhost", ".local", ".internal", ".lan", ".home", ".home.arpa",
  ".test", ".invalid", ".example", ".onion", ".arpa", ".corp",
  ".intranet", ".private", ".localdomain"
]

function createAddressBlockList(ranges, family) {
  const blockList = new BlockList()
  for (const [address, prefix] of ranges) {
    blockList.addSubnet(address, prefix, family)
  }
  return blockList
}

const nonPublicIpv4 = createAddressBlockList(IPV4_NON_PUBLIC_RANGES, "ipv4")
const nonPublicIpv6 = createAddressBlockList(IPV6_NON_PUBLIC_RANGES, "ipv6")
const globalIpv6 = new BlockList()
globalIpv6.addSubnet("2000::", 3, "ipv6")

class ArticleRequestError extends Error {
  constructor(code, message) {
    super(message)
    this.name = "ArticleRequestError"
    this.code = code
    this.status = 400
  }
}

function positiveInteger(value, name, fallback) {
  if (value === undefined) return fallback
  if (Array.isArray(value) || typeof value !== "string" || !/^\d+$/.test(value)) {
    throw new ArticleRequestError("invalid_query", `${name} must be a positive integer`)
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new ArticleRequestError("invalid_query", `${name} must be a positive integer`)
  }
  return parsed
}

function validateSlug(value) {
  if (typeof value !== "string"
    || value.length < 1
    || value.length > 200
    || value.trim() !== value
    || value === "."
    || value === ".."
    || /[\\/\s?#\u0000-\u001f\u007f]/u.test(value)) {
    throw new ArticleRequestError("invalid_slug", "A valid article slug is required")
  }
  return value
}

function validateCategory(value) {
  if (value === undefined) return null
  if (typeof value !== "string"
    || value.length < 1
    || value.length > 200
    || value.trim() !== value
    || /[\\/\s\u0000-\u001f\u007f]/u.test(value)) {
    throw new ArticleRequestError("invalid_query", "category must be a valid category slug")
  }
  return value
}

function validateSearch(value) {
  if (value === undefined) return null
  if (typeof value !== "string"
    || value.length > 200
    || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new ArticleRequestError("invalid_query", "search must be a string of 200 characters or fewer")
  }
  return value.trim() || null
}

function validPublicUrl(value, env = process.env) {
  if (typeof value !== "string" || value.length === 0) return null
  if (/[\u0000-\u0020\u007f]/u.test(value) || /%(?![0-9a-f]{2})/iu.test(value)) return null
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) return null

    const host = normalizeHostname(url.hostname)
    if (!isPublicHostname(host)) return null

    const port = Number(url.port || 443)
    const allowedHosts = configuredPublicMediaHosts(env)
    if (!allowedHosts.some((allowed) =>
      allowed.hostname === host && allowed.port === port
    )) {
      return null
    }

    return url.href
  } catch {
    return null
  }
}

function normalizeHostname(hostname) {
  const unbracketed = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname
  const addressFamily = isIP(unbracketed)
  return addressFamily === 0
    ? unbracketed.toLowerCase().replace(/\.$/, "")
    : unbracketed.toLowerCase()
}

function isPublicHostname(hostname) {
  if (!hostname) return false
  if (INTERNAL_HOST_SUFFIXES.some((suffix) => hostname === suffix.slice(1) || hostname.endsWith(suffix))) {
    return false
  }

  const addressFamily = isIP(hostname)
  if (addressFamily === 4) return !nonPublicIpv4.check(hostname, "ipv4")
  if (addressFamily === 6) {
    return globalIpv6.check(hostname, "ipv6")
      && !nonPublicIpv6.check(hostname, "ipv6")
  }

  return hostname.includes(".")
    && hostname.length <= 253
    && hostname.split(".").every((label) =>
      label.length > 0
      && label.length <= 63
      && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)
    )
}

function configuredPublicMediaHosts(env = process.env) {
  const configured = env.PUBLIC_MEDIA_HOSTS || ""
  return configured.split(",").map((entry) => {
    const value = entry.trim()
    if (!value) return null
    try {
      const parsed = new URL(`https://${value}`)
      if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
        return null
      }
      const hostname = normalizeHostname(parsed.hostname)
      const port = Number(parsed.port || 443)
      if (!isPublicHostname(hostname) || port < 1) return null
      return { hostname, port }
    } catch {
      return null
    }
  }).filter(Boolean)
}

function mapImageVariants(variants) {
  if (!Array.isArray(variants)) return []
  return variants
    .filter((variant) =>
      variant
      && Number.isInteger(Number(variant.width))
      && Number(variant.width) > 0
      && Number.isInteger(Number(variant.height))
      && Number(variant.height) > 0
      && ["webp", "avif", "jpeg", "png"].includes(String(variant.format || "").toLowerCase())
    )
    .map((variant) => ({
      width: Number(variant.width),
      height: Number(variant.height),
      format: String(variant.format).toLowerCase(),
      fileSizeBytes: variant.fileSizeBytes === null || variant.fileSizeBytes === undefined
        ? null
        : Number(variant.fileSizeBytes),
      version: typeof variant.version === "string" && /^[a-z0-9_-]{1,32}$/i.test(variant.version)
        ? variant.version
        : null
    }))
}

function mapFeaturedImage(image, env = process.env) {
  if (!image) return null
  return {
    id: image.id,
    legacyWpAttachmentId: image.legacyWpAttachmentId,
    originalRelativePath: image.originalRelativePath,
    mimeType: image.mimeType,
    fileSizeBytes: image.fileSizeBytes === null ? null : Number(image.fileSizeBytes),
    altText: image.altText,
    width: image.width,
    height: image.height,
    publicUrl: validPublicUrl(image.publicUrl, env),
    mediaUrl: typeof image.mediaUrl === "string"
      && /^\/api\/v1\/media\/(?:attachments\/[1-9]\d{0,18}|assets\/[0-9a-f-]{36})$/i.test(image.mediaUrl)
      ? image.mediaUrl
      : null,
    variants: mapImageVariants(image.variants)
  }
}

function mapAuthor(author) {
  if (!author) return null
  return {
    id: author.id,
    legacyWpUserId: author.legacyWpUserId,
    displayName: author.displayName,
    slug: author.slug,
    bio: author.bio,
    websiteUrl: validHttpsUrl(author.websiteUrl)
  }
}

function validHttpsUrl(value) {
  if (typeof value !== "string" || value.length === 0) return null
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) return null
    return url.href
  } catch {
    return null
  }
}

function mapArticleSummary(row, env = process.env) {
  return {
    id: row.id,
    legacyWpId: row.legacy_wp_id,
    title: row.title,
    slug: row.slug,
    excerpt: row.excerpt,
    publishedAt: row.published_at,
    modifiedAt: row.modified_at,
    author: mapAuthor(row.author),
    categories: row.categories || [],
    featuredImage: mapFeaturedImage(row.featured_image, env)
  }
}

function articleCanonical(slug, storedCanonical) {
  const fallback = `${CANONICAL_ORIGIN}/article/${encodeURIComponent(slug)}`
  if (typeof storedCanonical !== "string" || storedCanonical.length === 0) return fallback
  if (/[\u0000-\u0020\u007f]/u.test(storedCanonical)
    || /%(?![0-9a-f]{2})/iu.test(storedCanonical)) {
    return fallback
  }
  try {
    const stored = new URL(storedCanonical)
    const expected = new URL(fallback)
    const sourceFormat = `${CANONICAL_ORIGIN}/article/${slug}`
    if (stored.protocol !== "https:"
      || stored.origin !== expected.origin
      || stored.pathname !== expected.pathname
      || stored.username
      || stored.password
      || (storedCanonical !== sourceFormat && storedCanonical !== expected.href)) {
      return fallback
    }
    return stored.href
  } catch {
    return fallback
  }
}

function nonEmptyOr(value, fallback) {
  return typeof value === "string" && value.trim().length > 0 ? value : fallback
}

function createArticleService(repository = articleRepository, { env = process.env } = {}) {
  return {
    async listArticles(query = {}) {
      const page = positiveInteger(query.page, "page", 1)
      if (page > MAX_PAGE) {
        throw new ArticleRequestError("invalid_query", `page must not exceed ${MAX_PAGE}`)
      }
      const requestedLimit = positiveInteger(query.limit, "limit", DEFAULT_LIMIT)
      const limit = Math.min(requestedLimit, MAX_LIMIT)
      const category = validateCategory(query.category)
      const search = validateSearch(query.search)
      const offset = (page - 1) * limit
      if (!Number.isSafeInteger(offset)) {
        throw new ArticleRequestError("invalid_query", "page is too large")
      }

      const { total, rows } = await repository.listPublishedArticles({
        category,
        limit,
        offset,
        search
      })
      if (!Number.isSafeInteger(total) || total < 0) {
        throw new Error("Article count is invalid")
      }
      const totalPages = total === 0 ? 0 : Math.ceil(total / limit)
      return {
        data: rows.map((row) => mapArticleSummary(row, env)),
        pagination: {
          total,
          page,
          limit,
          totalPages,
          hasMore: page < totalPages
        }
      }
    },

    async getArticleBySlug(rawSlug) {
      const slug = validateSlug(rawSlug)
      const row = await repository.findPublishedArticleBySlug(slug)
      if (!row) return null

      const seoTitle = nonEmptyOr(row.seo_title, row.title)
      const seoDescription = nonEmptyOr(row.meta_description, row.excerpt)
      return {
        ...mapArticleSummary(row, env),
        contentHtml: row.content_html,
        seo: {
          title: seoTitle,
          description: seoDescription,
          canonicalUrl: articleCanonical(slug, row.canonical_url),
          openGraph: {
            title: nonEmptyOr(row.og_title, seoTitle),
            description: nonEmptyOr(row.og_description, seoDescription),
            imageUrl: validPublicUrl(row.og_image_url)
          },
          robotsDirectives: Array.isArray(row.robots_directives) ? row.robots_directives : []
        }
      }
    }
  }
}

const articleService = createArticleService()

module.exports = {
  ArticleRequestError,
  CANONICAL_ORIGIN,
  DEFAULT_LIMIT,
  MAX_PAGE,
  MAX_LIMIT,
  articleCanonical,
  articleService,
  createArticleService,
  mapArticleSummary,
  validPublicUrl,
  validateSearch,
  validateSlug
}
