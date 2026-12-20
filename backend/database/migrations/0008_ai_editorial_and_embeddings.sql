-- Phase 3: StartupFlash AI — pgvector Embeddings & AI Usage Accounting
-- Strictly additive, reversible migration. Preserves all existing articles, WordPress IDs, media, and RBAC data.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS article_embeddings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id UUID NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  embedding vector(1536),
  embedding_model TEXT NOT NULL,
  embedding_dimensions INTEGER NOT NULL CHECK (embedding_dimensions > 0 AND embedding_dimensions <= 4096),
  content_hash TEXT NOT NULL,
  source_article_updated_at TIMESTAMPTZ,
  indexed_at TIMESTAMPTZ,
  indexing_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (indexing_status IN ('pending', 'indexing', 'ready', 'stale', 'failed')),
  indexing_error TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  indexing_lock_token UUID,
  indexing_started_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT article_embeddings_article_model_unique UNIQUE (article_id, embedding_model, embedding_dimensions)
);

CREATE INDEX IF NOT EXISTS article_embeddings_status_idx
  ON article_embeddings (indexing_status, updated_at ASC);

CREATE INDEX IF NOT EXISTS article_embeddings_article_ready_idx
  ON article_embeddings (article_id)
  WHERE indexing_status = 'ready' AND embedding IS NOT NULL;

CREATE INDEX IF NOT EXISTS article_embeddings_hnsw_cosine_idx
  ON article_embeddings USING hnsw (embedding vector_cosine_ops)
  WHERE indexing_status = 'ready' AND embedding IS NOT NULL;

CREATE TABLE IF NOT EXISTS ai_usage_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL DEFAULT gen_random_uuid(),
  feature TEXT NOT NULL,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  article_id UUID REFERENCES articles(id) ON DELETE SET NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  estimated_cost_usd NUMERIC(12, 8) CHECK (estimated_cost_usd IS NULL OR estimated_cost_usd >= 0),
  status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed', 'rate_limited', 'rejected')),
  error_category TEXT,
  latency_ms INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_usage_logs_user_created_idx
  ON ai_usage_logs (user_id, created_at DESC)
  WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ai_usage_logs_feature_created_idx
  ON ai_usage_logs (feature, created_at DESC);

CREATE INDEX IF NOT EXISTS ai_usage_logs_created_idx
  ON ai_usage_logs (created_at DESC);
