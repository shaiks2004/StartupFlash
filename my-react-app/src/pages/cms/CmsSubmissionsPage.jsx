import { useCallback, useEffect, useState } from "react"
import { Helmet } from "react-helmet-async"
import { Link } from "react-router-dom"
import { useCmsApi } from "../../hooks/useCmsApi"
import { formatCmsDate } from "../../components/cms/cms-utils"
import { WorkflowStatusBadge } from "../../components/cms/WorkflowStatusBadge"

function CmsSubmissionsPage() {
  const cmsApi = useCmsApi()
  const [items, setItems] = useState([])
  const [statusFilter, setStatusFilter] = useState("all")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")

  const loadSubmissions = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const res = await cmsApi.listArticles({
        status: statusFilter,
        limit: 30,
        sort: "updated_desc"
      })
      const rows = (res.items || []).filter((item) =>
        statusFilter !== "all" || ["in_review", "changes_requested", "approved", "scheduled", "rejected"].includes(item.workflowStatus)
      )
      setItems(rows)
    } catch (err) {
      setError(err.message || "Unable to load submissions")
    } finally {
      setLoading(false)
    }
  }, [cmsApi, statusFilter])

  useEffect(() => {
    const timer = Promise.resolve().then(() => loadSubmissions())
    return () => { void timer }
  }, [loadSubmissions])

  return (
    <div className="cms-stack">
      <Helmet>
        <title>Submissions & Feedback | StartupFlash CMS</title>
      </Helmet>

      <div className="cms-page-header">
        <div>
          <p className="cms-page-kicker">WRITER STUDIO</p>
          <h1 className="cms-page-title">Submissions & Editorial Feedback</h1>
          <p className="cms-page-subtitle">
            Track articles in editorial review, inspect reviewer feedback, and revise returned drafts.
          </p>
        </div>
        <div className="cms-chip-list">
          {[
            { key: "all", label: "Active Submissions" },
            { key: "changes_requested", label: "Changes Requested" },
            { key: "in_review", label: "In Review" },
            { key: "approved", label: "Approved" },
            { key: "published", label: "Published" }
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={`cms-chip ${statusFilter === tab.key ? "is-selected" : ""}`}
              onClick={() => setStatusFilter(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="cms-alert cms-alert-error">{error}</div>}

      {loading ? (
        <div className="cms-skeleton" style={{ height: "220px" }} />
      ) : items.length === 0 ? (
        <div className="cms-empty-state">
          <h3>No submissions in this view</h3>
          <p>Submit a draft from your articles list when ready for editorial review.</p>
          <Link to="/workspace/articles" className="cms-btn cms-btn-primary">
            View My Articles
          </Link>
        </div>
      ) : (
        <div className="cms-stack">
          {items.map((item) => (
            <article key={item.id} className="cms-card">
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "0.75rem" }}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
                    <WorkflowStatusBadge status={item.workflowStatus} />
                    <span className="cms-muted-note">Updated {formatCmsDate(item.updated_at, { includeTime: true })}</span>
                  </div>
                  <h2 style={{ fontFamily: "var(--cms-serif)", margin: "0.4rem 0 0.2rem", fontSize: "1.2rem" }}>
                    {item.title}
                  </h2>
                  <p className="cms-muted-note">/{item.slug}</p>
                </div>

                <Link to={`/workspace/articles/${item.id}/edit`} className="cms-btn cms-btn-primary cms-btn-sm">
                  {item.workflowStatus === "changes_requested" ? "Revise & Resubmit" : "Open Story"}
                </Link>
              </div>

              {item.latestFeedback?.comment && (
                <div className="cms-alert cms-alert-warning" style={{ marginTop: "0.85rem", marginBottom: 0 }}>
                  <strong>Latest Editorial Note ({formatCmsDate(item.latestFeedback.createdAt)}):</strong>{" "}
                  {item.latestFeedback.comment}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </div>
  )
}

export default CmsSubmissionsPage
