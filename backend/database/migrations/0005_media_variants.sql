CREATE TABLE IF NOT EXISTS media_variants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  media_id UUID REFERENCES media(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL DEFAULT 'attachment'
    CHECK (source_type IN ('attachment', 'loose_inline')),
  original_relative_path TEXT NOT NULL,
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  format TEXT NOT NULL CHECK (format IN ('webp', 'avif', 'jpeg', 'png')),
  storage_key TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes >= 0),
  sha256 TEXT NOT NULL,
  variant_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready'
    CHECK (status IN ('pending', 'ready', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_type, original_relative_path, width, format)
);

CREATE INDEX IF NOT EXISTS media_variants_media_id_status_idx
  ON media_variants (media_id, status);

CREATE INDEX IF NOT EXISTS media_variants_source_lookup_idx
  ON media_variants (source_type, original_relative_path, status, width, format);
