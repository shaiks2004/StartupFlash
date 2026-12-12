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

const FIND_MEDIA_BY_RELATIVE_PATH_SQL = `
SELECT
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

function createMediaRepository(options = {}) {
  const query = createDatabaseQuery(options)
  return {
    async findByAttachmentId(attachmentId) {
      const result = await query(FIND_MEDIA_BY_ATTACHMENT_ID_SQL, [attachmentId])
      return result.rows[0] || null
    },

    async findByRelativePath(relativePath) {
      const result = await query(FIND_MEDIA_BY_RELATIVE_PATH_SQL, [relativePath])
      return result.rows[0] || null
    }
  }
}

const mediaRepository = createMediaRepository()

module.exports = {
  FIND_MEDIA_BY_ATTACHMENT_ID_SQL,
  FIND_MEDIA_BY_RELATIVE_PATH_SQL,
  createMediaRepository,
  mediaRepository
}
