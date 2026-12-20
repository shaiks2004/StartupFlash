-- StartupFlash AI — Provider Identity Isolation (Google Gemini Free Tier Migration)
-- Strictly additive migration: preserves all existing OpenAI embeddings, indexes, usage logs, articles, and CMS records.
-- Existing records default to 'openai'; new Gemini embeddings use embedding_provider = 'google_gemini'.

ALTER TABLE article_embeddings
  ADD COLUMN IF NOT EXISTS embedding_provider TEXT NOT NULL DEFAULT 'openai';

CREATE UNIQUE INDEX IF NOT EXISTS article_embeddings_article_provider_model_unique
  ON article_embeddings (article_id, embedding_provider, embedding_model, embedding_dimensions);

CREATE INDEX IF NOT EXISTS article_embeddings_provider_ready_idx
  ON article_embeddings (embedding_provider, embedding_model, embedding_dimensions, article_id)
  WHERE indexing_status = 'ready' AND embedding IS NOT NULL;

ALTER TABLE ai_usage_logs
  ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'openai';

CREATE INDEX IF NOT EXISTS ai_usage_logs_provider_created_idx
  ON ai_usage_logs (provider, created_at DESC);
