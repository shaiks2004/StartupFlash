const fs = require("node:fs/promises")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const assert = require("node:assert/strict")
const { transformArticles } = require("../../migration/scripts/transform/articles")
const { transformAuthors } = require("../../migration/scripts/transform/authors")
const { transformMedia } = require("../../migration/scripts/transform/media")
const { safeSourcePayload, transformWordPressMetadata } = require("../../migration/scripts/transform/raw-metadata")
const { ARCHIVE_TABLES, transformUnsupportedTables } = require("../../migration/scripts/transform/archive-unsupported")
const { transformRedirects } = require("../../migration/scripts/transform/redirects")
const { transformSeo } = require("../../migration/scripts/transform/seo")
const { transformTaxonomy } = require("../../migration/scripts/transform/taxonomy")
const { makeTargetId, validateRelativePath } = require("../../migration/scripts/source-utils")

test("preserves exact article slug, HTML, dates, and draft status", () => {
  const user = { ID: "2" }
  const post = {
    ID: "3097",
    post_type: "post",
    post_status: "draft",
    post_name: "exact-%e2%82%b9-slug",
    post_title: "Title &amp; HTML",
    post_content: "<p>Keep this <strong>HTML</strong>.</p>",
    post_excerpt: "Excerpt",
    post_author: "2",
    post_date: "2025-12-29 16:38:01",
    post_date_gmt: "2025-12-29 16:38:01",
    post_modified: "2026-04-22 18:42:36",
    post_modified_gmt: "2026-04-22 18:42:36"
  }
  const [article] = transformArticles([post], [user])
  assert.equal(article.legacy_wp_id, 3097)
  assert.equal(article.id, makeTargetId("wp_posts", 3097))
  assert.notEqual(article.id, "00000000-0000-0000-0000-000000000000")
  assert.equal(article.slug, post.post_name)
  assert.equal(article.content_html, post.post_content)
  assert.equal(article.status, "draft")
  assert.equal(article.published_at, "2025-12-29T16:38:01Z")
  assert.equal(article.published_at_local, post.post_date)
})

test("rejects duplicate IDs, duplicate slugs, and unexpected empty slugs", () => {
  const user = [{ ID: "2" }]
  const base = {
    ID: "1",
    post_type: "post",
    post_status: "publish",
    post_name: "same-slug",
    post_title: "title",
    post_content: "",
    post_excerpt: "",
    post_author: "2",
    post_date: "2025-01-01 00:00:00",
    post_date_gmt: "2025-01-01 00:00:00",
    post_modified: "2025-01-01 00:00:00",
    post_modified_gmt: "2025-01-01 00:00:00"
  }
  assert.throws(() => transformArticles([base, { ...base, ID: "2" }], user), /Duplicate WordPress slug/)
  assert.throws(() => transformArticles([{ ...base, post_name: "" }], user), /Unexpected empty WordPress slug/)
})

test("maps categories and preserves zero tag relationships", () => {
  const taxonomy = transformTaxonomy(
    [{ term_id: "8", name: "Funding", slug: "funding" }, { term_id: "9", name: "Unused", slug: "unused" }],
    [
      { term_taxonomy_id: "18", term_id: "8", taxonomy: "category", description: "", parent: "0", count: "1" },
      { term_taxonomy_id: "19", term_id: "9", taxonomy: "post_tag", description: "", parent: "0", count: "0" }
    ],
    [{ object_id: "100", term_taxonomy_id: "18", term_order: "0" }],
    [{ id: makeTargetId("wp_posts", 100), legacy_wp_id: 100 }]
  )
  assert.equal(taxonomy.categories.length, 1)
  assert.equal(taxonomy.tags.length, 1)
  assert.equal(taxonomy.articleCategories.length, 1)
  assert.deepEqual(taxonomy.articleTags, [])
})

test("normalizes SEO fallbacks while preserving both plugin records for post 3097", () => {
  const post = {
    ID: "3097",
    post_type: "post",
    post_title: "Source title",
    post_name: "source-slug",
    post_excerpt: "Source excerpt"
  }
  const articles = [{
    id: makeTargetId("wp_posts", 3097),
    legacy_wp_id: 3097,
    content_type: "post",
    title: post.post_title,
    slug: post.post_name,
    excerpt: post.post_excerpt
  }]
  const aioseo = { id: "130", post_id: "3097", title: "#post_title #separator_sa #site_title", description: "#post_excerpt", schema: '{"graphs":[]}' }
  const rankMathTitle = { meta_id: "1", post_id: "3097", meta_key: "rank_math_title", meta_value: "Plugin title" }
  const rankMathDescription = { meta_id: "2", post_id: "3097", meta_key: "rank_math_description", meta_value: "Plugin description" }
  const aioseoMeta = { meta_id: "3", post_id: "3097", meta_key: "_aioseo_title", meta_value: "AIOSEO title" }
  const [seo] = transformSeo([post], [rankMathTitle, rankMathDescription, aioseoMeta], [aioseo], articles).records
  assert.equal(seo.seo_title, "Source title")
  assert.equal(seo.meta_description, "Source excerpt")
  assert.equal(seo.canonical_url, "https://startupflash.in/article/source-slug")
  assert.equal(seo.source_plugin, null)
  assert.equal(seo.structured_data, null)
  assert.equal(seo.raw_metadata.aioseo_rows[0].title, aioseo.title)
  assert.deepEqual(seo.raw_metadata.aioseo_rows[0].schema, JSON.parse(aioseo.schema))
  assert.deepEqual(seo.raw_metadata.rank_math_postmeta, {
    rank_math_title: ["Plugin title"],
    rank_math_description: ["Plugin description"]
  })
  assert.deepEqual(seo.source_records.rank_math, [rankMathTitle, rankMathDescription])
  assert.deepEqual(seo.source_records.aioseo_postmeta, [aioseoMeta])
  assert.equal(seo.raw_metadata.normalized_provenance.seo_title.source, "articles.title")
})

test("retains page canonicals as unresolved when no page route is approved", () => {
  const post = { ID: "10", post_type: "page", post_title: "About", post_name: "about", post_excerpt: "" }
  const article = { id: makeTargetId("wp_posts", 10), legacy_wp_id: 10, content_type: "page", title: "About", slug: "about", excerpt: "" }
  const [seo] = transformSeo([post], [], [], [article]).records
  assert.equal(seo.canonical_url, null)
  assert.equal(seo.raw_metadata.normalized_provenance.canonical_url.rule, "page_route_not_verified")
})

test("redirects preserve raw source/destination and mark leading slash candidate", () => {
  const serialized = 'a:1:{i:0;a:3:{s:6:"ignore";s:0:"";s:7:"pattern";s:4:"news";s:10:"comparison";s:5:"exact";}}'
  const [redirect] = transformRedirects([{
    id: "5", sources: serialized, url_to: "https://thestartupflash.in/article/story",
    header_code: "301", status: "active", hits: "4", created: "2026-01-01",
    updated: "2026-01-01", last_accessed: "2026-01-02"
  }], [{ slug: "story" }]).records
  assert.equal(redirect.source_path, "/news")
  assert.equal(redirect.source_path_normalization.original_pattern, "news")
  assert.equal(redirect.source_path_normalization.approval_required_before_import, true)
  assert.equal(redirect.destination_url, "https://thestartupflash.in/article/story")
  assert.equal(redirect.status_code, 301)
  assert.equal(redirect.is_active, true)
  assert.equal(redirect.raw_payload.sources, serialized)
})

test("protects media paths from traversal and keeps missing attachments and loose inline files distinct", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "startupflash-media-"))
  const uploads = path.join(directory, "uploads")
  await fs.mkdir(path.join(uploads, "2025", "01"), { recursive: true })
  await fs.writeFile(path.join(uploads, "2025", "01", "loose.png"), Buffer.from("loose-image"))
  const post = {
    ID: "100", post_type: "post", post_status: "publish", post_name: "story",
    post_title: "Story", post_excerpt: "", post_content: '<img src="/wp-content/uploads/2025/01/loose.png">'
  }
  const attachment = {
    ID: "200", post_type: "attachment", post_status: "inherit", post_name: "missing",
    post_title: "Missing", post_mime_type: "image/png", guid: ""
  }
  const article = { id: makeTargetId("wp_posts", 100), legacy_wp_id: 100, featured_media_id: null }
  try {
    const result = await transformMedia({
      posts: [post, attachment],
      articles: [article],
      uploadsRoot: uploads,
      postmeta: [
        { meta_id: "1", post_id: "200", meta_key: "_wp_attached_file", meta_value: "2025/01/missing.png" }
      ]
    })
    assert.equal(result.media.length, 1)
    assert.equal(result.media[0].storage_status, "unresolved_missing_source")
    assert.equal(result.missingAttachments[0].attachmentId, 200)
    assert.equal(result.looseInlineFiles.length, 1)
    assert.equal(result.looseInlineFiles[0].storage_status, "present_unlinked_no_attachment")
    assert.equal(result.looseInlineFiles[0].inline_wp_article_ids[0], 100)
    assert.equal(result.inlineRelationships.length, 0)
    assert.throws(() => validateRelativePath("../secret.txt", uploads), /unsafe segment/)
    assert.throws(() => validateRelativePath("C:/secret.txt", uploads), /must be relative/)
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
})

test("filters authentication-like user metadata and retains safe raw metadata values", () => {
  const transformed = transformWordPressMetadata({
    postmeta: [{ meta_id: "1", post_id: "10", meta_key: "rank_math_title", meta_value: "Title" }],
    termmeta: [],
    usermeta: [
      { umeta_id: "2", user_id: "5", meta_key: "description", meta_value: "Author bio" },
      { umeta_id: "3", user_id: "5", meta_key: "session_tokens", meta_value: "must-not-retain" }
    ]
  })
  assert.equal(transformed.rows.length, 2)
  assert.equal(transformed.excluded.usermeta, 1)
  assert.equal(JSON.stringify(transformed).includes("must-not-retain"), false)
})

test("source-map payloads omit account credentials and redact token metadata", () => {
  const user = safeSourcePayload("wp_users", {
    ID: "5",
    display_name: "Public Name",
    user_nicename: "public-name",
    user_url: "https://example.test",
    user_email: "private@example.test",
    user_login: "private-login",
    user_pass: "password-hash",
    user_activation_key: "activation-secret"
  })
  assert.deepEqual(user, {
    ID: "5",
    display_name: "Public Name",
    user_nicename: "public-name",
    user_url: "https://example.test"
  })
  const metadata = safeSourcePayload("wp_postmeta", {
    meta_id: "8", post_id: "9", meta_key: "refresh_token", meta_value: "secret-token"
  })
  assert.equal(metadata.meta_value, "[excluded-sensitive-field]")
})

test("archives unsupported subscriber and form rows without personal values", () => {
  const tables = Object.fromEntries(ARCHIVE_TABLES.map((table) => [table, []]))
  tables.wp_mailpoet_subscribers = [{
    id: "42",
    email: "subscriber@example.test",
    first_name: "Private",
    last_name: "Person",
    status: "subscribed",
    segment_id: "7",
    unsubscribe_token: "private-token"
  }]
  tables.wp_fluentform_submission_meta = [{
    id: "9",
    response_id: "42",
    form_id: "3",
    meta_key: "submission_context",
    value: JSON.stringify({ email: "submitter@example.test", source: "landing-page" })
  }]

  const { sourceMap, summary } = transformUnsupportedTables(tables)
  const subscriber = sourceMap.find((row) => row.source_table === "wp_mailpoet_subscribers")
  const formMeta = sourceMap.find((row) => row.source_table === "wp_fluentform_submission_meta")

  assert.equal(ARCHIVE_TABLES.length, 45)
  assert.equal(summary.sourceRows, 2)
  assert.equal(subscriber.source_primary_key, "42")
  assert.equal(subscriber.import_status, "archived")
  assert.equal(subscriber.raw_payload.fields.status, "subscribed")
  assert.equal(subscriber.raw_payload.fields.segment_id, "7")
  assert.equal(formMeta.source_primary_key, "9")
  assert.equal(formMeta.raw_payload.fields.value.source, "landing-page")
  assert.equal(JSON.stringify(sourceMap).includes("subscriber@example.test"), false)
  assert.equal(JSON.stringify(sourceMap).includes("submitter@example.test"), false)
  assert.equal(JSON.stringify(sourceMap).includes("private-token"), false)
  assert.ok(summary.exclusions.some((item) =>
    item.table === "wp_mailpoet_subscribers" && item.path === "email" && item.reason === "subscriber_contact_information"
  ))
})

test("uses deterministic fallback identities and excludes opaque subscriber IP rows", () => {
  const tables = Object.fromEntries(ARCHIVE_TABLES.map((table) => [table, []]))
  tables.wp_mailpoet_subscriber_ips = [{ ip: "192.0.2.10" }]
  const first = transformUnsupportedTables(tables).sourceMap[0]
  const second = transformUnsupportedTables(tables).sourceMap[0]

  assert.equal(first.source_primary_key, second.source_primary_key)
  assert.match(first.source_primary_key, /^row:1:/)
  assert.equal(first.import_status, "excluded")
  assert.equal(JSON.stringify(first.raw_payload).includes("192.0.2.10"), false)
  assert.equal(first.raw_payload.excluded_fields[0].reason, "personal_ip_address")
})

test("redacts nested and base64-encoded serialized secrets from unsupported values", () => {
  const tables = Object.fromEntries(ARCHIVE_TABLES.map((table) => [table, []]))
  const encoded = Buffer.from(JSON.stringify({
    label: "safe",
    credentials: { access_token: "private-token" }
  })).toString("base64")
  tables.wp_fluentform_submission_meta = [{
    id: "12",
    response_id: "8",
    form_id: "3",
    value: encoded
  }]
  tables.wp_options = [{
    option_id: "1",
    option_name: "site_settings",
    option_value: JSON.stringify({
      connectToken: "private-token",
      tokenType: "Bearer",
      publicSetting: "safe"
    })
  }]
  const { sourceMap } = transformUnsupportedTables(tables)
  const row = sourceMap.find((item) => item.source_table === "wp_fluentform_submission_meta")
  const option = sourceMap.find((item) => item.source_table === "wp_options")

  assert.equal(row.raw_payload.fields.value.label, "safe")
  assert.equal(JSON.stringify(row).includes("private-token"), false)
  assert.ok(row.raw_payload.excluded_fields.some((item) =>
    item.path === "value.credentials" && item.reason === "sensitive_or_personal_field"
  ))
  assert.equal(option.raw_payload.fields.option_value.publicSetting, "safe")
  assert.equal(JSON.stringify(option).includes("private-token"), false)
  assert.ok(option.raw_payload.excluded_fields.some((item) => item.path === "option_value.connectToken"))
  assert.ok(option.raw_payload.excluded_fields.some((item) => item.path === "option_value.tokenType"))
})

test("omits SEO metadata values when sanitization removes all nested personal data", () => {
  const transformed = transformWordPressMetadata({
    postmeta: [{
      meta_id: "1",
      post_id: "10",
      meta_key: "rank_math_custom_json",
      meta_value: JSON.stringify({ email: "private@example.test" })
    }],
    termmeta: [],
    usermeta: []
  })

  assert.equal(transformed.rows.length, 0)
  assert.equal(transformed.excluded.postmeta, 1)
  assert.equal(JSON.stringify(transformed).includes("private@example.test"), false)
})

test("deterministic target identity remains stable across repeat transformations", () => {
  assert.equal(makeTargetId("wp_posts", 3097), makeTargetId("wp_posts", 3097))
  assert.notEqual(makeTargetId("wp_posts", 3097), makeTargetId("wp_posts", 3098))
})

