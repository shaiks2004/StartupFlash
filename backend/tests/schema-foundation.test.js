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
