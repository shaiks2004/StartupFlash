const { getDatabasePool } = require("../config/database")

const expectedTables = [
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
  "wordpress_metadata",
  "schema_migrations"
]

async function verifySchema() {
  const pool = getDatabasePool()

  try {
    await pool.query("SELECT 1")
    const result = await pool.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = current_schema()
         AND table_name = ANY($1::text[])`,
      [expectedTables]
    )
    const found = new Set(result.rows.map((row) => row.table_name))
    const missing = expectedTables.filter((table) => !found.has(table))

    if (missing.length) {
      console.error(`Schema verification failed; missing tables: ${missing.join(", ")}`)
      process.exitCode = 1
      return
    }

    console.log(`Schema verified: ${expectedTables.length} expected tables are present.`)
  } finally {
    await pool.end()
  }
}

verifySchema().catch((error) => {
  const code = error.code ? ` (${error.code})` : ""
  console.error(`Schema verification failed${code}. Check DATABASE_URL and database access.`)
  process.exitCode = 1
})
