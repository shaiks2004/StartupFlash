const DEFAULT_SUPABASE_TIMEOUT_MS = 5000

class SupabaseAuthError extends Error {
  constructor({
    status = 502,
    code = "supabase_error",
    message = "Authentication upstream request failed",
    category = "upstream_error",
    retryable = false,
    upstreamStatus = null
  } = {}) {
    super(message)
    this.name = "SupabaseAuthError"
    this.status = status
    this.code = code
    this.category = category
    this.retryable = Boolean(retryable)
    this.upstreamStatus = upstreamStatus
  }
}

function normalizeSupabaseBaseUrl(rawUrl) {
  const value = typeof rawUrl === "string" ? rawUrl.trim().replace(/\/+$/, "") : ""
  if (!value) return ""
  try {
    const parsed = new URL(value)
    if (!["https:", "http:"].includes(parsed.protocol)) return ""
    return `${parsed.origin}${parsed.pathname === "/" ? "" : parsed.pathname}`
  } catch {
    return ""
  }
}

function classifySupabaseFailure(status, payload) {
  const rawErrorCode = String(
    payload?.error_code || payload?.error || payload?.code || ""
  ).trim().toLowerCase()
  const rawMessage = String(payload?.msg || payload?.message || payload?.error_description || "").toLowerCase()

  if (status === 429) {
    return {
      code: "rate_limited",
      category: "rate_limited",
      retryable: true,
      message: "Authentication provider rate limit reached"
    }
  }

  if (status >= 500) {
    return {
      code: "supabase_unavailable",
      category: "upstream_5xx",
      retryable: true,
      message: "Authentication provider is temporarily unavailable"
    }
  }

  if (
    rawErrorCode === "invalid_grant"
    || rawErrorCode === "invalid_credentials"
    || rawErrorCode === "refresh_token_not_found"
    || rawErrorCode === "refresh_token_already_used"
    || rawMessage.includes("invalid login credentials")
    || rawMessage.includes("invalid refresh token")
    || rawMessage.includes("already used")
  ) {
    return {
      code: rawErrorCode || "invalid_grant",
      category: "invalid_grant",
      retryable: false,
      message: "Authentication grant is invalid or expired"
    }
  }

  if (
    rawErrorCode === "email_exists"
    || rawErrorCode === "user_already_exists"
    || rawMessage.includes("already been registered")
    || rawMessage.includes("already exists")
  ) {
    return {
      code: "email_exists",
      category: "conflict",
      retryable: false,
      message: "An identity with this email already exists"
    }
  }

  if (status === 404 || rawErrorCode === "user_not_found") {
    return {
      code: "user_not_found",
      category: "not_found",
      retryable: false,
      message: "Authentication identity was not found"
    }
  }

  return {
    code: rawErrorCode || "supabase_bad_request",
    category: "bad_request",
    retryable: false,
    message: "Authentication upstream rejected the request"
  }
}

function createSupabaseAuthClient({
  env = {},
  fetchImpl = fetch,
  timeoutMs = DEFAULT_SUPABASE_TIMEOUT_MS
} = {}) {
  const baseUrl = normalizeSupabaseBaseUrl(env.SUPABASE_URL)
  const anonKey = String(env.SUPABASE_ANON_KEY || env.SUPABASE_PUBLISHABLE_KEY || "").trim()
  const secretKey = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || "").trim()

  function assertConfigured({ requireAdmin = false } = {}) {
    if (!baseUrl) {
      throw new SupabaseAuthError({
        status: 503,
        code: "supabase_not_configured",
        category: "misconfigured",
        retryable: false,
        message: "Supabase URL is not configured"
      })
    }
    if (requireAdmin && !secretKey) {
      throw new SupabaseAuthError({
        status: 503,
        code: "supabase_admin_not_configured",
        category: "misconfigured",
        retryable: false,
        message: "Supabase secret key is not configured"
      })
    }
    if (!requireAdmin && !anonKey && !secretKey) {
      throw new SupabaseAuthError({
        status: 503,
        code: "supabase_key_not_configured",
        category: "misconfigured",
        retryable: false,
        message: "Supabase API key is not configured"
      })
    }
  }

  async function request(path, {
    method = "GET",
    body,
    admin = false,
    bearerToken = null
  } = {}) {
    assertConfigured({ requireAdmin: admin })
    const apiKey = admin ? secretKey : (anonKey || secretKey)
    const headers = {
      apikey: apiKey,
      Accept: "application/json"
    }
    if (bearerToken) {
      headers.Authorization = `Bearer ${bearerToken}`
    } else if (admin) {
      headers.Authorization = `Bearer ${secretKey}`
    } else {
      headers.Authorization = `Bearer ${apiKey}`
    }
    if (body !== undefined) {
      headers["Content-Type"] = "application/json"
    }

    const controller = new AbortController()
    const effectiveTimeoutMs = Math.max(500, Number(timeoutMs) || DEFAULT_SUPABASE_TIMEOUT_MS)
    const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs)

    let response
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal
      })
    } catch (error) {
      const timedOut = error?.name === "AbortError"
      throw new SupabaseAuthError({
        status: 503,
        code: timedOut ? "supabase_timeout" : "supabase_network_error",
        category: timedOut ? "timeout" : "upstream_5xx",
        retryable: true,
        message: timedOut
          ? "Authentication provider timed out"
          : "Authentication provider network request failed"
      })
    } finally {
      clearTimeout(timer)
    }

    if (response.status === 204) {
      return null
    }

    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      const classified = classifySupabaseFailure(response.status, payload)
      throw new SupabaseAuthError({
        status: response.status >= 500 || response.status === 429 ? 503 : response.status,
        code: classified.code,
        category: classified.category,
        retryable: classified.retryable,
        upstreamStatus: response.status,
        message: classified.message
      })
    }

    return payload
  }

  return {
    isConfigured() {
      return Boolean(baseUrl && (anonKey || secretKey))
    },

    isAdminConfigured() {
      return Boolean(baseUrl && secretKey)
    },

    async signInWithPassword({ email, password }) {
      const data = await request("/auth/v1/token?grant_type=password", {
        method: "POST",
        body: { email, password }
      })
      if (!data?.access_token || !data?.refresh_token || !data?.user?.id) {
        throw new SupabaseAuthError({
          status: 502,
          code: "invalid_supabase_response",
          category: "upstream_5xx",
          retryable: false,
          message: "Supabase login response was incomplete"
        })
      }
      return data
    },

    async refreshSession({ refreshToken }) {
      const data = await request("/auth/v1/token?grant_type=refresh_token", {
        method: "POST",
        body: { refresh_token: refreshToken }
      })
      if (!data?.access_token || !data?.refresh_token) {
        throw new SupabaseAuthError({
          status: 502,
          code: "invalid_supabase_response",
          category: "upstream_5xx",
          retryable: false,
          message: "Supabase refresh response was incomplete"
        })
      }
      return data
    },

    async logoutSession({ accessToken, scope = "local", useAdminKey = false } = {}) {
      if (!accessToken) return null
      const normalizedScope = ["local", "global", "others"].includes(scope) ? scope : "local"
      return request(`/auth/v1/logout?scope=${normalizedScope}`, {
        method: "POST",
        admin: Boolean(useAdminKey),
        bearerToken: accessToken
      })
    },

    async createAdminUser({ email, password, emailConfirm = true, appMetadata = {} }) {
      const data = await request("/auth/v1/admin/users", {
        method: "POST",
        admin: true,
        body: {
          email,
          password,
          email_confirm: Boolean(emailConfirm),
          app_metadata: appMetadata
        }
      })
      if (!data?.id) {
        throw new SupabaseAuthError({
          status: 502,
          code: "invalid_supabase_response",
          category: "upstream_5xx",
          retryable: false,
          message: "Supabase admin user response missed user ID"
        })
      }
      return data
    },

    async getAdminUserById({ userId }) {
      return request(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: "GET",
        admin: true
      })
    },

    async findAdminUserByEmail({ email, perPage = 100, maxPages = 10 }) {
      const targetEmail = String(email || "").trim().toLowerCase()
      if (!targetEmail) return null

      for (let page = 1; page <= maxPages; page += 1) {
        const pageData = await request(
          `/auth/v1/admin/users?page=${page}&per_page=${perPage}`,
          { method: "GET", admin: true }
        )
        const users = Array.isArray(pageData?.users) ? pageData.users : []
        const match = users.find((u) => String(u?.email || "").trim().toLowerCase() === targetEmail)
        if (match) return match
        if (users.length < perPage) break
      }
      return null
    },

    async updateAdminUserById({ userId, attributes }) {
      return request(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: "PUT",
        admin: true,
        body: attributes
      })
    },

    async deleteAdminUserById({ userId }) {
      return request(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: "DELETE",
        admin: true
      })
    }
  }
}

module.exports = {
  DEFAULT_SUPABASE_TIMEOUT_MS,
  SupabaseAuthError,
  createSupabaseAuthClient,
  normalizeSupabaseBaseUrl
}
