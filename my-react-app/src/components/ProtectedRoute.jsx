import { useEffect } from "react"
import { Link, Navigate, useLocation } from "react-router-dom"
import { useAuth } from "../hooks/useAuth"
import { getRoleDisplayLabel } from "../services/auth-api"
import "../styles/pages/auth.css"

function ProtectedRoute({
  children,
  requiredPermissions = [],
  requiredRoles = []
}) {
  const location = useLocation()
  const {
    user,
    status,
    isAuthenticated,
    ensureSessionLoaded,
    hasAnyPermission,
    hasRole,
    logout
  } = useAuth()

  useEffect(() => {
    if (status === "idle") {
      ensureSessionLoaded()
    }
  }, [ensureSessionLoaded, status])

  if (status === "idle" || status === "loading") {
    return (
      <div className="route-fallback" role="status" aria-live="polite">
        Verifying editorial session...
      </div>
    )
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location }} />
  }

  const permissionAllowed = requiredPermissions.length === 0
    || hasAnyPermission(requiredPermissions)
  const roleAllowed = requiredRoles.length === 0
    || requiredRoles.some((role) => hasRole(role))

  if (!permissionAllowed || !roleAllowed) {
    return (
      <section className="auth-page">
        <div className="auth-card">
          <p className="auth-kicker">ACCESS RESTRICTED</p>
          <h1>Permission required</h1>
          <p className="auth-subtitle">
            Signed in as <strong>{user.displayName}</strong> ({getRoleDisplayLabel(user.roles)}).
            Your account does not have permission to view this section.
          </p>
          <div className="auth-actions">
            <Link to="/workspace" className="auth-btn-primary">Back to workspace</Link>
            <button type="button" className="auth-btn-secondary" onClick={logout}>
              Sign out
            </button>
          </div>
        </div>
      </section>
    )
  }

  return children
}

export default ProtectedRoute
