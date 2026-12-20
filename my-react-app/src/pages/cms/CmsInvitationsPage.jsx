import { useCallback, useEffect, useState } from "react"
import { Helmet } from "react-helmet-async"
import { useAuth } from "../../hooks/useAuth"
import { useCmsApi } from "../../hooks/useCmsApi"
import { useToast } from "../../hooks/useToast"
import ConfirmDialog from "../../components/cms/ConfirmDialog"
import { formatCmsDate } from "../../components/cms/cms-utils"
import { RoleBadge } from "../../components/cms/WorkflowStatusBadge"

function getInvitationStatus(inv) {
  if (inv.acceptedAt) return { label: "Accepted", tone: "success" }
  if (inv.revokedAt) return { label: "Revoked", tone: "muted" }
  if (inv.expiresAt && new Date(inv.expiresAt).getTime() <= Date.now()) {
    return { label: "Expired", tone: "warning" }
  }
  return { label: "Pending", tone: "amber" }
}

function CmsInvitationsPage() {
  const cmsApi = useCmsApi()
  const toast = useToast()
  const { hasPermission } = useAuth()

  const canCreate = hasPermission("invitations.create")
  const canRevoke = hasPermission("invitations.revoke")

  const [invitations, setInvitations] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")

  const [email, setEmail] = useState("")
  const [role, setRole] = useState("author")
  const [creating, setCreating] = useState(false)
  const [latestDevLink, setLatestDevLink] = useState("")
  const [revokeTarget, setRevokeTarget] = useState(null)
  const [revoking, setRevoking] = useState(false)

  const loadInvitations = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const data = await cmsApi.listInvitations()
      setInvitations(Array.isArray(data) ? data : [])
    } catch (err) {
      setError(err.message || "Unable to load invitations")
    } finally {
      setLoading(false)
    }
  }, [cmsApi])

  useEffect(() => {
    const timer = Promise.resolve().then(() => loadInvitations())
    return () => { void timer }
  }, [loadInvitations])

  async function handleCreateInvitation(event) {
    event.preventDefault()
    if (!email.trim()) return
    setCreating(true)
    setLatestDevLink("")
    try {
      const res = await cmsApi.createInvitation({ email: email.trim(), role })
      setEmail("")
      if (res?.devInvitePath && typeof window !== "undefined") {
        setLatestDevLink(`${window.location.origin}${res.devInvitePath}`)
        toast.success("Invitation created. Development activation link displayed below.")
      } else {
        toast.success(`Invitation email sent via ${res?.deliveryMode || "email provider"}.`)
      }
      await loadInvitations()
    } catch (err) {
      toast.error(err.message || "Failed to send invitation")
    } finally {
      setCreating(false)
    }
  }

  async function confirmRevoke() {
    if (!revokeTarget) return
    setRevoking(true)
    try {
      await cmsApi.revokeInvitation(revokeTarget.id)
      setRevokeTarget(null)
      toast.success("Invitation revoked.")
      await loadInvitations()
    } catch (err) {
      toast.error(err.message || "Unable to revoke invitation")
    } finally {
      setRevoking(false)
    }
  }

  return (
    <div className="cms-stack">
      <Helmet>
        <title>Contributor Invitations | StartupFlash CMS</title>
      </Helmet>

      <div className="cms-page-header">
        <div>
          <p className="cms-page-kicker">INVITATION ONBOARDING</p>
          <h1 className="cms-page-title">Contributor Invitations</h1>
          <p className="cms-page-subtitle">
            Invite internal authors and external guest contributors with single-use hashed onboarding tokens.
          </p>
        </div>
      </div>

      {canCreate && (
        <section className="cms-card cms-stack">
          <h2 className="cms-card-title">Send Contributor Invitation</h2>
          <form className="cms-filter-bar" onSubmit={handleCreateInvitation} style={{ marginBottom: 0 }}>
            <input
              type="email"
              className="cms-input"
              placeholder="contributor@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
            <select
              className="cms-select"
              value={role}
              onChange={(e) => setRole(e.target.value)}
              aria-label="Invited contributor role"
            >
              <option value="author">Internal Author</option>
              <option value="guest_author">Guest Author</option>
            </select>
            <button type="submit" className="cms-btn cms-btn-gold" disabled={creating}>
              {creating ? "Creating..." : "Send Invitation"}
            </button>
          </form>

          {latestDevLink && (
            <div className="cms-alert cms-alert-info" style={{ marginBottom: 0 }}>
              <strong>Development Onboarding Link (copy & open in private/incognito window):</strong>
              <div className="cms-code-box" style={{ marginTop: "0.45rem" }}>{latestDevLink}</div>
              <button
                type="button"
                className="cms-btn cms-btn-secondary cms-btn-sm"
                style={{ marginTop: "0.5rem" }}
                onClick={() => {
                  navigator.clipboard?.writeText(latestDevLink)
                  toast.info("Activation link copied to clipboard.")
                }}
              >
                Copy Activation Link
              </button>
            </div>
          )}
        </section>
      )}

      <section className="cms-card">
        <div className="cms-card-header">
          <h2 className="cms-card-title">Invitation History</h2>
          <button type="button" className="cms-text-link" onClick={loadInvitations}>Refresh</button>
        </div>

        {error && <div className="cms-alert cms-alert-error">{error}</div>}

        {loading ? (
          <div className="cms-skeleton" style={{ height: "180px" }} />
        ) : invitations.length === 0 ? (
          <div className="cms-empty-state">
            <h3>No invitations yet</h3>
            <p>Use the form above to onboard an Internal Author or Guest Author.</p>
          </div>
        ) : (
          <div className="cms-table-wrap">
            <table className="cms-table">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Assigned Role</th>
                  <th>Status</th>
                  <th>Invited By</th>
                  <th>Expires</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {invitations.map((inv) => {
                  const status = getInvitationStatus(inv)
                  const isPending = status.label === "Pending"
                  return (
                    <tr key={inv.id}>
                      <td><strong>{inv.email}</strong></td>
                      <td><RoleBadge role={inv.role} /></td>
                      <td>
                        <span className={`cms-badge cms-badge-${status.tone}`}>
                          {status.label}
                        </span>
                      </td>
                      <td>{inv.invitedByName || "Staff"}</td>
                      <td>{formatCmsDate(inv.expiresAt, { includeTime: true })}</td>
                      <td>
                        {canRevoke && isPending && (
                          <button
                            type="button"
                            className="cms-btn cms-btn-danger cms-btn-sm"
                            onClick={() => setRevokeTarget(inv)}
                          >
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="Revoke Invitation"
        message={`Revoke pending invitation for ${revokeTarget?.email || ""}? The activation token will immediately become invalid.`}
        variant="danger"
        confirmLabel="Revoke Invitation"
        busy={revoking}
        onConfirm={confirmRevoke}
        onCancel={() => setRevokeTarget(null)}
      />
    </div>
  )
}

export default CmsInvitationsPage
