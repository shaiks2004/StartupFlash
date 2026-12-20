import { useCallback, useEffect, useState } from "react"
import { Helmet } from "react-helmet-async"
import { useAuth } from "../../hooks/useAuth"
import { useCmsApi } from "../../hooks/useCmsApi"
import { useToast } from "../../hooks/useToast"
import { formatCmsDate } from "../../components/cms/cms-utils"

function CmsSettingsPage() {
  const cmsApi = useCmsApi()
  const toast = useToast()
  const { hasPermission } = useAuth()
  const canReadAudit = hasPermission("audit.read")
  const canManageAi = hasPermission("settings.manage") || hasPermission("articles.publish")

  const [auditLogs, setAuditLogs] = useState([])
  const [search, setSearch] = useState("")
  const [loading, setLoading] = useState(canReadAudit)
  const [error, setError] = useState("")

  const [aiStats, setAiStats] = useState(null)
  const [aiUsage, setAiUsage] = useState({ byFeature: [], recent: [] })
  const [reindexing, setReindexing] = useState(false)

  const loadAudit = useCallback(async () => {
    if (!canReadAudit && !canManageAi) return
    setLoading(true)
    setError("")
    try {
      const [logs, stats, usage] = await Promise.all([
        canReadAudit ? cmsApi.listAuditLogs(80) : Promise.resolve([]),
        canManageAi ? cmsApi.getAiEmbeddingsStatus().catch(() => null) : Promise.resolve(null),
        canReadAudit ? cmsApi.getAiUsage({ days: 30, limit: 15 }).catch(() => ({ byFeature: [], recent: [] })) : Promise.resolve({ byFeature: [], recent: [] })
      ])
      setAuditLogs(Array.isArray(logs) ? logs : [])
      setAiStats(stats)
      setAiUsage(usage || { byFeature: [], recent: [] })
    } catch (err) {
      setError(err.message || "Unable to fetch governance data")
    } finally {
      setLoading(false)
    }
  }, [canManageAi, canReadAudit, cmsApi])

  async function handleBatchReindex() {
    setReindexing(true)
    try {
      const summary = await cmsApi.reindexAiEmbeddings({ limit: 5, retryFailed: true })
      toast.success(`Indexed batch: ${summary.succeeded || 0} ready, ${summary.unchanged || 0} unchanged, ${summary.failed || 0} failed.`)
      await loadAudit()
    } catch (err) {
      toast.error(err.message || "Unable to run embedding batch")
    } finally {
      setReindexing(false)
    }
  }

  useEffect(() => {
    const timer = Promise.resolve().then(() => loadAudit())
    return () => { void timer }
  }, [loadAudit])

  const filteredLogs = auditLogs.filter((entry) => {
    if (!search.trim()) return true
    const q = search.trim().toLowerCase()
    return (
      String(entry.action || "").toLowerCase().includes(q)
      || String(entry.entityType || "").toLowerCase().includes(q)
      || String(entry.actor?.email || "").toLowerCase().includes(q)
      || String(entry.actor?.displayName || "").toLowerCase().includes(q)
    )
  })

  return (
    <div className="cms-stack">
      <Helmet>
        <title>Settings & Audit Logs | StartupFlash CMS</title>
      </Helmet>

      <div className="cms-page-header">
        <div>
          <p className="cms-page-kicker">SYSTEM GOVERNANCE</p>
          <h1 className="cms-page-title">Platform Settings & Security Audit</h1>
          <p className="cms-page-subtitle">
            Verified architecture boundaries, authentication policy, and immutable audit events.
          </p>
        </div>
      </div>

      <section className="cms-two-col">
        <div className="cms-card cms-stack">
          <h2 className="cms-card-title">Active CMS Runtime Configuration</h2>
          <p className="cms-muted-note">
            Infrastructure bindings are managed via Cloudflare Workers secrets and Neon PostgreSQL configuration rather than editable frontend payloads.
          </p>
          <ul className="cms-timeline">
            <li>
              <strong>Authentication Boundary</strong>
              <p className="cms-muted-note">Supabase Auth BFF · ES256 JWKS verification · HttpOnly cookies + CSRF token</p>
            </li>
            <li>
              <strong>Authorization Source of Truth</strong>
              <p className="cms-muted-note">Neon PostgreSQL (`users`, `roles`, `permissions`, `user_roles`, `cms_sessions`)</p>
            </li>
            <li>
              <strong>Media Object Storage</strong>
              <p className="cms-muted-note">Tigris S3-compatible bucket (`wordpress/uploads/*` + `cms/uploads/*` via Edge Worker cache)</p>
            </li>
            <li>
              <strong>Registration Policy</strong>
              <p className="cms-muted-note">Public registration disabled · Single-use SHA-256 invitation tokens only</p>
            </li>
          </ul>
        </div>

        <div className="cms-card cms-stack">
          <h2 className="cms-card-title">Editorial & Security Controls</h2>
          <ul className="cms-timeline">
            <li>
              <strong>Author Isolation</strong>
              <p className="cms-muted-note">Internal & Guest Authors edit only linked authored articles and self-uploaded media.</p>
            </li>
            <li>
              <strong>Editorial Separation of Duties</strong>
              <p className="cms-muted-note">Contributors cannot approve or publish their own submissions.</p>
            </li>
            <li>
              <strong>Super Admin Protection</strong>
              <p className="cms-muted-note">Editors cannot elevate users to Super Admin or modify existing Super Admins.</p>
            </li>
          </ul>
        </div>
      </section>

      {canManageAi && aiStats && (
        <section className="cms-card cms-stack">
          <div className="cms-card-header" style={{ marginBottom: 0 }}>
            <div>
              <h2 className="cms-card-title">AI Search Embeddings & Usage</h2>
              <p className="cms-muted-note">
                Model: <code>{aiStats.model}</code> ({aiStats.dimensions}d) · Provider:{" "}
                <strong>{aiStats.configured ? "Configured" : "Not configured"}</strong>
              </p>
            </div>
            <button
              type="button"
              className="cms-btn cms-btn-gold cms-btn-sm"
              disabled={reindexing || !aiStats.configured}
              onClick={handleBatchReindex}
            >
              {reindexing ? "Indexing Batch..." : "Index Pending Batch (up to 5)"}
            </button>
          </div>

          <div className="cms-stat-grid" style={{ marginBottom: 0 }}>
            <div className="cms-stat-card">
              <span className="cms-stat-label">Published Corpus</span>
              <span className="cms-stat-value">{aiStats.totalPublished}</span>
            </div>
            <div className="cms-stat-card">
              <span className="cms-stat-label">Ready Vectors</span>
              <span className="cms-stat-value">{aiStats.ready}</span>
            </div>
            <div className="cms-stat-card">
              <span className="cms-stat-label">Pending / Stale / Unindexed</span>
              <span className="cms-stat-value">{aiStats.pending + aiStats.stale + aiStats.unindexed}</span>
            </div>
            <div className="cms-stat-card">
              <span className="cms-stat-label">Failed</span>
              <span className="cms-stat-value">{aiStats.failed}</span>
            </div>
          </div>

          {aiUsage.byFeature?.length > 0 && (
            <div className="cms-table-wrap">
              <table className="cms-table">
                <thead>
                  <tr>
                    <th>Feature</th>
                    <th>Model</th>
                    <th>Requests</th>
                    <th>Tokens (In / Out)</th>
                    <th>Est. Cost (USD)</th>
                  </tr>
                </thead>
                <tbody>
                  {aiUsage.byFeature.map((row) => (
                    <tr key={`${row.feature}-${row.model}`}>
                      <td><code>{row.feature}</code></td>
                      <td><code>{row.model}</code></td>
                      <td>{row.requestCount} ({row.succeededCount} ok)</td>
                      <td>{row.inputTokens.toLocaleString()} / {row.outputTokens.toLocaleString()}</td>
                      <td>${Number(row.estimatedCostUsd || 0).toFixed(5)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {canReadAudit && (
        <section className="cms-card">
          <div className="cms-card-header">
            <h2 className="cms-card-title">Audit Log Explorer</h2>
            <button type="button" className="cms-text-link" onClick={loadAudit}>Refresh</button>
          </div>

          <div className="cms-filter-bar" style={{ gridTemplateColumns: "minmax(220px, 1fr)" }}>
            <input
              type="search"
              className="cms-input"
              placeholder="Search action, entity type, or actor email..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {error && <div className="cms-alert cms-alert-error">{error}</div>}

          {loading ? (
            <div className="cms-skeleton" style={{ height: "200px" }} />
          ) : filteredLogs.length === 0 ? (
            <p className="cms-muted-note">No audit events match this filter.</p>
          ) : (
            <div className="cms-table-wrap">
              <table className="cms-table">
                <thead>
                  <tr>
                    <th>Timestamp</th>
                    <th>Action</th>
                    <th>Entity</th>
                    <th>Actor</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredLogs.map((entry) => (
                    <tr key={entry.id}>
                      <td>{formatCmsDate(entry.createdAt, { includeTime: true })}</td>
                      <td><code>{entry.action}</code></td>
                      <td>{entry.entityType}{entry.entityId ? ` · ${String(entry.entityId).slice(0, 8)}` : ""}</td>
                      <td>{entry.actor?.displayName || entry.actor?.email || "System"}</td>
                      <td>
                        <code style={{ fontSize: "0.75rem" }}>
                          {JSON.stringify(entry.details || {})}
                        </code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  )
}

export default CmsSettingsPage
