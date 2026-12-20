export function configuredApiOrigin(value) {
  const configured = typeof value === "string" ? value.trim() : ""
  if (!configured) return ""

  let url
  try {
    url = new URL(configured)
  } catch {
    throw new Error("VITE_API_BASE_URL must be an absolute backend origin")
  }
  if (!["http:", "https:"].includes(url.protocol)
    || !url.hostname
    || url.username
    || url.password
    || !["", "/"].includes(url.pathname)
    || url.search
    || url.hash) {
    throw new Error("VITE_API_BASE_URL must contain only the backend origin")
  }
  return url.origin
}

const API_ORIGIN = import.meta.env?.DEV
  ? ""
  : configuredApiOrigin(
    import.meta.env?.VITE_API_BASE_URL || "https://api.startupflash.in"
  )
const API_V1_PATH = "/api/v1"

const MEDIA_DELIVERY_PATH_REGEX = /^\/api\/v1\/media\/(?:attachments\/[1-9]\d{0,18}|assets\/[0-9a-f-]{36}|by-path\?path=[^#]*)$/i

export const resolveMediaDeliveryUrl = (value) => {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    return null
  }
  if (MEDIA_DELIVERY_PATH_REGEX.test(value)) {
    return `${API_ORIGIN}${value}`
  }

  try {
    const parsed = new URL(value)
    const trustedApiOrigins = new Set(["https://api.startupflash.in"])
    if (API_ORIGIN) trustedApiOrigins.add(API_ORIGIN)
    if (!trustedApiOrigins.has(parsed.origin)
      || parsed.username
      || parsed.password
      || parsed.hash) {
      return null
    }
    const pathAndQuery = `${parsed.pathname}${parsed.search}`
    if (!MEDIA_DELIVERY_PATH_REGEX.test(pathAndQuery)) {
      return null
    }
    return `${API_ORIGIN}${pathAndQuery}`
  } catch {
    return null
  }
}

export const getWordPressMediaDeliveryUrl = (value) => {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) return null
  let pathname
  try {
    const url = value.startsWith("/")
      ? new URL(value, "https://local.invalid")
      : new URL(value)
    if (!value.startsWith("/") && !["https:", "http:"].includes(url.protocol)) return null
    if (!value.startsWith("/") && (url.username || url.password)) return null
    pathname = url.pathname
  } catch {
    return null
  }

  const marker = "/wp-content/uploads/"
  const markerIndex = pathname.indexOf(marker)
  if (markerIndex < 0) return null
  let relativePath
  try {
    relativePath = decodeURIComponent(pathname.slice(markerIndex + marker.length))
  } catch {
    return null
  }
  if (!relativePath || relativePath.split("/").some((part) => !part || part === "." || part === "..")
    || relativePath.includes("\\")) {
    return null
  }
  return `${API_ORIGIN}${API_V1_PATH}/media/by-path?path=${encodeURIComponent(relativePath)}`
}

const cache = new Map()
const inFlight = new Map()
const DEFAULT_TTL_MS = 60 * 1000
const DEFAULT_TIMEOUT_MS = 12000

const buildQuery = (params = {}) => {
  const query = new URLSearchParams()

  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === "") {
      return
    }

    if (Array.isArray(value)) {
      value.forEach((item) => query.append(key, String(item)))
      return
    }

    query.set(key, String(value))
  })

  return query.toString()
}

const adaptArticle = (article) => {
  if (!article || typeof article !== "object" || Array.isArray(article)) {
    return null
  }

  const seo = article.seo && typeof article.seo === "object" ? article.seo : null
  const openGraph = seo?.openGraph && typeof seo.openGraph === "object"
    ? seo.openGraph
    : null

  return {
    ...article,
    author: article.author && typeof article.author === "object" ? article.author : null,
    categories: Array.isArray(article.categories) ? article.categories : [],
    featuredImage: article.featuredImage && typeof article.featuredImage === "object"
      ? article.featuredImage
      : null,
    seo: seo
      ? {
          ...seo,
          openGraph,
          robotsDirectives: Array.isArray(seo.robotsDirectives) ? seo.robotsDirectives : []
        }
      : null
  }
}

export const adaptArticleListResponse = (response) => {
  if (!response || !Array.isArray(response.data) || !response.pagination
    || typeof response.pagination !== "object") {
    throw new Error("Invalid article list response")
  }

  const data = response.data.map(adaptArticle)
  if (data.some((article) => article === null)) {
    throw new Error("Invalid article list response")
  }

  return { data, pagination: response.pagination }
}

export const adaptArticleDetailResponse = (response) => {
  const article = adaptArticle(response?.data)
  if (!article) {
    throw new Error("Invalid article response")
  }
  return article
}

export const adaptCategoriesResponse = (response) => {
  if (!response || !Array.isArray(response.data)) {
    throw new Error("Invalid category response")
  }

  const categories = response.data
  if (categories.some((category) =>
    !category || typeof category !== "object" || Array.isArray(category)
  )) {
    throw new Error("Invalid category response")
  }
  return categories
}

const fetchJson = async (path, params, options = {}) => {
  const query = buildQuery(params)
  const url = `${API_ORIGIN}${path}${query ? `?${query}` : ""}`
  const cacheKey = url
  const now = Date.now()

  const cached = cache.get(cacheKey)
  if (cached && now - cached.timestamp < (options.ttlMs || DEFAULT_TTL_MS)) {
    return cached.data
  }

  const pending = inFlight.get(cacheKey)
  if (pending) {
    return pending
  }

  const controller = new AbortController()
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

  const request = (async () => {
    let response
    try {
      response = await fetch(url, { signal: controller.signal })
    } catch (error) {
      if (error.name === "AbortError") {
        throw new Error("Request timed out", { cause: error })
      }

      throw new Error("Network request failed", { cause: error })
    } finally {
      clearTimeout(timeoutId)
    }

    if (!response.ok) {
      throw new Error(`Request failed: ${response.status}`)
    }

    let data
    try {
      data = await response.json()
    } catch {
      throw new Error("Invalid server response")
    }

    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Invalid server response")
    }

    cache.set(cacheKey, { data, timestamp: Date.now() })
    return data
  })()

  inFlight.set(cacheKey, request)

  try {
    return await request
  } finally {
    inFlight.delete(cacheKey)
  }
}

const postJson = async (path, body) => {
  const response = await fetch(`${API_ORIGIN}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  })

  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message = typeof data.error === "string"
      ? data.error
      : data.error?.message || data.details || `Request failed: ${response.status}`
    const error = new Error(message)
    error.status = response.status
    throw error
  }

  return data
}

export const getArticles = async (params) =>
  adaptArticleListResponse(await fetchJson(`${API_V1_PATH}/articles`, params))

export const getArticleBySlug = async (slug) =>
  adaptArticleDetailResponse(
    await fetchJson(`${API_V1_PATH}/articles/${encodeURIComponent(slug)}`)
  )

export const getRelatedArticles = async (slug, { limit = 4 } = {}) => {
  const response = await fetchJson(
    `${API_V1_PATH}/articles/${encodeURIComponent(slug)}/related`,
    { limit }
  )
  const items = Array.isArray(response?.data) ? response.data.map(adaptArticle).filter(Boolean) : []
  return {
    data: items,
    meta: response?.meta || { strategy: "unknown", count: items.length }
  }
}

export const getCategories = async () =>
  adaptCategoriesResponse(await fetchJson(`${API_V1_PATH}/categories`))

export const searchArticles = (query, params = {}) =>
  getArticles({ ...params, search: query })

export const getArticlesByCategory = (categorySlug, params = {}) =>
  getArticles({ ...params, category: categorySlug })

export const subscribeToNewsletter = (submission) =>
  postJson("/api/newsletter", submission)

export const submitFeaturedSubmission = (submission) =>
  postJson("/api/get-featured", submission)
