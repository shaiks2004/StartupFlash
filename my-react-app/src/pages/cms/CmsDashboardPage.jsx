import { useCallback, useEffect, useState } from "react"
import { Helmet } from "react-helmet-async"
import { Link } from "react-router-dom"
import { useAuth } from "../../hooks/useAuth"
import { useCmsApi } from "../../hooks/useCmsApi"
import { formatCmsDate } from "../../components/cms/cms-utils"
import { RoleBadge, WorkflowStatusBadge } from "../../components/cms/WorkflowStatusBadge"

function CmsDashboardPage({ mode = "admin" }) {
  const cmsApi = useCmsApi()
  const { user, hasPermission, hasAnyPermission } = useAuth()

  const [summary, setSummary] = useState(null)
  const [auditLogs, setAuditLogs] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")

  const isAdminDesk = mode === "admin"
  const canAudit = isAdminDesk && hasPermission("audit.read")

  const loadDashboard = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const [dashboardData, auditData] = await Promise.all([
        cmsApi.getDashboard(),
        canAudit ? cmsApi.listAuditLogs(10).catch(() => []) : Promise.resolve([])
      ])
      setSummary(dashboardData || null)
      setAuditLogs(Array.isArray(auditData) ? auditData : [])
    } catch (err) {
      setError(err.message || "Unable to load dashboard metrics.")
    } finally {
      setLoading(false)
    }
  }, [canAudit, cmsApi])

  useEffect(() => {
    const timer = Promise.resolve().then(() => loadDashboard())
    return () => { void timer }
  }, [loadDashboard])

  const counts = summary?.counts || {}
  const recentArticles = summary?.recentArticles || []
  const priorityQueue = summary?.priorityQueue || []
  const recentActivity = summary?.recentActivity || []

  const articleEditBase = isAdminDesk ? "/admin/articles" : "/workspace/articles"

  return (
    <div className="cms-stack">
      <Helmet>
        <title>{isAdminDesk ? "Editorial Dashboard" : "Writer Workspace"} | StartupFlash CMS</title>
      </Helmet>

      <div className="cms-page-header">
        <div>
          <p className="cms-page-kicker">{isAdminDesk ? "EDITORIAL COMMAND CENTER" : "CONTRIBUTOR WORKSPACE"}</p>
          <h1 className="cms-page-title">
            Welcome back, {user?.displayName || "Contributor"}
          </h1>
          <p className="cms-page-subtitle">
            Live database overview of publication status, review queues, and recent story activity.
          </p>
        </div>

        <div className="cms-page-actions">
          {hasPermission("articles.create") && (
            <Link to={`${articleEditBase}/new`} className="cms-btn cms-btn-gold">
              + Write New Article
            </Link>
          )}
          {isAdminDesk && hasAnyPermission(["articles.review", "articles.publish"]) && (
            <Link to="/admin/review" className="cms-btn cms-btn-primary">
              Review Queue ({counts.inReviewArticles ?? 0})
            </Link>
          )}
          {isAdminDesk && hasPermission("invitations.create") && (
            <Link to="/admin/invitations" className="cms-btn cms-btn-secondary">
              Invite Contributor
            </Link>
          )}
          {isAdminDesk && hasPermission("users.read") && (
            <Link to="/admin/users" className="cms-btn cms-btn-secondary">
              Manage Users
            </Link>
          )}
          <Link
            to={isAdminDesk ? "/admin/media" : "/workspace/media"}
            className="cms-btn cms-btn-secondary"
          >
            Media Library
          </Link>
        </div>
      </div>

      {error && (
        <div className="cms-alert cms-alert-error" role="alert">
          {error}{" "}
          <button type="button" className="cms-text-link" onClick={loadDashboard}>
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="cms-stat-grid">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="cms-stat-card">
              <div className="cms-skeleton" style={{ width: "55%", marginBottom: "0.7rem" }} />
              <div className="cms-skeleton" style={{ height: "32px", width: "35%" }} />
            </div>
          ))}
        </div>
      ) : (
        <>
          <section className="cms-stat-grid" aria-label="CMS overview metrics">
            <div className="cms-stat-card">
              <span className="cms-stat-label">Total Articles</span>
              <span className="cms-stat-value">{counts.totalArticles ?? 0}</span>
            </div>
            <div className="cms-stat-card">
              <span className="cms-stat-label">Published Live</span>
              <span className="cms-stat-value">{counts.publishedArticles ?? 0}</span>
            </div>
            <div className="cms-stat-card">
              <span className="cms-stat-label">Drafts</span>
              <span className="cms-stat-value">{counts.draftArticles ?? 0}</span>
            </div>
            <div className="cms-stat-card cms-stat-accent">
              <span className="cms-stat-label">Awaiting Review</span>
              <span className="cms-stat-value">{counts.inReviewArticles ?? 0}</span>
            </div>
            <div className="cms-stat-card">
              <span className="cms-stat-label">Changes Requested</span>
              <span className="cms-stat-value">{counts.changesRequestedArticles ?? 0}</span>
            </div>
            <div className="cms-stat-card">
              <span className="cms-stat-label">Scheduled</span>
              <span className="cms-stat-value">{counts.scheduledArticles ?? 0}</span>
            </div>
            {counts.totalContributors !== null && counts.totalContributors !== undefined && (
              <div className="cms-stat-card">
                <span className="cms-stat-label">Active CMS Users</span>
                <span className="cms-stat-value">{counts.totalContributors}</span>
              </div>
            )}
            {counts.pendingInvitations !== null && counts.pendingInvitations !== undefined && (
              <div className="cms-stat-card">
                <span className="cms-stat-label">Pending Invitations</span>
                <span className="cms-stat-value">{counts.pendingInvitations}</span>
              </div>
            )}
          </section>

          <div className="cms-two-col">
            <section className="cms-card">
              <div className="cms-card-header">
                <h2 className="cms-card-title">Recently Updated Articles</h2>
                <Link to={articleEditBase} className="cms-text-link">View all →</Link>
              </div>
              {recentArticles.length === 0 ? (
                <p className="cms-muted-note">No articles found yet.</p>
              ) : (
                <div className="cms-table-wrap">
                  <table className="cms-table">
                    <thead>
                      <tr>
                        <th>Story</th>
                        <th>Status</th>
                        <th>Updated</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentArticles.slice(0, 7).map((item) => (
                        <tr key={item.id}>
                          <td>
                            <Link to={`${articleEditBase}/${item.id}/edit`} className="cms-article-title-link">
                              {item.title}
                            </Link>
                            <span className="cms-slug-sub">
                              {item.author_display_name || "Staff"} · /{item.slug}
                            </span>
                          </td>
                          <td><WorkflowStatusBadge status={item.workflowStatus} /></td>
                          <td>{formatCmsDate(item.updated_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <div className="cms-stack">
              <section className="cms-card">
                <div className="cms-card-header">
                  <h2 className="cms-card-title">
                    {isAdminDesk ? "Submissions Awaiting Review" : "Revisions & Feedback Queue"}
                  </h2>
                  <Link
                    to={isAdminDesk ? "/admin/review" : "/workspace/submissions"}
                    className="cms-text-link"
                  >
                    Open queue →
                  </Link>
                </div>
                {priorityQueue.length === 0 ? (
                  <p className="cms-muted-note">
                    {isAdminDesk
                      ? "No submissions waiting for review right now."
                      : "No stories currently flagged for changes."}
                  </p>
                ) : (
                  <ul className="cms-timeline">
                    {priorityQueue.map((item) => (
                      <li key={item.id}>
                        <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem" }}>
                          <Link to={`${articleEditBase}/${item.id}/edit`} className="cms-article-title-link">
                            {item.title}
                          </Link>
                          <WorkflowStatusBadge status={item.workflowStatus} />
                        </div>
                        {item.latestFeedback?.comment && (
                          <p style={{ margin: "0.3rem 0", fontSize: "0.84rem" }}>
                            “{item.latestFeedback.comment}”
                          </p>
                        )}
                        <span className="cms-muted-note">
                          {item.author_display_name || "Contributor"} · {formatCmsDate(item.updated_at)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="cms-card">
                <div className="cms-card-header">
                  <h2 className="cms-card-title">Recent Editorial Activity</h2>
                </div>
                {recentActivity.length === 0 ? (
                  <p className="cms-muted-note">No workflow transitions logged yet.</p>
                ) : (
                  <ul className="cms-timeline">
                    {recentActivity.slice(0, 6).map((act) => (
                      <li key={act.id}>
                        <strong style={{ fontSize: "0.82rem", display: "block" }}>
                          {act.articleTitle || act.articleId}
                        </strong>
                        <span className="cms-muted-note">
                          {String(act.action || "").replace("article.", "").replace(/_/g, " ")} ·{" "}
                          {act.actorName} · {formatCmsDate(act.createdAt, { includeTime: true })}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>

          {canAudit && (
            <section className="cms-card">
              <div className="cms-card-header">
                <h2 className="cms-card-title">Recent Security & Administrative Audit Trail</h2>
                <Link to="/admin/settings" className="cms-text-link">Full settings & logs →</Link>
              </div>
              {auditLogs.length === 0 ? (
                <p className="cms-muted-note">No administrative audit events recorded yet.</p>
              ) : (
                <div className="cms-table-wrap">
                  <table className="cms-table">
                    <thead>
                      <tr>
                        <th>Action</th>
                        <th>Target</th>
                        <th>Actor</th>
                        <th>Timestamp</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auditLogs.slice(0, 8).map((log) => (
                        <tr key={log.id}>
                          <td><code>{log.action}</code></td>
                          <td>{log.entityType}{log.entityId ? ` (${String(log.entityId).slice(0, 8)}…)` : ""}</td>
                          <td>
                            {log.actor?.displayName || log.actor?.email || "System"}
                            {log.actor?.email && <RoleBadge role="admin" />}
                          </td>
                          <td>{formatCmsDate(log.createdAt, { includeTime: true })}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  )
}

export default CmsDashboardPage
