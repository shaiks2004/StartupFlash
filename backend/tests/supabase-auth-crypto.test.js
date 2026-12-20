const assert = require("node:assert/strict")
const crypto = require("node:crypto")
const test = require("node:test")
const {
  decryptSecret,
  deriveSessionCsrfToken,
  encryptSecret,
  toBase64Url
} = require("../services/auth-crypto")
const {
  SupabaseAuthError,
  createSupabaseAuthClient
} = require("../services/supabase-auth.client")
const {
  JwtVerificationError,
  createSupabaseJwtVerifier
} = require("../services/supabase-jwt.service")

const ENCRYPTION_KEY = "test-aes-gcm-secret-key-at-least-32-chars!"
const TEST_SUPABASE_URL = "https://tjbsjybtpcbduwevgjlq.supabase.co"
const TEST_ISSUER = `${TEST_SUPABASE_URL}/auth/v1`
const TEST_JWKS_URL = `${TEST_ISSUER}/.well-known/jwks.json`

async function generateEs256JwkPair(kid) {
  const pair = await crypto.webcrypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  )
  const publicJwk = await crypto.webcrypto.subtle.exportKey("jwk", pair.publicKey)
  return {
    kid,
    privateKey: pair.privateKey,
    publicJwk: {
      ...publicJwk,
      kid,
      alg: "ES256",
      use: "sig",
      key_ops: ["verify"],
      ext: true
    }
  }
}

async function signJwtEs256({ header, payload, privateKey }) {
  const encodeJson = (obj) => toBase64Url(new TextEncoder().encode(JSON.stringify(obj)))
  const signingInput = `${encodeJson(header)}.${encodeJson(payload)}`
  const sig = new Uint8Array(
    await crypto.webcrypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privateKey,
      new TextEncoder().encode(signingInput)
    )
  )
  return `${signingInput}.${toBase64Url(sig)}`
}

test("AES-256-GCM token encryption round-trips, detects tampering, and enforces key length", async () => {
  const plaintext = "sb_refresh_token_secret_example_12345"
  const cipher = await encryptSecret(plaintext, ENCRYPTION_KEY)
  assert.match(cipher, /^v1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/)
  assert.equal(await decryptSecret(cipher, ENCRYPTION_KEY), plaintext)

  const flipped = `${cipher.slice(0, -2)}AA`
  await assert.rejects(() => decryptSecret(flipped, ENCRYPTION_KEY))
  await assert.rejects(() => decryptSecret(cipher, "different-secret-key-with-32-chars-minimum!"))
  await assert.rejects(() => encryptSecret(plaintext, "too-short"), RangeError)
})

test("ES256 JWKS verifier validates ECC P-256 JWTs, rejects HS256 downgrade & bad claims, and rotates keys", async () => {
  const key1 = await generateEs256JwkPair("kid-1")
  const key2 = await generateEs256JwkPair("kid-2")
  let activeJwks = { keys: [key1.publicJwk] }
  let jwksFetchCount = 0
  let clockMs = 1_750_000_000_000
  const cacheStore = new Map()
  const mockCacheStorage = {
    async match(key) {
      return cacheStore.get(String(key))?.clone() || undefined
    },
    async put(key, response) {
      cacheStore.set(String(key), response.clone())
    }
  }

  const verifier = createSupabaseJwtVerifier({
    env: { SUPABASE_URL: TEST_SUPABASE_URL },
    cacheStorage: mockCacheStorage,
    refetchCooldownMs: 30_000,
    nowMs: () => clockMs,
    fetchImpl: async (url) => {
      assert.equal(url, TEST_JWKS_URL)
      jwksFetchCount += 1
      return new Response(JSON.stringify(activeJwks), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=600"
        }
      })
    }
  })

  const nowSec = Math.floor(clockMs / 1000)
  const validJwt = await signJwtEs256({
    header: { alg: "ES256", typ: "JWT", kid: "kid-1" },
    payload: {
      iss: TEST_ISSUER,
      aud: "authenticated",
      sub: "11111111-1111-4111-8111-111111111111",
      session_id: "22222222-2222-4222-8222-222222222222",
      email: "Author@StartupFlash.in",
      role: "authenticated",
      iat: nowSec,
      exp: nowSec + 3600
    },
    privateKey: key1.privateKey
  })

  const verified = await verifier.verifyAccessToken(validJwt)
  assert.equal(verified.sub, "11111111-1111-4111-8111-111111111111")
  assert.equal(verified.email, "author@startupflash.in")
  assert.equal(verified.sessionId, "22222222-2222-4222-8222-222222222222")
  assert.equal(jwksFetchCount, 1)

  // Second verification uses isolate key cache with 0 extra JWKS fetches
  await verifier.verifyAccessToken(validJwt)
  assert.equal(jwksFetchCount, 1)

  // Reject HS256 downgrade attempt
  const hsHeader = toBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT", kid: "kid-1" })))
  const hsPayload = toBase64Url(new TextEncoder().encode(JSON.stringify({
    iss: TEST_ISSUER,
    aud: "authenticated",
    sub: "11111111-1111-4111-8111-111111111111",
    exp: nowSec + 3600
  })))
  await assert.rejects(
    () => verifier.verifyAccessToken(`${hsHeader}.${hsPayload}.${toBase64Url(new Uint8Array(64))}`),
    (err) => err instanceof JwtVerificationError && err.code === "unsupported_algorithm"
  )

  // Reject expired token
  const expiredJwt = await signJwtEs256({
    header: { alg: "ES256", typ: "JWT", kid: "kid-1" },
    payload: {
      iss: TEST_ISSUER,
      aud: "authenticated",
      sub: "11111111-1111-4111-8111-111111111111",
      exp: nowSec - 60
    },
    privateKey: key1.privateKey
  })
  await assert.rejects(
    () => verifier.verifyAccessToken(expiredJwt),
    (err) => err instanceof JwtVerificationError && err.code === "access_token_expired"
  )

  // Reject JWT missing session_id claim
  const missingSidJwt = await signJwtEs256({
    header: { alg: "ES256", typ: "JWT", kid: "kid-1" },
    payload: {
      iss: TEST_ISSUER,
      aud: "authenticated",
      sub: "11111111-1111-4111-8111-111111111111",
      exp: nowSec + 3600
    },
    privateKey: key1.privateKey
  })
  await assert.rejects(
    () => verifier.verifyAccessToken(missingSidJwt),
    (err) => err instanceof JwtVerificationError && err.code === "invalid_token"
  )

  // Reject JWT with malformed session_id claim
  const badSidJwt = await signJwtEs256({
    header: { alg: "ES256", typ: "JWT", kid: "kid-1" },
    payload: {
      iss: TEST_ISSUER,
      aud: "authenticated",
      sub: "11111111-1111-4111-8111-111111111111",
      session_id: "not-a-uuid",
      exp: nowSec + 3600
    },
    privateKey: key1.privateKey
  })
  await assert.rejects(
    () => verifier.verifyAccessToken(badSidJwt),
    (err) => err instanceof JwtVerificationError && err.code === "invalid_token"
  )

  // Key rotation: introduce standby+active kid-2 and advance clock past 30s cooldown
  activeJwks = { keys: [key1.publicJwk, key2.publicJwk] }
  clockMs += 31_000
  const rotatedJwt = await signJwtEs256({
    header: { alg: "ES256", typ: "JWT", kid: "kid-2" },
    payload: {
      iss: TEST_ISSUER,
      aud: "authenticated",
      sub: "11111111-1111-4111-8111-111111111111",
      session_id: "22222222-2222-4222-8222-222222222222",
      exp: Math.floor(clockMs / 1000) + 3600
    },
    privateKey: key2.privateKey
  })
  const rotatedVerified = await verifier.verifyAccessToken(rotatedJwt)
  assert.equal(rotatedVerified.kid, "kid-2")
  assert.equal(jwksFetchCount, 2)

  // Reject already-expired JWT even by 1 second (no tolerance extension on expired tokens)
  const oneSecondExpired = await signJwtEs256({
    header: { alg: "ES256", typ: "JWT", kid: "kid-2" },
    payload: {
      iss: TEST_ISSUER,
      aud: "authenticated",
      sub: "11111111-1111-4111-8111-111111111111",
      session_id: "22222222-2222-4222-8222-222222222222",
      exp: Math.floor(clockMs / 1000) - 1
    },
    privateKey: key2.privateKey
  })
  await assert.rejects(
    () => verifier.verifyAccessToken(oneSecondExpired),
    (err) => err instanceof JwtVerificationError && err.code === "access_token_expired"
  )

  // CSRF secret entropy check: reject missing, empty, or short secrets
  await assert.rejects(
    () => deriveSessionCsrfToken({ rawToken: "raw-token", sessionId: "sess-1", secret: "" }),
    RangeError
  )
  await assert.rejects(
    () => deriveSessionCsrfToken({ rawToken: "raw-token", sessionId: "sess-1", secret: "short" }),
    RangeError
  )
  const validCsrf = await deriveSessionCsrfToken({
    rawToken: "raw-token",
    sessionId: "sess-1",
    secret: "valid-csrf-hmac-secret-at-least-32-chars!"
  })
  assert.match(validCsrf, /^[0-9a-f]{64}$/)
})

test("Supabase auth HTTP client maps errors safely and enforces timeout without leaking keys", async () => {
  const secret = "super_secret_service_role_key_never_leak"
  const client = createSupabaseAuthClient({
    env: {
      SUPABASE_URL: TEST_SUPABASE_URL,
      SUPABASE_ANON_KEY: "anon-key",
      SUPABASE_SECRET_KEY: secret
    },
    timeoutMs: 600,
    fetchImpl: async (url, init) => {
      if (url.includes("grant_type=password")) {
        return new Response(JSON.stringify({ error: "invalid_grant", error_description: "Invalid login credentials" }), {
          status: 400
        })
      }
      if (url.endsWith("/admin/users")) {
        assert.equal(init.headers.apikey, secret)
        return new Response(JSON.stringify({ error_code: "email_exists", msg: "User already exists" }), {
          status: 422
        })
      }
      if (url.includes("grant_type=refresh_token")) {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => {
            const err = new Error("Aborted")
            err.name = "AbortError"
            reject(err)
          })
        })
      }
      return new Response(null, { status: 500 })
    }
  })

  await assert.rejects(
    () => client.signInWithPassword({ email: "a@b.com", password: "wrong" }),
    (err) => err instanceof SupabaseAuthError && err.category === "invalid_grant" && !err.message.includes(secret)
  )
  await assert.rejects(
    () => client.createAdminUser({ email: "dup@b.com", password: "Password1234!" }),
    (err) => err instanceof SupabaseAuthError && err.category === "conflict" && err.code === "email_exists"
  )
  await assert.rejects(
    () => client.refreshSession({ refreshToken: "rt-123" }),
    (err) => err instanceof SupabaseAuthError && err.category === "timeout" && err.retryable === true
  )
})

test("ES256 JWKS verifier distinguishes unknown_key_id (401) from forced-refresh failure (jwks_unavailable / 503)", async () => {
  const key1 = await generateEs256JwkPair("kid-known-1")
  const keyUnknown = await generateEs256JwkPair("kid-missing-9")
  let failJwks = false
  let clockMs = 1_750_000_000_000
  const verifier = createSupabaseJwtVerifier({
    env: { SUPABASE_URL: TEST_SUPABASE_URL },
    cacheStorage: null,
    refetchCooldownMs: 30_000,
    nowMs: () => clockMs,
    fetchImpl: async () => {
      if (failJwks) {
        return new Response(null, { status: 503 })
      }
      return new Response(JSON.stringify({ keys: [key1.publicJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=600" }
      })
    }
  })

  const nowSec = Math.floor(clockMs / 1000)
  const makeJwt = (pair) => signJwtEs256({
    header: { alg: "ES256", typ: "JWT", kid: pair.kid },
    payload: {
      iss: TEST_ISSUER,
      aud: "authenticated",
      sub: "11111111-1111-4111-8111-111111111111",
      session_id: "22222222-2222-4222-8222-222222222222",
      iat: nowSec,
      exp: nowSec + 3600
    },
    privateKey: pair.privateKey
  })

  // Warm isolate cache with key1
  await verifier.verifyAccessToken(await makeJwt(key1))

  // Healthy JWKS response missing kid-missing-9 => unknown_key_id (401)
  await assert.rejects(
    async () => verifier.verifyAccessToken(await makeJwt(keyUnknown)),
    (err) => err instanceof JwtVerificationError && err.code === "unknown_key_id" && err.status === 401
  )

  // Advance past cooldown and fail forced JWKS refresh => jwks_unavailable (not masked as unknown_key_id)
  clockMs += 31_000
  failJwks = true
  await assert.rejects(
    async () => verifier.verifyAccessToken(await makeJwt(keyUnknown)),
    (err) => err instanceof JwtVerificationError && err.code === "jwks_unavailable"
  )
  // Within cooldown right after JWKS failure, missing kid still reports jwks_unavailable
  await assert.rejects(
    async () => verifier.verifyAccessToken(await makeJwt(keyUnknown)),
    (err) => err instanceof JwtVerificationError && err.code === "jwks_unavailable"
  )
})

test("ES256 JWKS bounded grace window, stale persistent cache rejection, concurrent refresh dedupe, and key removal", async () => {
  const key1 = await generateEs256JwkPair("kid-grace-1")
  const key2 = await generateEs256JwkPair("kid-grace-2")
  const untrustedKey = await generateEs256JwkPair("kid-untrusted-99")
  let activeKeys = [key1.publicJwk]
  let failNetwork = false
  let networkFetchCount = 0
  let clockMs = 1_750_000_000_000
  const persistentStore = new Map()
  const persistentCache = {
    async match(key) {
      return persistentStore.get(String(key))?.clone() || undefined
    },
    async put(key, response) {
      persistentStore.set(String(key), response.clone())
    }
  }

  const nowSec = () => Math.floor(clockMs / 1000)
  const makeJwt = (pair, expOffset = 7200) => signJwtEs256({
    header: { alg: "ES256", typ: "JWT", kid: pair.kid },
    payload: {
      iss: TEST_ISSUER,
      aud: "authenticated",
      sub: "11111111-1111-4111-8111-111111111111",
      session_id: "22222222-2222-4222-8222-222222222222",
      iat: nowSec(),
      exp: nowSec() + expOffset
    },
    privateKey: pair.privateKey
  })

  const verifier = createSupabaseJwtVerifier({
    env: { SUPABASE_URL: TEST_SUPABASE_URL },
    cacheStorage: persistentCache,
    staleGraceMs: 120_000, // 2-minute bounded grace
    refetchCooldownMs: 30_000,
    nowMs: () => clockMs,
    fetchImpl: async () => {
      networkFetchCount += 1
      await new Promise((r) => setTimeout(r, 15))
      if (failNetwork) {
        return new Response(null, { status: 503 })
      }
      return new Response(JSON.stringify({ keys: activeKeys }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=60"
        }
      })
    }
  })

  const jwt1 = await makeJwt(key1)

  // 1. Cold start concurrent verifications collapse into 1 network fetch & cache in persistent storage
  const coldResults = await Promise.all(Array.from({ length: 5 }, () => verifier.verifyAccessToken(jwt1)))
  assert.equal(coldResults.length, 5)
  assert.equal(networkFetchCount, 1)

  // Fresh cache hit does 0 extra fetches
  await verifier.verifyAccessToken(jwt1)
  assert.equal(networkFetchCount, 1)

  // 2. Expired JWKS (past max-age=60s) forces network refresh even if persistent cache still holds entry
  clockMs += 61_000
  failNetwork = true
  // Failed refresh INSIDE bounded 120s grace period (61s <= 60s + 120s) still verifies known key1
  const verifiedInGrace = await verifier.verifyAccessToken(jwt1)
  assert.equal(verifiedInGrace.kid, key1.kid)
  assert.equal(networkFetchCount, 2)

  // 3. Concurrent expired verifications during recovery trigger single network fetch (no duplicate requests)
  failNetwork = false
  activeKeys = [key1.publicJwk, key2.publicJwk]
  const countBeforeConcurrent = networkFetchCount
  await Promise.all([
    verifier.verifyAccessToken(jwt1),
    verifier.verifyAccessToken(await makeJwt(key2)),
    verifier.verifyAccessToken(jwt1)
  ])
  assert.equal(networkFetchCount - countBeforeConcurrent, 1)

  // 4. Advance past TTL (60s) + full staleGraceMs (120s) with failed refresh -> MUST fail closed (jwks_unavailable)
  clockMs += 190_000
  failNetwork = true
  await assert.rejects(
    async () => verifier.verifyAccessToken(await makeJwt(key2)),
    (err) => err instanceof JwtVerificationError && err.code === "jwks_unavailable"
  )

  // 5. Recover JWKS with key1 rotated out ([key2] only): key1 is now unknown_key_id (401), key2 succeeds
  failNetwork = false
  activeKeys = [key2.publicJwk]
  assert.equal((await verifier.verifyAccessToken(await makeJwt(key2))).kid, key2.kid)
  await assert.rejects(
    async () => verifier.verifyAccessToken(await makeJwt(key1)),
    (err) => err instanceof JwtVerificationError && err.code === "unknown_key_id" && err.status === 401
  )

  // 6. Untrusted key never present in JWKS is rejected even after forced refresh
  clockMs += 31_000
  await assert.rejects(
    async () => verifier.verifyAccessToken(await makeJwt(untrustedKey)),
    (err) => err instanceof JwtVerificationError && err.code === "unknown_key_id" && err.status === 401
  )

  // 7. New isolate seeing ONLY an expired entry in persistentCache ignores stale cache & fetches live network;
  //    if another concurrent call needs an unknown kid (forced refresh), it never reuses cache-only init!
  clockMs += 1_000_000 // guarantees persistentStore entry age > 60s
  networkFetchCount = 0
  activeKeys = [key2.publicJwk]
  const verifier2 = createSupabaseJwtVerifier({
    env: { SUPABASE_URL: TEST_SUPABASE_URL },
    cacheStorage: persistentCache,
    staleGraceMs: 120_000,
    refetchCooldownMs: 30_000,
    nowMs: () => clockMs,
    fetchImpl: async () => {
      networkFetchCount += 1
      await new Promise((r) => setTimeout(r, 10))
      return new Response(JSON.stringify({ keys: [key2.publicJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" }
      })
    }
  })
  const v2Res = await verifier2.verifyAccessToken(await makeJwt(key2))
  assert.equal(v2Res.kid, key2.kid)
  assert.equal(networkFetchCount, 1)

  // Forced refresh check when persistent cache holds fresh key1 ONLY, concurrent cold load for key1 + key2
  const cacheOnlyMap = new Map()
  cacheOnlyMap.set(TEST_JWKS_URL, new Response(JSON.stringify({ keys: [key1.publicJwk] }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=600",
      "X-SF-Cached-At-Ms": String(clockMs)
    }
  }))
  let v3NetworkFetches = 0
  const verifier3 = createSupabaseJwtVerifier({
    env: { SUPABASE_URL: TEST_SUPABASE_URL },
    cacheStorage: {
      async match(k) { return cacheOnlyMap.get(String(k))?.clone() || undefined },
      async put(k, r) { cacheOnlyMap.set(String(k), r.clone()) }
    },
    nowMs: () => clockMs,
    fetchImpl: async () => {
      v3NetworkFetches += 1
      return new Response(JSON.stringify({ keys: [key1.publicJwk, key2.publicJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=600" }
      })
    }
  })
  const [rK1, rK2] = await Promise.all([
    verifier3.verifyAccessToken(await makeJwt(key1)),
    verifier3.verifyAccessToken(await makeJwt(key2))
  ])
  assert.equal(rK1.kid, key1.kid)
  assert.equal(rK2.kid, key2.kid)
  assert.equal(v3NetworkFetches, 1)
})
