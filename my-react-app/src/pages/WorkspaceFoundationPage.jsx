import { Helmet } from "react-helmet-async"
import { Link } from "react-router-dom"
import { useAuth } from "../hooks/useAuth"
import { getRoleDisplayLabel } from "../services/auth-api"
import "../styles/pages/auth.css"

function WorkspaceFoundationPage({ section = "workspace" }) {
  const { user, hasAnyPermission, hasRole, logout } = useAuth()
  const roleLabel = getRoleDisplayLabel(user?.roles || [])

  const navLinks = [
    { label: "Writer Workspace", to: "/workspace", allowed: hasAnyPermission(["articles.read.own", "articles.read"]) },
    { label: "Editorial Desk", to: "/workspace?view=editorial", allowed: hasAnyPermission(["articles.review", "articles.publish"]) },
    { label: "Users & Invitations", to: "/admin", allowed: hasAnyPermission(["users.manage", "invitations.read"]) || hasRole("admin") },
    { label: "Public Site", to: "/", allowed: true }
  ].filter((item) => item.allowed)

  return (
    <section className="auth-page">
      <Helmet>
        <title>CMS Workspace | StartupFlash</title>
        <meta name="robots" content="noindex" />
      </Helmet>

      <div className="auth-card auth-card-wide">
        <p className="auth-kicker">AUTHENTICATED CMS FOUNDATION</p>
        <h1>{section === "admin" ? "Administration & Invitations" : "Contributor Workspace"}</h1>
        <p className="auth-subtitle">
          Signed in as <strong>{user?.displayName}</strong> ({user?.email}).
        </p>

        <div className="auth-meta-box">
          <div>
            <strong>Role:</strong> {roleLabel}
          </div>
          {user?.author && (
            <div>
              <strong>Author Profile:</strong> {user.author.displayName} (
              {user.author.contributorType === "guest" ? "Guest Contributor" : "Internal Contributor"})
            </div>
          )}
          <div>
            <strong>Active Permissions:</strong>{" "}
            {Array.isArray(user?.permissions) && user.permissions.length > 0
              ? user.permissions.join(", ")
              : "None"}
          </div>
        </div>

        <nav className="workspace-nav" aria-label="CMS role navigation">
          {navLinks.map((item) => (
            <Link key={item.to} to={item.to} className="workspace-pill">
              {item.label}
            </Link>
          ))}
        </nav>

        <p className="auth-subtitle">
          Phase 1 provides verified session authentication, invitation onboarding, and backend RBAC/ownership enforcement. Full editorial and administrative screens will be built in Phase 2.
        </p>

        <div className="auth-actions">
          <button type="button" className="auth-btn-secondary" onClick={logout}>
            Sign out
          </button>
        </div>
      </div>
    </section>
  )
}

export default WorkspaceFoundationPage
