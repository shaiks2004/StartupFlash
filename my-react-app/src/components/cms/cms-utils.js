export function readImageDimensionsFromFile(file) {
  return new Promise((resolve) => {
    if (typeof Image === "undefined" || typeof URL?.createObjectURL !== "function") {
      resolve({ width: null, height: null })
      return
    }
    const objectUrl = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      const dims = {
        width: Number.isInteger(img.naturalWidth) && img.naturalWidth > 0 ? img.naturalWidth : null,
        height: Number.isInteger(img.naturalHeight) && img.naturalHeight > 0 ? img.naturalHeight : null
      }
      URL.revokeObjectURL(objectUrl)
      resolve(dims)
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      resolve({ width: null, height: null })
    }
    img.src = objectUrl
  })
}

export function formatBytes(bytes) {
  if (!Number.isFinite(Number(bytes)) || Number(bytes) <= 0) return "—"
  const val = Number(bytes)
  if (val < 1024) return `${val} B`
  if (val < 1024 * 1024) return `${(val / 1024).toFixed(1)} KB`
  return `${(val / (1024 * 1024)).toFixed(2)} MB`
}

export function formatCmsDate(value, { includeTime = false } = {}) {
  if (!value) return "—"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "—"
  return date.toLocaleString("en-IN", includeTime
    ? { dateStyle: "medium", timeStyle: "short" }
    : { dateStyle: "medium" })
}

export function buildArticleUpdatePayload({
  title = "",
  slug = "",
  excerpt = "",
  contentHtml = "",
  featuredMediaId = null,
  categoryIds = [],
  tagIds = [],
  seo = {}
} = {}) {
  const trimmedSlug = String(slug || "").trim()
  return {
    title: String(title || "").trim(),
    ...(trimmedSlug ? { slug: trimmedSlug } : {}),
    excerpt: String(excerpt || "").trim(),
    contentHtml: typeof contentHtml === "string" ? contentHtml : "",
    featuredMediaId: featuredMediaId || null,
    categoryIds: Array.isArray(categoryIds) ? categoryIds : [],
    tagIds: Array.isArray(tagIds) ? tagIds : [],
    seo: {
      seoTitle: String(seo?.seoTitle || "").trim(),
      metaDescription: String(seo?.metaDescription || "").trim(),
      canonicalUrl: String(seo?.canonicalUrl || "").trim()
    }
  }
}

export function buildArticleCreatePayload(fields = {}, { canAssignAuthor = false } = {}) {
  const basePayload = buildArticleUpdatePayload(fields)
  if (canAssignAuthor && fields.authorId) {
    return {
      ...basePayload,
      authorId: fields.authorId
    }
  }
  return basePayload
}

export function isAiResponseCurrent({ requestToken, activeToken, requestArticleId, currentArticleId }) {
  return requestToken === activeToken && (requestArticleId || null) === (currentArticleId || null)
}

export function mergeSelectedTagId(currentIds = [], tagId) {
  if (!tagId) return Array.isArray(currentIds) ? currentIds : []
  const list = Array.isArray(currentIds) ? currentIds : []
  return list.includes(tagId) ? list : [...list, tagId]
}
