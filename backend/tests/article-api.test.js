const assert = require("node:assert/strict")
const http = require("node:http")
const test = require("node:test")
const express = require("express")
const { DatabaseUnavailableError, createArticleRepository } = require("../repositories/article.repository")
const {
  ArticleRequestError,
  createArticleService,
  validPublicUrl
} = require("../services/article.service")
const { createArticleRouter } = require("../routes/article.routes")

const logger = { error() {} }

async function withPublicMediaHosts(value, operation) {
  const previous = process.env.PUBLIC_MEDIA_HOSTS
  if (value === undefined) delete process.env.PUBLIC_MEDIA_HOSTS
  else process.env.PUBLIC_MEDIA_HOSTS = value
  try {
    return await operation()
  } finally {
    if (previous === undefined) delete process.env.PUBLIC_MEDIA_HOSTS
    else process.env.PUBLIC_MEDIA_HOSTS = previous
  }
}

function makeArticleRow(overrides = {}) {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    legacy_wp_id: 3097,
    title: "Public article",
    slug: "public-article",
    excerpt: "Article summary",
    published_at: "2026-01-02T03:04:05.000Z",
    modified_at: "2026-01-03T03:04:05.000Z",
    author: {
      id: "00000000-0000-0000-0000-000000000002",
      legacyWpUserId: 7,
      displayName: "Public Author",
      slug: "public-author",
      bio: "Author biography",
      websiteUrl: "https://author.example"
    },
    categories: [{ id: "category-id", legacyWpTermId: 4, name: "Funding", slug: "funding" }],
    featured_image: {
      id: "media-id",
      legacyWpAttachmentId: 12,
      originalRelativePath: "2026/01/photo.jpg",
      mimeType: "image/jpeg",
      fileSizeBytes: "1234",
      altText: "A photo",
      width: 800,
      height: 600,
      publicUrl: null
    },
    content_html: "<p>Full article</p>",
    seo_title: null,
    meta_description: "",
    canonical_url: "http://invalid.example/article/public-article",
    og_title: null,
    og_description: null,
    og_image_url: "http://invalid.example/og.jpg",
    robots_directives: ["index", "follow"],
    ...overrides
  }
}

async function startTestServer(service) {
  const app = express()
  app.use("/api/v1/articles", createArticleRouter(service, logger))
  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}/api/v1/articles`
  }
}

test("lists published articles with categories, metadata, pagination, and category filter", async () => {
  const calls = []
  const repository = {
    async listPublishedArticles(options) {
      calls.push(["list", options])
      return { total: 21, rows: [makeArticleRow()] }
    }
  }
  const service = createArticleService(repository)
  const result = await service.listArticles({ page: "2", limit: "10", category: "funding" })

  assert.deepEqual(calls, [["list", { category: "funding", limit: 10, offset: 10, search: null }]])
  assert.equal(result.data[0].legacyWpId, 3097)
  assert.equal(result.data[0].author.displayName, "Public Author")
  assert.equal(result.data[0].categories[0].slug, "funding")
  assert.equal(result.data[0].featuredImage.publicUrl, null)
  assert.deepEqual(result.pagination, {
    total: 21,
    page: 2,
    limit: 10,
    totalPages: 3,
    hasMore: true
  })
})

test("applies default pagination and caps limit at 50", async () => {
  const calls = []
  const service = createArticleService({
    async listPublishedArticles(options) {
      calls.push(options)
      return { total: 117, rows: [] }
    }
  })

  const defaults = await service.listArticles()
  assert.deepEqual(defaults.pagination, {
    total: 117,
    page: 1,
    limit: 10,
    totalPages: 12,
    hasMore: true
  })
  const capped = await service.listArticles({ page: "3", limit: "500" })
  assert.deepEqual(capped.pagination, {
    total: 117,
    page: 3,
    limit: 50,
    totalPages: 3,
    hasMore: false
  })
  assert.deepEqual(calls, [
    { category: null, limit: 10, offset: 0, search: null },
    { category: null, limit: 50, offset: 100, search: null }
  ])
  await assert.rejects(service.listArticles({ page: "1001" }), { code: "invalid_query" })

  const emptyService = createArticleService({
    async listPublishedArticles() { return { total: 0, rows: [] } }
  })
  assert.deepEqual(await emptyService.listArticles(), {
    data: [],
    pagination: { total: 0, page: 1, limit: 10, totalPages: 0, hasMore: false }
  })
})

test("rejects malformed pagination and category filters", async () => {
  const service = createArticleService({
    async listPublishedArticles() { return { total: 0, rows: [] } }
  })
  await assert.rejects(service.listArticles({ page: "0" }), { code: "invalid_query" })
  await assert.rejects(service.listArticles({ limit: "1.5" }), { code: "invalid_query" })
  await assert.rejects(service.listArticles({ category: ["funding"] }), { code: "invalid_query" })
  await assert.rejects(service.listArticles({ category: "bad/category" }), { code: "invalid_query" })
  await assert.rejects(service.listArticles({ search: ["funding"] }), { code: "invalid_query" })
  await assert.rejects(service.listArticles({ search: "x".repeat(201) }), { code: "invalid_query" })
})

test("searches article titles, excerpts, and content using the normalized service contract", async () => {
  const cases = [
    { search: "Funding round", row: makeArticleRow({ title: "Startup funding round" }), field: "title" },
    { search: "Series A", row: makeArticleRow({ excerpt: "Announced a Series A round" }), field: "excerpt" }
  ]

  for (const { search, row, field } of cases) {
    let receivedOptions
    const service = createArticleService({
      async listPublishedArticles(options) {
        receivedOptions = options
        return { total: 1, rows: [row] }
      }
    })

    const result = await service.listArticles({ search })

    assert.deepEqual(receivedOptions, {
      category: null,
      limit: 10,
      offset: 0,
      search
    })
    assert.equal(result.data[0][field], row[field === "title" ? "title" : "excerpt"])
    assert.equal(result.pagination.total, 1)
  }
})

test("exposes only backend media proxy URLs for Tigris-backed featured images", async () => {
  const service = createArticleService({
    async findPublishedArticleBySlug() {
      return makeArticleRow({
        featured_image: {
          ...makeArticleRow().featured_image,
          mediaUrl: "/api/v1/media/attachments/11"
        }
      })
    }
  })
  const article = await service.getArticleBySlug("public-article")
  assert.equal(article.featuredImage.mediaUrl, "/api/v1/media/attachments/11")

  const unsafeService = createArticleService({
    async findPublishedArticleBySlug() {
      return makeArticleRow({
        featured_image: {
          ...makeArticleRow().featured_image,
          mediaUrl: "https://t3.storage.dev/private-key"
        }
      })
    }
  })
  const unsafeArticle = await unsafeService.getArticleBySlug("public-article")
  assert.equal(unsafeArticle.featuredImage.mediaUrl, null)
})

test("returns valid empty pagination for search with no matches", async () => {
  const service = createArticleService({
    async listPublishedArticles() {
      return { total: 0, rows: [] }
    }
  })

  assert.deepEqual(await service.listArticles({ search: "no matching article" }), {
    data: [],
    pagination: { total: 0, page: 1, limit: 10, totalPages: 0, hasMore: false }
  })
})

test("combines search, category filtering, and pagination", async () => {
  let receivedOptions
  const service = createArticleService({
    async listPublishedArticles(options) {
      receivedOptions = options
      return { total: 5, rows: [makeArticleRow()] }
    }
  })
  const result = await service.listArticles({
    page: "2",
    limit: "2",
    category: "funding",
    search: "seed round"
  })

  assert.deepEqual(receivedOptions, {
    category: "funding",
    limit: 2,
    offset: 2,
    search: "seed round"
  })
  assert.deepEqual(result.pagination, {
    total: 5,
    page: 2,
    limit: 2,
    totalPages: 3,
    hasMore: true
  })
})

test("retrieves a published article with SEO fallbacks and no fabricated media URL", async () => {
  let queriedSlug
  const service = createArticleService({
    async findPublishedArticleBySlug(slug) {
      queriedSlug = slug
      return makeArticleRow()
    }
  })
  const article = await service.getArticleBySlug("public-article")

  assert.equal(queriedSlug, "public-article")
  assert.equal(article.contentHtml, "<p>Full article</p>")
  assert.equal(article.seo.title, "Public article")
  assert.equal(article.seo.description, "Article summary")
  assert.equal(article.seo.canonicalUrl, "https://startupflash.in/article/public-article")
  assert.equal(article.seo.openGraph.title, "Public article")
  assert.equal(article.seo.openGraph.description, "Article summary")
  assert.equal(article.seo.openGraph.imageUrl, null)
  assert.equal(article.featuredImage.publicUrl, null)
  assert.deepEqual(article.seo.robotsDirectives, ["index", "follow"])
  assert.equal(Object.hasOwn(article, "raw_metadata"), false)
})

test("uses a valid stored approved canonical and ignores other canonical routes", async () => {
  const repository = {
    async findPublishedArticleBySlug() {
      return makeArticleRow({ canonical_url: "https://startupflash.in/article/public-article" })
    }
  }
  const service = createArticleService(repository)
  assert.equal(
    (await service.getArticleBySlug("public-article")).seo.canonicalUrl,
    "https://startupflash.in/article/public-article"
  )

  repository.findPublishedArticleBySlug = async () =>
    makeArticleRow({ canonical_url: "https://startupflash.in/article/another-article" })
  assert.equal(
    (await service.getArticleBySlug("public-article")).seo.canonicalUrl,
    "https://startupflash.in/article/public-article"
  )
})

test("rejects malformed and normalized-away canonical URL components", async () => {
  const fallback = "https://startupflash.in/article/public-article"
  const invalidCanonicals = [
    `${fallback}?`,
    `${fallback}#`,
    "https://startupflash.in/article/%2e%2e/article/public-article",
    "https://startupflash.in@attacker.example/article/public-article",
    "https://attacker.example/article/public-article",
    "https://startupflash.in/article/public-article "
  ]
  const service = createArticleService({
    async findPublishedArticleBySlug() {
      return makeArticleRow()
    }
  })

  for (const canonical_url of invalidCanonicals) {
    const article = await createArticleService({
      async findPublishedArticleBySlug() {
        return makeArticleRow({ canonical_url })
      }
    }).getArticleBySlug("public-article")
    assert.equal(article.seo.canonicalUrl, fallback)
  }
  assert.equal((await service.getArticleBySlug("public-article")).seo.canonicalUrl, fallback)
})

test("media URLs require an exact trusted public HTTPS host and configured nonstandard ports", async () => {
  await withPublicMediaHosts("media.example.com", async () => {
    assert.equal(validPublicUrl("https://media.example.com/image.jpg"), "https://media.example.com/image.jpg")
    assert.equal(validPublicUrl("https://sub.media.example.com/image.jpg"), null)
    assert.equal(validPublicUrl("https://media.example.com.attacker.net/image.jpg"), null)
    assert.equal(validPublicUrl("https://media.example.com:8443/image.jpg"), null)
    assert.equal(validPublicUrl("http://media.example.com/image.jpg"), null)
    assert.equal(validPublicUrl("https://user:pass@media.example.com/image.jpg"), null)
    assert.equal(validPublicUrl("https://media.example.com/%ZZ"), null)
    assert.equal(validPublicUrl(" https://media.example.com/image.jpg"), null)
    assert.equal(validPublicUrl("not a URL"), null)
  })

  await withPublicMediaHosts("media.example.com:8443", async () => {
    assert.equal(validPublicUrl("https://media.example.com:8443/image.jpg"), "https://media.example.com:8443/image.jpg")
    assert.equal(validPublicUrl("https://media.example.com:8444/image.jpg"), null)
  })

  await withPublicMediaHosts(
    "localhost,127.0.0.1,10.0.0.1,100.64.0.1,172.16.0.1,169.254.10.1,192.0.2.1,[::1],[fc00::1],[fe80::1],[2001:db8::1],fileserver.internal",
    async () => {
      for (const host of [
        "localhost",
        "127.0.0.1",
        "10.0.0.1",
        "100.64.0.1",
        "172.16.0.1",
        "169.254.10.1",
        "192.0.2.1",
        "[::1]",
        "[fc00::1]",
        "[fe80::1]",
        "[2001:db8::1]",
        "fileserver.internal"
      ]) {
        assert.equal(validPublicUrl(`https://${host}/image.jpg`), null, host)
      }
    }
  )

  await withPublicMediaHosts("[2001:4860:4860::8888]", async () => {
    assert.equal(
      validPublicUrl("https://[2001:4860:4860::8888]/image.jpg"),
      "https://[2001:4860:4860::8888]/image.jpg"
    )
  })

  await withPublicMediaHosts(undefined, async () => {
    assert.equal(validPublicUrl("https://media.example.com/image.jpg"), null)
  })
})

test("featured and Open Graph images both require explicitly trusted media hosts", async () => {
  await withPublicMediaHosts("media.example.com", async () => {
    const featuredImage = {
      ...makeArticleRow().featured_image,
      publicUrl: "https://media.example.com/featured.jpg"
    }
    let ogImageUrl = "https://media.example.com/og.jpg"
    const service = createArticleService({
      async findPublishedArticleBySlug() {
        return makeArticleRow({
          featured_image: featuredImage,
          og_image_url: ogImageUrl
        })
      }
    })
    const article = await service.getArticleBySlug("public-article")
    assert.equal(article.featuredImage.publicUrl, "https://media.example.com/featured.jpg")
    assert.equal(article.seo.openGraph.imageUrl, "https://media.example.com/og.jpg")

    ogImageUrl = "https://untrusted.example/og.jpg"
    const untrustedArticle = await service.getArticleBySlug("public-article")
    assert.equal(untrustedArticle.seo.openGraph.imageUrl, null)
    assert.equal(Object.values(untrustedArticle.seo.openGraph).includes(ogImageUrl), false)
  })
})

test("repository parameterizes values and enforces the public article filters", async () => {
  const calls = []
  const repository = createArticleRepository({
    getPool: () => ({
      async query(text, values) {
        calls.push({ text, values })
        if (text.includes("WITH filtered_articles")) return { rows: [{ total: "1", id: null }] }
        return { rows: [] }
      }
    })
  })
  const injectedCategory = "news'--"
  const injectedSearch = "' OR 1=1 --"
  const listing = await repository.listPublishedArticles({
    category: injectedCategory,
    limit: 10,
    offset: 0,
    search: injectedSearch
  })
  await repository.findPublishedArticleBySlug("a-slug'--")

  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.match(call.text, /a\.status = 'publish'/)
    assert.match(call.text, /a\.content_type IN \('post', 'page'\)/)
    assert.match(call.text, /a\.published_at <= NOW\(\)/)
  }
  assert.deepEqual(calls[0].values, [injectedCategory, 10, 0, injectedSearch])
  assert.deepEqual(calls[1].values, ["a-slug'--"])
  assert.equal(calls[0].text.includes(injectedCategory), false)
  assert.equal(calls[0].text.includes(injectedSearch), false)
  assert.equal(calls[1].text.includes("a-slug'--"), false)
  assert.match(calls[0].text, /ORDER BY filtered_articles\.published_at DESC NULLS LAST, filtered_articles\.id ASC/)
  assert.match(calls[0].text, /WHERE \$3::bigint < article_count\.total/)
  assert.match(calls[0].text, /jsonb_agg/)
  assert.match(calls[0].text, /strpos\(lower\(a\.title\), lower\(\$4\)\) > 0/)
  assert.match(calls[0].text, /strpos\(lower\(a\.excerpt\), lower\(\$4\)\) > 0/)
  assert.match(calls[0].text, /strpos\(lower\(a\.content_html\), lower\(\$4\)\) > 0/)
  assert.deepEqual(listing, { total: 1, rows: [] })
})

test("returns a database unavailable error without connecting when the pool is absent", async () => {
  const repository = createArticleRepository({
    getPool() {
      throw new Error("database config must not be sent to a client")
    }
  })
  await assert.rejects(
    repository.listPublishedArticles({ category: null, limit: 10, offset: 0 }),
    (error) => error instanceof DatabaseUnavailableError
  )

  const queryFailureRepository = createArticleRepository({
    getPool: () => ({
      async query() {
        const error = new Error("connection failure details")
        error.code = "ECONNREFUSED"
        throw error
      }
    })
  })
  await assert.rejects(
    queryFailureRepository.listPublishedArticles({ category: null, limit: 10, offset: 0 }),
    (error) => error instanceof DatabaseUnavailableError
  )
})

test("maps pg-pool acquisition timeout errors with and without codes to unavailable", async () => {
  const acquisitionErrors = [
    new Error("timeout exceeded when trying to connect"),
    new Error("Connection terminated due to connection timeout", {
      cause: new Error("timeout expired")
    })
  ]

  for (const acquisitionError of acquisitionErrors) {
    const repository = createArticleRepository({
      getPool: () => ({
        async query() {
          throw acquisitionError
        }
      })
    })
    await assert.rejects(
      repository.listPublishedArticles({ category: null, limit: 10, offset: 0 }),
      (error) => error instanceof DatabaseUnavailableError
    )
  }

  const unknownError = new Error("unexpected query failure")
  const repository = createArticleRepository({
    getPool: () => ({
      async query() {
        throw unknownError
      }
    })
  })
  await assert.rejects(
    repository.listPublishedArticles({ category: null, limit: 10, offset: 0 }),
    (error) => error === unknownError
  )
})

test("returns a generic 503 response for database connection failures", async (t) => {
  const repository = createArticleRepository({
    getPool: () => ({
      async query() {
        const error = new Error("connection details must remain private")
        error.code = "ECONNREFUSED"
        throw error
      }
    })
  })
  const server = await startTestServer(createArticleService(repository))
  t.after(() => new Promise((resolve) => server.server.close(resolve)))

  const response = await fetch(server.baseUrl)
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), {
    error: {
      code: "service_unavailable",
      message: "Article service is temporarily unavailable"
    }
  })
})

test("HTTP endpoints return consistent success, validation, 404, and unavailable responses", async (t) => {
  const service = {
    async listArticles(query) {
      if (query.page === "0") {
        throw new ArticleRequestError("invalid_query", "page must be a positive integer")
      }
      return { data: [], pagination: { total: 0, page: 1, limit: 10, totalPages: 0, hasMore: false } }
    },
    async getArticleBySlug(slug) {
      return slug === "found" ? { id: "article-id", slug } : null
    }
  }
  const { server, baseUrl } = await startTestServer(service)
  t.after(() => new Promise((resolve) => server.close(resolve)))

  const listResponse = await fetch(baseUrl)
  assert.equal(listResponse.status, 200)
  assert.deepEqual(await listResponse.json(), {
    data: [],
    pagination: { total: 0, page: 1, limit: 10, totalPages: 0, hasMore: false }
  })

  const articleResponse = await fetch(`${baseUrl}/found`)
  assert.equal(articleResponse.status, 200)
  assert.deepEqual(await articleResponse.json(), { data: { id: "article-id", slug: "found" } })

  const missingResponse = await fetch(`${baseUrl}/missing`)
  assert.equal(missingResponse.status, 404)
  assert.deepEqual((await missingResponse.json()).error, {
    code: "article_not_found",
    message: "Article not found"
  })

  const invalidResponse = await fetch(`${baseUrl}?page=0`)
  assert.equal(invalidResponse.status, 400)
  assert.deepEqual((await invalidResponse.json()).error, {
    code: "invalid_query",
    message: "page must be a positive integer"
  })

  const unavailableService = {
    async listArticles() {
      throw new DatabaseUnavailableError()
    }
  }
  const unavailable = await startTestServer(unavailableService)
  t.after(() => new Promise((resolve) => unavailable.server.close(resolve)))
  const unavailableResponse = await fetch(unavailable.baseUrl)
  assert.equal(unavailableResponse.status, 503)
  assert.deepEqual((await unavailableResponse.json()).error, {
    code: "service_unavailable",
    message: "Article service is temporarily unavailable"
  })

  const timeoutRepository = createArticleRepository({
    getPool: () => ({
      async query() {
        throw new Error("timeout exceeded when trying to connect")
      }
    })
  })
  const timeout = await startTestServer(createArticleService(timeoutRepository))
  t.after(() => new Promise((resolve) => timeout.server.close(resolve)))
  const timeoutResponse = await fetch(timeout.baseUrl)
  assert.equal(timeoutResponse.status, 503)
  assert.deepEqual((await timeoutResponse.json()).error, {
    code: "service_unavailable",
    message: "Article service is temporarily unavailable"
  })

  let maxPageRepositoryCalls = 0
  const maxPageService = createArticleService({
    async listPublishedArticles() {
      maxPageRepositoryCalls += 1
      return { total: 0, rows: [] }
    }
  })
  const maxPage = await startTestServer(maxPageService)
  t.after(() => new Promise((resolve) => maxPage.server.close(resolve)))
  const maxPageResponse = await fetch(`${maxPage.baseUrl}?page=1001`)
  assert.equal(maxPageResponse.status, 400)
  assert.equal(maxPageRepositoryCalls, 0)

  const internalDatabaseError = new Error("SQL and connection details must not reach clients")
  const failedRepository = createArticleRepository({
    getPool: () => ({
      async query() {
        throw internalDatabaseError
      }
    })
  })
  const failedServer = await startTestServer(createArticleService(failedRepository))
  t.after(() => new Promise((resolve) => failedServer.server.close(resolve)))
  const failedResponse = await fetch(failedServer.baseUrl)
  assert.equal(failedResponse.status, 500)
  const failedBody = await failedResponse.text()
  assert.equal(failedBody.includes(internalDatabaseError.message), false)
  assert.deepEqual(JSON.parse(failedBody), {
    error: {
      code: "internal_error",
      message: "An unexpected error occurred"
    }
  })
})

test("normalizes valid featuredImage variants and filters invalid entries", async () => {
  const service = createArticleService({
    async listPublishedArticles() {
      return {
        total: 1,
        rows: [makeArticleRow({
          featured_image: {
            ...makeArticleRow().featured_image,
            variants: [
              { width: 320, height: 213, format: "webp", fileSizeBytes: "18400", version: "ab12cd34" },
              { width: 768, height: 512, format: "AVIF", fileSizeBytes: 29100, version: "ab12cd34" },
              { width: -10, height: 200, format: "webp", fileSizeBytes: 100, version: "bad" },
              { width: 320, height: 213, format: "gif", fileSizeBytes: 100, version: "ab12cd34" }
            ]
          }
        })]
      }
    }
  })

  const result = await service.listArticles()
  assert.deepEqual(result.data[0].featuredImage.variants, [
    { width: 320, height: 213, format: "webp", fileSizeBytes: 18400, version: "ab12cd34" },
    { width: 768, height: 512, format: "avif", fileSizeBytes: 29100, version: "ab12cd34" }
  ])
})
