import { configuredApiOrigin } from "./api.js"

const API_ORIGIN = import.meta.env?.DEV
  ? ""
  : configuredApiOrigin(
    import.meta.env?.VITE_API_BASE_URL || "https://api.startupflash.in"
  )

const API_AUTH_PATH = "/api/v1/auth"
const DEFAULT_TIMEOUT_MS = 15000

function parseRetryAfterSeconds(headerValue, fallbackSeconds = 2) {
  const numeric = Number(headerValue)
  if (!Number.isFinite(numeric) || numeric <= 0) return fallbackSeconds
  return Math.min(5, Math.max(1, Math.ceil(numeric)))
}

async function authFetchJson(path, {
  method = "GET",
  body,
  csrfToken,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS
} = {}) {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

  const headers = {}
  if (body !== undefined) {
    headers["Content-Type"] = "application/json"
  }
  if (method !== "GET" && method !== "HEAD" && csrfToken) {
    headers["X-CSRF-Token"] = csrfToken
  }

  let response
  try {
    response = await fetchImpl(`${API_ORIGIN}${path}`, {
      method,
      headers,
      credentials: "include",
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal
    })
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("Request timed out", { cause: error })
    }
    throw new Error("Network request failed", { cause: error })
  } finally {
    clearTimeout(timeoutId)
  }

  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message = typeof payload?.error === "string"
      ? payload.error
      : payload?.error?.message || `Request failed: ${response.status}`
    const error = new Error(message)
    error.status = response.status
    error.code = payload?.error?.code || "request_failed"
    if (response.status === 503) {
      error.retryAfterSeconds = parseRetryAfterSeconds(response.headers?.get?.("retry-after"), 2)
    }
    throw error
  }

  return payload?.data ?? payload
}

export async function fetchCurrentSession(options = {}) {
  try {
    return await authFetchJson(`${API_AUTH_PATH}/me`, options)
  } catch (error) {
    if (error.status === 401) return null
    throw error
  }
}

export async function refreshAuthSession(csrfToken, {
  fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  jitterMs = () => Math.floor(100 + Math.random() * 250)
} = {}) {
  if (!csrfToken) {
    return fetchCurrentSession({ fetchImpl })
  }

  try {
    return await authFetchJson(`${API_AUTH_PATH}/refresh`, {
      method: "POST",
      csrfToken,
      fetchImpl
    })
  } catch (error) {
    if (error.status === 503) {
      const waitMs = (parseRetryAfterSeconds(error.retryAfterSeconds, 2) * 1000) + jitterMs()
      await sleep(waitMs)
      try {
        return await authFetchJson(`${API_AUTH_PATH}/refresh`, {
          method: "POST",
          csrfToken,
          fetchImpl
        })
      } catch (retryError) {
        if (retryError.status === 401) return null
        throw retryError
      }
    }
    if (error.status === 401) return null
    throw error
  }
}

export function loginWithPassword({ email, password }) {
  return authFetchJson(`${API_AUTH_PATH}/login`, {
    method: "POST",
    body: { email, password }
  })
}

export function logoutSession(csrfToken) {
  return authFetchJson(`${API_AUTH_PATH}/logout`, {
    method: "POST",
    csrfToken
  })
}

export function verifyInvitationToken(token) {
  return authFetchJson(`${API_AUTH_PATH}/invitations/verify`, {
    method: "POST",
    body: { token }
  })
}

export function acceptInvitation({ token, displayName, password }) {
  return authFetchJson(`${API_AUTH_PATH}/invitations/accept`, {
    method: "POST",
    body: { token, displayName, password }
  })
}

export function getRoleDisplayLabel(roles = []) {
  if (roles.includes("admin")) return "Super Admin"
  if (roles.includes("editor")) return "Editor"
  if (roles.includes("author")) return "Internal Author"
  if (roles.includes("guest_author")) return "Guest Author"
  return "Contributor"
}
