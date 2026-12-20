import { configuredApiOrigin } from "./api.js"

const API_ORIGIN = import.meta.env?.DEV
  ? ""
  : configuredApiOrigin(
    import.meta.env?.VITE_API_BASE_URL || "https://api.startupflash.in"
  )

const DEFAULT_TIMEOUT_MS = 20000

export class CmsApiError extends Error {
  constructor(message, { status = 500, code = "request_failed", retryAfterSeconds = null, details = null } = {}) {
    super(message)
    this.name = "CmsApiError"
    this.status = status
    this.code = code
    this.retryAfterSeconds = retryAfterSeconds
    this.details = details
  }
}

function buildQueryString(params = {}) {
  const sp = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue
    sp.set(key, String(value))
  }
  const encoded = sp.toString()
  return encoded ? `?${encoded}` : ""
}

function extractErrorPayload(payload, status) {
  const message = typeof payload?.error === "string"
    ? payload.error
    : payload?.error?.message || `Request failed (${status})`
  const code = payload?.error?.code || "request_failed"
  const details = payload?.error?.details || null
  return { message, code, details }
}

export function createCmsClient({
  getCsrfToken = () => null,
  refreshSession = null,
  fetchImpl = fetch,
  createXhr = () => new XMLHttpRequest(),
  apiOrigin = API_ORIGIN
} = {}) {
  async function requestJson(path, {
    method = "GET",
    body,
    rawEnvelope = false,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    allowRefreshRetry = true,
    csrfOverride = null
  } = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)

    const headers = {}
    if (body !== undefined) {
      headers["Content-Type"] = "application/json"
    }
    const csrfToken = csrfOverride || getCsrfToken?.()
    if (method !== "GET" && method !== "HEAD" && csrfToken) {
      headers["X-CSRF-Token"] = csrfToken
    }

    let response
    try {
      response = await fetchImpl(`${apiOrigin}${path}`, {
        method,
        headers,
        credentials: "include",
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal
      })
    } catch (error) {
      clearTimeout(timer)
      if (error?.name === "AbortError") {
        throw new CmsApiError("Request timed out. Please try again.", { status: 504, code: "timeout" })
      }
      throw new CmsApiError("Network request failed. Check your connection.", { status: 0, code: "network_error" })
    } finally {
      clearTimeout(timer)
    }

    if (response.status === 401 && allowRefreshRetry && typeof refreshSession === "function") {
      const refreshed = await refreshSession({ force: true, useRefreshEndpoint: true }).catch(() => null)
      if (refreshed?.user) {
        return requestJson(path, {
          method,
          body,
          rawEnvelope,
          timeoutMs,
          allowRefreshRetry: false,
          csrfOverride: refreshed.csrfToken || null
        })
      }
    }

    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      const { message, code, details } = extractErrorPayload(payload, response.status)
      const retryHeader = Number(response.headers?.get?.("retry-after"))
      throw new CmsApiError(message, {
        status: response.status,
        code,
        details,
        retryAfterSeconds: Number.isFinite(retryHeader) && retryHeader > 0 ? retryHeader : null
      })
    }

    if (rawEnvelope) {
      return payload
    }
    return payload?.data !== undefined ? payload.data : payload
  }

  function uploadBinaryWithXhr(
    file,
    { altText = "", caption = "", width = null, height = null, onProgress, csrfOverride = null } = {},
    allowRefreshRetry = true
  ) {
    return new Promise((resolve, reject) => {
      const xhr = createXhr()
      xhr.open("POST", `${apiOrigin}/api/v1/cms/media/upload`, true)
      xhr.withCredentials = true
      xhr.timeout = 60000

      xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream")
      const csrfToken = csrfOverride || getCsrfToken?.()
      if (csrfToken) {
        xhr.setRequestHeader("X-CSRF-Token", csrfToken)
      }
      if (altText) {
        xhr.setRequestHeader("X-Media-Alt-Text", encodeURIComponent(String(altText).slice(0, 500)))
      }
      if (caption) {
        xhr.setRequestHeader("X-Media-Caption", encodeURIComponent(String(caption).slice(0, 500)))
      }
      if (Number.isInteger(Number(width)) && Number(width) > 0) {
        xhr.setRequestHeader("X-Media-Width", String(Math.round(Number(width))))
      }
      if (Number.isInteger(Number(height)) && Number(height) > 0) {
        xhr.setRequestHeader("X-Media-Height", String(Math.round(Number(height))))
      }

      if (xhr.upload && typeof onProgress === "function") {
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) {
            onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)))
          }
        }
      }

      xhr.onload = async () => {
        if (xhr.status === 401 && allowRefreshRetry && typeof refreshSession === "function") {
          try {
            const refreshed = await refreshSession({ force: true, useRefreshEndpoint: true })
            if (refreshed?.user) {
              const retried = await uploadBinaryWithXhr(
                file,
                { altText, caption, width, height, onProgress, csrfOverride: refreshed.csrfToken || null },
                false
              )
              resolve(retried)
              return
            }
          } catch {
            // Fall through to 401 error below
          }
        }

        let parsed
        try {
          parsed = xhr.responseText ? JSON.parse(xhr.responseText) : {}
        } catch {
          parsed = {}
        }

        if (xhr.status >= 200 && xhr.status < 300) {
          if (typeof onProgress === "function") onProgress(100)
          resolve(parsed?.data ?? parsed)
          return
        }

        const { message, code, details } = extractErrorPayload(parsed, xhr.status)
        reject(new CmsApiError(message, { status: xhr.status, code, details }))
      }

      xhr.onerror = () => {
        reject(new CmsApiError("Upload failed due to a network error", { status: 0, code: "network_error" }))
      }
      xhr.ontimeout = () => {
        reject(new CmsApiError("Media upload timed out", { status: 504, code: "timeout" }))
      }

      xhr.send(file)
    })
  }

  return {
    getDashboard() {
      return requestJson("/api/v1/cms/dashboard")
    },

    async listArticles(params = {}) {
      const payload = await requestJson(`/api/v1/cms/articles${buildQueryString(params)}`, {
        rawEnvelope: true
      })
      return {
        items: Array.isArray(payload?.data) ? payload.data : [],
        pagination: payload?.pagination || { page: 1, limit: 20, total: 0, totalPages: 1 }
      }
    },

    getArticle(articleId) {
      return requestJson(`/api/v1/cms/articles/${encodeURIComponent(articleId)}`)
    },

    createArticle(articlePayload) {
      return requestJson("/api/v1/cms/articles", {
        method: "POST",
        body: articlePayload
      })
    },

    updateArticle(articleId, patchPayload) {
      return requestJson(`/api/v1/cms/articles/${encodeURIComponent(articleId)}`, {
        method: "PATCH",
        body: patchPayload
      })
    },

    submitArticle(articleId, comment = "") {
      return requestJson(`/api/v1/cms/articles/${encodeURIComponent(articleId)}/submit`, {
        method: "POST",
        body: comment ? { comment } : {}
      })
    },

    reviewArticle(articleId, { action, comment = "" }) {
      return requestJson(`/api/v1/cms/articles/${encodeURIComponent(articleId)}/review`, {
        method: "POST",
        body: { action, comment }
      })
    },

    publishArticle(articleId, { publishedAt = null, comment = "" } = {}) {
      return requestJson(`/api/v1/cms/articles/${encodeURIComponent(articleId)}/publish`, {
        method: "POST",
        body: {
          ...(publishedAt ? { publishedAt } : {}),
          ...(comment ? { comment } : {})
        }
      })
    },

    scheduleArticle(articleId, { publishedAt, comment = "" }) {
      return requestJson(`/api/v1/cms/articles/${encodeURIComponent(articleId)}/schedule`, {
        method: "POST",
        body: {
          publishedAt,
          ...(comment ? { comment } : {})
        }
      })
    },

    listAuthors() {
      return requestJson("/api/v1/cms/authors")
    },

    listCategories() {
      return requestJson("/api/v1/cms/categories")
    },

    createCategory(payload) {
      return requestJson("/api/v1/cms/categories", {
        method: "POST",
        body: payload
      })
    },

    updateCategory(categoryId, payload) {
      return requestJson(`/api/v1/cms/categories/${encodeURIComponent(categoryId)}`, {
        method: "PATCH",
        body: payload
      })
    },

    listTags() {
      return requestJson("/api/v1/cms/tags")
    },

    createTag(payload) {
      return requestJson("/api/v1/cms/tags", {
        method: "POST",
        body: payload
      })
    },

    async listMedia(params = {}) {
      const payload = await requestJson(`/api/v1/cms/media${buildQueryString(params)}`, {
        rawEnvelope: true
      })
      return {
        items: Array.isArray(payload?.data) ? payload.data : [],
        pagination: payload?.pagination || { page: 1, limit: 24, total: 0, totalPages: 1 }
      }
    },

    uploadMedia(file, options = {}) {
      return uploadBinaryWithXhr(file, options)
    },

    updateMedia(mediaId, payload) {
      return requestJson(`/api/v1/cms/media/${encodeURIComponent(mediaId)}`, {
        method: "PATCH",
        body: payload
      })
    },

    deleteMedia(mediaId) {
      return requestJson(`/api/v1/cms/media/${encodeURIComponent(mediaId)}`, {
        method: "DELETE"
      })
    },

    listUsers() {
      return requestJson("/api/v1/admin/users")
    },

    updateUserStatus(userId, isActive) {
      return requestJson(`/api/v1/admin/users/${encodeURIComponent(userId)}/status`, {
        method: "PATCH",
        body: { isActive: Boolean(isActive) }
      })
    },

    updateUserRoles(userId, roles) {
      return requestJson(`/api/v1/admin/users/${encodeURIComponent(userId)}/roles`, {
        method: "PATCH",
        body: { roles }
      })
    },

    syncUserSupabase(userId) {
      return requestJson(`/api/v1/admin/users/${encodeURIComponent(userId)}/sync-supabase`, {
        method: "POST",
        body: {}
      })
    },

    listAuditLogs(limit = 40) {
      return requestJson(`/api/v1/admin/audit-logs${buildQueryString({ limit })}`)
    },

    listInvitations() {
      return requestJson("/api/v1/auth/invitations")
    },

    createInvitation({ email, role }) {
      return requestJson("/api/v1/auth/invitations", {
        method: "POST",
        body: { email, role }
      })
    },

    revokeInvitation(invitationId) {
      return requestJson(`/api/v1/auth/invitations/${encodeURIComponent(invitationId)}`, {
        method: "DELETE",
        body: {}
      })
    },

    aiHeadlines(payload) {
      return requestJson("/api/v1/cms/ai/headlines", {
        method: "POST",
        body: payload,
        timeoutMs: 30000
      })
    },

    aiSlug(payload) {
      return requestJson("/api/v1/cms/ai/slug", {
        method: "POST",
        body: payload,
        timeoutMs: 30000
      })
    },

    aiTags(payload) {
      return requestJson("/api/v1/cms/ai/tags", {
        method: "POST",
        body: payload,
        timeoutMs: 30000
      })
    },

    aiSeo(payload) {
      return requestJson("/api/v1/cms/ai/seo", {
        method: "POST",
        body: payload,
        timeoutMs: 30000
      })
    },

    aiAnalyze(payload) {
      return requestJson("/api/v1/cms/ai/analyze", {
        method: "POST",
        body: payload,
        timeoutMs: 35000
      })
    },

    aiInternalLinks(payload) {
      return requestJson("/api/v1/cms/ai/internal-links", {
        method: "POST",
        body: payload,
        timeoutMs: 30000
      })
    },

    getAiEmbeddingsStatus() {
      return requestJson("/api/v1/cms/ai/embeddings/status")
    },

    reindexAiEmbeddings(payload = {}) {
      return requestJson("/api/v1/cms/ai/embeddings/reindex", {
        method: "POST",
        body: payload,
        timeoutMs: 45000
      })
    },

    getAiUsage(params = {}) {
      return requestJson(`/api/v1/cms/ai/usage${buildQueryString(params)}`)
    }
  }
}
