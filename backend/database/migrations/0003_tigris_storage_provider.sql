ALTER TABLE media
  DROP CONSTRAINT media_storage_provider_check;

ALTER TABLE media
  ADD CONSTRAINT media_storage_provider_check
  CHECK (storage_provider IN ('wordpress', 'r2', 'tigris', 'local', 'external'));
