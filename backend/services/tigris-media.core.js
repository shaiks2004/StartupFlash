const fs = require("node:fs/promises")
const path = require("node:path")
const { mediaRepository } = require("../repositories/media.repository")

const ATTACHMENT_KEY_PREFIX = "wordpress/uploads/"
const INLINE_KEY_PREFIX = "wordpress/inline/"
const IMAGE_CONTENT_TYPE = /^image\/(?:avif|bmp|gif|jpeg|png|svg\+xml|tiff|webp|x-icon|vnd\.microsoft\.icon)$/i

class MediaRequestError extends Error {
  constructor(status, code, message) {
    super(message)
    this.name = "MediaRequestError"
    this.status = status
    this.code = code
  }
}

function validateRelativeMediaPath(value) {
  if (typeof value !== "string"
    || value.length < 1
    || value.length > 1024
    || value.startsWith("/")
    || value.includes("\\")
    || /[\u0000-\u001f\u007f?#]/u.test(value)
    || value.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new MediaRequestError(400, "invalid_media_path", "A valid media path is required")
  }
  return value
}

function validateObjectKey(key, expectedPrefix) {
  return typeof key === "string"
    && key.startsWith(expectedPrefix)
    && !key.includes("\\")
    && !key.split("/").some((part) => part === "." || part === "..")
}

function createTigrisMediaClient(env = process.env, options = {}) {
  const required = [
    "TIGRIS_BUCKET_NAME",
    "TIGRIS_ACCESS_KEY_ID",
    "TIGRIS_SECRET_ACCESS_KEY",
    "TIGRIS_ENDPOINT",
    "TIGRIS_REGION"
  ]
  if (required.some((name) => !env[name])) {
    throw new MediaRequestError(503, "media_unavailable", "Media delivery is not configured")
  }
  if (env.TIGRIS_BUCKET_NAME !== "startupflash-media"
    || env.TIGRIS_ENDPOINT !== "https://t3.storage.dev"
    || env.TIGRIS_REGION !== "auto") {
    throw new MediaRequestError(503, "media_unavailable", "Media delivery target is not approved")
  }
  const S3ClientClass = options.S3Client
  if (typeof S3ClientClass !== "function") {
    throw new TypeError("S3Client implementation is required")
  }
  let requestHandler = options.requestHandler
  if (!requestHandler) {
    if (typeof options.FetchHttpHandler !== "function") {
      throw new TypeError("FetchHttpHandler or requestHandler is required")
    }
    requestHandler = new options.FetchHttpHandler({
      requestTimeout: 15000
    })
  }
  return {
    bucket: env.TIGRIS_BUCKET_NAME,
    client: new S3ClientClass({
      endpoint: env.TIGRIS_ENDPOINT,
      region: env.TIGRIS_REGION,
      forcePathStyle: true,
      maxAttempts: 2,
      requestHandler,
      credentials: {
        accessKeyId: env.TIGRIS_ACCESS_KEY_ID,
        secretAccessKey: env.TIGRIS_SECRET_ACCESS_KEY
      }
    })
  }
}

function getLocalUploadManifestPath(moduleDirectory =
  typeof __dirname === "string" ? __dirname : undefined) {
  if (typeof moduleDirectory !== "string" || !moduleDirectory) {
    throw new Error(
      "Tigris upload manifest must be injected when local filesystem paths are unavailable"
    )
  }

  return path.join(
    path.resolve(moduleDirectory, "../.."),
    "migration",
    "reports",
    "tigris_upload_manifest.json"
  )
}

function createLocalManifestReader({ readFile = fs.readFile, manifestPath } = {}) {
  let uploadManifestPromise

  return async function getUploadManifest() {
    if (!uploadManifestPromise) {
      const resolvedManifestPath = manifestPath === undefined
        ? getLocalUploadManifestPath()
        : manifestPath
      if (typeof resolvedManifestPath !== "string" || !resolvedManifestPath) {
        throw new Error("A valid local Tigris upload manifest path is required")
      }
      if (typeof readFile !== "function") {
        throw new Error("A filesystem reader is required to load the local Tigris upload manifest")
      }

      uploadManifestPromise = Promise.resolve()
        .then(() => readFile(resolvedManifestPath, "utf8"))
        .then((contents) => JSON.parse(contents))
        .catch((error) => {
          uploadManifestPromise = null
          throw error
        })
    }
    const manifest = await uploadManifestPromise
    if (!manifest || !Array.isArray(manifest.uploaded)) {
      throw new Error("Tigris upload manifest is invalid")
    }
    return manifest
  }
}

async function findVerifiedAttachment(record, readManifest) {
  const manifest = await readManifest()
  return manifest.uploaded.find((entry) =>
    entry.source_type === "attachment"
    && String(entry.attachment_id) === String(record.legacy_wp_attachment_id)
    && entry.relative_path === record.original_relative_path
    && entry.key === record.storage_key
    && ["uploaded_verified", "already_present_verified", "created_concurrently_verified"].includes(entry.status)
    && validateObjectKey(entry.key, ATTACHMENT_KEY_PREFIX)
  ) || null
}

async function findLooseInlineMedia(relativePath, readManifest) {
  const manifest = await readManifest()
  const item = manifest.uploaded.find((entry) =>
    entry.source_type === "loose_inline"
    && entry.relative_path === relativePath
    && ["uploaded_verified", "already_present_verified", "created_concurrently_verified"].includes(entry.status)
    && validateObjectKey(entry.key, INLINE_KEY_PREFIX)
  )
  return item || null
}

function matchesIfNoneMatch(ifNoneMatch, eTag) {
  if (!ifNoneMatch || !eTag) return false
  return String(ifNoneMatch).split(",").some((item) => {
    const candidate = item.trim()
    return candidate === eTag || candidate === "*"
  })
}

async function closeStreamQuietly(body) {
  if (!body) return
  if (typeof body.cancel === "function") {
    await body.cancel().catch(() => {})
    return
  }
  if (typeof body.destroy === "function") {
    body.destroy()
  }
}

function createTigrisMediaService(repository = mediaRepository, options = {}) {
  const s3Options = options.s3 || {}
  const S3ClientClass = options.S3Client || s3Options.S3Client
  const HeadObjectCommandClass = options.HeadObjectCommand || s3Options.HeadObjectCommand
  const GetObjectCommandClass = options.GetObjectCommand || s3Options.GetObjectCommand
  const FetchHttpHandlerClass = options.FetchHttpHandler || s3Options.FetchHttpHandler
  const getDefaultConnection = options.getDefaultConnection

  let connection
  const getConnection = options.env
    ? () => {
      if (!connection) {
        connection = createTigrisMediaClient(options.env, {
          requestHandler: options.requestHandler,
          S3Client: S3ClientClass,
          FetchHttpHandler: FetchHttpHandlerClass
        })
      }
      return connection
    }
    : () => {
      if (typeof getDefaultConnection !== "function") {
        throw new TypeError("Tigris media client environment or default connection is required")
      }
      return getDefaultConnection()
    }
  const readManifest = Object.prototype.hasOwnProperty.call(options, "manifest")
    ? async () => {
      if (!options.manifest || !Array.isArray(options.manifest.uploaded)) {
        throw new Error("Tigris upload manifest is invalid")
      }
      return options.manifest
    }
    : createLocalManifestReader({
      readFile: options.readFile,
      manifestPath: options.manifestPath
    })

  async function resolveAttachment(attachmentId) {
    if (!/^[1-9]\d{0,18}$/.test(String(attachmentId))) {
      throw new MediaRequestError(400, "invalid_media_id", "A valid attachment ID is required")
    }
    const record = await repository.findByAttachmentId(String(attachmentId))
    if (!record || !validateObjectKey(record.storage_key, ATTACHMENT_KEY_PREFIX)) {
      throw new MediaRequestError(404, "media_not_found", "Image not found")
    }
    if (!await findVerifiedAttachment(record, readManifest)) {
      throw new MediaRequestError(404, "media_not_found", "Image not found")
    }
    return {
      key: record.storage_key,
      mimeType: record.mime_type,
      fileSize: record.file_size_bytes,
      originalRelativePath: record.original_relative_path,
      isDerivative: false
    }
  }

  async function resolvePath(rawPath) {
    const relativePath = validateRelativeMediaPath(rawPath)
    const record = await repository.findByRelativePath(relativePath)
    if (record
      && validateObjectKey(record.storage_key, ATTACHMENT_KEY_PREFIX)
      && await findVerifiedAttachment(record, readManifest)) {
      return {
        key: record.storage_key,
        mimeType: record.mime_type,
        fileSize: record.file_size_bytes,
        originalRelativePath: record.original_relative_path,
        isDerivative: Boolean(record.is_derivative)
      }
    }
    const loose = await findLooseInlineMedia(relativePath, readManifest)
    if (loose) {
      return {
        key: loose.key,
        mimeType: loose.content_type,
        fileSize: loose.byte_length,
        originalRelativePath: loose.relative_path,
        isDerivative: false
      }
    }
    throw new MediaRequestError(404, "media_not_found", "Image not found")
  }

  async function openObject(media, openOptions = {}) {
    if (openOptions.headOnly) {
      if (typeof HeadObjectCommandClass !== "function") {
        throw new TypeError("HeadObjectCommand implementation is required")
      }
      const { bucket, client } = getConnection()
      const head = await client.send(new HeadObjectCommandClass({
        Bucket: bucket,
        Key: media.key
      }))
      const mimeType = head.ContentType || media.mimeType
      if (!IMAGE_CONTENT_TYPE.test(String(mimeType || ""))) {
        throw new MediaRequestError(404, "media_not_found", "Image not found")
      }
      const eTag = head.ETag
      if (matchesIfNoneMatch(openOptions.ifNoneMatch, eTag)) {
        return {
          status: 304,
          eTag,
          mimeType,
          contentLength: Number(head.ContentLength),
          body: null,
          isDerivative: media.isDerivative
        }
      }
      return {
        status: 200,
        eTag,
        mimeType,
        contentLength: Number(head.ContentLength),
        body: null,
        isDerivative: media.isDerivative
      }
    }

    if (typeof GetObjectCommandClass !== "function") {
      throw new TypeError("GetObjectCommand implementation is required")
    }
    const { bucket, client } = getConnection()
    const getInput = { Bucket: bucket, Key: media.key }
    if (openOptions.range) getInput.Range = openOptions.range
    if (openOptions.ifNoneMatch) getInput.IfNoneMatch = openOptions.ifNoneMatch

    let result
    try {
      result = await client.send(new GetObjectCommandClass(getInput))
    } catch (error) {
      if (openOptions.ifNoneMatch && error?.$metadata?.httpStatusCode === 304) {
        if (!IMAGE_CONTENT_TYPE.test(String(media.mimeType || ""))) {
          throw new MediaRequestError(404, "media_not_found", "Image not found")
        }
        const trimmed = String(openOptions.ifNoneMatch).trim()
        const responseETag = trimmed && trimmed !== "*" && !trimmed.includes(",") ? trimmed : undefined
        return {
          status: 304,
          eTag: responseETag,
          mimeType: media.mimeType,
          contentLength: Number(media.fileSize),
          body: null,
          isDerivative: media.isDerivative
        }
      }
      throw error
    }

    const mimeType = result.ContentType || media.mimeType
    if (!IMAGE_CONTENT_TYPE.test(String(mimeType || ""))) {
      await closeStreamQuietly(result.Body)
      throw new MediaRequestError(404, "media_not_found", "Image not found")
    }
    const eTag = result.ETag
    if (matchesIfNoneMatch(openOptions.ifNoneMatch, eTag)) {
      await closeStreamQuietly(result.Body)
      return {
        status: 304,
        eTag,
        mimeType,
        contentLength: Number(result.ContentLength ?? media.fileSize),
        body: null,
        isDerivative: media.isDerivative
      }
    }

    return {
      status: result.ContentRange ? 206 : 200,
      eTag,
      mimeType,
      contentLength: openOptions.range
        ? Number(result.ContentLength)
        : Number(result.ContentLength ?? media.fileSize),
      contentRange: result.ContentRange,
      body: result.Body,
      isDerivative: media.isDerivative
    }
  }

  return {
    resolveAttachment,
    resolvePath,
    openObject
  }
}

module.exports = {
  IMAGE_CONTENT_TYPE,
  MediaRequestError,
  createLocalManifestReader,
  createTigrisMediaClient,
  createTigrisMediaService,
  getLocalUploadManifestPath,
  validateObjectKey,
  validateRelativeMediaPath
}
