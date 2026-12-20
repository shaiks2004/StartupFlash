const { DatabaseUnavailableError } = require("../repositories/database.repository")
const { MediaRequestError, parseVariantOptions } = require("../services/tigris-media.core")

function safeErrorCode(error) {
  return typeof error?.code === "string" && /^[A-Z0-9_-]{1,32}$/.test(error.code)
    ? error.code
    : "UNKNOWN"
}

function sanitizeErrorMessage(value) {
  if (typeof value !== "string") return undefined
  const collapsed = value.replace(/[\r\n\t]+/g, " ").trim()
  if (!collapsed) return undefined
  const redacted = collapsed
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, "$1?[REDACTED]")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]")
    .replace(/\b(AWS4-HMAC-SHA256|Credential|Signature|X-Amz-Security-Token|X-Amz-Signature|X-Amz-Credential)=[^,\s&]+/gi, "$1=[REDACTED]")
    .replace(/\b(accessKeyId|secretAccessKey|sessionToken|password|token|authorization)\s*[:=]\s*["']?[^"',\s}]+["']?/gi, "$1=[REDACTED]")
  return redacted.slice(0, 256)
}

function safeErrorDetails(error) {
  const httpStatus = Number.isInteger(error?.status)
    ? error.status
    : (Number.isInteger(error?.statusCode) ? error.statusCode : undefined)
  const awsHttpStatus = Number.isInteger(error?.$metadata?.httpStatusCode)
    ? error.$metadata.httpStatusCode
    : undefined
  const awsRequestId = typeof error?.$metadata?.requestId === "string"
    && /^[A-Za-z0-9_-]{1,128}$/.test(error.$metadata.requestId)
    ? error.$metadata.requestId
    : undefined
  const cause = error?.cause

  return {
    name: typeof error?.name === "string" ? error.name.slice(0, 64) : "Error",
    message: sanitizeErrorMessage(error?.message),
    code: safeErrorCode(error),
    status: httpStatus,
    awsHttpStatus,
    awsRequestId,
    causeName: typeof cause?.name === "string" ? cause.name.slice(0, 64) : undefined,
    causeMessage: sanitizeErrorMessage(cause?.message)
  }
}

function parseRange(value, size) {
  if (!value) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim())
  if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(size) || size < 0) {
    const error = new MediaRequestError(416, "invalid_range", "Requested image range is not satisfiable")
    error.fileSize = size
    throw error
  }

  let start
  let end
  if (!match[1]) {
    const suffixLength = Number(match[2])
    if (!suffixLength) {
      const error = new MediaRequestError(416, "invalid_range", "Requested image range is not satisfiable")
      error.fileSize = size
      throw error
    }
    start = Math.max(size - suffixLength, 0)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] ? Number(match[2]) : size - 1
  }

  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
    || start > end || start >= size) {
    const error = new MediaRequestError(416, "invalid_range", "Requested image range is not satisfiable")
    error.fileSize = size
    throw error
  }
  return `bytes=${start}-${Math.min(end, size - 1)}`
}

async function pipeWebStream(stream, res) {
  const reader = stream.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!res.write(value)) {
        await new Promise((resolve) => res.once("drain", resolve))
      }
    }
    res.end()
  } catch (error) {
    await reader.cancel(error)
    throw error
  } finally {
    reader.releaseLock()
  }
}

function createMediaController(service, logger = console) {
  if (!service
    || typeof service !== "object"
    || (typeof service.resolveAttachment !== "function" && typeof service.resolvePath !== "function")) {
    throw new TypeError("A media service implementation is required")
  }
  async function sendImage(req, res, resolveMedia) {
    try {
      const variant = parseVariantOptions({
        w: req.query?.w,
        fmt: req.query?.fmt,
        v: req.query?.v
      })
      const media = await resolveMedia(variant)
      const range = parseRange(req.get("range"), Number(media.fileSize))
      const object = await service.openObject(media, {
        ifNoneMatch: req.get("if-none-match"),
        range,
        headOnly: req.method === "HEAD"
      })

      const cacheControl = media.versionMatched
        ? "public, max-age=31536000, immutable"
        : media.fallbackFromVariant
          ? "public, max-age=300, stale-while-revalidate=3600"
          : "public, max-age=86400, stale-while-revalidate=604800"

      res.set({
        "Cache-Control": cacheControl,
        "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
        "X-Content-Type-Options": "nosniff"
      })
      if (object.eTag) res.set("ETag", object.eTag)
      if (object.status === 304) return res.status(304).end()

      res.status(object.status)
      res.set("Content-Type", object.mimeType)
      if (Number.isSafeInteger(object.contentLength) && object.contentLength >= 0) {
        res.set("Content-Length", String(object.contentLength))
      }
      if (object.contentRange) res.set("Content-Range", object.contentRange)
      res.set("Accept-Ranges", "bytes")
      if (!object.body) return res.end()
      if (typeof object.body.pipe === "function") {
        object.body.on("error", (error) => {
          logger.error("Media object stream failed", safeErrorDetails(error))
          if (!res.headersSent) res.status(502).end()
          else res.destroy(error)
        })
        return object.body.pipe(res)
      }
      if (typeof object.body.getReader === "function") {
        try {
          return await pipeWebStream(object.body, res)
        } catch (error) {
          logger.error("Media object stream failed", safeErrorDetails(error))
          if (!res.headersSent) return res.status(502).end()
          return res.destroy(error)
        }
      }
      throw new Error("Media object returned an unsupported stream")
    } catch (error) {
      if (error instanceof MediaRequestError) {
        if (error.status === 416 && Number.isSafeInteger(Number(error.fileSize))) {
          res.set("Content-Range", `bytes */${error.fileSize}`)
        }
        return res.status(error.status).json({
          error: {
            code: error.code,
            message: error.message
          }
        })
      }
      if (error instanceof DatabaseUnavailableError) {
        logger.error("Media database unavailable", safeErrorDetails(error))
        return res.status(503).json({
          error: { code: "service_unavailable", message: "Media service is temporarily unavailable" }
        })
      }
      logger.error("Media request failed", safeErrorDetails(error))
      return res.status(502).json({
        error: { code: "media_unavailable", message: "Image delivery is temporarily unavailable" }
      })
    }
  }

  return {
    byAttachmentId(req, res) {
      return sendImage(req, res, (variant) => service.resolveAttachment(req.params.attachmentId, variant))
    },
    byAssetId(req, res) {
      return sendImage(req, res, () => service.resolveCmsAsset(req.params.assetId))
    },
    byRelativePath(req, res) {
      return sendImage(req, res, (variant) => service.resolvePath(req.query.path, variant))
    }
  }
}

module.exports = { createMediaController, parseRange, pipeWebStream, safeErrorDetails }
