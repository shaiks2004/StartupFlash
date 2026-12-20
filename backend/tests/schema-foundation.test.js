const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const assert = require("node:assert/strict")

const migrationPath = path.join(
  __dirname,
  "../database/migrations/0001_initial_cms_schema.sql"
)
const schema = fs.readFileSync(migrationPath, "utf8")
const infrastructureMigration = fs.readFileSync(
  path.join(__dirname, "../database/migrations/0002_wordpress_migration_infrastructure.sql"),
  "utf8"
)
const tigrisMigration = fs.readFileSync(
  path.join(__dirname, "../database/migrations/0003_tigris_storage_provider.sql"),
  "utf8"
)
const submissionMigration = fs.readFileSync(
  path.join(__dirname, "../database/migrations/0004_public_submissions.sql"),
  "utf8"
)
const variantsMigration = fs.readFileSync(
  path.join(__dirname, "../database/migrations/0005_media_variants.sql"),
  "utf8"
)
const authMigration = fs.readFileSync(
  path.join(__dirname, "../database/migrations/0006_cms_auth_invitations_rbac.sql"),
  "utf8"
)
const supabaseMigration = fs.readFileSync(
  path.join(__dirname, "../database/migrations/0007_supabase_auth_identity_mapping.sql"),
  "utf8"
)
const aiMigration = fs.readFileSync(
  path.join(__dirname, "../database/migrations/0008_ai_editorial_and_embeddings.sql"),
  "utf8"
)
const geminiProviderMigration = fs.readFileSync(
  path.join(__dirname, "../database/migrations/0009_ai_gemini_provider_identity.sql"),
  "utf8"
)

test("initial migration creates CMS, relationship, SEO, and legacy metadata tables", () => {
  const requiredTables = [
    "users",
    "roles",
    "permissions",
    "role_permissions",
    "user_roles",
    "authors",
    "articles",
    "categories",
    "tags",
    "article_categories",
    "article_tags",
    "media",
    "article_media",
    "seo_metadata",
    "redirects",
    "audit_logs",
    "wordpress_metadata"
  ]

  for (const table of requiredTables) {
    assert.match(schema, new RegExp(`CREATE TABLE ${table} \\(`))
  }
})

test("initial migration is additive and preserves WordPress identifiers and raw metadata", () => {
  assert.doesNotMatch(schema, /\b(DROP|TRUNCATE)\s+(TABLE|SCHEMA)\b/i)
  assert.match(schema, /legacy_wp_id BIGINT UNIQUE/)
  assert.match(schema, /legacy_wp_attachment_id BIGINT UNIQUE/)
  assert.match(schema, /meta_value TEXT/)
  assert.match(schema, /content_html TEXT NOT NULL/)
})

test("second migration adds offline-import provenance without rewriting the initial schema", () => {
  for (const table of ["wordpress_source_map", "migration_runs", "migration_errors"]) {
    assert.match(infrastructureMigration, new RegExp(`CREATE TABLE ${table} \\(`))
  }
  assert.match(infrastructureMigration, /source_sql_sha256 TEXT NOT NULL/)
  assert.match(infrastructureMigration, /raw_payload JSONB NOT NULL/)
  assert.match(infrastructureMigration, /source_table TEXT/)
  assert.match(infrastructureMigration, /source_primary_key TEXT/)
  assert.doesNotMatch(infrastructureMigration, /\b(DROP\s+TABLE|TRUNCATE|DELETE\s+FROM)\b/i)
  assert.doesNotMatch(schema, /wordpress_source_map|migration_runs|migration_errors/)
})

test("third migration permits Tigris media without destructive table changes", () => {
  assert.match(tigrisMigration, /'tigris'/)
  assert.doesNotMatch(tigrisMigration, /\b(DROP\s+TABLE|TRUNCATE|DELETE\s+FROM)\b/i)
})

test("fourth migration adds durable public submissions without altering CMS content", () => {
  for (const table of ["newsletter_subscriptions", "featured_submissions"]) {
    assert.match(submissionMigration, new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(`))
  }
  assert.match(submissionMigration, /ON newsletter_subscriptions \(lower\(email\)\)/)
  assert.match(submissionMigration, /terms_accepted BOOLEAN NOT NULL/)
  assert.doesNotMatch(
    submissionMigration,
    /\b(DROP\s+TABLE|TRUNCATE|DELETE\s+FROM|UPDATE\s+articles|UPDATE\s+media)\b/i
  )
})

test("fifth migration adds media_variants additively without modifying existing media or articles", () => {
  assert.match(variantsMigration, /CREATE TABLE IF NOT EXISTS media_variants \(/)
  assert.match(variantsMigration, /REFERENCES media\(id\) ON DELETE CASCADE/)
  assert.match(variantsMigration, /UNIQUE \(source_type, original_relative_path, width, format\)/)
  assert.match(variantsMigration, /storage_key TEXT NOT NULL UNIQUE/)
  assert.doesNotMatch(
    variantsMigration,
    /\b(DROP\s+TABLE|TRUNCATE|DELETE\s+FROM|ALTER\s+TABLE\s+media|UPDATE\s+articles|UPDATE\s+media)\b/i
  )
})

test("sixth migration adds CMS auth, sessions, invitations, media ownership, and duplicate preflight without modifying legacy records", () => {
  for (const table of ["user_sessions", "invitations", "auth_rate_limits"]) {
    assert.match(authMigration, new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(`))
  }
  assert.match(authMigration, /'guest_author'/)
  assert.match(authMigration, /ADD COLUMN IF NOT EXISTS uploaded_by_user_id UUID REFERENCES users\(id\)/)
  assert.match(authMigration, /ADD COLUMN IF NOT EXISTS contributor_type TEXT/)
  assert.match(authMigration, /IF EXISTS \(\s*SELECT 1\s+FROM authors\s+WHERE user_id IS NOT NULL\s+GROUP BY user_id\s+HAVING COUNT\(\*\) > 1/s)
  assert.match(authMigration, /CREATE UNIQUE INDEX IF NOT EXISTS authors_user_id_unique/)
  assert.match(authMigration, /CREATE UNIQUE INDEX IF NOT EXISTS invitations_active_email_unique/)
  assert.doesNotMatch(
    authMigration,
    /\b(DROP\s+TABLE|TRUNCATE|DELETE\s+FROM|UPDATE\s+articles|UPDATE\s+media|UPDATE\s+users)\b/i
  )
})

test("seventh migration maps Supabase identities additively with catalog index checks and bootstrap state", () => {
  assert.match(supabaseMigration, /pg_get_indexdef\(c\.oid\)/)
  assert.match(supabaseMigration, /users_email_lower_unique/)
  assert.match(supabaseMigration, /ALTER COLUMN password_hash DROP NOT NULL/)
  assert.match(supabaseMigration, /ADD COLUMN IF NOT EXISTS supabase_user_id UUID/)
  assert.match(supabaseMigration, /CREATE UNIQUE INDEX IF NOT EXISTS users_supabase_user_id_unique/)
  assert.match(supabaseMigration, /ADD COLUMN IF NOT EXISTS supabase_sync_status TEXT/)
  assert.match(supabaseMigration, /ADD COLUMN IF NOT EXISTS token_generation BIGINT/)
  assert.match(supabaseMigration, /ADD COLUMN IF NOT EXISTS refresh_lease_id UUID/)
  assert.match(supabaseMigration, /ADD COLUMN IF NOT EXISTS provisioning_attempt_id UUID/)
  assert.match(supabaseMigration, /CREATE TABLE IF NOT EXISTS cms_bootstrap_operations/)
  assert.doesNotMatch(supabaseMigration, /REFERENCES\s+auth\.users/i)
  assert.doesNotMatch(
    supabaseMigration,
    /\b(DROP\s+TABLE|TRUNCATE|DELETE\s+FROM|UPDATE\s+articles|UPDATE\s+media|UPDATE\s+users|DROP\s+COLUMN\s+password_hash)\b/i
  )
})

test("eighth migration adds pgvector article_embeddings and ai_usage_logs additively without modifying existing records", () => {
  assert.match(aiMigration, /CREATE EXTENSION IF NOT EXISTS vector;/i)
  assert.match(aiMigration, /CREATE TABLE IF NOT EXISTS article_embeddings \(/)
  assert.match(aiMigration, /embedding vector\(1536\)/)
  assert.match(aiMigration, /CONSTRAINT article_embeddings_article_model_unique UNIQUE \(article_id, embedding_model, embedding_dimensions\)/)
  assert.match(aiMigration, /USING hnsw \(embedding vector_cosine_ops\)/)
  assert.match(aiMigration, /CREATE TABLE IF NOT EXISTS ai_usage_logs \(/)
  assert.doesNotMatch(
    aiMigration,
    /\b(DROP\s+TABLE|TRUNCATE|DELETE\s+FROM|UPDATE\s+articles|UPDATE\s+media|UPDATE\s+users|UPDATE\s+categories|UPDATE\s+tags)\b/i
  )
})

test("ninth migration isolates Gemini provider identity additively without dropping existing embeddings or indexes", () => {
  assert.match(geminiProviderMigration, /ADD COLUMN IF NOT EXISTS embedding_provider TEXT NOT NULL DEFAULT 'openai'/)
  assert.match(geminiProviderMigration, /CREATE UNIQUE INDEX IF NOT EXISTS article_embeddings_article_provider_model_unique/)
  assert.match(geminiProviderMigration, /CREATE INDEX IF NOT EXISTS article_embeddings_provider_ready_idx/)
  assert.match(geminiProviderMigration, /ALTER TABLE ai_usage_logs\s+ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'openai'/s)
  assert.doesNotMatch(
    geminiProviderMigration,
    /\b(DROP\s+TABLE|DROP\s+INDEX|DROP\s+CONSTRAINT|TRUNCATE|DELETE\s+FROM|UPDATE\s+article_embeddings|UPDATE\s+ai_usage_logs|UPDATE\s+articles)\b/i
  )
})
