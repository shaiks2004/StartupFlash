const { createDatabaseQuery } = require("./database.repository")

const FIND_MEDIA_BY_ATTACHMENT_ID_SQL = `
SELECT
  id,
  legacy_wp_attachment_id,
  original_relative_path,
  storage_provider,
  storage_key,
  mime_type,
  file_size_bytes
FROM media
WHERE legacy_wp_attachment_id = $1
  AND storage_provider = 'tigris'
  AND storage_key LIKE 'wordpress/uploads/%'
LIMIT 1
`

const FIND_CMS_MEDIA_ASSET_BY_ID_SQL = `
SELECT
  id,
  original_relative_path,
  storage_provider,
  storage_key,
  mime_type,
  file_size_bytes
FROM media
WHERE id = $1
  AND storage_provider = 'tigris'
  AND (
    storage_key LIKE 'media/cms/uploads/%'
    OR storage_key LIKE 'cms/uploads/%'
  )
LIMIT 1
`

const FIND_MEDIA_BY_RELATIVE_PATH_SQL = `
SELECT
  id,
  legacy_wp_attachment_id,
  storage_key,
  original_relative_path,
  mime_type,
  file_size_bytes,
  ($1 <> original_relative_path) AS is_derivative
FROM media
WHERE storage_provider = 'tigris'
  AND storage_key LIKE 'wordpress/uploads/%'
  AND (
    original_relative_path = $1
    OR EXISTS (
      SELECT 1
      FROM jsonb_each(
        CASE
          WHEN jsonb_typeof(metadata->'wp_attachment_metadata_decoded'->'sizes') = 'object'
          THEN metadata->'wp_attachment_metadata_decoded'->'sizes'
          ELSE '{}'::jsonb
        END
      ) AS derivative(name, details)
      WHERE regexp_replace(original_relative_path, '[^/]+$', '')
        || (derivative.details->>'file') = $1
    )
  )
ORDER BY (original_relative_path = $1) DESC, legacy_wp_attachment_id ASC
LIMIT 1
`

const FIND_VARIANT_BY_ATTACHMENT_ID_SQL = `
SELECT
  mv.media_id,
  mv.source_type,
  mv.original_relative_path,
  mv.width,
  mv.height,
  mv.format,
  mv.storage_key AS variant_storage_key,
  mv.mime_type AS variant_mime_type,
  mv.file_size_bytes AS variant_file_size_bytes,
  mv.variant_version,
  m.legacy_wp_attachment_id,
  m.storage_key AS original_storage_key
FROM media_variants AS mv
JOIN media AS m ON m.id = mv.media_id
WHERE m.legacy_wp_attachment_id = $1
  AND m.storage_provider = 'tigris'
  AND m.storage_key LIKE 'wordpress/uploads/%'
  AND mv.source_type = 'attachment'
  AND mv.status = 'ready'
  AND mv.width = $2
  AND mv.format = $3
LIMIT 1
`

const FIND_VARIANT_BY_RELATIVE_PATH_SQL = `
SELECT
  mv.media_id,
  mv.source_type,
  mv.original_relative_path,
  mv.width,
  mv.height,
  mv.format,
  mv.storage_key AS variant_storage_key,
  mv.mime_type AS variant_mime_type,
  mv.file_size_bytes AS variant_file_size_bytes,
  mv.variant_version
FROM media_variants AS mv
WHERE mv.original_relative_path = $1
  AND mv.status = 'ready'
  AND mv.width = $2
  AND mv.format = $3
LIMIT 1
`

const UPSERT_MEDIA_VARIANT_SQL = `
INSERT INTO media_variants (
  media_id,
  source_type,
  original_relative_path,
  width,
  height,
  format,
  storage_key,
  mime_type,
  file_size_bytes,
  sha256,
  variant_version,
  status
)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
ON CONFLICT (source_type, original_relative_path, width, format) DO UPDATE
SET
  media_id = COALESCE(EXCLUDED.media_id, media_variants.media_id),
  height = EXCLUDED.height,
  storage_key = EXCLUDED.storage_key,
  mime_type = EXCLUDED.mime_type,
  file_size_bytes = EXCLUDED.file_size_bytes,
  sha256 = EXCLUDED.sha256,
  variant_version = EXCLUDED.variant_version,
  status = EXCLUDED.status,
  updated_at = now()
RETURNING id
`

const BACKFILL_MEDIA_DIMENSIONS_SQL = `
UPDATE media
SET
  width = COALESCE(width, $2),
  height = COALESCE(height, $3),
  updated_at = now()
WHERE id = $1
  AND (width IS NULL OR height IS NULL)
`

function isUndefinedTableError(error) {
  return error?.code === "42P01"
}

function createMediaRepository(options = {}) {
  const query = createDatabaseQuery(options)
  return {
    async findByAttachmentId(attachmentId) {
      const result = await query(FIND_MEDIA_BY_ATTACHMENT_ID_SQL, [attachmentId])
      return result.rows[0] || null
    },

    async findCmsAssetById(assetId) {
      const result = await query(FIND_CMS_MEDIA_ASSET_BY_ID_SQL, [assetId])
      return result.rows[0] || null
    },

    async findByRelativePath(relativePath) {
      const result = await query(FIND_MEDIA_BY_RELATIVE_PATH_SQL, [relativePath])
      return result.rows[0] || null
    },

    async findVariantByAttachmentId(attachmentId, width, format) {
      try {
        const result = await query(FIND_VARIANT_BY_ATTACHMENT_ID_SQL, [attachmentId, width, format])
        return result.rows[0] || null
      } catch (error) {
        if (isUndefinedTableError(error)) return null
        throw error
      }
    },

    async findVariantByRelativePath(relativePath, width, format) {
      try {
        const result = await query(FIND_VARIANT_BY_RELATIVE_PATH_SQL, [relativePath, width, format])
        return result.rows[0] || null
      } catch (error) {
        if (isUndefinedTableError(error)) return null
        throw error
      }
    },

    async upsertVariant(variant) {
      const result = await query(UPSERT_MEDIA_VARIANT_SQL, [
        variant.mediaId || null,
        variant.sourceType || "attachment",
        variant.originalRelativePath,
        variant.width,
        variant.height,
        variant.format,
        variant.storageKey,
        variant.mimeType,
        variant.fileSizeBytes,
        variant.sha256,
        variant.variantVersion,
        variant.status || "ready"
      ])
      return result.rows[0] || null
    },

    async backfillMediaDimensions(mediaId, width, height) {
      await query(BACKFILL_MEDIA_DIMENSIONS_SQL, [mediaId, width, height])
    }
  }
}

const mediaRepository = createMediaRepository()

module.exports = {
  BACKFILL_MEDIA_DIMENSIONS_SQL,
  FIND_CMS_MEDIA_ASSET_BY_ID_SQL,
  FIND_MEDIA_BY_ATTACHMENT_ID_SQL,
  FIND_MEDIA_BY_RELATIVE_PATH_SQL,
  FIND_VARIANT_BY_ATTACHMENT_ID_SQL,
  FIND_VARIANT_BY_RELATIVE_PATH_SQL,
  UPSERT_MEDIA_VARIANT_SQL,
  createMediaRepository,
  mediaRepository
}
