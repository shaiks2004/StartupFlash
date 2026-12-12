const assert = require("node:assert/strict")
const test = require("node:test")
const { Pool } = require("pg")
const { createArticleRepository } = require("../repositories/article.repository")
const { createArticleService } = require("../services/article.service")
const { validateTestDatabaseUrl } = require("./database-url-guard")

const REQUIRED_TABLES = [
  "articles",
  "authors",
  "categories",
  "article_categories",
  "media",
  "seo_metadata"
]

test("public article API reads from an explicitly configured read-only test database", async (t) => {
  const connectionString = validateTestDatabaseUrl(process.env.STARTUPFLASH_TEST_DATABASE_URL)
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 5000,
    ssl: false,
    options: "-c default_transaction_read_only=on",
    application_name: "startupflash-readonly-integration-test"
  })
  let client
  t.after(async () => {
    if (client) client.release()
    await pool.end()
  })

  client = await pool.connect()
  await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")

  try {
    const databaseState = await client.query(`
      SELECT current_database() AS database_name,
             current_setting('transaction_read_only') AS transaction_read_only
    `)
    assert.equal(databaseState.rows[0].transaction_read_only, "on")
    assert.ok(
      ["startupflash_test", "startupflash_cms_test"].includes(databaseState.rows[0].database_name)
    )

    const tables = await client.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = current_schema()
         AND table_name = ANY($1::text[])`,
      [REQUIRED_TABLES]
    )
    const foundTables = new Set(tables.rows.map((row) => row.table_name))
    assert.deepEqual(
      REQUIRED_TABLES.filter((table) => !foundTables.has(table)),
      [],
      "the existing 0001 CMS schema must already be present"
    )

    const service = createArticleService(createArticleRepository({ getPool: () => client }))
    const result = await service.listArticles()
    assert.ok(Array.isArray(result.data))
    assert.equal(result.pagination.totalPages,
      result.pagination.total === 0 ? 0 : Math.ceil(result.pagination.total / result.pagination.limit))
    assert.equal(result.pagination.hasMore, result.pagination.page < result.pagination.totalPages)

    for (const article of result.data) {
      assert.equal(typeof article.id, "string")
      assert.equal(typeof article.slug, "string")
      assert.ok(Array.isArray(article.categories))
      assert.ok(article.author === null || typeof article.author === "object")
    }

    if (result.data.length > 0) {
      const article = await service.getArticleBySlug(result.data[0].slug)
      assert.equal(article.id, result.data[0].id)
      assert.equal(typeof article.contentHtml, "string")
      assert.equal(typeof article.seo.title, "string")
      assert.equal(typeof article.seo.description, "string")
    } else {
      assert.equal(result.pagination.total, 0)
    }
  } finally {
    await client.query("ROLLBACK")
  }
})
