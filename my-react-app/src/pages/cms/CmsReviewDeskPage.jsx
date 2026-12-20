import { useCallback, useEffect, useMemo, useState } from "react"
import DOMPurify from "dompurify"
import { Helmet } from "react-helmet-async"
import { Link } from "react-router-dom"
import { useAuth } from "../../hooks/useAuth"
import { useCmsApi } from "../../hooks/useCmsApi"
import { useToast } from "../../hooks/useToast"
import { resolveMediaDeliveryUrl } from "../../services/api"
import { normalizeRichMediaUrls } from "../../utils/wp"
import ConfirmDialog from "../../components/cms/ConfirmDialog"
import { formatCmsDate } from "../../components/cms/cms-utils"
import { RoleBadge, WorkflowStatusBadge } from "../../components/cms/WorkflowStatusBadge"

const QUEUE_TABS = [
  { key: "in_review", label: "Pending Review" },
  { key: "changes_requested", label: "Changes Requested" },
  { key: "approved", label: "Approved" },
  { key: "scheduled", label: "Scheduled" }
]

function CmsReviewDeskPage() {
  const cmsApi = useCmsApi()
  const toast = useToast()
  const { user, hasPermission } = useAuth()

  const canPublish = hasPermission("articles.publish")
  const canSchedule = hasPermission("articles.schedule")

  const [activeStatus, setActiveStatus] = useState("in_review")
  const [queueItems, setQueueItems] = useState([])
  const [loadingList, setLoadingList] = useState(true)
  const [selectedId, setSelectedId] = useState(null)
  const [detail, setDetail] = useState(null)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [busy, setBusy] = useState(false)

  const [actionDialog, setActionDialog] = useState(null)
  const [comment, setComment] = useState("")
  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false)
  const [scheduleAt, setScheduleAt] = useState(() => {
    const dt = new Date(Date.now() + 2 * 60 * 60 * 1000)
    return new Date(dt.getTime() - dt.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  })

  const loadQueue = useCallback(async (status = activeStatus) => {
    setLoadingList(true)
    try {
      const res = await cmsApi.listArticles({ status, limit: 30, sort: "updated_desc" })
      const items = res.items || []
      setQueueItems(items)
      if (items.length > 0) {
        setSelectedId((prev) => (items.some((i) => i.id === prev) ? prev : items[0].id))
      } else {
        setSelectedId(null)
        setDetail(null)
      }
    } catch (err) {
      toast.error(err.message || "Failed to load editorial queue")
    } finally {
      setLoadingList(false)
    }
  }, [activeStatus, cmsApi, toast])

  useEffect(() => {
    const timer = Promise.resolve().then(() => loadQueue(activeStatus))
    return () => { void timer }
  }, [activeStatus, loadQueue])

  useEffect(() => {
    let active = true
    Promise.resolve().then(() => {
      if (!active) return
      if (!selectedId) {
        setDetail(null)
        return
      }
      setLoadingDetail(true)
      cmsApi.getArticle(selectedId)
        .then((data) => {
          if (active) setDetail(data)
        })
        .catch((err) => {
          if (active) toast.error(err.message || "Unable to load submission preview")
        })
        .finally(() => {
          if (active) setLoadingDetail(false)
        })
    })
    return () => { active = false }
  }, [cmsApi, selectedId, toast])

  const sanitizedHtml = useMemo(
    () => DOMPurify.sanitize(normalizeRichMediaUrls(detail?.contentHtml || detail?.content_html || ""), {
      ADD_TAGS: ["iframe"],
      ADD_ATTR: ["allow", "allowfullscreen", "frameborder", "scrolling", "target", "rel"]
    }),
    [detail]
  )

  const isOwnArticle = detail?.owner_user_id && user?.id && detail.owner_user_id === user.id
  const canApproveSelected = canPublish || !isOwnArticle

  async function executeReviewDecision() {
    if (!detail?.id || !actionDialog) return
    if ((actionDialog === "request_changes" || actionDialog === "reject") && comment.trim().length < 5) {
      toast.error("Please enter at least 5 characters of editorial feedback.")
      return
    }
    setBusy(true)
    try {
      await cmsApi.reviewArticle(detail.id, {
        action: actionDialog,
        comment: comment.trim()
      })
      toast.success("Editorial decision saved.")
      setActionDialog(null)
      setComment("")
      await loadQueue(activeStatus)
    } catch (err) {
      toast.error(err.message || "Editorial action failed")
    } finally {
      setBusy(false)
    }
  }

  async function handlePublishNow() {
    if (!detail?.id) return
    setBusy(true)
    try {
      await cmsApi.publishArticle(detail.id)
      toast.success("Article published.")
      await loadQueue(activeStatus)
    } catch (err) {
      toast.error(err.message || "Failed to publish article")
    } finally {
      setBusy(false)
    }
  }

  async function handleSchedule() {
    if (!detail?.id || !scheduleAt) return
    const dt = new Date(scheduleAt)
    if (Number.isNaN(dt.getTime()) || dt.getTime() <= Date.now()) {
      toast.error("Please select a future publication time.")
      return
    }
    setBusy(true)
    try {
      await cmsApi.scheduleArticle(detail.id, {
        publishedAt: dt.toISOString(),
        comment: comment.trim()
      })
      toast.success("Publication scheduled.")
      setScheduleDialogOpen(false)
      setComment("")
      await loadQueue(activeStatus)
    } catch (err) {
      toast.error(err.message || "Failed to schedule article")
    } finally {
      setBusy(false)
    }
  }

  const featuredUrl = resolveMediaDeliveryUrl(detail?.featuredImage?.mediaUrl)

  return (
    <div className="cms-stack">
      <Helmet>
        <title>Editorial Review Queue | StartupFlash CMS</title>
      </Helmet>

      <div className="cms-page-header">
        <div>
          <p className="cms-page-kicker">EDITORIAL DESK</p>
          <h1 className="cms-page-title">Submissions & Review Queue</h1>
          <p className="cms-page-subtitle">
            Inspect contributor submissions, send structured revision notes, approve, schedule, or publish.
          </p>
        </div>
        <div className="cms-chip-list">
          {QUEUE_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={`cms-chip ${activeStatus === tab.key ? "is-selected" : ""}`}
              onClick={() => setActiveStatus(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="cms-two-col">
        <section className="cms-card">
          <div className="cms-card-header">
            <h2 className="cms-card-title">
              Queue ({queueItems.length})
            </h2>
            <button type="button" className="cms-text-link" onClick={() => loadQueue(activeStatus)}>
              Refresh
            </button>
          </div>

          {loadingList ? (
            <div className="cms-stack" style={{ gap: "0.6rem" }}>
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="cms-skeleton" style={{ height: "54px" }} />
              ))}
            </div>
          ) : queueItems.length === 0 ? (
            <div className="cms-empty-state">
              <h3>Queue is clear</h3>
              <p>No stories currently match this stage.</p>
            </div>
          ) : (
            <ul className="cms-timeline">
              {queueItems.map((item) => (
                <li
                  key={item.id}
                  style={{
                    cursor: "pointer",
                    borderLeftColor: item.id === selectedId ? "var(--cms-gold-bright)" : undefined,
                    background: item.id === selectedId ? "#fffbeb" : undefined
                  }}
                  onClick={() => setSelectedId(item.id)}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem" }}>
                    <strong style={{ fontSize: "0.92rem" }}>{item.title}</strong>
                    <WorkflowStatusBadge status={item.workflowStatus} />
                  </div>
                  <div className="cms-muted-note" style={{ marginTop: "0.3rem" }}>
                    {item.author_display_name || "Contributor"} · Updated {formatCmsDate(item.updated_at)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="cms-card cms-stack">
          {loadingDetail ? (
            <div className="cms-skeleton" style={{ height: "320px" }} />
          ) : !detail ? (
            <div className="cms-empty-state">
              <h3>Select a story to review</h3>
              <p>Choose a submission from the queue on the left to read and take editorial action.</p>
            </div>
          ) : (
            <>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "0.75rem" }}>
                <div>
                  <WorkflowStatusBadge status={detail.workflowStatus} />
                  <h2 style={{ fontFamily: "var(--cms-serif)", margin: "0.45rem 0 0.25rem" }}>
                    {detail.title}
                  </h2>
                  <div style={{ display: "flex", gap: "0.45rem", alignItems: "center", flexWrap: "wrap" }}>
                    <span className="cms-muted-note">By {detail.author_display_name || "Staff"}</span>
                    {detail.author_contributor_type && (
                      <RoleBadge role={detail.author_contributor_type === "guest" ? "guest_author" : "author"} />
                    )}
                    <span className="cms-muted-note">· /{detail.slug}</span>
                  </div>
                </div>

                <Link to={`/admin/articles/${detail.id}/edit`} className="cms-btn cms-btn-secondary cms-btn-sm">
                  Open in Editor
                </Link>
              </div>

              <div className="cms-row-actions">
                {canApproveSelected ? (
                  <button
                    type="button"
                    className="cms-btn cms-btn-primary cms-btn-sm"
                    disabled={busy}
                    onClick={() => {
                      setComment("")
                      setActionDialog("approve")
                    }}
                  >
                    Approve
                  </button>
                ) : (
                  <span className="cms-muted-note">Cannot approve your own submission.</span>
                )}
                <button
                  type="button"
                  className="cms-btn cms-btn-secondary cms-btn-sm"
                  disabled={busy}
                  onClick={() => {
                    setComment("")
                    setActionDialog("request_changes")
                  }}
                >
                  Request Changes
                </button>
                <button
                  type="button"
                  className="cms-btn cms-btn-secondary cms-btn-sm"
                  disabled={busy}
                  onClick={() => {
                    setComment("")
                    setActionDialog("reject")
                  }}
                >
                  Reject
                </button>
                {canPublish && (
                  <button
                    type="button"
                    className="cms-btn cms-btn-gold cms-btn-sm"
                    disabled={busy}
                    onClick={handlePublishNow}
                  >
                    Publish Live
                  </button>
                )}
                {canSchedule && (
                  <button
                    type="button"
                    className="cms-btn cms-btn-secondary cms-btn-sm"
                    disabled={busy}
                    onClick={() => {
                      setComment("")
                      setScheduleDialogOpen(true)
                    }}
                  >
                    Schedule
                  </button>
                )}
              </div>

              {featuredUrl && (
                <img
                  src={featuredUrl}
                  alt={detail.featuredImage?.altText || detail.title}
                  style={{ width: "100%", maxHeight: "260px", objectFit: "cover", borderRadius: "10px" }}
                />
              )}

              {detail.excerpt && (
                <p style={{ margin: 0, fontStyle: "italic", color: "var(--cms-ink-muted)" }}>
                  {detail.excerpt}
                </p>
              )}

              <div
                style={{
                  borderTop: "1px solid var(--cms-border)",
                  paddingTop: "0.9rem",
                  lineHeight: 1.7,
                  maxHeight: "380px",
                  overflowY: "auto"
                }}
                dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
              />

              {detail.reviewHistory?.length > 0 && (
                <div style={{ borderTop: "1px solid var(--cms-border)", paddingTop: "0.85rem" }}>
                  <h3 style={{ margin: "0 0 0.5rem", fontSize: "0.9rem" }}>Review History</h3>
                  <ul className="cms-timeline">
                    {detail.reviewHistory.map((h) => (
                      <li key={h.id}>
                        <strong style={{ fontSize: "0.8rem" }}>
                          {String(h.action || "").replace("article.", "").replace(/_/g, " ").toUpperCase()}
                        </strong>
                        {h.comment && <p style={{ margin: "0.2rem 0", fontSize: "0.84rem" }}>{h.comment}</p>}
                        <span className="cms-muted-note">
                          {h.actorName || "Staff"} · {formatCmsDate(h.createdAt, { includeTime: true })}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={Boolean(actionDialog)}
        title={
          actionDialog === "request_changes"
            ? "Request Revisions from Contributor"
            : actionDialog === "reject"
              ? "Reject Submission"
              : "Approve Submission"
        }
        message={
          actionDialog === "approve"
            ? "Approve this story for publishing or scheduling."
            : "Provide editorial feedback explaining required changes or the reason for rejection."
        }
        variant={actionDialog === "reject" ? "danger" : "primary"}
        confirmLabel={actionDialog === "reject" ? "Reject Story" : "Submit Decision"}
        busy={busy}
        onConfirm={executeReviewDecision}
        onCancel={() => setActionDialog(null)}
      >
        <div className="cms-field">
          <label htmlFor="review-desk-comment">Editorial Feedback</label>
          <textarea
            id="review-desk-comment"
            rows={4}
            className="cms-textarea"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Write feedback notes..."
          />
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={scheduleDialogOpen}
        title="Schedule Publication"
        message="Choose a future date and time to schedule this article."
        confirmLabel="Schedule"
        busy={busy}
        onConfirm={handleSchedule}
        onCancel={() => setScheduleDialogOpen(false)}
      >
        <div className="cms-field">
          <label htmlFor="review-desk-schedule">Publish Date & Time</label>
          <input
            id="review-desk-schedule"
            type="datetime-local"
            className="cms-input"
            value={scheduleAt}
            onChange={(e) => setScheduleAt(e.target.value)}
          />
        </div>
      </ConfirmDialog>
    </div>
  )
}

export default CmsReviewDeskPage
