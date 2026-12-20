const assert = require("node:assert/strict")
const crypto = require("node:crypto")
const express = require("express")
const http = require("node:http")
const test = require("node:test")

const { createAdminRouter } = require("../routes/admin.routes")
const { createAuthRouter } = require("../routes/auth.routes")
const { createCmsRouter } = require("../routes/cms.routes")
const { createMediaRouter } = require("../routes/media.routes")
const { createAuditLogger } = require("../services/audit-log.service")
const { createAuthService } = require("../services/auth.service")
const { createAuthRepository } = require("../repositories/auth.repository")
const { createCmsContentRepository } = require("../repositories/cms-content.repository")
const { createMediaRepository } = require("../repositories/media.repository")
const { createTigrisMediaService } = require("../services/tigris-media.core")

const TEST_ORIGIN = "https://startupflash.in"
const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52])

function createMockCmsEnv() {
  return {
    NODE_ENV: "development",
    AUTH_COOKIE_SECURE: "false",
    TRUST_PROXY: "true",
    CORS_ORIGIN: TEST_ORIGIN,
    AUTH_TOKEN_ENCRYPTION_KEY: "test-phase2-encryption-key-at-least-32-chars!",
    AUTH_CSRF_SECRET: "test-phase2-csrf-secret-key-at-least-32-chars!",
    TIGRIS_BUCKET_NAME: "startupflash-media",
    TIGRIS_ENDPOINT: "https://t3.storage.dev",
    TIGRIS_REGION: "auto",
    TIGRIS_ACCESS_KEY_ID: "test-key",
    TIGRIS_SECRET_ACCESS_KEY: "test-secret"
  }
}

function createPhase2MemoryHarness() {
  const users = new Map()
  const authors = new Map()
  const sessions = new Map()
  const articles = new Map()
  const categories = new Map()
  const tags = new Map()
  const articleCategories = []
  const articleTags = []
  const seoMetadata = new Map()
  const media = new Map()
  const auditLogs = []
  const s3Objects = new Map()

  const rolesByUser = new Map()
  const ROLE_PERMS = {
    admin: [
      "articles.read", "articles.read.own", "articles.create", "articles.update", "articles.update.own",
      "articles.publish", "articles.delete", "articles.submit", "articles.review", "articles.schedule",
      "media.upload", "media.manage.own", "invitations.create", "invitations.read", "invitations.revoke",
      "users.manage", "settings.manage", "roles.manage.editorial", "roles.manage.super_admin", "audit.read"
    ],
    editor: [
      "articles.read", "articles.read.own", "articles.create", "articles.update", "articles.update.own",
      "articles.publish", "articles.submit", "articles.review", "articles.schedule",
      "media.upload", "media.manage.own", "invitations.create", "invitations.read", "invitations.revoke",
      "users.manage", "roles.manage.editorial"
    ],
    author: [
      "articles.read.own", "articles.create", "articles.update.own", "articles.submit",
      "media.upload", "media.manage.own"
    ],
    guest_author: [
      "articles.read.own", "articles.create", "articles.update.own", "articles.submit",
      "media.upload", "media.manage.own"
    ]
  }

  function seedActor(role, email, displayName) {
    const userId = crypto.randomUUID()
    const authorId = crypto.randomUUID()
    const sessionId = crypto.randomUUID()
    const rawToken = `sess_${crypto.randomUUID()}`
    const csrfToken = `csrf_${crypto.randomUUID()}`
    const user = {
      id: userId,
      email,
      display_name: displayName,
      is_active: true,
      roles: [role],
      permissions: ROLE_PERMS[role],
      author: {
        id: authorId,
        displayName,
        slug: displayName.toLowerCase().replace(/\s+/g, "-"),
        contributorType: role === "guest_author" ? "guest" : "internal"
      }
    }
    users.set(userId, user)
    rolesByUser.set(userId, [role])
    authors.set(authorId, {
      id: authorId,
      user_id: userId,
      display_name: displayName,
      slug: user.author.slug,
      contributor_type: user.author.contributorType,
      email
    })
    sessions.set(rawToken, {
      sessionId,
      user,
      csrfToken,
      csrfTokenHash: crypto.createHash("sha256").update(csrfToken).digest("hex")
    })
    return {
      user,
      authorId,
      cookie: `sf_session=${rawToken}; sf_access=dummy`,
      csrf: csrfToken
    }
  }

  const fakeAuthService = {
    async authenticateRequest({ rawSessionToken }) {
      const s = sessions.get(rawSessionToken)
      if (!s) return { status: "unauthenticated" }
      return { status: "authenticated", session: s }
    },
    async listUsers() {
      return [...users.values()].map((u) => ({
        id: u.id,
        email: u.email,
        displayName: u.display_name,
        isActive: true,
        roles: u.roles,
        permissions: u.permissions,
        author: u.author,
        createdAt: new Date().toISOString()
      }))
    },
    async listAuditLogs() {
      return auditLogs.slice().reverse().map((l) => ({
        id: l.id,
        action: l.action,
        entityType: l.entity_type,
        entityId: l.entity_id,
        details: l.details,
        createdAt: l.created_at,
        actor: users.get(l.user_id) ? { id: l.user_id, displayName: users.get(l.user_id).display_name } : null
      }))
    }
  }

  async function query(text, values = []) {
    const sql = text.trim()
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rowCount: 0, rows: [] }

    if (sql.includes("FROM authors") && sql.includes("WHERE id = $1")) {
      const a = authors.get(values[0])
      return a ? { rowCount: 1, rows: [a] } : { rowCount: 0, rows: [] }
    }
    if (sql.includes("FROM authors") && sql.includes("ORDER BY display_name ASC")) {
      return { rowCount: authors.size, rows: [...authors.values()] }
    }
    if (sql.includes("INSERT INTO categories")) {
      const [name, slug, description] = values
      if ([...categories.values()].some((c) => c.slug === slug)) {
        const err = new Error("dup"); err.code = "23505"; throw err
      }
      const row = { id: crypto.randomUUID(), legacy_wp_term_id: null, name, slug, description }
      categories.set(row.id, row)
      return { rowCount: 1, rows: [row] }
    }
    if (sql.includes("FROM categories AS c")) {
      const rows = [...categories.values()].map((c) => ({
        ...c,
        article_count: articleCategories.filter((ac) => ac.category_id === c.id).length
      }))
      return { rowCount: rows.length, rows }
    }
    if (sql.includes("UPDATE categories")) {
      const [id, name, slug, description] = values
      const cat = categories.get(id)
      if (!cat) return { rowCount: 0, rows: [] }
      if (slug && [...categories.values()].some((c) => c.slug === slug && c.id !== id)) {
        const err = new Error("dup"); err.code = "23505"; throw err
      }
      if (name !== null) cat.name = name
      if (slug !== null) cat.slug = slug
      if (description !== null) cat.description = description
      return { rowCount: 1, rows: [cat] }
    }
    if (sql.includes("INSERT INTO tags")) {
      const [name, slug] = values
      if ([...tags.values()].some((t) => t.slug === slug)) {
        const err = new Error("dup"); err.code = "23505"; throw err
      }
      const row = { id: crypto.randomUUID(), legacy_wp_term_id: null, name, slug }
      tags.set(row.id, row)
      return { rowCount: 1, rows: [row] }
    }
    if (sql.includes("FROM tags AS t") && !sql.includes("article_tags")) {
      return { rowCount: tags.size, rows: [...tags.values()].map((t) => ({ ...t, article_count: 0 })) }
    }
    if (sql.includes("INSERT INTO articles")) {
      const [title, slug, content_html, excerpt, author_id, featured_media_id, status] = values
      if ([...articles.values()].some((a) => a.slug === slug)) {
        const err = new Error("dup"); err.code = "23505"; throw err
      }
      const id = crypto.randomUUID()
      const now = new Date().toISOString()
      const row = {
        id, legacy_wp_id: null, content_type: "post", title, slug, content_html, excerpt,
        author_id, featured_media_id, status, published_at: null, modified_at: now, created_at: now, updated_at: now
      }
      articles.set(id, row)
      return { rowCount: 1, rows: [{ id }] }
    }
    if (sql.includes("INSERT INTO article_categories")) {
      articleCategories.push({ article_id: values[0], category_id: values[1] })
      return { rowCount: 1, rows: [] }
    }
    if (sql.includes("DELETE FROM article_categories")) {
      for (let i = articleCategories.length - 1; i >= 0; i -= 1) {
        if (articleCategories[i].article_id === values[0]) articleCategories.splice(i, 1)
      }
      return { rowCount: 1, rows: [] }
    }
    if (sql.includes("INSERT INTO article_tags")) {
      articleTags.push({ article_id: values[0], tag_id: values[1] })
      return { rowCount: 1, rows: [] }
    }
    if (sql.includes("DELETE FROM article_tags")) {
      for (let i = articleTags.length - 1; i >= 0; i -= 1) {
        if (articleTags[i].article_id === values[0]) articleTags.splice(i, 1)
      }
      return { rowCount: 1, rows: [] }
    }
    if (sql.includes("INSERT INTO seo_metadata")) {
      seoMetadata.set(values[0], {
        seo_title: values[1], meta_description: values[2], canonical_url: values[3],
        og_title: values[4], og_description: values[5]
      })
      return { rowCount: 1, rows: [] }
    }
    if (sql.includes("INSERT INTO audit_logs")) {
      auditLogs.push({
        id: crypto.randomUUID(),
        user_id: values[0],
        action: values[1],
        entity_type: sql.includes("'article'") ? "article" : values[2],
        entity_id: sql.includes("'article'") ? values[2] : values[3],
        details: JSON.parse(sql.includes("'article'") ? values[3] : values[4]),
        created_at: new Date().toISOString()
      })
      return { rowCount: 1, rows: [] }
    }
    if (sql.includes("FROM articles AS a") && sql.includes("FOR UPDATE OF a")) {
      const a = articles.get(values[0])
      if (!a) return { rowCount: 0, rows: [] }
      const au = authors.get(a.author_id)
      return { rowCount: 1, rows: [{ id: a.id, status: a.status, author_id: a.author_id, owner_user_id: au?.user_id || null }] }
    }
    if (sql.includes("UPDATE articles") && sql.includes("SET\n             status = $2")) {
      const [id, status, pubAt] = values
      const a = articles.get(id)
      if (!a) return { rowCount: 0, rows: [] }
      a.status = status
      if (status === "publish") a.published_at = pubAt || a.published_at || new Date().toISOString()
      if (status === "future") a.published_at = pubAt
      a.updated_at = new Date().toISOString()
      return { rowCount: 1, rows: [a] }
    }
    if (sql.includes("UPDATE articles AS a") && sql.includes("AND a.status IN ('draft', 'pending')")) {
      const [id, authorId, userId, title, slug, excerpt, contentHtml, setMedia, mediaId] = values
      const a = articles.get(id)
      const au = a ? authors.get(a.author_id) : null
      if (!a || !au || a.author_id !== authorId || au.user_id !== userId || !["draft", "pending"].includes(a.status)) {
        return { rowCount: 0, rows: [] }
      }
      if (slug && [...articles.values()].some((x) => x.slug === slug && x.id !== id)) {
        const err = new Error("dup"); err.code = "23505"; throw err
      }
      if (title !== null) a.title = title
      if (slug !== null) a.slug = slug
      if (excerpt !== null) a.excerpt = excerpt
      if (contentHtml !== null) a.content_html = contentHtml
      if (setMedia) a.featured_media_id = mediaId
      a.updated_at = new Date().toISOString()
      return { rowCount: 1, rows: [{ id: a.id }] }
    }
    if (sql.includes("UPDATE articles") && sql.includes("featured_media_id = CASE WHEN $6::boolean")) {
      const [id, title, slug, excerpt, contentHtml, setMedia, mediaId] = values
      const a = articles.get(id)
      if (!a) return { rowCount: 0, rows: [] }
      if (title !== null) a.title = title
      if (slug !== null) a.slug = slug
      if (excerpt !== null) a.excerpt = excerpt
      if (contentHtml !== null) a.content_html = contentHtml
      if (setMedia) a.featured_media_id = mediaId
      a.updated_at = new Date().toISOString()
      return { rowCount: 1, rows: [{ id: a.id }] }
    }
    if (sql.includes("FROM articles AS a") && sql.includes("LEFT JOIN seo_metadata AS seo")) {
      const a = articles.get(values[0])
      if (!a) return { rowCount: 0, rows: [] }
      const au = authors.get(a.author_id)
      const m = a.featured_media_id ? media.get(a.featured_media_id) : null
      const seo = seoMetadata.get(a.id) || {}
      return {
        rowCount: 1,
        rows: [{
          ...a,
          owner_user_id: au?.user_id || null,
          author_display_name: au?.display_name || null,
          author_slug: au?.slug || null,
          author_contributor_type: au?.contributor_type || "internal",
          media_id: m?.id || null,
          media_legacy_wp_attachment_id: m?.legacy_wp_attachment_id || null,
          media_storage_key: m?.storage_key || null,
          media_mime_type: m?.mime_type || null,
          media_alt_text: m?.alt_text || null,
          media_width: m?.width || null,
          media_height: m?.height || null,
          ...seo
        }]
      }
    }
    if (sql.includes("FROM article_categories AS ac")) {
      const rows = articleCategories.filter((ac) => ac.article_id === values[0]).map((ac) => categories.get(ac.category_id)).filter(Boolean)
      return { rowCount: rows.length, rows }
    }
    if (sql.includes("FROM article_tags AS at")) {
      const rows = articleTags.filter((at) => at.article_id === values[0]).map((at) => tags.get(at.tag_id)).filter(Boolean)
      return { rowCount: rows.length, rows }
    }
    if (sql.includes("FROM audit_logs AS al") && sql.includes("WHERE al.entity_type = 'article'")) {
      const rows = auditLogs.filter((l) => l.entity_type === "article" && l.entity_id === values[0]).slice().reverse().map((l) => ({
        ...l,
        actor_display_name: users.get(l.user_id)?.display_name || null,
        actor_email: users.get(l.user_id)?.email || null
      }))
      return { rowCount: rows.length, rows }
    }
    if (sql.includes("FROM articles AS a") && sql.includes("WHERE a.id = $1")) {
      const a = articles.get(values[0])
      if (!a) return { rowCount: 0, rows: [] }
      const au = authors.get(a.author_id)
      return { rowCount: 1, rows: [{ ...a, owner_user_id: au?.user_id || null, author_display_name: au?.display_name || null, author_contributor_type: au?.contributor_type || "internal" }] }
    }
    if (sql.includes("INSERT INTO media")) {
      const [id, origPath, storageKey, mimeType, size, altText, width, height, publicUrl, metaJson, uploadedBy] = values
      const row = {
        id,
        original_relative_path: origPath,
        storage_provider: "tigris",
        storage_key: storageKey,
        mime_type: mimeType,
        file_size_bytes: size,
        alt_text: altText,
        width,
        height,
        public_url: publicUrl,
        metadata: JSON.parse(metaJson || "{}"),
        uploaded_by_user_id: uploadedBy,
        legacy_wp_attachment_id: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      }
      media.set(id, row)
      return { rowCount: 1, rows: [row] }
    }
    if (sql.includes("FROM media") && sql.includes("WHERE id = $1")) {
      const m = media.get(values[0])
      if (!m) return { rowCount: 0, rows: [] }
      if (sql.includes("uploaded_by_user_id = $2") && m.uploaded_by_user_id !== values[1]) return { rowCount: 0, rows: [] }
      return { rowCount: 1, rows: [m] }
    }
    if (sql.includes("SELECT COUNT(*)::int AS cnt") && sql.includes("FROM articles") && sql.includes("WHERE featured_media_id = $1")) {
      const cnt = [...articles.values()].filter((a) => a.featured_media_id === values[0]).length
      return { rowCount: 1, rows: [{ cnt }] }
    }
    if (sql.includes("DELETE FROM media")) {
      const m = media.get(values[0])
      const key = String(m?.storage_key || "")
      if (!m || (!key.startsWith("media/cms/uploads/") && !key.startsWith("cms/uploads/"))) {
        return { rowCount: 0, rows: [] }
      }
      if (values[1] && m.uploaded_by_user_id !== values[1]) return { rowCount: 0, rows: [] }
      media.delete(m.id)
      return { rowCount: 1, rows: [{ id: m.id, storage_key: m.storage_key }] }
    }
    if (sql.includes("WITH filtered AS") && sql.includes("FROM articles AS a")) {
      const [authorIdFilter, canReadAll, ownerUserId, searchFilter] = values
      const list = [...articles.values()].filter((a) => {
        const au = authors.get(a.author_id)
        if (!canReadAll && au?.user_id !== ownerUserId) return false
        if (authorIdFilter && a.author_id !== authorIdFilter) return false
        if (searchFilter && !a.title.toLowerCase().includes(searchFilter.toLowerCase())) return false
        return true
      })
      const rows = list.map((a) => {
        const au = authors.get(a.author_id)
        const ed = auditLogs.filter((l) => l.entity_type === "article" && l.entity_id === a.id).at(-1)
        return {
          total_count: list.length,
          ...a,
          owner_user_id: au?.user_id || null,
          author_display_name: au?.display_name || null,
          author_contributor_type: au?.contributor_type || "internal",
          media_id: a.featured_media_id || null,
          media_storage_key: a.featured_media_id ? media.get(a.featured_media_id)?.storage_key : null,
          latest_editorial_action: ed?.action || null,
          latest_editorial_details: ed?.details || null,
          latest_editorial_at: ed?.created_at || null,
          categories: articleCategories.filter((ac) => ac.article_id === a.id).map((ac) => categories.get(ac.category_id)).filter(Boolean)
        }
      })
      return { rowCount: rows.length, rows }
    }
    if (sql.includes("WITH latest_ed AS") && sql.includes("COUNT(*) FILTER")) {
      const [canReadAll, ownerUserId] = values
      const list = [...articles.values()].filter((a) => canReadAll || authors.get(a.author_id)?.user_id === ownerUserId)
      return {
        rowCount: 1,
        rows: [{
          total_articles: list.length,
          published_articles: list.filter((a) => a.status === "publish").length,
          draft_articles: list.filter((a) => a.status === "draft").length,
          changes_requested_articles: 0,
          in_review_articles: list.filter((a) => a.status === "pending").length,
          approved_articles: list.filter((a) => a.status === "private").length,
          scheduled_articles: list.filter((a) => a.status === "future").length,
          archived_articles: list.filter((a) => a.status === "trash").length
        }]
      }
    }
    if (sql.includes("FROM users WHERE is_active = TRUE")) {
      return { rowCount: 1, rows: [{ cnt: users.size }] }
    }
    if (sql.includes("FROM invitations WHERE accepted_at IS NULL")) {
      return { rowCount: 1, rows: [{ cnt: 0 }] }
    }
    if (sql.includes("FROM audit_logs AS al")) {
      return { rowCount: 0, rows: [] }
    }
    if (sql.includes("FROM media AS m")) {
      const [canSeeAll, userId] = values
      const list = [...media.values()].filter((m) => canSeeAll || m.uploaded_by_user_id === userId)
      return {
        rowCount: list.length,
        rows: list.map((m) => ({
          total_count: list.length,
          ...m,
          associated_articles: [...articles.values()].filter((a) => a.featured_media_id === m.id).length
        }))
      }
    }
    throw new Error(`Unhandled Phase 2 test SQL: ${sql}`)
  }

  class MockS3Client {
    async send(cmd) {
      if (cmd.kind === "put") {
        s3Objects.set(cmd.input.Key, { body: cmd.input.Body, contentType: cmd.input.ContentType })
        return {}
      }
      if (cmd.kind === "get") {
        const obj = s3Objects.get(cmd.input.Key)
        if (!obj) {
          const err = new Error("NoSuchKey"); err.$metadata = { httpStatusCode: 404 }; throw err
        }
        return {
          ContentType: obj.contentType,
          ContentLength: obj.body.byteLength,
          ETag: '"mock-cms-etag"',
          Body: new ReadableStream({
            start(controller) {
              controller.enqueue(obj.body)
              controller.close()
            }
          })
        }
      }
      throw new Error(`Unexpected S3 command: ${cmd.kind}`)
    }
  }
  class PutObjectCommand { constructor(input) { this.kind = "put"; this.input = input } }
  class GetObjectCommand { constructor(input) { this.kind = "get"; this.input = input } }
  class HeadObjectCommand { constructor(input) { this.kind = "head"; this.input = input } }

  const env = createMockCmsEnv()
  const cmsContentRepository = createCmsContentRepository({ query })
  const mediaRepository = createMediaRepository({ query })
  const mediaService = createTigrisMediaService(mediaRepository, {
    env,
    manifest: { uploaded: [] },
    S3Client: MockS3Client,
    PutObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    requestHandler: async () => {}
  })

  const app = express()
  app.use("/api/v1/cms/articles", express.json({ limit: "512kb" }))
  app.use(express.json({ limit: "32kb" }))
  app.use("/api/v1/admin", createAdminRouter({ authService: fakeAuthService, allowedOrigins: [TEST_ORIGIN], env }))
  app.use("/api/v1/cms", createCmsRouter({ authService: fakeAuthService, cmsContentRepository, mediaService, allowedOrigins: [TEST_ORIGIN], env }))
  app.use("/api/v1/media", createMediaRouter(mediaService))

  return { app, seedActor, s3Objects, articles, media }
}

test("Phase 2 CMS API: article CRUD, editorial workflow, ownership isolation, category/tag management, Tigris upload, and audit logs", async (t) => {
  const h = createPhase2MemoryHarness()
  const admin = h.seedActor("admin", "admin@startupflash.in", "Super Admin")
  const editor = h.seedActor("editor", "editor@startupflash.in", "Senior Editor")
  const author = h.seedActor("author", "writer@startupflash.in", "Staff Writer")
  const guest = h.seedActor("guest_author", "guest@external.test", "Guest Writer")

  const server = http.createServer(h.app)
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  t.after(() => new Promise((r) => server.close(r)))
  const baseUrl = `http://127.0.0.1:${server.address().port}`

  // 1. Admin creates category & author creates tag
  const catRes = await fetch(`${baseUrl}/api/v1/cms/categories`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: admin.cookie, "X-CSRF-Token": admin.csrf },
    body: JSON.stringify({ name: "AI Infrastructure", slug: "ai-infrastructure", description: "Infra news" })
  })
  assert.equal(catRes.status, 201)
  const catId = (await catRes.json()).data.id

  const tagRes = await fetch(`${baseUrl}/api/v1/cms/tags`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: guest.cookie, "X-CSRF-Token": guest.csrf },
    body: JSON.stringify({ name: "Seed Round", slug: "seed-round" })
  })
  assert.equal(tagRes.status, 201)
  const tagId = (await tagRes.json()).data.id

  // 2. Guest writer uploads PNG image (forged magic bytes rejected; valid PNG succeeds and serves via /api/v1/media/assets/:id)
  const badMagicRes = await fetch(`${baseUrl}/api/v1/cms/media/upload`, {
    method: "POST",
    headers: { "Content-Type": "image/png", Origin: TEST_ORIGIN, Cookie: guest.cookie, "X-CSRF-Token": guest.csrf },
    body: Buffer.from("not-a-real-png-binary-payload!!")
  })
  assert.equal(badMagicRes.status, 400)

  const uploadRes = await fetch(`${baseUrl}/api/v1/cms/media/upload`, {
    method: "POST",
    headers: {
      "Content-Type": "image/png",
      Origin: TEST_ORIGIN,
      Cookie: guest.cookie,
      "X-CSRF-Token": guest.csrf,
      "X-Media-Alt-Text": encodeURIComponent("Startup founder portrait"),
      "X-Media-Width": "1200",
      "X-Media-Height": "630"
    },
    body: Buffer.from(VALID_PNG)
  })
  assert.equal(uploadRes.status, 201)
  const uploadedAsset = (await uploadRes.json()).data
  assert.equal(uploadedAsset.uploadedByUserId, guest.user.id)
  assert.match(uploadedAsset.mediaUrl, /^\/api\/v1\/media\/assets\/[0-9a-f-]{36}$/i)

  const deliveredAsset = await fetch(`${baseUrl}${uploadedAsset.mediaUrl}`)
  assert.equal(deliveredAsset.status, 200)
  assert.equal(deliveredAsset.headers.get("content-type"), "image/png")
  assert.equal(deliveredAsset.headers.get("x-content-type-options"), "nosniff")

  // Staff author cannot read or modify guest's uploaded media asset
  assert.equal((await fetch(`${baseUrl}/api/v1/cms/media/${uploadedAsset.id}`, {
    headers: { Cookie: author.cookie }
  })).status, 403)

  // 3. Guest creates article draft with featured image, category, tag, and SEO
  const createRes = await fetch(`${baseUrl}/api/v1/cms/articles`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: guest.cookie, "X-CSRF-Token": guest.csrf },
    body: JSON.stringify({
      title: "Guest Founder Story",
      slug: "guest-founder-story",
      excerpt: "Inside a Series A startup",
      contentHtml: "<h2>Launch</h2><p>Story body here.</p>",
      featuredMediaId: uploadedAsset.id,
      categoryIds: [catId],
      tagIds: [tagId],
      seo: { seoTitle: "Guest SEO Title", metaDescription: "Desc", canonicalUrl: "https://startupflash.in/article/guest-founder-story" }
    })
  })
  assert.equal(createRes.status, 201)
  const createdArticle = (await createRes.json()).data
  assert.equal(createdArticle.workflowStatus, "draft")
  assert.equal(createdArticle.featuredImage.id, uploadedAsset.id)

  // Featured media in use cannot be deleted
  const deleteInUse = await fetch(`${baseUrl}/api/v1/cms/media/${uploadedAsset.id}`, {
    method: "DELETE",
    headers: { Origin: TEST_ORIGIN, Cookie: guest.cookie, "X-CSRF-Token": guest.csrf }
  })
  assert.equal(deleteInUse.status, 409)

  // Other author cannot access or submit guest's draft
  assert.equal((await fetch(`${baseUrl}/api/v1/cms/articles/${createdArticle.id}`, {
    headers: { Cookie: author.cookie }
  })).status, 403)
  assert.equal((await fetch(`${baseUrl}/api/v1/cms/articles/${createdArticle.id}/submit`, {
    method: "POST",
    headers: { Origin: TEST_ORIGIN, Cookie: author.cookie, "X-CSRF-Token": author.csrf }
  })).status, 403)

  // 4. Guest submits -> cannot self-review/publish -> Editor requests changes -> Guest updates & resubmits -> Editor approves & publishes
  const submitRes = await fetch(`${baseUrl}/api/v1/cms/articles/${createdArticle.id}/submit`, {
    method: "POST",
    headers: { Origin: TEST_ORIGIN, Cookie: guest.cookie, "X-CSRF-Token": guest.csrf }
  })
  assert.equal(submitRes.status, 200)
  assert.equal((await submitRes.json()).data.workflowStatus, "in_review")

  assert.equal((await fetch(`${baseUrl}/api/v1/cms/articles/${createdArticle.id}/publish`, {
    method: "POST",
    headers: { Origin: TEST_ORIGIN, Cookie: guest.cookie, "X-CSRF-Token": guest.csrf }
  })).status, 403)

  // Requesting changes without comment fails 400
  assert.equal((await fetch(`${baseUrl}/api/v1/cms/articles/${createdArticle.id}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: editor.cookie, "X-CSRF-Token": editor.csrf },
    body: JSON.stringify({ action: "request_changes", comment: "ok" })
  })).status, 400)

  const reqChangesRes = await fetch(`${baseUrl}/api/v1/cms/articles/${createdArticle.id}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: editor.cookie, "X-CSRF-Token": editor.csrf },
    body: JSON.stringify({ action: "request_changes", comment: "Add funding valuation metrics before publishing." })
  })
  assert.equal(reqChangesRes.status, 200)
  assert.equal((await reqChangesRes.json()).data.workflowStatus, "changes_requested")

  // Guest revises, resubmits, Editor approves & schedules/publishes
  await fetch(`${baseUrl}/api/v1/cms/articles/${createdArticle.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: guest.cookie, "X-CSRF-Token": guest.csrf },
    body: JSON.stringify({ title: "Guest Founder Story Updated" })
  })
  await fetch(`${baseUrl}/api/v1/cms/articles/${createdArticle.id}/submit`, {
    method: "POST",
    headers: { Origin: TEST_ORIGIN, Cookie: guest.cookie, "X-CSRF-Token": guest.csrf }
  })

  const approveRes = await fetch(`${baseUrl}/api/v1/cms/articles/${createdArticle.id}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: editor.cookie, "X-CSRF-Token": editor.csrf },
    body: JSON.stringify({ action: "approve", comment: "Ready for release." })
  })
  assert.equal(approveRes.status, 200)
  assert.equal((await approveRes.json()).data.workflowStatus, "approved")

  // Schedule rejects past date
  assert.equal((await fetch(`${baseUrl}/api/v1/cms/articles/${createdArticle.id}/schedule`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: editor.cookie, "X-CSRF-Token": editor.csrf },
    body: JSON.stringify({ publishedAt: "2020-01-01T00:00:00.000Z" })
  })).status, 400)

  const publishRes = await fetch(`${baseUrl}/api/v1/cms/articles/${createdArticle.id}/publish`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: editor.cookie, "X-CSRF-Token": editor.csrf },
    body: JSON.stringify({})
  })
  assert.equal(publishRes.status, 200)
  assert.equal((await publishRes.json()).data.workflowStatus, "published")

  // Dashboard & audit logs access checks
  const adminDash = await fetch(`${baseUrl}/api/v1/cms/dashboard`, { headers: { Cookie: admin.cookie } })
  assert.equal(adminDash.status, 200)
  assert.equal((await adminDash.json()).data.counts.publishedArticles, 1)

  assert.equal((await fetch(`${baseUrl}/api/v1/admin/audit-logs`, { headers: { Cookie: editor.cookie } })).status, 403)
  assert.equal((await fetch(`${baseUrl}/api/v1/admin/audit-logs`, { headers: { Cookie: admin.cookie } })).status, 200)
})

test("Phase 2 article PATCH regression: ownership enforcement, payload rejection, and safe admin/editor updates", async (t) => {
  const h = createPhase2MemoryHarness()
  const admin = h.seedActor("admin", "admin@startupflash.in", "Super Admin")
  const editor = h.seedActor("editor", "editor@startupflash.in", "Senior Editor")
  const authorA = h.seedActor("author", "author-a@startupflash.in", "Author A")
  const authorB = h.seedActor("author", "author-b@startupflash.in", "Author B")

  const server = http.createServer(h.app)
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  t.after(() => new Promise((r) => server.close(r)))
  const baseUrl = `http://127.0.0.1:${server.address().port}`

  const cat1Res = await fetch(`${baseUrl}/api/v1/cms/categories`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: admin.cookie, "X-CSRF-Token": admin.csrf },
    body: JSON.stringify({ name: "Fintech", slug: "fintech", description: "Fintech coverage" })
  })
  assert.equal(cat1Res.status, 201)
  const cat1Id = (await cat1Res.json()).data.id

  const tag1Res = await fetch(`${baseUrl}/api/v1/cms/tags`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: authorA.cookie, "X-CSRF-Token": authorA.csrf },
    body: JSON.stringify({ name: "Payments", slug: "payments" })
  })
  assert.equal(tag1Res.status, 201)
  const tag1Id = (await tag1Res.json()).data.id

  const uploadRes = await fetch(`${baseUrl}/api/v1/cms/media/upload`, {
    method: "POST",
    headers: { "Content-Type": "image/png", Origin: TEST_ORIGIN, Cookie: authorA.cookie, "X-CSRF-Token": authorA.csrf },
    body: Buffer.from(VALID_PNG)
  })
  assert.equal(uploadRes.status, 201)
  const mediaId = (await uploadRes.json()).data.id

  // 1. Author A creates own draft (spoofed authorId on POST is ignored for author without articles.update)
  const createRes = await fetch(`${baseUrl}/api/v1/cms/articles`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: authorA.cookie, "X-CSRF-Token": authorA.csrf },
    body: JSON.stringify({
      title: "Original Draft Title",
      slug: "original-draft-title",
      excerpt: "Initial excerpt",
      contentHtml: "<p>Initial body</p>",
      authorId: authorB.authorId,
      categoryIds: [cat1Id],
      tagIds: [tag1Id],
      seo: { seoTitle: "Initial SEO", metaDescription: "Initial desc", canonicalUrl: "" }
    })
  })
  assert.equal(createRes.status, 201)
  const created = (await createRes.json()).data
  assert.equal(created.author_id, authorA.authorId)
  assert.equal(created.owner_user_id, authorA.user.id)

  // 2. Author A can update their own permitted draft cleanly without sending ownership fields
  const selfPatchRes = await fetch(`${baseUrl}/api/v1/cms/articles/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: authorA.cookie, "X-CSRF-Token": authorA.csrf },
    body: JSON.stringify({
      title: "Author Updated Draft Title",
      slug: "author-updated-draft-title",
      excerpt: "Updated excerpt by author",
      contentHtml: "<p>Updated body by author</p>",
      featuredMediaId: mediaId,
      categoryIds: [cat1Id],
      tagIds: [tag1Id],
      seo: {
        seoTitle: "Updated Author SEO",
        metaDescription: "Updated author meta description",
        canonicalUrl: "https://startupflash.in/article/author-updated-draft-title"
      }
    })
  })
  assert.equal(selfPatchRes.status, 200)
  const selfUpdated = (await selfPatchRes.json()).data
  assert.equal(selfUpdated.title, "Author Updated Draft Title")
  assert.equal(selfUpdated.featuredMediaId, mediaId)
  assert.equal(selfUpdated.categories.length, 1)
  assert.equal(selfUpdated.tags.length, 1)
  assert.equal(selfUpdated.seo.seoTitle, "Updated Author SEO")
  assert.equal(selfUpdated.author_id, authorA.authorId)
  assert.equal(selfUpdated.owner_user_id, authorA.user.id)

  // 3. Author B cannot update Author A's article
  const crossAuthorPatch = await fetch(`${baseUrl}/api/v1/cms/articles/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: authorB.cookie, "X-CSRF-Token": authorB.csrf },
    body: JSON.stringify({ title: "Hijacked Title" })
  })
  assert.equal(crossAuthorPatch.status, 403)

  // 4. Author A & Editor cannot pass ownership override fields on PATCH (strict 400 validation preserved)
  for (const field of ["authorId", "author_id", "ownerUserId", "owner_user_id", "userId", "user_id"]) {
    const spoofRes = await fetch(`${baseUrl}/api/v1/cms/articles/${created.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: authorA.cookie, "X-CSRF-Token": authorA.csrf },
      body: JSON.stringify({ title: "Valid Title", [field]: authorB.authorId })
    })
    assert.equal(spoofRes.status, 400)
    const spoofBody = await spoofRes.json()
    assert.equal(spoofBody.error.code, "invalid_input")
  }

  const editorLegacyPayloadRes = await fetch(`${baseUrl}/api/v1/cms/articles/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: editor.cookie, "X-CSRF-Token": editor.csrf },
    body: JSON.stringify({ title: "Editor Spoof Check", authorId: authorA.authorId })
  })
  assert.equal(editorLegacyPayloadRes.status, 400)

  // 5. Editor/Admin updates permitted editorial fields cleanly without sending ownership fields -> ownership unchanged
  const editorPatchRes = await fetch(`${baseUrl}/api/v1/cms/articles/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: editor.cookie, "X-CSRF-Token": editor.csrf },
    body: JSON.stringify({
      title: "Editor Copyedited Headline",
      slug: "editor-copyedited-headline",
      excerpt: "Editor refined summary",
      contentHtml: "<p>Editor polished body</p>",
      featuredMediaId: mediaId,
      categoryIds: [cat1Id],
      tagIds: [tag1Id],
      seo: {
        seoTitle: "Editor SEO Headline",
        metaDescription: "Editor meta description",
        canonicalUrl: "https://startupflash.in/article/editor-copyedited-headline"
      }
    })
  })
  assert.equal(editorPatchRes.status, 200)
  const editorUpdated = (await editorPatchRes.json()).data
  assert.equal(editorUpdated.title, "Editor Copyedited Headline")
  assert.equal(editorUpdated.seo.seoTitle, "Editor SEO Headline")
  assert.equal(editorUpdated.author_id, authorA.authorId)
  assert.equal(editorUpdated.owner_user_id, authorA.user.id)

  const adminPatchRes = await fetch(`${baseUrl}/api/v1/cms/articles/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: admin.cookie, "X-CSRF-Token": admin.csrf },
    body: JSON.stringify({ title: "Admin Final Polish", featuredMediaId: null })
  })
  assert.equal(adminPatchRes.status, 200)
  const adminUpdated = (await adminPatchRes.json()).data
  assert.equal(adminUpdated.featuredMediaId, null)
  assert.equal(adminUpdated.author_id, authorA.authorId)
  assert.equal(adminUpdated.owner_user_id, authorA.user.id)
})

test("Phase 2 CMS media delivery supports unified media/cms/uploads/, legacy cms/uploads/, JPEG/PNG/WebP MIME types, and 404/403 controls", async (t) => {
  const h = createPhase2MemoryHarness()
  const authorA = h.seedActor("author", "media-a@startupflash.in", "Media Author A")
  const authorB = h.seedActor("author", "media-b@startupflash.in", "Media Author B")

  const server = http.createServer(h.app)
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  t.after(() => new Promise((r) => server.close(r)))
  const baseUrl = `http://127.0.0.1:${server.address().port}`

  const jpegBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
  const webpBytes = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])

  const jpegUpload = await fetch(`${baseUrl}/api/v1/cms/media/upload`, {
    method: "POST",
    headers: { "Content-Type": "image/jpeg", Origin: TEST_ORIGIN, Cookie: authorA.cookie, "X-CSRF-Token": authorA.csrf },
    body: Buffer.from(jpegBytes)
  })
  assert.equal(jpegUpload.status, 201)
  const jpegData = (await jpegUpload.json()).data
  assert.match(jpegData.storageKey, /^media\/cms\/uploads\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.jpg$/i)

  const webpUpload = await fetch(`${baseUrl}/api/v1/cms/media/upload`, {
    method: "POST",
    headers: { "Content-Type": "image/webp", Origin: TEST_ORIGIN, Cookie: authorA.cookie, "X-CSRF-Token": authorA.csrf },
    body: Buffer.from(webpBytes)
  })
  assert.equal(webpUpload.status, 201)
  const webpData = (await webpUpload.json()).data
  assert.match(webpData.storageKey, /^media\/cms\/uploads\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.webp$/i)

  // Seed legacy pre-unification cms/uploads/ object to verify seamless continuity
  const legacyId = "77777777-7777-4777-8777-777777777777"
  const legacyKey = "cms/uploads/2026/12/77777777-7777-4777-8777-777777777777.png"
  h.media.set(legacyId, {
    id: legacyId,
    original_relative_path: "2026/12/77777777-7777-4777-8777-777777777777.png",
    storage_provider: "tigris",
    storage_key: legacyKey,
    mime_type: "image/png",
    file_size_bytes: VALID_PNG.byteLength,
    alt_text: "Legacy CMS PNG",
    width: 800,
    height: 600,
    public_url: `/api/v1/media/assets/${legacyId}`,
    metadata: {},
    uploaded_by_user_id: authorA.user.id
  })
  h.s3Objects.set(legacyKey, { body: new Uint8Array(VALID_PNG), contentType: "image/png" })

  for (const [assetUrl, expectedMime, expectedLen] of [
    [jpegData.mediaUrl, "image/jpeg", jpegBytes.byteLength],
    [webpData.mediaUrl, "image/webp", webpBytes.byteLength],
    [`/api/v1/media/assets/${legacyId}`, "image/png", VALID_PNG.byteLength]
  ]) {
    const res = await fetch(`${baseUrl}${assetUrl}`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get("content-type"), expectedMime)
    assert.equal(res.headers.get("content-length"), String(expectedLen))
    assert.equal(res.headers.get("x-content-type-options"), "nosniff")
  }

  // Missing UUID returns 404
  assert.equal((await fetch(`${baseUrl}/api/v1/media/assets/88888888-8888-4888-8888-888888888888`)).status, 404)

  // Unauthenticated and cross-author management remain denied
  assert.equal((await fetch(`${baseUrl}/api/v1/cms/media/${jpegData.id}`)).status, 401)
  assert.equal((await fetch(`${baseUrl}/api/v1/cms/media/${jpegData.id}`, { headers: { Cookie: authorB.cookie } })).status, 403)
})
