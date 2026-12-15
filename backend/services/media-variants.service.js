const crypto = require("node:crypto")
const path = require("node:path")

const DEFAULT_VARIANT_WIDTHS = [240, 320, 768, 1440]
const DEFAULT_VARIANT_FORMATS = ["webp", "avif"]
const FORMAT_MIME_TYPES = {
  webp: "image/webp",
  avif: "image/avif"
}

function loadSharp(injectedSharp) {
  if (typeof injectedSharp === "function") return injectedSharp
  try {
    return require("sharp")
  } catch {
    return require(path.resolve(__dirname, "../../node_modules/sharp"))
  }
}

function computeTargetWidths(originalWidth, widths = DEFAULT_VARIANT_WIDTHS) {
  if (!Number.isInteger(originalWidth) || originalWidth <= 0) return []
  return widths
    .filter((width) => Number.isInteger(width) && width > 0 && width <= originalWidth)
    .sort((a, b) => a - b)
}

function buildDerivedStorageKey({
  sourceType = "attachment",
  attachmentId = null,
  originalRelativePath,
  version,
  width,
  format
}) {
  if (sourceType === "attachment" && attachmentId) {
    return `derived/attachments/${attachmentId}/${version}/${width}w.${format}`
  }
  const pathHash = crypto.createHash("sha256").update(String(originalRelativePath || "")).digest("hex").slice(0, 16)
  return `derived/inline/${pathHash}/${version}/${width}w.${format}`
}

async function generateVariantsFromBuffer(inputBuffer, {
  sourceType = "attachment",
  attachmentId = null,
  originalRelativePath,
  mimeType,
  widths = DEFAULT_VARIANT_WIDTHS,
  formats = DEFAULT_VARIANT_FORMATS,
  webpQuality = 82,
  avifQuality = 55,
  sharpImpl
} = {}) {
  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length === 0) {
    throw new TypeError("A non-empty image buffer is required")
  }
  if (/svg/i.test(String(mimeType || ""))) {
    return {
      skipped: true,
      reason: "svg_passthrough",
      sourceBytes: inputBuffer.length,
      variants: []
    }
  }

  const sharp = loadSharp(sharpImpl)
  const sourceSha256 = crypto.createHash("sha256").update(inputBuffer).digest("hex")
  const variantVersion = sourceSha256.slice(0, 8)
  const meta = await sharp(inputBuffer).rotate().metadata()
  const originalWidth = Number(meta.width)
  const originalHeight = Number(meta.height)
  const targetWidths = computeTargetWidths(originalWidth, widths)
  const activeFormats = formats.filter((format) => Object.hasOwn(FORMAT_MIME_TYPES, format))

  const variants = []
  for (const targetWidth of targetWidths) {
    for (const format of activeFormats) {
      const startedAt = Date.now()
      let pipeline = sharp(inputBuffer)
        .rotate()
        .resize({ width: targetWidth, withoutEnlargement: true })

      if (format === "webp") {
        pipeline = pipeline.webp({ quality: webpQuality, effort: 5 })
      } else {
        pipeline = pipeline.avif({ quality: avifQuality, effort: 4 })
      }

      const { data, info } = await pipeline.toBuffer({ resolveWithObject: true })
      const encodeMs = Date.now() - startedAt
      const variantSha256 = crypto.createHash("sha256").update(data).digest("hex")

      variants.push({
        sourceType,
        attachmentId,
        originalRelativePath,
        width: Number(info.width),
        height: Number(info.height),
        format,
        mimeType: FORMAT_MIME_TYPES[format],
        fileSizeBytes: data.length,
        sha256: variantSha256,
        variantVersion,
        encodeMs,
        storageKey: buildDerivedStorageKey({
          sourceType,
          attachmentId,
          originalRelativePath,
          version: variantVersion,
          width: Number(info.width),
          format
        }),
        buffer: data
      })
    }
  }

  return {
    skipped: false,
    sourceBytes: inputBuffer.length,
    sourceSha256,
    variantVersion,
    originalWidth,
    originalHeight,
    variants
  }
}

async function processMediaAsset({
  mediaId = null,
  sourceType = "attachment",
  attachmentId = null,
  originalRelativePath,
  mimeType,
  inputBuffer,
  widths = DEFAULT_VARIANT_WIDTHS,
  formats = DEFAULT_VARIANT_FORMATS,
  dryRun = true,
  s3Client = null,
  PutObjectCommandClass = null,
  bucket = null,
  repository = null,
  sharpImpl
}) {
  const generated = await generateVariantsFromBuffer(inputBuffer, {
    sourceType,
    attachmentId,
    originalRelativePath,
    mimeType,
    widths,
    formats,
    sharpImpl
  })

  if (generated.skipped || dryRun) {
    return {
      ...generated,
      uploadedCount: 0,
      savedCount: 0
    }
  }

  if (!s3Client || typeof PutObjectCommandClass !== "function" || !bucket) {
    throw new TypeError("Tigris S3Client, PutObjectCommand, and bucket are required when dryRun is false")
  }

  let uploadedCount = 0
  let savedCount = 0

  if (repository && mediaId && generated.originalWidth && generated.originalHeight) {
    await repository.backfillMediaDimensions(mediaId, generated.originalWidth, generated.originalHeight)
  }

  for (const variant of generated.variants) {
    await s3Client.send(new PutObjectCommandClass({
      Bucket: bucket,
      Key: variant.storageKey,
      Body: variant.buffer,
      ContentType: variant.mimeType,
      CacheControl: "public, max-age=31536000, immutable"
    }))
    uploadedCount += 1

    if (repository) {
      await repository.upsertVariant({
        mediaId,
        sourceType: variant.sourceType,
        originalRelativePath: variant.originalRelativePath,
        width: variant.width,
        height: variant.height,
        format: variant.format,
        storageKey: variant.storageKey,
        mimeType: variant.mimeType,
        fileSizeBytes: variant.fileSizeBytes,
        sha256: variant.sha256,
        variantVersion: variant.variantVersion,
        status: "ready"
      })
      savedCount += 1
    }
  }

  return {
    ...generated,
    uploadedCount,
    savedCount
  }
}

module.exports = {
  DEFAULT_VARIANT_FORMATS,
  DEFAULT_VARIANT_WIDTHS,
  FORMAT_MIME_TYPES,
  buildDerivedStorageKey,
  computeTargetWidths,
  generateVariantsFromBuffer,
  processMediaAsset
}
