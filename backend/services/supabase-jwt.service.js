const { fromBase64Url } = require("./auth-crypto")
const { normalizeSupabaseBaseUrl } = require("./supabase-auth.client")

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DEFAULT_JWKS_CACHE_TTL_MS = 10 * 60 * 1000
// Bounded stale-key grace window (5 min) balances transient JWKS outage tolerance against key revocation lag.
const DEFAULT_JWKS_STALE_GRACE_MS = 5 * 60 * 1000
const DEFAULT_REFETCH_COOLDOWN_MS = 30 * 1000
const DEFAULT_JWKS_TIMEOUT_MS = 3000

class JwtVerificationError extends Error {
  constructor(code, message) {
    super(message)
    this.name = "JwtVerificationError"
    this.code = code
    this.status = 401
  }
}

function decodeBase64UrlJson(segment, label) {
  const bytes = fromBase64Url(segment)
  if (!bytes) {
    throw new JwtVerificationError("invalid_token", `Malformed JWT ${label}`)
  }
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Non-object JSON")
    }
    return parsed
  } catch {
    throw new JwtVerificationError("invalid_token", `Malformed JWT ${label} JSON`)
  }
}

function parseMaxAgeMs(cacheControlHeader, fallbackMs = DEFAULT_JWKS_CACHE_TTL_MS) {
  if (typeof cacheControlHeader !== "string") return fallbackMs
  const match = /(?:^|,)\s*max-age=(\d+)/i.exec(cacheControlHeader)
  if (!match) return fallbackMs
  const seconds = Number(match[1])
  if (!Number.isFinite(seconds) || seconds <= 0) return fallbackMs
  return Math.min(seconds * 1000, DEFAULT_JWKS_CACHE_TTL_MS)
}

function hasExpectedAudience(audClaim, expectedAudience) {
  if (!expectedAudience) return true
  if (typeof audClaim === "string") return audClaim === expectedAudience
  if (Array.isArray(audClaim)) return audClaim.includes(expectedAudience)
  return false
}

function createSupabaseJwtVerifier({
  env = {},
  jwksUrl,
  issuer,
  audience = "authenticated",
  fetchImpl = fetch,
  cacheStorage = globalThis.caches?.default || null,
  refetchCooldownMs = DEFAULT_REFETCH_COOLDOWN_MS,
  staleGraceMs = DEFAULT_JWKS_STALE_GRACE_MS,
  timeoutMs = DEFAULT_JWKS_TIMEOUT_MS,
  clockToleranceSeconds = 5,
  nowMs = () => Date.now()
} = {}) {
  const baseUrl = normalizeSupabaseBaseUrl(env.SUPABASE_URL)
  const resolvedJwksUrl = String(
    jwksUrl || env.SUPABASE_JWKS_URL || (baseUrl ? `${baseUrl}/auth/v1/.well-known/jwks.json` : "")
  ).trim()
  const resolvedIssuer = String(
    issuer || (baseUrl ? `${baseUrl}/auth/v1` : "")
  ).trim()
  const effectiveGraceMs = Math.max(0, Number(staleGraceMs) || 0)

  const isolateKeys = new Map()
  let lastFetchAtMs = 0
  let lastForcedRefetchAtMs = 0
  let lastJwksFetchFailed = false
  let cacheExpiresAtMs = 0
  let inFlightCacheInit = null
  let inFlightNetworkFetch = null

  async function importEcP256PublicKey(jwk) {
    if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.kid !== "string" || !jwk.kid) {
      return null
    }
    if (jwk.alg && jwk.alg !== "ES256") return null
    if (jwk.use && jwk.use !== "sig") return null
    if (Array.isArray(jwk.key_ops) && !jwk.key_ops.includes("verify")) return null
    if (typeof jwk.x !== "string" || typeof jwk.y !== "string") return null

    const subtle = globalThis.crypto?.subtle
    if (!subtle) {
      throw new Error("WebCrypto subtle API is required for JWT verification")
    }

    return subtle.importKey(
      "jwk",
      {
        kty: "EC",
        crv: "P-256",
        x: jwk.x,
        y: jwk.y,
        ext: true
      },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    )
  }

  async function loadKeysIntoIsolate(jwksPayload, remainingTtlMs, cachedAtMs = nowMs()) {
    const keys = Array.isArray(jwksPayload?.keys) ? jwksPayload.keys : []
    const nextMap = new Map()
    for (const jwk of keys) {
      const cryptoKey = await importEcP256PublicKey(jwk).catch(() => null)
      if (cryptoKey) {
        nextMap.set(jwk.kid, cryptoKey)
      }
    }
    if (nextMap.size === 0) {
      lastJwksFetchFailed = true
      throw new JwtVerificationError("jwks_unavailable", "No valid ES256 signing keys present in JWKS")
    }
    isolateKeys.clear()
    for (const [kid, key] of nextMap.entries()) {
      isolateKeys.set(kid, key)
    }
    const currentMs = nowMs()
    lastFetchAtMs = cachedAtMs
    lastJwksFetchFailed = false
    cacheExpiresAtMs = currentMs + Math.max(1, remainingTtlMs)
  }

  async function tryLoadFromPersistentCache() {
    if (!cacheStorage || typeof cacheStorage.match !== "function") {
      return false
    }
    try {
      const cached = await cacheStorage.match(resolvedJwksUrl)
      if (!cached || !cached.ok) return false
      const payload = await cached.json().catch(() => null)
      if (!payload || !Array.isArray(payload.keys)) return false

      const ttlMs = parseMaxAgeMs(cached.headers?.get?.("cache-control"))
      const cachedAtHeader = cached.headers?.get?.("x-sf-cached-at-ms")
      const dateHeader = cached.headers?.get?.("date")
      const parsedCachedAt = cachedAtHeader
        ? Number(cachedAtHeader)
        : (dateHeader ? Date.parse(dateHeader) : NaN)

      const currentMs = nowMs()
      let remainingTtlMs = ttlMs
      let fetchedAtMs = currentMs
      if (Number.isFinite(parsedCachedAt) && parsedCachedAt > 0) {
        const ageMs = currentMs - parsedCachedAt
        if (ageMs >= ttlMs) {
          return false
        }
        remainingTtlMs = Math.max(1, ttlMs - Math.max(0, ageMs))
        fetchedAtMs = parsedCachedAt
      }

      await loadKeysIntoIsolate(payload, remainingTtlMs, fetchedAtMs)
      return true
    } catch {
      return false
    }
  }

  async function fetchJwksFromNetwork() {
    if (!resolvedJwksUrl) {
      throw new JwtVerificationError("jwks_not_configured", "Supabase JWKS URL is not configured")
    }
    if (inFlightNetworkFetch) {
      return inFlightNetworkFetch
    }

    inFlightNetworkFetch = (async () => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), Math.max(500, timeoutMs))
      let response
      try {
        response = await fetchImpl(resolvedJwksUrl, {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: controller.signal
        })
      } catch {
        lastJwksFetchFailed = true
        throw new JwtVerificationError("jwks_unavailable", "Unable to fetch Supabase JWKS")
      } finally {
        clearTimeout(timer)
      }

      if (!response.ok) {
        lastJwksFetchFailed = true
        throw new JwtVerificationError("jwks_unavailable", "Supabase JWKS returned an error status")
      }

      const rawText = await response.text()
      let payload
      try {
        payload = JSON.parse(rawText)
      } catch {
        lastJwksFetchFailed = true
        throw new JwtVerificationError("jwks_unavailable", "Supabase JWKS returned invalid JSON")
      }

      const cacheControl = response.headers?.get?.("cache-control") || ""
      const ttlMs = Math.max(5000, parseMaxAgeMs(cacheControl))
      const currentMs = nowMs()
      await loadKeysIntoIsolate(payload, ttlMs, currentMs)

      if (cacheStorage && typeof cacheStorage.put === "function") {
        const edgeHeaders = new Headers({
          "Content-Type": "application/json",
          "Cache-Control": `public, max-age=${Math.max(10, Math.floor(ttlMs / 1000))}`,
          "X-SF-Cached-At-Ms": String(currentMs)
        })
        await cacheStorage.put(
          resolvedJwksUrl,
          new Response(rawText, { status: 200, headers: edgeHeaders })
        ).catch(() => {})
      }
    })().finally(() => {
      inFlightNetworkFetch = null
    })

    return inFlightNetworkFetch
  }

  async function initIsolateFromCacheOrNetwork() {
    if (!resolvedJwksUrl) {
      throw new JwtVerificationError("jwks_not_configured", "Supabase JWKS URL is not configured")
    }
    if (inFlightCacheInit) {
      return inFlightCacheInit
    }

    inFlightCacheInit = (async () => {
      const loadedFromCache = await tryLoadFromPersistentCache()
      if (loadedFromCache) return
      await fetchJwksFromNetwork()
    })().finally(() => {
      inFlightCacheInit = null
    })

    return inFlightCacheInit
  }

  async function resolveSigningKey(kid) {
    const currentMs = nowMs()
    const cachedKey = isolateKeys.get(kid)
    if (cachedKey && currentMs < cacheExpiresAtMs) {
      return cachedKey
    }

    if (isolateKeys.size === 0) {
      await initIsolateFromCacheOrNetwork()
      const loaded = isolateKeys.get(kid)
      if (loaded) return loaded
    }

    if (currentMs >= cacheExpiresAtMs) {
      // Never reuse persistent cache alone after expiry; attempt live network refresh and bound stale keys strictly.
      let refreshError = null
      try {
        await fetchJwksFromNetwork()
        const refreshed = isolateKeys.get(kid)
        if (refreshed) return refreshed
        throw new JwtVerificationError("unknown_key_id", "Token signing key ID was not found")
      } catch (error) {
        if (error instanceof JwtVerificationError && error.code === "unknown_key_id") {
          throw error
        }
        refreshError = error
      }

      if (cachedKey && currentMs <= cacheExpiresAtMs + effectiveGraceMs) {
        return cachedKey
      }

      throw refreshError instanceof JwtVerificationError
        ? refreshError
        : new JwtVerificationError("jwks_unavailable", "Unable to fetch Supabase JWKS")
    }

    // Known fresh cache did not contain kid -> forced network refresh (never reuse cache-only init).
    if (currentMs - lastForcedRefetchAtMs >= refetchCooldownMs) {
      lastForcedRefetchAtMs = currentMs
      await fetchJwksFromNetwork()
      const reloaded = isolateKeys.get(kid)
      if (reloaded) return reloaded
      throw new JwtVerificationError("unknown_key_id", "Token signing key ID was not found")
    }

    if (lastJwksFetchFailed) {
      throw new JwtVerificationError("jwks_unavailable", "Unable to fetch Supabase JWKS")
    }

    throw new JwtVerificationError("unknown_key_id", "Token signing key ID was not found")
  }

  return {
    getJwksUrl() {
      return resolvedJwksUrl
    },

    getIssuer() {
      return resolvedIssuer
    },

    async verifyAccessToken(token) {
      if (typeof token !== "string" || !token || token.length > 8192) {
        throw new JwtVerificationError("invalid_token", "Access token is missing or invalid")
      }

      const parts = token.split(".")
      if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
        throw new JwtVerificationError("invalid_token", "Access token must be a compact JWS")
      }

      const header = decodeBase64UrlJson(parts[0], "header")
      if (header.alg !== "ES256") {
        throw new JwtVerificationError("unsupported_algorithm", "Only ES256 signed tokens are accepted")
      }
      if (header.typ && String(header.typ).toUpperCase() !== "JWT") {
        throw new JwtVerificationError("invalid_token", "Unsupported token type")
      }
      if (Array.isArray(header.crit) && header.crit.length > 0) {
        throw new JwtVerificationError("invalid_token", "Unsupported critical JWT header extensions")
      }
      if (typeof header.kid !== "string" || !header.kid) {
        throw new JwtVerificationError("invalid_token", "Token key identifier is required")
      }

      const signatureBytes = fromBase64Url(parts[2])
      if (!signatureBytes || signatureBytes.byteLength !== 64) {
        throw new JwtVerificationError("invalid_token", "Invalid ES256 signature encoding")
      }

      const signingKey = await resolveSigningKey(header.kid)
      const signingInputBytes = new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
      const verified = await globalThis.crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        signingKey,
        signatureBytes,
        signingInputBytes
      )
      if (!verified) {
        throw new JwtVerificationError("invalid_signature", "Access token signature verification failed")
      }

      const claims = decodeBase64UrlJson(parts[1], "payload")
      if (!resolvedIssuer || claims.iss !== resolvedIssuer) {
        throw new JwtVerificationError("invalid_issuer", "Access token issuer mismatch")
      }
      if (!hasExpectedAudience(claims.aud, audience)) {
        throw new JwtVerificationError("invalid_audience", "Access token audience mismatch")
      }

      const nowSec = Math.floor(nowMs() / 1000)
      if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) {
        throw new JwtVerificationError("invalid_token", "Access token expiration claim is required")
      }
      if (claims.exp <= nowSec) {
        throw new JwtVerificationError("access_token_expired", "Access token has expired")
      }
      if (claims.nbf !== undefined) {
        if (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf)) {
          throw new JwtVerificationError("invalid_token", "Malformed nbf claim")
        }
        if (claims.nbf - clockToleranceSeconds > nowSec) {
          throw new JwtVerificationError("token_not_yet_valid", "Access token is not active yet")
        }
      }

      if (typeof claims.sub !== "string" || !UUID_REGEX.test(claims.sub)) {
        throw new JwtVerificationError("invalid_subject", "Access token subject must be a valid UUID")
      }
      if (typeof claims.session_id !== "string" || !UUID_REGEX.test(claims.session_id)) {
        throw new JwtVerificationError("invalid_token", "Access token session_id claim is required and must be a valid UUID")
      }

      return {
        sub: claims.sub,
        email: typeof claims.email === "string" ? claims.email.toLowerCase() : null,
        sessionId: claims.session_id,
        role: typeof claims.role === "string" ? claims.role : null,
        exp: claims.exp,
        iat: typeof claims.iat === "number" ? claims.iat : null,
        kid: header.kid,
        expiresAt: new Date(claims.exp * 1000).toISOString()
      }
    }
  }
}

module.exports = {
  DEFAULT_JWKS_STALE_GRACE_MS,
  JwtVerificationError,
  createSupabaseJwtVerifier
}
