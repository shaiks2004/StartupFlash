import { Helmet } from "react-helmet-async"
import { useAuth } from "../../hooks/useAuth"
import { getRoleDisplayLabel } from "../../services/auth-api"
import { RoleBadge } from "../../components/cms/WorkflowStatusBadge"

function CmsProfilePage() {
  const { user, logout } = useAuth()
  const roles = user?.roles || []
  const permissions = user?.permissions || []

  return (
    <div className="cms-stack">
      <Helmet>
        <title>Profile & Permissions | StartupFlash CMS</title>
      </Helmet>

      <div className="cms-page-header">
        <div>
          <p className="cms-page-kicker">ACCOUNT IDENTITY</p>
          <h1 className="cms-page-title">{user?.displayName || "Contributor Profile"}</h1>
          <p className="cms-page-subtitle">
            Verified identity, author attribution profile, and server-enforced permissions.
          </p>
        </div>
        <button type="button" className="cms-btn cms-btn-secondary" onClick={logout}>
          Sign Out
        </button>
      </div>

      <div className="cms-two-col">
        <section className="cms-card cms-stack">
          <h2 className="cms-card-title">Account & Contributor Profile</h2>
          <div>
            <strong>Email:</strong> <span>{user?.email || "—"}</span>
          </div>
          <div>
            <strong>Primary Role:</strong> <span>{getRoleDisplayLabel(roles)}</span>
          </div>
          <div className="cms-chip-list">
            {roles.map((r) => <RoleBadge key={r} role={r} />)}
          </div>
          {user?.author ? (
            <div style={{ paddingTop: "0.75rem", borderTop: "1px solid var(--cms-border)" }}>
              <h3 style={{ margin: "0 0 0.4rem", fontSize: "0.95rem" }}>Linked Author Byline</h3>
              <p className="cms-muted-note">
                Display Name: <strong>{user.author.displayName}</strong><br />
                Slug: <code>{user.author.slug}</code><br />
                Contributor Type: <strong>{user.author.contributorType === "guest" ? "Guest Author" : "Internal Author"}</strong>
              </p>
            </div>
          ) : (
            <p className="cms-muted-note">No linked author profile.</p>
          )}
        </section>

        <section className="cms-card cms-stack">
          <h2 className="cms-card-title">Server-Enforced Permissions ({permissions.length})</h2>
          <p className="cms-muted-note">
            Permissions are enforced authoritatively by the Cloudflare Worker and Neon PostgreSQL RBAC tables.
          </p>
          <div className="cms-chip-list">
            {permissions.map((perm) => (
              <span key={perm} className="cms-badge cms-badge-neutral">
                <code>{perm}</code>
              </span>
            ))}
          </div>
        </section>
      </div>
    </div>
  )
}

export default CmsProfilePage
