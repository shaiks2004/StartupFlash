const assert = require("node:assert/strict")
const http = require("node:http")
const test = require("node:test")
const express = require("express")
const {
  LIST_CATEGORIES_SQL,
  createCategoryRepository
} = require("../repositories/category.repository")
const { createCategoryService } = require("../services/category.service")
const { createCategoryRouter } = require("../routes/category.routes")

const logger = { error() {} }

const categoryRows = [
  {
    id: "00000000-0000-0000-0000-000000000101",
    legacy_wp_term_id: "11",
    name: "Funding",
    slug: "funding",
    description: "Funding announcements",
    article_count: "4"
  },
  {
    id: "00000000-0000-0000-0000-000000000102",
    legacy_wp_term_id: null,
    name: "Founders",
    slug: "founders",
    description: "",
    article_count: "0"
  }
]

async function startCategoryServer(service) {
  const app = express()
  app.use("/api/v1/categories", createCategoryRouter(service, logger))
  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return {
    server,
    url: `http://127.0.0.1:${server.address().port}/api/v1/categories`
  }
}

test("lists normalized categories with published article counts", async () => {
  const calls = []
  const repository = createCategoryRepository({
    getPool: () => ({
      async query(text, values) {
        calls.push({ text, values })
        return { rows: categoryRows }
      }
    })
  })

  const categories = await createCategoryService(repository).listCategories()

  assert.deepEqual(categories, [
    {
      id: categoryRows[0].id,
      legacyWpTermId: "11",
      name: "Funding",
      slug: "funding",
      description: "Funding announcements",
      articleCount: 4
    },
    {
      id: categoryRows[1].id,
      legacyWpTermId: null,
      name: "Founders",
      slug: "founders",
      description: "",
      articleCount: 0
    }
  ])
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].values, [])
  assert.match(calls[0].text, /COUNT\(a\.id\)::bigint AS article_count/)
  assert.match(calls[0].text, /a\.status = 'publish'/)
  assert.match(calls[0].text, /a\.content_type = 'post'/)
  assert.match(calls[0].text, /a\.published_at <= NOW\(\)/)
  assert.match(calls[0].text, /LEFT JOIN articles AS a/)
})

test("returns an empty category list when the table has no rows", async () => {
  const repository = createCategoryRepository({
    getPool: () => ({ async query() { return { rows: [] } } })
  })
  const server = await startCategoryServer(createCategoryService(repository))
  try {
    const response = await fetch(server.url)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { data: [] })
  } finally {
    await new Promise((resolve) => server.server.close(resolve))
  }
})

test("returns categories inside the public response envelope", async () => {
  const service = {
    async listCategories() {
      return [{
        id: categoryRows[0].id,
        legacyWpTermId: "11",
        name: "Funding",
        slug: "funding",
        description: "Funding announcements",
        articleCount: 4
      }]
    }
  }
  const server = await startCategoryServer(service)
  try {
    const response = await fetch(server.url)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      data: [{
        id: categoryRows[0].id,
        legacyWpTermId: "11",
        name: "Funding",
        slug: "funding",
        description: "Funding announcements",
        articleCount: 4
      }]
    })
  } finally {
    await new Promise((resolve) => server.server.close(resolve))
  }
})

test("returns a generic 503 response when category database access is unavailable", async () => {
  const repository = createCategoryRepository({
    getPool: () => ({
      async query() {
        const error = new Error("private connection details")
        error.code = "ECONNREFUSED"
        throw error
      }
    })
  })
  const server = await startCategoryServer(createCategoryService(repository))
  try {
    const response = await fetch(server.url)
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), {
      error: {
        code: "service_unavailable",
        message: "Category service is temporarily unavailable"
      }
    })
  } finally {
    await new Promise((resolve) => server.server.close(resolve))
  }

})

test("category query keeps zero-count categories and restricts counts to public posts", () => {
  assert.match(LIST_CATEGORIES_SQL, /LEFT JOIN articles AS a/)
  assert.match(LIST_CATEGORIES_SQL, /a\.status = 'publish'/)
  assert.match(LIST_CATEGORIES_SQL, /a\.content_type = 'post'/)
  assert.match(LIST_CATEGORIES_SQL, /a\.published_at IS NULL OR a\.published_at <= NOW\(\)/)
  assert.match(LIST_CATEGORIES_SQL, /GROUP BY c\.id/)
})
