import { useEffect, useState } from "react"
import { Helmet } from "react-helmet-async"
import { Link, useNavigate } from "react-router-dom"
import { useAuth } from "../hooks/useAuth"
import { getRoleDisplayLabel, verifyInvitationToken } from "../services/auth-api"
import "../styles/pages/auth.css"

function extractFragmentToken() {
  if (typeof window === "undefined") return ""
  const hash = window.location.hash.replace(/^#/, "")
  if (!hash) return ""
  const params = new URLSearchParams(hash)
  const token = params.get("token") || ""
  if (token && window.history?.replaceState) {
    window.history.replaceState(null, "", window.location.pathname)
  }
  return token
}

function AcceptInvitationPage() {
  const navigate = useNavigate()
  const { acceptInvitation } = useAuth()
  const [token] = useState(() => extractFragmentToken())
  const [invitation, setInvitation] = useState(null)
  const [verifying, setVerifying] = useState(Boolean(token))
  const [verifyError, setVerifyError] = useState(
    token ? "" : "Invitation token is missing or invalid."
  )
  const [displayName, setDisplayName] = useState("")
  const [password, setPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState("")

  useEffect(() => {
    if (!token) return undefined
    let active = true
    verifyInvitationToken(token)
      .then((details) => {
        if (!active) return
        setInvitation(details)
        setVerifyError("")
      })
      .catch((err) => {
        if (!active) return
        setVerifyError(err.message || "Invitation link is invalid or expired.")
      })
      .finally(() => {
        if (active) setVerifying(false)
      })
    return () => {
      active = false
    }
  }, [token])

  async function handleSubmit(event) {
    event.preventDefault()
    setSubmitError("")

    if (displayName.trim().length < 2) {
      setSubmitError("Display name must be at least 2 characters.")
      return
    }
    if (password.length < 12) {
      setSubmitError("Password must be at least 12 characters.")
      return
    }
    if (password !== confirmPassword) {
      setSubmitError("Passwords do not match.")
      return
    }

    setSubmitting(true)
    try {
      await acceptInvitation({
        token,
        displayName: displayName.trim(),
        password
      })
      navigate("/workspace", { replace: true })
    } catch (err) {
      setSubmitError(err.message || "Unable to accept invitation.")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section className="auth-page">
      <Helmet>
        <title>Accept Invitation | StartupFlash</title>
        <meta name="robots" content="noindex" />
      </Helmet>

      <div className="auth-card">
        <p className="auth-kicker">INVITATION ONBOARDING</p>
        <h1>Activate contributor account</h1>

        {verifying && (
          <p className="auth-subtitle">Validating your invitation...</p>
        )}

        {!verifying && verifyError && (
          <>
            <p className="auth-error" role="alert">
              {verifyError}
            </p>
            <div className="auth-actions">
              <Link to="/login" className="auth-btn-secondary">
                Go to sign in
              </Link>
            </div>
          </>
        )}

        {!verifying && invitation && (
          <>
            <div className="auth-meta-box">
              <div>
                <strong>Account:</strong> {invitation.maskedEmail}
              </div>
              <div>
                <strong>Assigned Role:</strong> {getRoleDisplayLabel([invitation.role])}
              </div>
              <div>
                <strong>Contributor Profile:</strong>{" "}
                {invitation.contributorType === "guest" ? "Guest Author" : "Internal Author"}
              </div>
            </div>

            {submitError && (
              <p className="auth-error" role="alert">
                {submitError}
              </p>
            )}

            <form className="auth-form" onSubmit={handleSubmit} noValidate>
              <div className="auth-field">
                <label htmlFor="invite-display-name">Byline / Display Name</label>
                <input
                  id="invite-display-name"
                  type="text"
                  autoComplete="name"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  required
                />
              </div>

              <div className="auth-field">
                <label htmlFor="invite-password">Password (minimum 12 characters)</label>
                <input
                  id="invite-password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
                <small style={{ color: password.length >= 12 ? "#166534" : "#64748b" }}>
                  {password.length >= 12
                    ? "Password length requirement met (12+ characters)."
                    : `${Math.max(0, 12 - password.length)} more characters required (minimum 12).`}
                </small>
              </div>

              <div className="auth-field">
                <label htmlFor="invite-password-confirm">Confirm Password</label>
                <input
                  id="invite-password-confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  required
                />
              </div>

              <div className="auth-actions">
                <button type="submit" className="auth-btn-primary" disabled={submitting}>
                  {submitting ? "Activating..." : "Activate account"}
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </section>
  )
}

export default AcceptInvitationPage
