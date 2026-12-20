const assert = require("node:assert/strict")
const http = require("node:http")
const { Readable } = require("node:stream")
const test = require("node:test")
const express = require("express")
const {
  FIND_MEDIA_BY_ATTACHMENT_ID_SQL,
  FIND_MEDIA_BY_RELATIVE_PATH_SQL,
  createMediaRepository
} = require("../repositories/media.repository")
const { createMediaRouter } = require("../routes/media.routes")
const {
  MediaRequestError,
  createLocalManifestReader,
  createTigrisMediaClient,
  createTigrisMediaService,
  getLocalUploadManifestPath,
  parseVariantOptions,
  validateRelativeMediaPath
} = require("../services/tigris-media.service")
const {
  buildDerivedStorageKey,
  computeTargetWidths,
  generateVariantsFromBuffer,
  processMediaAsset
} = require("../services/media-variants.service")
const { parseRange, safeErrorDetails } = require("../controllers/media.controller")
const {
  buildMediaCacheKey,
  createWorkerFetchHandler,
  invalidateMediaCacheEntry
} = require("../services/media-cache")

const logger = { error() {} }

async function startTestServer(service) {
  const app = express()
  app.use("/api/v1/media", createMediaRouter(service, logger))
  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}/api/v1/media`
  }
}

test("validates relative media paths and rejects traversal or URL syntax", () => {
  assert.equal(validateRelativeMediaPath("2025/12/image.jpg"), "2025/12/image.jpg")
  for (const value of [
    "",
    "/2025/12/image.jpg",
    "../image.jpg",
    "2025/../image.jpg",
    "2025\\12\\image.jpg",
    "2025/12/image.jpg?raw=1",
    "2025/12/image.jpg#fragment"
  ]) {
    assert.throws(() => validateRelativeMediaPath(value), MediaRequestError)
  }
})

test("only permits the configured Tigris bucket and endpoint", () => {
  const env = {
    TIGRIS_BUCKET_NAME: "startupflash-media",
    TIGRIS_ACCESS_KEY_ID: "not-a-real-key",
    TIGRIS_SECRET_ACCESS_KEY: "not-a-real-secret",
    TIGRIS_ENDPOINT: "https://t3.storage.dev",
    TIGRIS_REGION: "auto"
  }
  assert.throws(
    () => createTigrisMediaClient({ ...env, TIGRIS_BUCKET_NAME: "other-bucket" }),
    (error) => error instanceof MediaRequestError
      && !error.message.includes(env.TIGRIS_ACCESS_KEY_ID)
      && !error.message.includes(env.TIGRIS_SECRET_ACCESS_KEY)
  )
})

test("uses an injected manifest without reading the local filesystem", async () => {
  let filesystemRead = false
  const service = createTigrisMediaService({
    async findByAttachmentId() {
      return {
        legacy_wp_attachment_id: "11",
        original_relative_path: "2023/03/site-logo.svg",
        storage_key: "wordpress/uploads/2023/03/site-logo.svg",
        mime_type: "image/svg+xml",
        file_size_bytes: "5127"
      }
    }
  }, {
    manifest: {
      uploaded: [{
        source_type: "attachment",
        attachment_id: "11",
        relative_path: "2023/03/site-logo.svg",
        key: "wordpress/uploads/2023/03/site-logo.svg",
        status: "uploaded_verified"
      }]
    },
    readFile: async () => {
      filesystemRead = true
      throw new Error("The filesystem must not be read")
    }
  })

  const result = await service.resolveAttachment("11")
  assert.equal(result.key, "wordpress/uploads/2023/03/site-logo.svg")
  assert.equal(filesystemRead, false)
})

test("loads a local manifest in Node.js when no manifest is injected", async () => {
  const manifestPath = getLocalUploadManifestPath(__dirname)
  const readManifest = createLocalManifestReader({ manifestPath })
  const manifest = await readManifest()
  assert.ok(Array.isArray(manifest.uploaded))
})

test("requires an injected manifest when a local module path is unavailable", () => {
  assert.throws(
    () => getLocalUploadManifestPath(null),
    /manifest must be injected when local filesystem paths are unavailable/
  )
})

test("retains manifest validation for injected manifests", async () => {
  const service = createTigrisMediaService({
    async findByAttachmentId() {
      return {
        legacy_wp_attachment_id: "11",
        original_relative_path: "2023/03/site-logo.svg",
        storage_key: "wordpress/uploads/2023/03/site-logo.svg"
      }
    }
  }, { manifest: null })

  await assert.rejects(service.resolveAttachment("11"), /Tigris upload manifest is invalid/)
})

test("media repository restricts lookups to verified Tigris upload keys", async () => {
  const calls = []
  const repository = createMediaRepository({
    getPool: () => ({
      async query(text, values) {
        calls.push({ text, values })
        return { rows: [] }
      }
    })
  })

  await repository.findByAttachmentId("11")
  await repository.findByRelativePath("2023/03/site-logo.svg")
  assert.match(FIND_MEDIA_BY_ATTACHMENT_ID_SQL, /storage_provider = 'tigris'/)
  assert.match(FIND_MEDIA_BY_ATTACHMENT_ID_SQL, /storage_key LIKE 'wordpress\/uploads\/%'/)
  assert.match(FIND_MEDIA_BY_RELATIVE_PATH_SQL, /wp_attachment_metadata_decoded/)
  assert.deepEqual(calls.map((call) => call.values), [["11"], ["2023/03/site-logo.svg"]])
})

test("resolves derivative references to their uploaded attachment original", async () => {
  const service = createTigrisMediaService({
    async findByRelativePath() {
      return {
        legacy_wp_attachment_id: "11",
        storage_key: "wordpress/uploads/2023/03/site-logo.svg",
        original_relative_path: "2023/03/site-logo.svg",
        mime_type: "image/svg+xml",
        file_size_bytes: "5127",
        is_derivative: true
      }
    }
  })
  const result = await service.resolvePath("2023/03/site-logo-150x150.svg")
  assert.equal(result.key, "wordpress/uploads/2023/03/site-logo.svg")
  assert.equal(result.isDerivative, true)
})

test("resolves attachment IDs only when source identity and key match the verified manifest", async () => {
  const service = createTigrisMediaService({
    async findByAttachmentId() {
      return {
        legacy_wp_attachment_id: "11",
        original_relative_path: "2023/03/site-logo.svg",
        storage_key: "wordpress/uploads/2023/03/site-logo.svg",
        mime_type: "image/svg+xml",
        file_size_bytes: "5127"
      }
    }
  })
  const result = await service.resolveAttachment("11")
  assert.equal(result.key, "wordpress/uploads/2023/03/site-logo.svg")
  assert.equal(result.fileSize, "5127")
})

test("does not resolve a Tigris database row absent from the verified manifest", async () => {
  const service = createTigrisMediaService({
    async findByAttachmentId() {
      return {
        legacy_wp_attachment_id: "999999",
        original_relative_path: "2026/01/unverified.jpg",
        storage_key: "wordpress/uploads/2026/01/unverified.jpg",
        mime_type: "image/jpeg",
        file_size_bytes: "10"
      }
    }
  })
  await assert.rejects(
    service.resolveAttachment("999999"),
    (error) => error instanceof MediaRequestError && error.status === 404
  )
})

test("resolves loose inline images only from verified upload manifest entries", async () => {
  const service = createTigrisMediaService({
    async findByRelativePath() {
      return null
    }
  })
  const result = await service.resolvePath(
    "2026/01/image001NWOV.jpg"
  )
  assert.equal(result.key, "wordpress/inline/2026/01/image001NWOV.jpg")
  assert.equal(result.mimeType, "image/jpeg")
})

test("validates single byte ranges and rejects malformed or unsatisfiable values", () => {
  assert.equal(parseRange("bytes=2-5", 10), "bytes=2-5")
  assert.equal(parseRange("bytes=8-", 10), "bytes=8-9")
  assert.equal(parseRange("bytes=-3", 10), "bytes=7-9")
  assert.equal(parseRange(undefined, 10), null)
  assert.throws(() => parseRange("bytes=1-2,4-5", 10), MediaRequestError)
  assert.throws(() => parseRange("bytes=10-", 10), MediaRequestError)
})

test("media route streams image bytes with safe cache and MIME headers", async (t) => {
  const service = {
    async resolveAttachment(id) {
      assert.equal(id, "11")
      return { fileSize: 3 }
    },
    async openObject(_media, options) {
      assert.equal(options.range, "bytes=0-2")
      return {
        status: 206,
        eTag: '"image-hash"',
        mimeType: "image/png",
        contentLength: 3,
        contentRange: "bytes 0-2/3",
        body: Readable.from([Buffer.from("img")])
      }
    }
  }
  const { server, baseUrl } = await startTestServer(service)
  t.after(() => server.close())

  const response = await fetch(`${baseUrl}/attachments/11`, {
    headers: { Range: "bytes=0-2" }
  })
  assert.equal(response.status, 206)
  assert.equal(response.headers.get("content-type"), "image/png")
  assert.equal(response.headers.get("x-content-type-options"), "nosniff")
  assert.match(response.headers.get("cache-control"), /max-age=86400/)
  assert.equal(await response.text(), "img")
})

test("media route rejects unknown attachment IDs without requesting storage", async (t) => {
  const service = {
    async resolveAttachment() {
      throw new MediaRequestError(404, "media_not_found", "Image not found")
    },
    async openObject() {
      assert.fail("Storage must not be accessed for missing media")
    }
  }
  const { server, baseUrl } = await startTestServer(service)
  t.after(() => server.close())

  const response = await fetch(`${baseUrl}/attachments/999`)
  assert.equal(response.status, 404)
  assert.deepEqual(await response.json(), {
    error: { code: "media_not_found", message: "Image not found" }
  })
})

test("logs safe diagnostic error metadata without exposing credentials or signed URLs", async (t) => {
  const logged = []
  const failingService = {
    async resolveAttachment() {
      return { fileSize: 100 }
    },
    async openObject() {
      const cause = new Error("Authorization: Bearer secret-token-123 at https://t3.storage.dev/bucket/key?X-Amz-Signature=deadbeef&X-Amz-Credential=AKIAEXAMPLE")
      cause.name = "FetchError"
      const error = new TypeError("Signature=supersecret Credential=AKIASECRET failed")
      error.code = "S3_CLIENT_ERR"
      error.status = 500
      error.$metadata = { httpStatusCode: 403, requestId: "req-abc-123" }
      error.cause = cause
      throw error
    }
  }
  const app = express()
  app.use("/api/v1/media", createMediaRouter(failingService, {
    error(message, details) {
      logged.push({ message, details })
    }
  }))
  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => server.close())

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/media/attachments/4344`)
  assert.equal(response.status, 502)
  assert.deepEqual(await response.json(), {
    error: { code: "media_unavailable", message: "Image delivery is temporarily unavailable" }
  })
  assert.equal(logged.length, 1)
  assert.equal(logged[0].message, "Media request failed")
  const details = logged[0].details
  assert.equal(details.name, "TypeError")
  assert.equal(details.code, "S3_CLIENT_ERR")
  assert.equal(details.status, 500)
  assert.equal(details.awsHttpStatus, 403)
  assert.equal(details.awsRequestId, "req-abc-123")
  assert.equal(details.causeName, "FetchError")
  assert.ok(!details.message.includes("supersecret"))
  assert.ok(!details.message.includes("AKIASECRET"))
  assert.ok(!details.causeMessage.includes("secret-token-123"))
  assert.ok(!details.causeMessage.includes("deadbeef"))
  assert.ok(!details.causeMessage.includes("AKIAEXAMPLE"))

  const fallback = safeErrorDetails({})
  assert.equal(fallback.name, "Error")
  assert.equal(fallback.code, "UNKNOWN")
})

test("streams Web ReadableStream media bodies cleanly", async (t) => {
  const bytes = new Uint8Array([1, 2, 3, 4])
  const service = {
    async resolveAttachment() {
      return { fileSize: 4 }
    },
    async openObject() {
      return {
        status: 200,
        eTag: '"web-stream"',
        mimeType: "image/webp",
        contentLength: 4,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes)
            controller.close()
          }
        })
      }
    }
  }
  const { server, baseUrl } = await startTestServer(service)
  t.after(() => server.close())

  const response = await fetch(`${baseUrl}/attachments/4344`)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("content-type"), "image/webp")
  assert.equal(response.headers.get("content-length"), "4")
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes)
})

test("accepts injected S3 client classes for Worker compatibility", async () => {
  const calls = []
  class FakeS3Client {
    constructor(config) {
      calls.push({ type: "client", region: config.region, endpoint: config.endpoint })
    }
    async send(command) {
      calls.push({ type: command.kind, input: command.input })
      if (command.kind === "head") {
        return { ContentType: "image/webp", ETag: '"etag-1"', ContentLength: 5 }
      }
      return { ContentType: "image/webp", ETag: '"etag-1"', ContentLength: 5, Body: "stream" }
    }
  }
  class FakeHeadCommand {
    constructor(input) {
      this.kind = "head"
      this.input = input
    }
  }
  class FakeGetCommand {
    constructor(input) {
      this.kind = "get"
      this.input = input
    }
  }
  const service = createTigrisMediaService({
    async findByAttachmentId() {
      return {
        legacy_wp_attachment_id: "4344",
        original_relative_path: "2026/12/19422.webp",
        storage_key: "wordpress/uploads/2026/12/19422.webp",
        mime_type: "image/webp",
        file_size_bytes: "5"
      }
    }
  }, {
    env: {
      TIGRIS_BUCKET_NAME: "startupflash-media",
      TIGRIS_ACCESS_KEY_ID: "not-a-real-key",
      TIGRIS_SECRET_ACCESS_KEY: "not-a-real-secret",
      TIGRIS_ENDPOINT: "https://t3.storage.dev",
      TIGRIS_REGION: "auto"
    },
    manifest: {
      uploaded: [{
        source_type: "attachment",
        attachment_id: 4344,
        relative_path: "2026/12/19422.webp",
        key: "wordpress/uploads/2026/12/19422.webp",
        status: "uploaded_verified"
      }]
    },
    s3: {
      S3Client: FakeS3Client,
      HeadObjectCommand: FakeHeadCommand,
      GetObjectCommand: FakeGetCommand
    }
  })

  const media = await service.resolveAttachment("4344")
  const opened = await service.openObject(media)
  assert.equal(opened.status, 200)
  assert.equal(opened.mimeType, "image/webp")
  assert.equal(calls.length, 2)
  assert.equal(calls[0].type, "client")
  assert.equal(calls[1].type, "get")

  const headOnly = await service.openObject(media, { headOnly: true })
  assert.equal(headOnly.status, 200)
  assert.equal(calls.length, 3)
  assert.equal(calls[2].type, "head")
})

test("openObject validates GetObject MIME type, cancels invalid streams, and handles S3 304", async () => {
  let cancelled = false
  let s3Calls = 0
  class MockS3Client {
    async send(command) {
      s3Calls += 1
      if (command.input.Key.endsWith("bad.webp")) {
        return {
          ContentType: "text/html",
          ContentLength: 10,
          Body: {
            async cancel() {
              cancelled = true
            }
          }
        }
      }
      if (command.input.IfNoneMatch === '"etag-304"') {
        const error = new Error("Not Modified")
        error.$metadata = { httpStatusCode: 304 }
        throw error
      }
      return {
        ContentType: "image/webp",
        ContentLength: 5,
        ETag: '"etag-304"',
        Body: "stream"
      }
    }
  }
  class MockGetCommand {
    constructor(input) {
      this.input = input
    }
  }

  const service = createTigrisMediaService({
    async findByAttachmentId() {
      return null
    }
  }, {
    env: {
      TIGRIS_BUCKET_NAME: "startupflash-media",
      TIGRIS_ACCESS_KEY_ID: "not-a-real-key",
      TIGRIS_SECRET_ACCESS_KEY: "not-a-real-secret",
      TIGRIS_ENDPOINT: "https://t3.storage.dev",
      TIGRIS_REGION: "auto"
    },
    manifest: { uploaded: [] },
    s3: {
      S3Client: MockS3Client,
      GetObjectCommand: MockGetCommand
    }
  })

  await assert.rejects(
    service.openObject({
      key: "wordpress/uploads/2026/12/bad.webp",
      mimeType: "image/webp",
      fileSize: 10
    }),
    (error) => error instanceof MediaRequestError && error.status === 404
  )
  assert.equal(cancelled, true)

  const conditional = await service.openObject({
    key: "wordpress/uploads/2026/12/19422.webp",
    mimeType: "image/webp",
    fileSize: 5
  }, { ifNoneMatch: '"etag-304"' })
  assert.equal(conditional.status, 304)
  assert.equal(conditional.body, null)
  assert.equal(s3Calls, 2)
})

function createMemoryCache() {
  const store = new Map()
  return {
    store,
    async match(request) {
      const hit = store.get(request.url)
      return hit
        ? new Response(hit.buf, { status: hit.status, headers: hit.headers })
        : undefined
    },
    async put(request, response) {
      const buf = await response.arrayBuffer()
      store.set(request.url, {
        status: response.status,
        headers: new Headers(response.headers),
        buf
      })
    },
    async delete(request) {
      return store.delete(request.url)
    }
  }
}

test("media cache keys isolate routes, variants, and cache versions", () => {
  const k1 = buildMediaCacheKey("https://api.startupflash.in/api/v1/media/attachments/4344")
  const k2 = buildMediaCacheKey("https://api.startupflash.in/api/v1/media/attachments/4344?w=400")
  const k3 = buildMediaCacheKey("https://api.startupflash.in/api/v1/media/by-path?path=a.jpg")
  const k4 = buildMediaCacheKey("https://api.startupflash.in/api/v1/media/by-path?path=b.jpg")
  const k5 = buildMediaCacheKey("https://api.startupflash.in/api/v1/media/attachments/4344?b=2&a=1")
  const k6 = buildMediaCacheKey("https://api.startupflash.in/api/v1/media/attachments/4344?a=1&b=2")
  const k7 = buildMediaCacheKey("https://api.startupflash.in/api/v1/media/attachments/4344", "v2")

  assert.notEqual(k1, k2)
  assert.notEqual(k3, k4)
  assert.equal(k5, k6)
  assert.notEqual(k1, k7)
})

test("Worker cache layer caches validated images, isolates errors, preserves CORS/Range/304, and supports invalidation", async () => {
  const cache = createMemoryCache()
  let upstreamCalls = 0
  let currentBody = "img-v1"
  let currentEtag = '"etag-v1"'
  let nextStatus = 200

  const fetchHandler = createWorkerFetchHandler({
    env: { CORS_ORIGIN: "https://startupflash.in", MEDIA_CACHE_VERSION: "v1" },
    getCache: () => cache,
    nodeHandler: {
      async fetch(request) {
        upstreamCalls += 1
        const origin = request.headers.get("origin")
        if (origin && origin !== "https://startupflash.in") {
          return new Response(JSON.stringify({ error: "Invalid request" }), { status: 403 })
        }
        if (nextStatus !== 200) {
          const status = nextStatus
          nextStatus = 200
          return new Response(JSON.stringify({ error: { code: "media_unavailable" } }), {
            status,
            headers: { "content-type": "application/json" }
          })
        }
        if (request.headers.has("range")) {
          return new Response(currentBody.slice(0, 3), {
            status: 206,
            headers: {
              "content-type": "image/webp",
              "content-range": `bytes 0-2/${currentBody.length}`,
              etag: currentEtag
            }
          })
        }
        return new Response(currentBody, {
          status: 200,
          headers: {
            "content-type": "image/webp",
            "cache-control": "public, max-age=86400, stale-while-revalidate=604800",
            etag: currentEtag,
            vary: "Origin",
            ...(origin ? { "access-control-allow-origin": origin } : {})
          }
        })
      }
    }
  })

  // Failed response must never be cached.
  nextStatus = 502
  const failRes = await fetchHandler(new Request("https://api.startupflash.in/api/v1/media/attachments/3879"))
  assert.equal(failRes.status, 502)
  assert.equal(cache.store.size, 0)

  // Concurrent cache misses recover cleanly and populate cache.
  const [c1, c2] = await Promise.all([
    fetchHandler(new Request("https://api.startupflash.in/api/v1/media/attachments/3879")),
    fetchHandler(new Request("https://api.startupflash.in/api/v1/media/attachments/3879"))
  ])
  assert.equal(c1.status, 200)
  assert.equal(c2.status, 200)
  assert.equal(await c1.text(), "img-v1")
  assert.equal(await c2.text(), "img-v1")

  // Cache hit avoids upstream, works with CORS origin even if populated without Origin.
  const callsBeforeHit = upstreamCalls
  const hitRes = await fetchHandler(new Request("https://api.startupflash.in/api/v1/media/attachments/3879", {
    headers: { Origin: "https://startupflash.in" }
  }))
  assert.equal(hitRes.status, 200)
  assert.equal(hitRes.headers.get("cf-cache-status"), "HIT")
  assert.equal(hitRes.headers.get("access-control-allow-origin"), "https://startupflash.in")
  assert.equal(hitRes.headers.get("vary"), "Origin")
  assert.equal(upstreamCalls, callsBeforeHit)

  // Conditional 304 on cache HIT avoids upstream.
  const res304 = await fetchHandler(new Request("https://api.startupflash.in/api/v1/media/attachments/3879", {
    headers: { "If-None-Match": '"etag-v1"' }
  }))
  assert.equal(res304.status, 304)
  assert.equal(res304.headers.get("cf-cache-status"), "HIT")
  assert.equal(upstreamCalls, callsBeforeHit)

  // Disallowed origin still rejected.
  const badOrigin = await fetchHandler(new Request("https://api.startupflash.in/api/v1/media/attachments/3879", {
    headers: { Origin: "https://evil.example" }
  }))
  assert.equal(badOrigin.status, 403)

  // Range request bypasses cache without overwriting full object.
  const rangeRes = await fetchHandler(new Request("https://api.startupflash.in/api/v1/media/attachments/3879", {
    headers: { Range: "bytes=0-2" }
  }))
  assert.equal(rangeRes.status, 206)
  assert.equal(rangeRes.headers.get("cf-cache-status"), "BYPASS")
  assert.equal(await rangeRes.text(), "img")

  // Image replacement + invalidation serves updated asset.
  currentBody = "img-v2-updated"
  currentEtag = '"etag-v2"'
  const purged = await invalidateMediaCacheEntry(
    cache,
    "https://api.startupflash.in/api/v1/media/attachments/3879",
    "v1"
  )
  assert.equal(purged, true)
  const replaced = await fetchHandler(new Request("https://api.startupflash.in/api/v1/media/attachments/3879"))
  assert.equal(replaced.status, 200)
  assert.equal(replaced.headers.get("cf-cache-status"), "MISS")
  assert.equal(replaced.headers.get("etag"), '"etag-v2"')
  assert.equal(await replaced.text(), "img-v2-updated")
})

test("parseVariantOptions validates supported widths, formats, and versions", () => {
  assert.equal(parseVariantOptions({}), null)
  assert.deepEqual(parseVariantOptions({ w: "320" }), {
    width: 320,
    format: "webp",
    version: null
  })
  assert.deepEqual(parseVariantOptions({ w: "1440", fmt: "AVIF", v: "abc12345" }), {
    width: 1440,
    format: "avif",
    version: "abc12345"
  })
  assert.throws(() => parseVariantOptions({ w: "500" }), (e) => e.status === 400 && e.code === "invalid_media_variant")
  assert.throws(() => parseVariantOptions({ fmt: "webp" }), (e) => e.status === 400 && e.code === "invalid_media_variant")
  assert.throws(() => parseVariantOptions({ w: "320", fmt: "png" }), (e) => e.status === 400 && e.code === "invalid_media_variant")
  assert.throws(() => parseVariantOptions({ v: "../bad" }), (e) => e.status === 400 && e.code === "invalid_media_variant")
})

test("resolveAttachment serves verified derived variants and falls back safely to originals", async () => {
  const repository = {
    async findByAttachmentId(id) {
      if (id !== "3879") return null
      return {
        id: "media-3879",
        legacy_wp_attachment_id: "3879",
        original_relative_path: "2026/05/test.png",
        storage_provider: "tigris",
        storage_key: "wordpress/uploads/2026/05/test.png",
        mime_type: "image/png",
        file_size_bytes: "3025751"
      }
    },
    async findVariantByAttachmentId(id, width, format) {
      if (id === "3879" && width === 320 && format === "webp") {
        return {
          media_id: "media-3879",
          source_type: "attachment",
          original_relative_path: "2026/05/test.png",
          width: 320,
          height: 213,
          format: "webp",
          variant_storage_key: "derived/attachments/3879/v1/320w.webp",
          variant_mime_type: "image/webp",
          variant_file_size_bytes: "12345",
          variant_version: "v1"
        }
      }
      if (id === "3879" && width === 768 && format === "webp") {
        // Cross-attachment key mismatch must be rejected and fall back to original.
        return {
          variant_storage_key: "derived/attachments/9999/v1/768w.webp",
          variant_mime_type: "image/webp",
          variant_file_size_bytes: "999"
        }
      }
      return null
    }
  }

  const service = createTigrisMediaService(repository, {
    manifest: {
      uploaded: [{
        source_type: "attachment",
        attachment_id: 3879,
        relative_path: "2026/05/test.png",
        key: "wordpress/uploads/2026/05/test.png",
        status: "uploaded_verified"
      }]
    }
  })

  const variant = await service.resolveAttachment("3879", { width: 320, format: "webp", version: "v1" })
  assert.equal(variant.key, "derived/attachments/3879/v1/320w.webp")
  assert.equal(variant.mimeType, "image/webp")
  assert.equal(variant.isVariant, true)
  assert.equal(variant.versionMatched, true)

  const missingFallback = await service.resolveAttachment("3879", { width: 1440, format: "avif", version: "v1" })
  assert.equal(missingFallback.key, "wordpress/uploads/2026/05/test.png")
  assert.equal(missingFallback.fallbackFromVariant, true)

  const mismatchedPrefixFallback = await service.resolveAttachment("3879", { width: 768, format: "webp" })
  assert.equal(mismatchedPrefixFallback.key, "wordpress/uploads/2026/05/test.png")
  assert.equal(mismatchedPrefixFallback.fallbackFromVariant, true)
})

test("media-variants service generates WebP/AVIF derivatives without upscaling and skips SVG", async () => {
  assert.deepEqual(computeTargetWidths(960), [240, 320, 768])
  assert.deepEqual(computeTargetWidths(1600), [240, 320, 768, 1440])
  assert.equal(
    buildDerivedStorageKey({
      sourceType: "attachment",
      attachmentId: 3879,
      originalRelativePath: "2026/05/x.png",
      version: "abcd1234",
      width: 320,
      format: "webp"
    }),
    "derived/attachments/3879/abcd1234/320w.webp"
  )

  const svgSkipped = await generateVariantsFromBuffer(Buffer.from("<svg/>"), { mimeType: "image/svg+xml" })
  assert.equal(svgSkipped.skipped, true)

  const sharp = require("node:path").join(__dirname, "../../node_modules/sharp")
  const sharpFn = require(sharp)
  const samplePng = await sharpFn({
    create: { width: 400, height: 200, channels: 3, background: { r: 255, g: 107, b: 26 } }
  }).png().toBuffer()

  const dryResult = await processMediaAsset({
    attachmentId: 4331,
    originalRelativePath: "2026/10/sample.png",
    mimeType: "image/png",
    inputBuffer: samplePng,
    formats: ["webp", "avif"],
    dryRun: true,
    sharpImpl: sharpFn
  })
  assert.equal(dryResult.skipped, false)
  assert.equal(dryResult.uploadedCount, 0)
  assert.deepEqual(
    dryResult.variants.map((v) => `${v.width}w.${v.format}`),
    ["240w.webp", "240w.avif", "320w.webp", "320w.avif"]
  )
})

test("resolveCmsAsset supports unified media/cms/uploads/ and legacy cms/uploads/ keys while blocking backups/traversal", async () => {
  const unifiedId = "11111111-1111-4111-8111-111111111111"
  const legacyId = "22222222-2222-4222-8222-222222222222"
  const backupId = "33333333-3333-4333-8333-333333333333"
  const traversalId = "44444444-4444-4444-8444-444444444444"

  const service = createTigrisMediaService({
    async findCmsAssetById(id) {
      if (id === unifiedId) {
        return {
          id: unifiedId,
          original_relative_path: "2026/12/photo.jpg",
          storage_provider: "tigris",
          storage_key: "media/cms/uploads/2026/12/photo.jpg",
          mime_type: "image/jpeg",
          file_size_bytes: "2048"
        }
      }
      if (id === legacyId) {
        return {
          id: legacyId,
          original_relative_path: "2026/12/hero.png",
          storage_provider: "tigris",
          storage_key: "cms/uploads/2026/12/hero.png",
          mime_type: "image/png",
          file_size_bytes: "4096"
        }
      }
      if (id === backupId) {
        return {
          id: backupId,
          original_relative_path: "2026/12/snap.png",
          storage_provider: "tigris",
          storage_key: "media/backups/cms/2026-12-20/snap.png",
          mime_type: "image/png",
          file_size_bytes: "1024"
        }
      }
      if (id === traversalId) {
        return {
          id: traversalId,
          original_relative_path: "../secret.png",
          storage_provider: "tigris",
          storage_key: "media/cms/uploads/../secret.png",
          mime_type: "image/png",
          file_size_bytes: "1024"
        }
      }
      return null
    }
  }, { manifest: { uploaded: [] } })

  const unified = await service.resolveCmsAsset(unifiedId)
  assert.equal(unified.key, "media/cms/uploads/2026/12/photo.jpg")
  assert.equal(unified.mimeType, "image/jpeg")

  const legacy = await service.resolveCmsAsset(legacyId)
  assert.equal(legacy.key, "cms/uploads/2026/12/hero.png")
  assert.equal(legacy.mimeType, "image/png")

  await assert.rejects(() => service.resolveCmsAsset("not-a-uuid"), /valid media asset ID/)
  await assert.rejects(() => service.resolveCmsAsset(backupId), /Image not found/)
  await assert.rejects(() => service.resolveCmsAsset(traversalId), /Image not found/)
  await assert.rejects(() => service.resolveCmsAsset("99999999-9999-4999-8999-999999999999"), /Image not found/)
})
