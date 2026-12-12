const test = require("node:test")
const assert = require("node:assert/strict")
const {
  createImportPlan,
  insertImmutableBatch,
  updateMediaAfterUpload
} = require("../../migration/scripts/import-neon")

function minimalTransform(overrides = {}) {
  return {
    authors: [{
      id: "author-id",
      legacy_wp_user_id: 3,
      display_name: "Author",
      slug: "author",
      bio: "",
      email: null,
      website_url: null
    }],
    taxonomy: { categories: [], tags: [], articleCategories: [], articleTags: [] },
    media: { media: [], featuredRelationships: [], inlineRelationships: [] },
    articles: [],
    seo: { records: [] },
    redirects: { records: [] },
    wordpressMetadata: { rows: [] },
    sourceMap: [],
    ...overrides
  }
}

test("builds a parameter-only immutable import plan with archive provenance", () => {
  const transform = minimalTransform({
    sourceMap: [{
      id: "source-id",
      source_system: "wordpress",
      source_table: "wp_options",
      source_primary_key: "1",
      source_object_type: "unsupported_wordpress_archive",
      target_table: null,
      target_id: null,
      source_row_sha256: "a".repeat(64),
      import_status: "archived",
      raw_payload: { fields: { option_name: "safe" }, excluded_fields: [] }
    }]
  })
  const plan = createImportPlan(transform, "run-id")
  const sourceMapRow = plan.find((row) => row.table === "wordpress_source_map")

  assert.equal(plan.find((row) => row.table === "authors").values[0], "author-id")
  assert.equal(sourceMapRow.values[sourceMapRow.columns.indexOf("migration_run_id")], "run-id")
  assert.equal(sourceMapRow.values[sourceMapRow.columns.indexOf("raw_payload")].fields.option_name, "safe")
  assert.deepEqual(sourceMapRow.verifyColumns.includes("migration_run_id"), false)
})

test("inserts new rows and accepts only exact immutable conflicts", async () => {
  const calls = []
  const client = {
    async query(sql, values) {
      calls.push({ sql, values })
      if (sql.startsWith("INSERT")) {
        return { rowCount: 1, rows: [{ legacy_wp_user_id: 4 }] }
      }
      return { rowCount: 1, rows: [{ "?column?": 1 }] }
    }
  }
  const rows = [4, 5].map((id) => ({
    table: "authors",
    columns: ["id", "legacy_wp_user_id", "display_name"],
    keyColumns: ["legacy_wp_user_id"],
    jsonColumns: [],
    verifyColumns: ["id", "legacy_wp_user_id", "display_name"],
    values: [`author-${id}`, id, `Author ${id}`]
  }))

  const result = await insertImmutableBatch(client, rows)

  assert.deepEqual(result, { inserted: 1, alreadyPresent: 1 })
  assert.match(calls[0].sql, /ON CONFLICT DO NOTHING/)
  assert.doesNotMatch(calls[0].sql, /DO UPDATE/)
  assert.equal(calls[0].sql.includes("Author 4"), false)
  assert.equal(calls[1].values.length, 3)
})

test("rejects a conflicting existing row without overwriting it", async () => {
  const client = {
    async query(sql) {
      return sql.startsWith("INSERT")
        ? { rowCount: 0, rows: [] }
        : { rowCount: 0, rows: [] }
    }
  }
  const row = {
    table: "authors",
    columns: ["id", "legacy_wp_user_id", "display_name"],
    keyColumns: ["legacy_wp_user_id"],
    jsonColumns: [],
    verifyColumns: ["id", "legacy_wp_user_id", "display_name"],
    values: ["new-id", 8, "Name"]
  }

  await assert.rejects(
    insertImmutableBatch(client, [row]),
    /Conflicting pre-existing row in authors/
  )
})

test("updates media records only from a complete verified Tigris manifest", async () => {
  const calls = []
  const client = {
    async query(sql, values) {
      calls.push({ sql, values })
      if (sql.startsWith("UPDATE media")) return { rowCount: 1, rows: [{ id: "media-id" }] }
      return { rowCount: null, rows: [] }
    }
  }
  const manifest = {
    bucket: "startupflash-media",
    source_sql_sha256: "b".repeat(64),
    public_url_created: false,
    failed: [],
    uploaded: [{
      source_type: "attachment",
      status: "uploaded_verified",
      attachment_id: 17,
      relative_path: "2025/01/image.png",
      key: "wordpress/uploads/2025/01/image.png",
      byte_length: 100,
      sha256: "a".repeat(64)
    }, {
      source_type: "loose_inline",
      status: "uploaded_verified",
      attachment_id: null,
      relative_path: "2025/01/loose.png",
      key: "wordpress/inline/2025/01/loose.png",
      byte_length: 20,
      sha256: "c".repeat(64)
    }]
  }

  const result = await updateMediaAfterUpload(client, manifest, "b".repeat(64))

  assert.deepEqual(result, { updated: 1, alreadyCurrent: 0 })
  assert.equal(calls.filter((call) => call.sql.startsWith("UPDATE media")).length, 1)
  assert.match(calls[1].sql, /storage_provider = 'tigris'/)
  assert.equal(calls[1].values[2], "wordpress/uploads/2025/01/image.png")
})

test("rejects failed Tigris uploads before changing media records", async () => {
  let queries = 0
  const client = { async query() { queries += 1; return { rowCount: 0, rows: [] } } }
  await assert.rejects(updateMediaAfterUpload(client, {
    bucket: "startupflash-media",
    source_sql_sha256: "b".repeat(64),
    public_url_created: false,
    failed: [{ relative_path: "image.png" }],
    uploaded: []
  }, "b".repeat(64)), /failed database-update validation/)
  assert.equal(queries, 0)
})
