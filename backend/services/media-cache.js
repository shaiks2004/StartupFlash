const DEFAULT_CACHE_CONTROL = "public, max-age=86400, stale-while-revalidate=604800"
const MEDIA_ATTACHMENTS_PREFIX = "/api/v1/media/attachments/"
const MEDIA_ASSETS_PREFIX = "/api/v1/media/assets/"
const MEDIA_BY_PATH_ROUTE = "/api/v1/media/by-path"

function parseAllowedOrigins(corsOriginEnv) {
  return String(corsOriginEnv || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
}

function isMediaCacheRoute(pathname) {
  return pathname === MEDIA_BY_PATH_ROUTE
    || (pathname.startsWith(MEDIA_ATTACHMENTS_PREFIX)
      && pathname.length > MEDIA_ATTACHMENTS_PREFIX.length)
    || (pathname.startsWith(MEDIA_ASSETS_PREFIX)
      && pathname.length > MEDIA_ASSETS_PREFIX.length)
}

function normalizeCacheVersion(version) {
  const value = typeof version === "string" ? version.trim() : ""
  return value || "v1"
}

function buildMediaCacheKey(requestUrl, cacheVersion = "v1") {
  const url = new URL(requestUrl)
  const sortedParams = [...url.searchParams.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]) || a[1].localeCompare(b[1])
  )
  const canonicalSearch = new URLSearchParams(sortedParams).toString()
  const versionSegment = encodeURIComponent(normalizeCacheVersion(cacheVersion))
  return `${url.origin}/__media_cache/${versionSegment}${url.pathname}${canonicalSearch ? `?${canonicalSearch}` : ""}`
}

function matchesIfNoneMatch(ifNoneMatch, eTag) {
  if (!ifNoneMatch || !eTag) return false
  return String(ifNoneMatch).split(",").some((item) => {
    const candidate = item.trim()
    return candidate === eTag || candidate === "*"
  })
}

function stripOriginFromVary(varyHeader) {
  if (!varyHeader) return ""
  return String(varyHeader)
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token && token.toLowerCase() !== "origin")
    .join(", ")
}

function applyCorsHeaders(headers, requestOrigin, allowedOrigins) {
  const existingVary = stripOriginFromVary(headers.get("vary"))
  headers.set("Vary", existingVary ? `${existingVary}, Origin` : "Origin")
  if (requestOrigin && allowedOrigins.includes(requestOrigin)) {
    headers.set("Access-Control-Allow-Origin", requestOrigin)
  } else {
    headers.delete("Access-Control-Allow-Origin")
  }
}

function toCacheableMediaResponse(response) {
  const headers = new Headers(response.headers)
  headers.delete("access-control-allow-origin")
  headers.delete("access-control-allow-credentials")
  headers.delete("set-cookie")
  headers.delete("cf-cache-status")
  headers.delete("age")
  const nonOriginVary = stripOriginFromVary(headers.get("vary"))
  if (nonOriginVary) headers.set("Vary", nonOriginVary)
  else headers.delete("Vary")
  if (!headers.get("cache-control")) {
    headers.set("Cache-Control", DEFAULT_CACHE_CONTROL)
  }
  return new Response(response.body, {
    status: 200,
    headers
  })
}

function withMutableHeaders(response, mutate) {
  const headers = new Headers(response.headers)
  mutate(headers)
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  })
}

async function cancelBodyQuietly(response) {
  if (response?.body && typeof response.body.cancel === "function") {
    await response.body.cancel().catch(() => {})
  }
}

async function invalidateMediaCacheEntry(cache, requestUrl, cacheVersion = "v1") {
  if (!cache || typeof cache.delete !== "function") return false
  const key = new Request(buildMediaCacheKey(requestUrl, cacheVersion), { method: "GET" })
  return cache.delete(key)
}

function createWorkerFetchHandler({
  nodeHandler,
  env = {},
  getCache = () => (typeof caches !== "undefined" ? caches.default : null)
} = {}) {
  if (!nodeHandler || typeof nodeHandler.fetch !== "function") {
    throw new TypeError("A Worker nodeHandler with a fetch method is required")
  }

  return async function fetchWithMediaCache(request, runtimeEnv = env, ctx) {
    const activeEnv = {
      ...(runtimeEnv || {}),
      ...(env || {})
    }
    const allowedOrigins = parseAllowedOrigins(activeEnv.CORS_ORIGIN)
    const cacheVersion = normalizeCacheVersion(activeEnv.MEDIA_CACHE_VERSION)
    const url = new URL(request.url)

    if ((request.method !== "GET" && request.method !== "HEAD")
      || !isMediaCacheRoute(url.pathname)) {
      return nodeHandler.fetch(request, runtimeEnv, ctx)
    }

    const requestOrigin = request.headers.get("origin")
    if (requestOrigin && !allowedOrigins.includes(requestOrigin)) {
      return nodeHandler.fetch(request, runtimeEnv, ctx)
    }

    if (request.headers.has("range")) {
      const rangedResponse = await nodeHandler.fetch(request, runtimeEnv, ctx)
      if (rangedResponse.status === 206 || rangedResponse.status === 200) {
        return withMutableHeaders(rangedResponse, (headers) => {
          headers.set("CF-Cache-Status", "BYPASS")
          applyCorsHeaders(headers, requestOrigin, allowedOrigins)
        })
      }
      return rangedResponse
    }

    const cache = typeof getCache === "function" ? getCache() : null
    const cacheKey = cache
      ? new Request(buildMediaCacheKey(request.url, cacheVersion), { method: "GET" })
      : null

    if (cache && cacheKey) {
      const cached = await cache.match(cacheKey)
      if (cached && cached.status === 200) {
        const headers = new Headers(cached.headers)
        headers.set("CF-Cache-Status", "HIT")
        applyCorsHeaders(headers, requestOrigin, allowedOrigins)

        if (matchesIfNoneMatch(request.headers.get("if-none-match"), headers.get("etag"))) {
          await cancelBodyQuietly(cached)
          return new Response(null, { status: 304, headers })
        }
        if (request.method === "HEAD") {
          await cancelBodyQuietly(cached)
          return new Response(null, { status: 200, headers })
        }
        return new Response(cached.body, { status: 200, headers })
      }
      if (cached) {
        await cancelBodyQuietly(cached)
      }
    }

    const upstream = await nodeHandler.fetch(request, runtimeEnv, ctx)
    const contentType = upstream.headers.get("content-type") || ""
    const isCacheableImage = request.method === "GET"
      && upstream.status === 200
      && /^image\//i.test(contentType)

    if (isCacheableImage && cache && cacheKey) {
      const cacheClone = toCacheableMediaResponse(upstream.clone())
      const putPromise = Promise.resolve(cache.put(cacheKey, cacheClone)).catch(() => {})
      if (ctx && typeof ctx.waitUntil === "function") {
        ctx.waitUntil(putPromise)
      } else {
        await putPromise
      }
    }

    if (upstream.status === 200 || upstream.status === 304) {
      return withMutableHeaders(upstream, (headers) => {
        headers.set("CF-Cache-Status", "MISS")
        applyCorsHeaders(headers, requestOrigin, allowedOrigins)
      })
    }

    return upstream
  }
}

module.exports = {
  buildMediaCacheKey,
  createWorkerFetchHandler,
  invalidateMediaCacheEntry,
  isMediaCacheRoute,
  matchesIfNoneMatch,
  parseAllowedOrigins,
  toCacheableMediaResponse
}
