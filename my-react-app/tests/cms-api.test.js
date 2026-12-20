import test from "node:test"
import assert from "node:assert/strict"
import { getRelatedArticles, resolveMediaDeliveryUrl } from "../src/services/api.js"
import { CmsApiError, createCmsClient } from "../src/services/cms-api.js"
import {
  buildArticleCreatePayload,
  buildArticleUpdatePayload,
  isAiResponseCurrent,
  mergeSelectedTagId
} from "../src/components/cms/cms-utils.js"

test("resolveMediaDeliveryUrl accepts legacy attachments, by-path, and CMS asset UUIDs while rejecting unsafe URLs", () => {
  assert.equal(
    resolveMediaDeliveryUrl("/api/v1/media/attachments/4344"),
    "https://api.startupflash.in/api/v1/media/attachments/4344"
  )
  assert.equal(
    resolveMediaDeliveryUrl("/api/v1/media/assets/123e4567-e89b-12d3-a456-426614174000"),
    "https://api.startupflash.in/api/v1/media/assets/123e4567-e89b-12d3-a456-426614174000"
  )
  assert.equal(
    resolveMediaDeliveryUrl("https://api.startupflash.in/api/v1/media/assets/123e4567-e89b-12d3-a456-426614174000"),
    "https://api.startupflash.in/api/v1/media/assets/123e4567-e89b-12d3-a456-426614174000"
  )
  assert.equal(
    resolveMediaDeliveryUrl("/api/v1/media/by-path?path=2026/07/hero.webp"),
    "https://api.startupflash.in/api/v1/media/by-path?path=2026/07/hero.webp"
  )
  assert.equal(resolveMediaDeliveryUrl("https://evil.example/api/v1/media/assets/123e4567-e89b-12d3-a456-426614174000"), null)
  assert.equal(resolveMediaDeliveryUrl("https://evil.example/a.png"), null)
  assert.equal(resolveMediaDeliveryUrl("/api/v1/media/assets/not-a-uuid"), null)
})

test("createCmsClient sends CSRF header and retries once after a 401 session refresh", async () => {
  let csrf = "csrf-initial"
  let callCount = 0
  let refreshedCalled = 0
  const seenHeaders = []

  const client = createCmsClient({
    apiOrigin: "https://api.startupflash.in",
    getCsrfToken: () => csrf,
    refreshSession: async () => {
      refreshedCalled += 1
      csrf = "csrf-refreshed"
      return { user: { id: "user-1" }, csrfToken: csrf }
    },
    fetchImpl: async (url, init) => {
      callCount += 1
      seenHeaders.push({ url, credentials: init.credentials, headers: init.headers })
      if (callCount === 1) {
        return new Response(JSON.stringify({ error: { code: "unauthorized", message: "Expired access cookie" } }), {
          status: 401,
          headers: { "Content-Type": "application/json" }
        })
      }
      return new Response(JSON.stringify({ data: { id: "art-1", title: "Saved Story" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    }
  })

  const result = await client.updateArticle("art-1", { title: "Saved Story" })
  assert.equal(result.id, "art-1")
  assert.equal(refreshedCalled, 1)
  assert.equal(callCount, 2)
  assert.equal(seenHeaders[0].credentials, "include")
  assert.equal(seenHeaders[0].headers["X-CSRF-Token"], "csrf-initial")
  assert.equal(seenHeaders[1].headers["X-CSRF-Token"], "csrf-refreshed")
})

test("createCmsClient preserves API error metadata and maps XHR binary upload headers", async () => {
  const errorClient = createCmsClient({
    apiOrigin: "https://api.startupflash.in",
    fetchImpl: async () => new Response(
      JSON.stringify({ error: { code: "forbidden", message: "Authors cannot approve their own submissions" } }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    )
  })

  await assert.rejects(
    () => errorClient.reviewArticle("art-1", { action: "approve" }),
    (err) => err instanceof CmsApiError && err.status === 403 && err.code === "forbidden"
  )

  const recorded = { method: null, url: null, withCredentials: false, headers: {}, body: null }
  const uploadClient = createCmsClient({
    apiOrigin: "https://api.startupflash.in",
    getCsrfToken: () => "csrf-upload",
    createXhr: () => {
      const xhr = {
        upload: {},
        open(method, url) {
          recorded.method = method
          recorded.url = url
        },
        setRequestHeader(key, value) {
          recorded.headers[key] = value
        },
        send(body) {
          recorded.body = body
          recorded.withCredentials = xhr.withCredentials
          xhr.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 })
          xhr.status = 201
          xhr.responseText = JSON.stringify({ data: { id: "media-1", mediaUrl: "/api/v1/media/assets/media-1" } })
          xhr.onload()
        }
      }
      return xhr
    }
  })

  const progressValues = []
  const fakeFile = { type: "image/png", size: 120 }
  const uploaded = await uploadClient.uploadMedia(fakeFile, {
    altText: "Founders Summit",
    caption: "Bengaluru stage",
    width: 1200,
    height: 800,
    onProgress: (p) => progressValues.push(p)
  })

  assert.equal(uploaded.id, "media-1")
  assert.equal(recorded.method, "POST")
  assert.equal(recorded.url, "https://api.startupflash.in/api/v1/cms/media/upload")
  assert.equal(recorded.withCredentials, true)
  assert.equal(recorded.headers["X-CSRF-Token"], "csrf-upload")
  assert.equal(recorded.headers["Content-Type"], "image/png")
  assert.equal(decodeURIComponent(recorded.headers["X-Media-Alt-Text"]), "Founders Summit")
  assert.equal(recorded.headers["X-Media-Width"], "1200")
  assert.ok(progressValues.includes(50) && progressValues.includes(100))
})

test("article payload helpers isolate authorId to creation and exclude all ownership fields from PATCH updates", () => {
  const sampleFields = {
    title: "  Series B Signals  ",
    slug: "series-b-signals",
    excerpt: "  Summary copy  ",
    contentHtml: "<p>Body</p>",
    featuredMediaId: "media-uuid-1",
    authorId: "author-uuid-1",
    author_id: "author-uuid-1",
    ownerUserId: "user-uuid-1",
    owner_user_id: "user-uuid-1",
    userId: "user-uuid-1",
    user_id: "user-uuid-1",
    categoryIds: ["cat-1"],
    tagIds: ["tag-1"],
    seo: {
      seoTitle: "  SEO Title  ",
      metaDescription: "  Meta desc  ",
      canonicalUrl: "https://startupflash.in/article/series-b-signals"
    }
  }

  const updatePayload = buildArticleUpdatePayload(sampleFields)
  for (const forbiddenKey of ["authorId", "author_id", "ownerUserId", "owner_user_id", "userId", "user_id"]) {
    assert.equal(Object.hasOwn(updatePayload, forbiddenKey), false)
  }
  assert.deepEqual(updatePayload, {
    title: "Series B Signals",
    slug: "series-b-signals",
    excerpt: "Summary copy",
    contentHtml: "<p>Body</p>",
    featuredMediaId: "media-uuid-1",
    categoryIds: ["cat-1"],
    tagIds: ["tag-1"],
    seo: {
      seoTitle: "SEO Title",
      metaDescription: "Meta desc",
      canonicalUrl: "https://startupflash.in/article/series-b-signals"
    }
  })

  const authorCreatePayload = buildArticleCreatePayload(sampleFields, { canAssignAuthor: false })
  assert.equal(Object.hasOwn(authorCreatePayload, "authorId"), false)

  const editorCreatePayload = buildArticleCreatePayload(sampleFields, { canAssignAuthor: true })
  assert.equal(editorCreatePayload.authorId, "author-uuid-1")
})

test("createCmsClient AI endpoints call exact CMS AI routes with credentials and CSRF", async () => {
  const calls = []
  const client = createCmsClient({
    apiOrigin: "https://api.startupflash.in",
    getCsrfToken: () => "csrf-ai-token",
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, method: init.method || "GET", headers: init.headers || {}, body: init.body || null })
      return new Response(JSON.stringify({ data: { ok: true } }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    }
  })

  await client.aiHeadlines({ articleId: "a1", title: "Startup News", contentHtml: "<p>Body</p>" })
  await client.aiSlug({ articleId: "a1", title: "Startup News", mode: "ai" })
  await client.aiTags({ articleId: "a1", title: "Startup News" })
  await client.aiSeo({ articleId: "a1", title: "Startup News" })
  await client.aiAnalyze({ articleId: "a1", title: "Startup News" })
  await client.aiInternalLinks({ articleId: "a1", title: "Startup News" })
  await client.getAiEmbeddingsStatus()
  await client.reindexAiEmbeddings({ limit: 5, retryFailed: true })
  await client.getAiUsage({ days: 7 })

  assert.equal(calls.length, 9)
  assert.equal(calls[0].url, "https://api.startupflash.in/api/v1/cms/ai/headlines")
  assert.equal(calls[0].method, "POST")
  assert.equal(calls[0].headers["X-CSRF-Token"], "csrf-ai-token")
  assert.equal(calls[6].url, "https://api.startupflash.in/api/v1/cms/ai/embeddings/status")
  assert.equal(calls[6].method, "GET")
  assert.equal(calls[7].url, "https://api.startupflash.in/api/v1/cms/ai/embeddings/reindex")
  assert.equal(calls[8].url, "https://api.startupflash.in/api/v1/cms/ai/usage?days=7")
})

test("getRelatedArticles adapts public related recommendations and AI UI helpers guard stale responses", async () => {
  const prevFetch = globalThis.fetch
  const requestedUrls = []
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url))
    return new Response(
      JSON.stringify({
        data: [
          {
            id: "rel-1",
            title: "Related DeepTech Funding",
            slug: "related-deeptech-funding",
            excerpt: "Summary",
            publishedAt: "2026-12-01T00:00:00.000Z",
            categories: [{ id: "cat-1", name: "DeepTech", slug: "deeptech" }],
            author: { displayName: "Staff Editor", slug: "staff-editor" }
          }
        ],
        meta: { strategy: "hybrid_semantic", count: 1 }
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    )
  }

  try {
    const res = await getRelatedArticles("origin-story", { limit: 4 })
    assert.equal(requestedUrls[0], "https://api.startupflash.in/api/v1/articles/origin-story/related?limit=4")
    assert.equal(res.meta.strategy, "hybrid_semantic")
    assert.equal(res.data.length, 1)
    assert.equal(res.data[0].slug, "related-deeptech-funding")
  } finally {
    globalThis.fetch = prevFetch
  }

  assert.equal(
    isAiResponseCurrent({ requestToken: 3, activeToken: 3, requestArticleId: "a1", currentArticleId: "a1" }),
    true
  )
  assert.equal(
    isAiResponseCurrent({ requestToken: 2, activeToken: 3, requestArticleId: "a1", currentArticleId: "a1" }),
    false
  )
  assert.equal(
    isAiResponseCurrent({ requestToken: 3, activeToken: 3, requestArticleId: "a1", currentArticleId: "a2" }),
    false
  )
  assert.deepEqual(mergeSelectedTagId(["t1"], "t2"), ["t1", "t2"])
  assert.deepEqual(mergeSelectedTagId(["t1", "t2"], "t2"), ["t1", "t2"])
})
