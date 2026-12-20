import { useEffect, useState } from "react"
import { Helmet } from "react-helmet-async"
import { Navigate, useLocation, useNavigate } from "react-router-dom"
import { useAuth } from "../hooks/useAuth"
import "../styles/pages/auth.css"

function getDefaultCmsRoute(user) {
  const roles = user?.roles || []
  if (roles.includes("admin") || roles.includes("editor")) {
    return "/admin"
  }
  return "/workspace"
}

function LoginPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const { user, status, isAuthenticated, ensureSessionLoaded, login } = useAuth()
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState("")

  const requestedPath = location.state?.from?.pathname || null

  useEffect(() => {
    if (status === "idle") {
      ensureSessionLoaded()
    }
  }, [ensureSessionLoaded, status])

  if (isAuthenticated) {
    return <Navigate to={requestedPath || getDefaultCmsRoute(user)} replace />
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError("")
    if (!email.trim() || !password) {
      setError("Please enter your email and password.")
      return
    }
    setSubmitting(true)
    try {
      const session = await login({ email: email.trim(), password })
      navigate(requestedPath || getDefaultCmsRoute(session?.user), { replace: true })
    } catch (err) {
      setError(err.message || "Invalid email or password")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section className="auth-page">
      <Helmet>
        <title>Contributor Sign In | StartupFlash</title>
        <meta name="robots" content="noindex" />
      </Helmet>

      <div className="auth-card">
        <p className="auth-kicker">STARTUPFLASH CMS</p>
        <h1>Sign in</h1>
        <p className="auth-subtitle">
          Invitation-only contributor and editorial access. Public registration is disabled.
        </p>

        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}

        <form className="auth-form" onSubmit={handleSubmit} noValidate>
          <div className="auth-field">
            <label htmlFor="auth-email">Email</label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </div>

          <div className="auth-field">
            <label htmlFor="auth-password">Password</label>
            <div style={{ display: "flex", gap: "0.5rem" }}>
              <input
                id="auth-password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                style={{ flex: 1 }}
                required
              />
              <button
                type="button"
                className="auth-btn-secondary"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
          </div>

          <div className="auth-actions">
            <button type="submit" className="auth-btn-primary" disabled={submitting}>
              {submitting ? "Signing in..." : "Sign in"}
            </button>
          </div>
        </form>
      </div>
    </section>
  )
}

export default LoginPage
