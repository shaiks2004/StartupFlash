import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AuthContext } from "./auth-context"
import {
  acceptInvitation as acceptInvitationRequest,
  fetchCurrentSession,
  loginWithPassword,
  logoutSession,
  refreshAuthSession
} from "../services/auth-api"

const AUTH_BROADCAST_CHANNEL = "sf_auth_sync"
const REFRESH_LOCK_NAME = "sf_auth_refresh"

async function runWithBrowserRefreshLock(task) {
  if (typeof navigator !== "undefined" && navigator.locks && typeof navigator.locks.request === "function") {
    return navigator.locks.request(REFRESH_LOCK_NAME, task)
  }
  return task()
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [csrfToken, setCsrfToken] = useState(null)
  const [status, setStatus] = useState("idle")
  const inFlightRefresh = useRef(null)
  const latestSessionRef = useRef(null)
  const lastSyncTimestampRef = useRef(0)
  const channelRef = useRef(null)

  const applySessionState = useCallback((session, { broadcast = false } = {}) => {
    const normalized = session?.user
      ? {
          user: session.user,
          csrfToken: session.csrfToken || null,
          expiresAt: session.expiresAt || null
        }
      : null
    latestSessionRef.current = normalized
    lastSyncTimestampRef.current = Date.now()
    setUser(normalized?.user || null)
    setCsrfToken(normalized?.csrfToken || null)
    setStatus(normalized ? "authenticated" : "unauthenticated")

    if (broadcast && channelRef.current) {
      channelRef.current.postMessage({
        type: normalized ? "session_updated" : "signed_out",
        session: normalized
      })
    }
  }, [])

  useEffect(() => {
    if (typeof BroadcastChannel !== "function") return undefined
    const channel = new BroadcastChannel(AUTH_BROADCAST_CHANNEL)
    channelRef.current = channel
    channel.onmessage = (event) => {
      const payload = event?.data
      if (!payload || typeof payload !== "object") return
      if (payload.type === "session_updated" && payload.session?.user) {
        applySessionState(payload.session, { broadcast: false })
      } else if (payload.type === "signed_out") {
        applySessionState(null, { broadcast: false })
      }
    }
    return () => {
      channelRef.current = null
      channel.close()
    }
  }, [applySessionState])

  const refreshSession = useCallback(async ({ force = false, useRefreshEndpoint = false } = {}) => {
    if (!force && inFlightRefresh.current) {
      return inFlightRefresh.current
    }
    setStatus((prev) => (prev === "idle" ? "loading" : prev))
    const startedAt = Date.now()

    const promise = runWithBrowserRefreshLock(async () => {
      if (!force && lastSyncTimestampRef.current > startedAt && latestSessionRef.current?.user) {
        return latestSessionRef.current
      }
      const activeCsrf = latestSessionRef.current?.csrfToken
      const session = useRefreshEndpoint && activeCsrf
        ? await refreshAuthSession(activeCsrf)
        : await fetchCurrentSession()
      applySessionState(session, { broadcast: true })
      return session
    })
      .catch(() => {
        applySessionState(null, { broadcast: true })
        return null
      })
      .finally(() => {
        inFlightRefresh.current = null
      })

    inFlightRefresh.current = promise
    return promise
  }, [applySessionState])

  const ensureSessionLoaded = useCallback(async () => {
    if (status === "idle") {
      return refreshSession()
    }
    return user ? { user, csrfToken } : null
  }, [csrfToken, refreshSession, status, user])

  const login = useCallback(async ({ email, password }) => {
    const session = await loginWithPassword({ email, password })
    applySessionState(session, { broadcast: true })
    return session
  }, [applySessionState])

  const acceptInvitation = useCallback(async ({ token, displayName, password }) => {
    const session = await acceptInvitationRequest({ token, displayName, password })
    applySessionState(session, { broadcast: true })
    return session
  }, [applySessionState])

  const logout = useCallback(async () => {
    try {
      if (csrfToken) {
        await logoutSession(csrfToken)
      }
    } finally {
      applySessionState(null, { broadcast: true })
    }
  }, [applySessionState, csrfToken])

  const value = useMemo(() => {
    const permissions = user?.permissions || []
    const roles = user?.roles || []
    return {
      user,
      csrfToken,
      status,
      isAuthenticated: Boolean(user),
      isLoading: status === "idle" || status === "loading",
      ensureSessionLoaded,
      refreshSession,
      login,
      acceptInvitation,
      logout,
      hasPermission: (permission) => permissions.includes(permission),
      hasAnyPermission: (required = []) => required.some((perm) => permissions.includes(perm)),
      hasRole: (role) => roles.includes(role)
    }
  }, [
    acceptInvitation,
    csrfToken,
    ensureSessionLoaded,
    login,
    logout,
    refreshSession,
    status,
    user
  ])

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  )
}
