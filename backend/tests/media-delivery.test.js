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
  validateRelativeMediaPath
} = require("../services/tigris-media.service")
const { parseRange, safeErrorDetails } = require("../controllers/media.controller")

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
  assert.equal(calls[0].type, "client")
  assert.equal(calls[1].type, "head")
  assert.equal(calls[2].type, "get")
})
