const fs = require("node:fs/promises")
const path = require("node:path")
const {
  DEFAULT_VARIANT_FORMATS,
  DEFAULT_VARIANT_WIDTHS,
  processMediaAsset
} = require("../services/media-variants.service")

const DEFAULT_MANIFEST_PATH = path.resolve(__dirname, "../../migration/reports/tigris_upload_manifest.json")
const DEFAULT_SOURCE_DIR = path.resolve(__dirname, "../../migration/uploads")

function parseCliArgs(argv = process.argv.slice(2)) {
  const options = {
    ids: [],
    formats: DEFAULT_VARIANT_FORMATS,
    widths: DEFAULT_VARIANT_WIDTHS,
    manifestPath: DEFAULT_MANIFEST_PATH,
    sourceDir: DEFAULT_SOURCE_DIR,
    outDir: null,
    dryRun: true
  }

  for (const arg of argv) {
    if (arg.startsWith("--ids=")) {
      options.ids = arg.slice(6).split(",").map((x) => Number(x.trim())).filter(Number.isInteger)
    } else if (arg.startsWith("--formats=")) {
      options.formats = arg.slice(10).split(",").map((x) => x.trim().toLowerCase()).filter(Boolean)
    } else if (arg.startsWith("--widths=")) {
      options.widths = arg.slice(9).split(",").map((x) => Number(x.trim())).filter(Number.isInteger)
    } else if (arg.startsWith("--manifest=")) {
      options.manifestPath = path.resolve(arg.slice(11))
    } else if (arg.startsWith("--source-dir=")) {
      options.sourceDir = path.resolve(arg.slice(13))
    } else if (arg.startsWith("--out-dir=")) {
      options.outDir = path.resolve(arg.slice(10))
    } else if (arg === "--upload") {
      options.dryRun = false
    } else if (arg === "--dry-run") {
      options.dryRun = true
    }
  }

  return options
}

async function runCli(argv = process.argv.slice(2)) {
  const options = parseCliArgs(argv)
  if (!options.ids.length) {
    throw new Error("Specify target attachment IDs via --ids=3879,4264,... before running")
  }

  const manifest = JSON.parse(await fs.readFile(options.manifestPath, "utf8"))
  const idSet = new Set(options.ids)
  const selected = manifest.uploaded.filter((entry) =>
    entry.source_type === "attachment" && idSet.has(Number(entry.attachment_id))
  )

  let s3Client = null
  let PutObjectCommandClass = null
  let bucket = null
  let repository = null
  let pool = null

  if (!options.dryRun) {
    require("dotenv").config({ path: path.resolve(__dirname, "../.env") })
    const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3")
    const { FetchHttpHandler } = require("@smithy/fetch-http-handler")
    const { createTigrisMediaClient } = require("../services/tigris-media.core")
    const { getDatabasePool } = require("../config/database")
    const { createMediaRepository } = require("../repositories/media.repository")

    const conn = createTigrisMediaClient(process.env, { S3Client, FetchHttpHandler })
    s3Client = conn.client
    bucket = conn.bucket
    PutObjectCommandClass = PutObjectCommand
    pool = getDatabasePool()
    repository = createMediaRepository({ getPool: () => pool })
  }

  const report = []
  try {
    for (const item of selected) {
      const localPath = path.join(options.sourceDir, item.relative_path)
      const inputBuffer = await fs.readFile(localPath)

      let mediaId = null
      if (repository) {
        const mediaRow = await repository.findByAttachmentId(String(item.attachment_id))
        mediaId = mediaRow?.id || null
      }

      const result = await processMediaAsset({
        mediaId,
        sourceType: "attachment",
        attachmentId: item.attachment_id,
        originalRelativePath: item.relative_path,
        mimeType: item.content_type,
        inputBuffer,
        widths: options.widths,
        formats: options.formats,
        dryRun: options.dryRun,
        s3Client,
        PutObjectCommandClass,
        bucket,
        repository
      })

      if (options.outDir) {
        for (const variant of result.variants) {
          const outFile = path.join(options.outDir, String(item.attachment_id), `${variant.width}w.${variant.format}`)
          await fs.mkdir(path.dirname(outFile), { recursive: true })
          await fs.writeFile(outFile, variant.buffer)
        }
      }

      report.push({
        attachmentId: item.attachment_id,
        relativePath: item.relative_path,
        originalType: item.content_type,
        originalBytes: result.sourceBytes,
        originalWidth: result.originalWidth,
        originalHeight: result.originalHeight,
        variantVersion: result.variantVersion,
        uploadedCount: result.uploadedCount,
        variants: result.variants.map((variant) => ({
          width: variant.width,
          height: variant.height,
          format: variant.format,
          bytes: variant.fileSizeBytes,
          encodeMs: variant.encodeMs,
          storageKey: variant.storageKey
        }))
      })
    }
  } finally {
    if (pool) await pool.end()
  }

  console.log(JSON.stringify({ dryRun: options.dryRun, count: report.length, items: report }, null, 2))
}

if (require.main === module) {
  runCli().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}

module.exports = { parseCliArgs, runCli }
