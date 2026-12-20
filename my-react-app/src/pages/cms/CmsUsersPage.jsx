import { useCallback, useEffect, useState } from "react"
import { Helmet } from "react-helmet-async"
import { useAuth } from "../../hooks/useAuth"
import { useCmsApi } from "../../hooks/useCmsApi"
import { useToast } from "../../hooks/useToast"
import ConfirmDialog from "../../components/cms/ConfirmDialog"
import { formatCmsDate } from "../../components/cms/cms-utils"
import { RoleBadge, SyncStatusBadge } from "../../components/cms/WorkflowStatusBadge"

const ROLE_OPTIONS = [
  { key: "admin", label: "Super Admin (Full CMS + Security)", requiresSuperAdmin: true },
  { key: "editor", label: "Editor (Review, Publish, Invite Contributors)", requiresSuperAdmin: false },
  { key: "author", label: "Internal Author (Own Drafts & Media)", requiresSuperAdmin: false },
  { key: "guest_author", label: "Guest Author (External Invited Contributor)", requiresSuperAdmin: false }
]

function CmsUsersPage() {
  const cmsApi = useCmsApi()
  const toast = useToast()
  const { user: currentUser, hasPermission } = useAuth()

  const canManageUsers = hasPermission("users.manage")
  const canManageSuperAdmin = hasPermission("roles.manage.super_admin")

  const [users, setUsers] = useState([])
  const [search, setSearch] = useState("")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")

  const [statusTarget, setStatusTarget] = useState(null)
  const [roleTarget, setRoleTarget] = useState(null)
  const [selectedRoles, setSelectedRoles] = useState([])
  const [busyId, setBusyId] = useState(null)

  const loadUsers = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const data = await cmsApi.listUsers()
      setUsers(Array.isArray(data) ? data : [])
    } catch (err) {
      setError(err.message || "Unable to load users")
    } finally {
      setLoading(false)
    }
  }, [cmsApi])

  useEffect(() => {
    const timer = Promise.resolve().then(() => loadUsers())
    return () => { void timer }
  }, [loadUsers])

  const filteredUsers = users.filter((u) => {
    if (!search.trim()) return true
    const q = search.trim().toLowerCase()
    return (
      String(u.displayName || "").toLowerCase().includes(q)
      || String(u.email || "").toLowerCase().includes(q)
    )
  })

  async function confirmStatusChange() {
    if (!statusTarget) return
    const nextActive = !statusTarget.isActive
    setBusyId(statusTarget.id)
    try {
      const updated = await cmsApi.updateUserStatus(statusTarget.id, nextActive)
      setUsers((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
      setStatusTarget(null)
      toast.success(
        nextActive
          ? `${updated.displayName} reactivated.`
          : `${updated.displayName} deactivated and active CMS sessions revoked.`
      )
    } catch (err) {
      toast.error(err.message || "Failed to update account status")
    } finally {
      setBusyId(null)
    }
  }

  async function confirmRoleUpdate() {
    if (!roleTarget || selectedRoles.length === 0) {
      toast.error("Select at least one role.")
      return
    }
    setBusyId(roleTarget.id)
    try {
      const updated = await cmsApi.updateUserRoles(roleTarget.id, selectedRoles)
      setUsers((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
      setRoleTarget(null)
      toast.success(`Updated roles for ${updated.displayName}.`)
    } catch (err) {
      toast.error(err.message || "Failed to update user roles")
    } finally {
      setBusyId(null)
    }
  }

  async function handleSyncSupabase(target) {
    setBusyId(target.id)
    try {
      const res = await cmsApi.syncUserSupabase(target.id)
      const updated = res?.user || res
      if (updated?.id) {
        setUsers((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
      } else {
        await loadUsers()
      }
      toast.success(`Supabase synchronization checked for ${target.displayName}.`)
    } catch (err) {
      toast.error(err.message || "Supabase sync failed")
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="cms-stack">
      <Helmet>
        <title>Users & Roles | StartupFlash CMS</title>
      </Helmet>

      <div className="cms-page-header">
        <div>
          <p className="cms-page-kicker">ACCESS & RBAC</p>
          <h1 className="cms-page-title">CMS Users & Contributors</h1>
          <p className="cms-page-subtitle">
            Manage roles, account activation, linked author profiles, and Supabase identity sync.
          </p>
        </div>
        <button type="button" className="cms-btn cms-btn-secondary" onClick={loadUsers}>
          Refresh Users
        </button>
      </div>

      <section className="cms-card">
        <div className="cms-filter-bar" style={{ gridTemplateColumns: "minmax(220px, 1fr)" }}>
          <input
            type="search"
            className="cms-input"
            placeholder="Filter by contributor name or email..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {error && <div className="cms-alert cms-alert-error">{error}</div>}

        {loading ? (
          <div className="cms-skeleton" style={{ height: "220px" }} />
        ) : filteredUsers.length === 0 ? (
          <div className="cms-empty-state">
            <h3>No users found</h3>
            <p>Invite new contributors from the Invitations page.</p>
          </div>
        ) : (
          <div className="cms-table-wrap">
            <table className="cms-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Roles & Profile</th>
                  <th>Account Status</th>
                  <th>Supabase Sync</th>
                  <th>Last Login</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredUsers.map((u) => {
                  const isSelf = u.id === currentUser?.id
                  const targetIsAdmin = (u.roles || []).includes("admin")
                  const canModifyTarget = canManageUsers && (!targetIsAdmin || canManageSuperAdmin)

                  return (
                    <tr key={u.id}>
                      <td>
                        <strong>{u.displayName}</strong>
                        {isSelf && <span className="cms-badge cms-badge-neutral" style={{ marginLeft: "0.4rem" }}>You</span>}
                        <span className="cms-slug-sub">{u.email}</span>
                      </td>
                      <td>
                        <div className="cms-chip-list">
                          {(u.roles || []).map((r) => (
                            <RoleBadge key={r} role={r} />
                          ))}
                        </div>
                        {u.author && (
                          <span className="cms-slug-sub">
                            Author: {u.author.displayName} ({u.author.contributorType})
                          </span>
                        )}
                      </td>
                      <td>
                        <span className={`cms-badge ${u.isActive ? "cms-badge-success" : "cms-badge-danger"}`}>
                          {u.isActive ? "Active" : "Deactivated"}
                        </span>
                      </td>
                      <td>
                        <SyncStatusBadge status={u.supabaseSyncStatus} />
                        {u.supabaseSyncLastErrorCode && (
                          <span className="cms-slug-sub">Err: {u.supabaseSyncLastErrorCode}</span>
                        )}
                      </td>
                      <td>{formatCmsDate(u.lastLoginAt, { includeTime: true })}</td>
                      <td>
                        <div className="cms-row-actions">
                          {canModifyTarget && (
                            <button
                              type="button"
                              className="cms-btn cms-btn-secondary cms-btn-sm"
                              disabled={busyId === u.id}
                              onClick={() => {
                                setRoleTarget(u)
                                setSelectedRoles(u.roles || [])
                              }}
                            >
                              Roles
                            </button>
                          )}
                          {canModifyTarget && !isSelf && (
                            <button
                              type="button"
                              className={`cms-btn cms-btn-sm ${u.isActive ? "cms-btn-danger" : "cms-btn-primary"}`}
                              disabled={busyId === u.id}
                              onClick={() => setStatusTarget(u)}
                            >
                              {u.isActive ? "Deactivate" : "Reactivate"}
                            </button>
                          )}
                          {canManageUsers && u.supabaseSyncStatus && u.supabaseSyncStatus !== "synced" && u.supabaseSyncStatus !== "legacy_unlinked" && (
                            <button
                              type="button"
                              className="cms-btn cms-btn-secondary cms-btn-sm"
                              disabled={busyId === u.id}
                              onClick={() => handleSyncSupabase(u)}
                            >
                              Reconcile Sync
                            </button>
                          )}
                        </div>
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
        open={Boolean(statusTarget)}
        title={statusTarget?.isActive ? "Deactivate Contributor Account" : "Reactivate Account"}
        message={
          statusTarget?.isActive
            ? `Deactivating ${statusTarget?.displayName} will immediately revoke all active CMS sessions and ban their Supabase sign-in.`
            : `Reactivating ${statusTarget?.displayName} restores CMS login access and unbans their Supabase identity.`
        }
        variant={statusTarget?.isActive ? "danger" : "primary"}
        confirmLabel={statusTarget?.isActive ? "Deactivate & Revoke Sessions" : "Reactivate Account"}
        busy={Boolean(busyId)}
        onConfirm={confirmStatusChange}
        onCancel={() => setStatusTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(roleTarget)}
        title={`Edit Roles: ${roleTarget?.displayName || ""}`}
        message="Role updates take effect immediately on Neon authorization checks."
        confirmLabel="Save Roles"
        busy={Boolean(busyId)}
        onConfirm={confirmRoleUpdate}
        onCancel={() => setRoleTarget(null)}
      >
        <div className="cms-stack" style={{ gap: "0.5rem" }}>
          {ROLE_OPTIONS.filter((opt) => !opt.requiresSuperAdmin || canManageSuperAdmin).map((opt) => {
            const checked = selectedRoles.includes(opt.key)
            return (
              <label key={opt.key} style={{ display: "flex", alignItems: "center", gap: "0.6rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => {
                    setSelectedRoles((prev) =>
                      prev.includes(opt.key) ? prev.filter((r) => r !== opt.key) : [...prev, opt.key]
                    )
                  }}
                />
                <span style={{ fontSize: "0.9rem" }}>{opt.label}</span>
              </label>
            )
          })}
        </div>
      </ConfirmDialog>
    </div>
  )
}

export default CmsUsersPage
