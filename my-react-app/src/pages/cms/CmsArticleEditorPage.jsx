import { useCallback, useEffect, useMemo, useState } from "react"
import DOMPurify from "dompurify"
import { Helmet } from "react-helmet-async"
import { Link, useNavigate, useParams } from "react-router-dom"
import { useAuth } from "../../hooks/useAuth"
import { useCmsApi } from "../../hooks/useCmsApi"
import { useToast } from "../../hooks/useToast"
import { resolveMediaDeliveryUrl } from "../../services/api"
import { normalizeRichMediaUrls } from "../../utils/wp"
import AiAssistantPanel from "../../components/cms/AiAssistantPanel"
import ConfirmDialog from "../../components/cms/ConfirmDialog"
import MediaPickerModal from "../../components/cms/MediaPickerModal"
import RichTextEditor from "../../components/cms/RichTextEditor"
import {
  buildArticleCreatePayload,
  buildArticleUpdatePayload,
  formatCmsDate,
  mergeSelectedTagId
} from "../../components/cms/cms-utils"
import { WorkflowStatusBadge } from "../../components/cms/WorkflowStatusBadge"

function toSlugDraft(value = "") {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 180)
}

function defaultScheduleDateTime() {
  const dt = new Date(Date.now() + 2 * 60 * 60 * 1000)
  const local = new Date(dt.getTime() - dt.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 16)
}

function CmsArticleEditorPage({ mode = "admin" }) {
  const { id: routeArticleId } = useParams()
  const navigate = useNavigate()
  const cmsApi = useCmsApi()
  const toast = useToast()
  const { user, hasPermission } = useAuth()

  const isNew = !routeArticleId
  const basePath = mode === "admin" ? "/admin/articles" : "/workspace/articles"
  const canReview = hasPermission("articles.review")
  const canPublish = hasPermission("articles.publish")
  const canSchedule = hasPermission("articles.schedule")
  const canAssignAuthor = hasPermission("articles.update")
  const canManageTags = hasPermission("tags.manage")

  const [loading, setLoading] = useState(!isNew)
  const [saving, setSaving] = useState(false)
  const [workflowBusy, setWorkflowBusy] = useState(false)
  const [error, setError] = useState("")

  const [articleId, setArticleId] = useState(routeArticleId || null)
  const [workflowStatus, setWorkflowStatus] = useState("draft")
  const [ownerUserId, setOwnerUserId] = useState(user?.id || null)
  const [latestFeedback, setLatestFeedback] = useState(null)
  const [reviewHistory, setReviewHistory] = useState([])

  const [title, setTitle] = useState("")
  const [slug, setSlug] = useState("")
  const [slugTouched, setSlugTouched] = useState(false)
  const [excerpt, setExcerpt] = useState("")
  const [contentHtml, setContentHtml] = useState("")
  const [editorResetKey, setEditorResetKey] = useState("new-0")
  const [featuredImage, setFeaturedImage] = useState(null)
  const [authorId, setAuthorId] = useState("")
  const [authorDisplayName, setAuthorDisplayName] = useState("")
  const [selectedCategoryIds, setSelectedCategoryIds] = useState([])
  const [selectedTagIds, setSelectedTagIds] = useState([])
  const [seoTitle, setSeoTitle] = useState("")
  const [metaDescription, setMetaDescription] = useState("")
  const [canonicalUrl, setCanonicalUrl] = useState("")

  const [isDirty, setIsDirty] = useState(false)

  const [categories, setCategories] = useState([])
  const [tags, setTags] = useState([])
  const [authors, setAuthors] = useState([])
  const [newTagName, setNewTagName] = useState("")
  const [creatingTag, setCreatingTag] = useState(false)

  const [featuredPickerOpen, setFeaturedPickerOpen] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [reviewDialogAction, setReviewDialogAction] = useState(null)
  const [reviewComment, setReviewComment] = useState("")
  const [scheduleInput, setScheduleInput] = useState(defaultScheduleDateTime)
  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false)

  useEffect(() => {
    function handleBeforeUnload(event) {
      if (!isDirty) return undefined
      event.preventDefault()
      event.returnValue = ""
      return ""
    }
    window.addEventListener("beforeunload", handleBeforeUnload)
    return () => window.removeEventListener("beforeunload", handleBeforeUnload)
  }, [isDirty])

  const loadMetadataAndArticle = useCallback(async () => {
    setError("")
    if (!isNew) setLoading(true)
    try {
      const [cats, tagList, authorList, article] = await Promise.all([
        cmsApi.listCategories().catch(() => []),
        cmsApi.listTags().catch(() => []),
        canAssignAuthor ? cmsApi.listAuthors().catch(() => []) : Promise.resolve([]),
        isNew ? Promise.resolve(null) : cmsApi.getArticle(routeArticleId)
      ])
      setCategories(Array.isArray(cats) ? cats : [])
      setTags(Array.isArray(tagList) ? tagList : [])
      setAuthors(Array.isArray(authorList) ? authorList : [])

      if (article) {
        setArticleId(article.id)
        setTitle(article.title || "")
        setSlug(article.slug || "")
        setSlugTouched(true)
        setExcerpt(article.excerpt || "")
        setContentHtml(article.contentHtml || article.content_html || "")
        setEditorResetKey(`${article.id}-${Date.now()}`)
        setFeaturedImage(article.featuredImage || null)
        setAuthorId(article.author_id || "")
        setAuthorDisplayName(article.author_display_name || "")
        setSelectedCategoryIds((article.categories || []).map((c) => c.id))
        setSelectedTagIds((article.tags || []).map((t) => t.id))
        setSeoTitle(article.seo?.seoTitle || "")
        setMetaDescription(article.seo?.metaDescription || "")
        setCanonicalUrl(article.seo?.canonicalUrl || "")
        setWorkflowStatus(article.workflowStatus || "draft")
        setOwnerUserId(article.owner_user_id || null)
        setLatestFeedback(article.latestFeedback || null)
        setReviewHistory(Array.isArray(article.reviewHistory) ? article.reviewHistory : [])
        setIsDirty(false)
      }
    } catch (err) {
      setError(err.message || "Unable to load article")
    } finally {
      setLoading(false)
    }
  }, [canAssignAuthor, cmsApi, isNew, routeArticleId])

  useEffect(() => {
    const timer = Promise.resolve().then(() => loadMetadataAndArticle())
    return () => { void timer }
  }, [loadMetadataAndArticle])

  function updateField(setter) {
    return (value) => {
      setter(value)
      setIsDirty(true)
    }
  }

  function handleTitleChange(val) {
    setTitle(val)
    if (!slugTouched) {
      setSlug(toSlugDraft(val))
    }
    setIsDirty(true)
  }

  function toggleId(list, setList, id) {
    setList(list.includes(id) ? list.filter((item) => item !== id) : [...list, id])
    setIsDirty(true)
  }

  async function handleQuickTagAdd() {
    if (!newTagName.trim()) return
    setCreatingTag(true)
    try {
      const created = await cmsApi.createTag({ name: newTagName.trim() })
      setTags((prev) => [...prev, created])
      setSelectedTagIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]))
      setNewTagName("")
      setIsDirty(true)
      toast.success(`Tag "${created.name}" added`)
    } catch (err) {
      toast.error(err.message || "Unable to create tag")
    } finally {
      setCreatingTag(false)
    }
  }

  function buildFieldsInput() {
    return {
      title,
      slug,
      excerpt,
      contentHtml,
      featuredMediaId: featuredImage?.id || null,
      authorId,
      categoryIds: selectedCategoryIds,
      tagIds: selectedTagIds,
      seo: {
        seoTitle,
        metaDescription,
        canonicalUrl
      }
    }
  }

  async function saveArticle({ silent = false } = {}) {
    if (!title.trim()) {
      toast.error("Please enter an article title before saving.")
      return null
    }
    setSaving(true)
    try {
      let saved
      if (!articleId) {
        saved = await cmsApi.createArticle(
          buildArticleCreatePayload(buildFieldsInput(), { canAssignAuthor })
        )
        setArticleId(saved.id)
        setAuthorId(saved.author_id || authorId)
        setAuthorDisplayName(saved.author_display_name || authorDisplayName)
        setWorkflowStatus(saved.workflowStatus || "draft")
        setIsDirty(false)
        if (!silent) toast.success("Draft created.")
        navigate(`${basePath}/${saved.id}/edit`, { replace: true })
      } else {
        saved = await cmsApi.updateArticle(
          articleId,
          buildArticleUpdatePayload(buildFieldsInput())
        )
        setWorkflowStatus(saved.workflowStatus || workflowStatus)
        setReviewHistory(Array.isArray(saved.reviewHistory) ? saved.reviewHistory : reviewHistory)
        setIsDirty(false)
        if (!silent) toast.success("Article changes saved.")
      }
      return saved
    } catch (err) {
      toast.error(err.message || "Unable to save article")
      return null
    } finally {
      setSaving(false)
    }
  }

  async function handleSubmitForReview() {
    setWorkflowBusy(true)
    try {
      const saved = await saveArticle({ silent: true })
      if (!saved?.id) return
      const updated = await cmsApi.submitArticle(saved.id, reviewComment.trim())
      setWorkflowStatus(updated.workflowStatus || "in_review")
      setLatestFeedback(updated.latestFeedback || null)
      setReviewHistory(Array.isArray(updated.reviewHistory) ? updated.reviewHistory : [])
      setReviewDialogAction(null)
      setReviewComment("")
      toast.success("Submitted to editors for review.")
    } catch (err) {
      toast.error(err.message || "Unable to submit article")
    } finally {
      setWorkflowBusy(false)
    }
  }

  async function handleEditorialDecision() {
    if (!articleId || !reviewDialogAction) return
    if (reviewDialogAction === "submit") {
      await handleSubmitForReview()
      return
    }
    if ((reviewDialogAction === "request_changes" || reviewDialogAction === "reject") && reviewComment.trim().length < 5) {
      toast.error("Please provide at least 5 characters of editorial feedback.")
      return
    }

    setWorkflowBusy(true)
    try {
      if (isDirty) {
        const saved = await saveArticle({ silent: true })
        if (!saved) return
      }
      const updated = await cmsApi.reviewArticle(articleId, {
        action: reviewDialogAction,
        comment: reviewComment.trim()
      })
      setWorkflowStatus(updated.workflowStatus || workflowStatus)
      setLatestFeedback(updated.latestFeedback || null)
      setReviewHistory(Array.isArray(updated.reviewHistory) ? updated.reviewHistory : [])
      setReviewDialogAction(null)
      setReviewComment("")
      toast.success("Editorial decision recorded.")
    } catch (err) {
      toast.error(err.message || "Editorial action failed")
    } finally {
      setWorkflowBusy(false)
    }
  }

  async function handlePublishNow() {
    setWorkflowBusy(true)
    try {
      const saved = isDirty || !articleId ? await saveArticle({ silent: true }) : { id: articleId }
      if (!saved?.id) return
      const updated = await cmsApi.publishArticle(saved.id)
      setWorkflowStatus(updated.workflowStatus || "published")
      setReviewHistory(Array.isArray(updated.reviewHistory) ? updated.reviewHistory : [])
      toast.success("Article published live.")
    } catch (err) {
      toast.error(err.message || "Publish failed")
    } finally {
      setWorkflowBusy(false)
    }
  }

  async function handleScheduleSubmit() {
    if (!scheduleInput) {
      toast.error("Choose a future date and time.")
      return
    }
    const isoDate = new Date(scheduleInput)
    if (Number.isNaN(isoDate.getTime()) || isoDate.getTime() <= Date.now()) {
      toast.error("Scheduled date must be in the future.")
      return
    }

    setWorkflowBusy(true)
    try {
      const saved = isDirty || !articleId ? await saveArticle({ silent: true }) : { id: articleId }
      if (!saved?.id) return
      const updated = await cmsApi.scheduleArticle(saved.id, {
        publishedAt: isoDate.toISOString(),
        comment: reviewComment.trim()
      })
      setWorkflowStatus(updated.workflowStatus || "scheduled")
      setReviewHistory(Array.isArray(updated.reviewHistory) ? updated.reviewHistory : [])
      setScheduleDialogOpen(false)
      setReviewComment("")
      toast.success(`Article scheduled for ${formatCmsDate(isoDate.toISOString(), { includeTime: true })}.`)
    } catch (err) {
      toast.error(err.message || "Schedule failed")
    } finally {
      setWorkflowBusy(false)
    }
  }

  const featuredPreviewUrl = resolveMediaDeliveryUrl(featuredImage?.mediaUrl) || featuredImage?.mediaUrl || ""
  const sanitizedPreviewHtml = useMemo(
    () => DOMPurify.sanitize(normalizeRichMediaUrls(contentHtml || ""), {
      ADD_TAGS: ["iframe"],
      ADD_ATTR: ["allow", "allowfullscreen", "frameborder", "scrolling", "target", "rel", "data-sf-callout"]
    }),
    [contentHtml]
  )
  const isOwnArticle = ownerUserId && user?.id && ownerUserId === user.id
  const canSelfApprove = canPublish || !isOwnArticle

  if (loading) {
    return (
      <div className="cms-stack">
        <div className="cms-skeleton" style={{ height: "42px", width: "45%" }} />
        <div className="cms-skeleton" style={{ height: "460px" }} />
      </div>
    )
  }

  if (error) {
    return (
      <div className="cms-card">
        <div className="cms-alert cms-alert-error">{error}</div>
        <Link to={basePath} className="cms-btn cms-btn-secondary">Back to articles</Link>
      </div>
    )
  }

  return (
    <div className="cms-stack">
      <Helmet>
        <title>{isNew ? "New Article" : `Edit: ${title || "Article"}`} | StartupFlash CMS</title>
      </Helmet>

      <div className="cms-page-header">
        <div>
          <p className="cms-page-kicker">{isNew ? "DRAFT CREATION" : "EDITORIAL WORKBENCH"}</p>
          <h1 className="cms-page-title">{isNew ? "Write New Article" : (title || "Untitled Article")}</h1>
          <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", marginTop: "0.45rem" }}>
            <WorkflowStatusBadge status={workflowStatus} />
            {isDirty && <span className="cms-badge cms-badge-warning">Unsaved changes</span>}
            {workflowStatus === "published" && slug && (
              <a
                href={`/article/${slug}`}
                target="_blank"
                rel="noopener noreferrer"
                className="cms-text-link"
              >
                Open live article ↗
              </a>
            )}
          </div>
        </div>

        <div className="cms-page-actions">
          <Link to={basePath} className="cms-btn cms-btn-secondary">
            Back to List
          </Link>
          <button
            type="button"
            className="cms-btn cms-btn-secondary"
            onClick={() => setPreviewOpen(true)}
          >
            Preview
          </button>
          <button
            type="button"
            className="cms-btn cms-btn-primary"
            disabled={saving || workflowBusy}
            onClick={() => saveArticle()}
          >
            {saving ? "Saving..." : (isNew ? "Save Draft" : "Save Changes")}
          </button>
        </div>
      </div>

      {(workflowStatus === "changes_requested" || workflowStatus === "rejected") && latestFeedback?.comment && (
        <div className="cms-alert cms-alert-warning" role="status">
          <strong>Editorial Feedback:</strong> {latestFeedback.comment}
        </div>
      )}

      <div className="cms-editor-layout">
        <div className="cms-editor-main">
          <section className="cms-card cms-stack">
            <div className="cms-field">
              <label htmlFor="cms-article-title">Headline</label>
              <input
                id="cms-article-title"
                type="text"
                className="cms-input cms-title-input"
                placeholder="Write a clear, factual headline..."
                value={title}
                onChange={(e) => handleTitleChange(e.target.value)}
              />
            </div>

            <div className="cms-field">
              <label htmlFor="cms-article-slug">URL Slug</label>
              <input
                id="cms-article-slug"
                type="text"
                className="cms-input"
                placeholder="auto-generated-from-title"
                value={slug}
                onChange={(e) => {
                  setSlugTouched(true)
                  updateField(setSlug)(toSlugDraft(e.target.value))
                }}
              />
              <p className="cms-field-help">Public permalink: https://startupflash.in/article/{slug || "your-slug"}</p>
            </div>

            <div className="cms-field">
              <label htmlFor="cms-article-excerpt">Deck / Excerpt</label>
              <textarea
                id="cms-article-excerpt"
                rows={3}
                className="cms-textarea"
                placeholder="Two-sentence summary for feeds, social cards, and home page listings..."
                value={excerpt}
                onChange={(e) => updateField(setExcerpt)(e.target.value)}
              />
            </div>

            <div className="cms-field">
              <label>Article Body</label>
              <RichTextEditor
                key={editorResetKey}
                initialHtml={contentHtml}
                onChange={(html) => {
                  setContentHtml(html)
                  setIsDirty(true)
                }}
              />
            </div>
          </section>

          <section className="cms-card cms-stack">
            <div className="cms-card-header" style={{ marginBottom: 0 }}>
              <h2 className="cms-card-title">Search Engine & Canonical Metadata</h2>
            </div>

            <div className="cms-field">
              <label htmlFor="cms-seo-title">
                SEO Title ({seoTitle.length}/60 recommended)
              </label>
              <input
                id="cms-seo-title"
                type="text"
                className="cms-input"
                placeholder="Defaults to article headline when blank"
                value={seoTitle}
                onChange={(e) => updateField(setSeoTitle)(e.target.value)}
              />
            </div>

            <div className="cms-field">
              <label htmlFor="cms-seo-desc">
                Meta Description ({metaDescription.length}/160 recommended)
              </label>
              <textarea
                id="cms-seo-desc"
                rows={2}
                className="cms-textarea"
                placeholder="Concise search summary for Google News and social previews..."
                value={metaDescription}
                onChange={(e) => updateField(setMetaDescription)(e.target.value)}
              />
            </div>

            <div className="cms-field">
              <label htmlFor="cms-canonical">Canonical URL Override (optional)</label>
              <input
                id="cms-canonical"
                type="url"
                className="cms-input"
                placeholder="Leave blank to preserve default canonical"
                value={canonicalUrl}
                onChange={(e) => updateField(setCanonicalUrl)(e.target.value)}
              />
            </div>
          </section>

          <AiAssistantPanel
            key={`ai-${articleId || "new"}`}
            articleId={articleId}
            workflowStatus={workflowStatus}
            isDirty={isDirty}
            title={title}
            slug={slug}
            excerpt={excerpt}
            contentHtml={contentHtml}
            featuredMediaId={featuredImage?.id || null}
            selectedTagIds={selectedTagIds}
            canManageTags={canManageTags}
            onApplyTitle={(nextTitle) => handleTitleChange(nextTitle)}
            onApplySlug={(nextSlug) => {
              setSlugTouched(true)
              updateField(setSlug)(toSlugDraft(nextSlug))
            }}
            onSelectExistingTag={(tagId) => {
              setSelectedTagIds((prev) => mergeSelectedTagId(prev, tagId))
              setIsDirty(true)
            }}
            onApproveNewTag={(createdTag) => {
              setTags((prev) => (prev.some((t) => t.id === createdTag.id) ? prev : [...prev, createdTag]))
              setSelectedTagIds((prev) => mergeSelectedTagId(prev, createdTag.id))
              setIsDirty(true)
            }}
            onApplySeo={({ seoTitle: nextSeoTitle, metaDescription: nextDesc }) => {
              if (nextSeoTitle) setSeoTitle(nextSeoTitle)
              if (nextDesc) setMetaDescription(nextDesc)
              setIsDirty(true)
            }}
          />
        </div>

        <aside className="cms-editor-sidebar">
          <section className="cms-card cms-stack">
            <div className="cms-card-header" style={{ marginBottom: 0 }}>
              <h2 className="cms-card-title">Workflow & Publishing</h2>
            </div>

            {hasPermission("articles.submit") && (
              <button
                type="button"
                className="cms-btn cms-btn-gold"
                disabled={saving || workflowBusy}
                onClick={() => {
                  setReviewComment("")
                  setReviewDialogAction("submit")
                }}
              >
                Submit for Editorial Review
              </button>
            )}

            {canReview && articleId && (
              <div className="cms-stack" style={{ gap: "0.55rem" }}>
                {canSelfApprove ? (
                  <button
                    type="button"
                    className="cms-btn cms-btn-primary"
                    disabled={saving || workflowBusy}
                    onClick={() => {
                      setReviewComment("")
                      setReviewDialogAction("approve")
                    }}
                  >
                    Approve Submission
                  </button>
                ) : (
                  <p className="cms-muted-note">
                    Authors cannot approve their own submission. Another editor must review it.
                  </p>
                )}

                <button
                  type="button"
                  className="cms-btn cms-btn-secondary"
                  disabled={saving || workflowBusy}
                  onClick={() => {
                    setReviewComment("")
                    setReviewDialogAction("request_changes")
                  }}
                >
                  Request Changes
                </button>

                {workflowStatus !== "archived" && workflowStatus !== "rejected" && (
                  <button
                    type="button"
                    className="cms-btn cms-btn-secondary"
                    disabled={saving || workflowBusy}
                    onClick={() => {
                      setReviewComment("")
                      setReviewDialogAction("reject")
                    }}
                  >
                    Reject Submission
                  </button>
                )}
              </div>
            )}

            {canPublish && (
              <button
                type="button"
                className="cms-btn cms-btn-primary"
                disabled={saving || workflowBusy}
                onClick={handlePublishNow}
              >
                Publish Now
              </button>
            )}

            {canSchedule && (
              <button
                type="button"
                className="cms-btn cms-btn-secondary"
                disabled={saving || workflowBusy}
                onClick={() => {
                  setReviewComment("")
                  setScheduleDialogOpen(true)
                }}
              >
                Schedule Publication
              </button>
            )}

            {canPublish && articleId && workflowStatus !== "draft" && (
              <button
                type="button"
                className="cms-btn cms-btn-secondary"
                disabled={saving || workflowBusy}
                onClick={() => {
                  setReviewComment("")
                  setReviewDialogAction("restore_draft")
                }}
              >
                Revert to Draft
              </button>
            )}
          </section>

          <section className="cms-card cms-stack">
            <div className="cms-card-header" style={{ marginBottom: 0 }}>
              <h2 className="cms-card-title">Featured Image</h2>
            </div>
            {featuredPreviewUrl ? (
              <div className="cms-stack" style={{ gap: "0.6rem" }}>
                <img
                  src={featuredPreviewUrl}
                  alt={featuredImage?.altText || title || "Featured preview"}
                  style={{ width: "100%", borderRadius: "8px", border: "1px solid var(--cms-border)" }}
                />
                {featuredImage?.altText && (
                  <p className="cms-field-help">Alt: {featuredImage.altText}</p>
                )}
                <div className="cms-row-actions">
                  <button
                    type="button"
                    className="cms-btn cms-btn-secondary cms-btn-sm"
                    onClick={() => setFeaturedPickerOpen(true)}
                  >
                    Replace
                  </button>
                  <button
                    type="button"
                    className="cms-btn cms-btn-secondary cms-btn-sm"
                    onClick={() => {
                      setFeaturedImage(null)
                      setIsDirty(true)
                    }}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="cms-btn cms-btn-secondary"
                onClick={() => setFeaturedPickerOpen(true)}
              >
                Select or Upload Image
              </button>
            )}
          </section>

          {canAssignAuthor && (
            <section className="cms-card cms-field">
              {isNew ? (
                <>
                  <label htmlFor="cms-article-author">Byline Author</label>
                  <select
                    id="cms-article-author"
                    className="cms-select"
                    value={authorId}
                    onChange={(e) => updateField(setAuthorId)(e.target.value)}
                  >
                    <option value="">Default (My Linked Author Profile)</option>
                    {authors.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.displayName} ({a.contributorType === "guest" ? "Guest" : "Internal"})
                      </option>
                    ))}
                  </select>
                </>
              ) : (
                <>
                  <label htmlFor="cms-article-author-readonly">Byline Author</label>
                  <input
                    id="cms-article-author-readonly"
                    type="text"
                    className="cms-input"
                    value={
                      authorDisplayName
                      || authors.find((a) => a.id === authorId)?.displayName
                      || "Assigned Author"
                    }
                    readOnly
                  />
                  <p className="cms-field-help">
                    Author attribution and article ownership cannot be changed after creation.
                  </p>
                </>
              )}
            </section>
          )}

          <section className="cms-card cms-stack">
            <h2 className="cms-card-title">Categories</h2>
            {categories.length === 0 ? (
              <p className="cms-muted-note">No categories configured.</p>
            ) : (
              <div className="cms-chip-list">
                {categories.map((cat) => {
                  const selected = selectedCategoryIds.includes(cat.id)
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      className={`cms-chip ${selected ? "is-selected" : ""}`}
                      onClick={() => toggleId(selectedCategoryIds, setSelectedCategoryIds, cat.id)}
                    >
                      {cat.name}
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          <section className="cms-card cms-stack">
            <h2 className="cms-card-title">Tags</h2>
            <div className="cms-chip-list">
              {tags.map((tag) => {
                const selected = selectedTagIds.includes(tag.id)
                return (
                  <button
                    key={tag.id}
                    type="button"
                    className={`cms-chip ${selected ? "is-selected" : ""}`}
                    onClick={() => toggleId(selectedTagIds, setSelectedTagIds, tag.id)}
                  >
                    #{tag.name}
                  </button>
                )
              })}
            </div>
            {canManageTags && (
              <div style={{ display: "flex", gap: "0.45rem" }}>
                <input
                  type="text"
                  className="cms-input"
                  placeholder="New tag name"
                  value={newTagName}
                  onChange={(e) => setNewTagName(e.target.value)}
                />
                <button
                  type="button"
                  className="cms-btn cms-btn-secondary cms-btn-sm"
                  disabled={creatingTag || !newTagName.trim()}
                  onClick={handleQuickTagAdd}
                >
                  Add
                </button>
              </div>
            )}
          </section>

          {reviewHistory.length > 0 && (
            <section className="cms-card cms-stack">
              <h2 className="cms-card-title">Editorial Activity</h2>
              <ul className="cms-timeline">
                {reviewHistory.map((item) => (
                  <li key={item.id}>
                    <strong style={{ fontSize: "0.82rem", display: "block" }}>
                      {String(item.action || "").replace("article.", "").replace(/_/g, " ").toUpperCase()}
                    </strong>
                    {item.comment && (
                      <p style={{ margin: "0.25rem 0", fontSize: "0.84rem" }}>{item.comment}</p>
                    )}
                    <span className="cms-muted-note">
                      {item.actorName || "Staff"} · {formatCmsDate(item.createdAt, { includeTime: true })}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>

      <MediaPickerModal
        open={featuredPickerOpen}
        title="Choose Featured Image"
        onSelect={(media) => {
          setFeaturedImage(media)
          setIsDirty(true)
          setFeaturedPickerOpen(false)
        }}
        onClose={() => setFeaturedPickerOpen(false)}
      />

      {previewOpen && (
        <div className="cms-modal-backdrop" role="dialog" aria-modal="true" onClick={() => setPreviewOpen(false)}>
          <div className="cms-modal-card cms-modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="cms-modal-header">
              <h2>Article Preview</h2>
              <button type="button" className="cms-icon-btn" onClick={() => setPreviewOpen(false)}>×</button>
            </div>
            <div className="cms-modal-body cms-stack">
              <h1 style={{ fontFamily: "var(--cms-serif)", margin: 0 }}>{title || "Untitled Article"}</h1>
              {excerpt && <p style={{ fontSize: "1.05rem", color: "var(--cms-ink-muted)", margin: 0 }}>{excerpt}</p>}
              {featuredPreviewUrl && (
                <img
                  src={featuredPreviewUrl}
                  alt={featuredImage?.altText || title}
                  style={{ width: "100%", maxHeight: "360px", objectFit: "cover", borderRadius: "10px" }}
                />
              )}
              <div
                style={{ lineHeight: 1.75 }}
                dangerouslySetInnerHTML={{ __html: sanitizedPreviewHtml }}
              />
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(reviewDialogAction)}
        title={
          reviewDialogAction === "submit"
            ? "Submit for Editorial Review"
            : reviewDialogAction === "request_changes"
              ? "Request Changes"
              : reviewDialogAction === "reject"
                ? "Reject Submission"
                : reviewDialogAction === "restore_draft"
                  ? "Revert to Draft"
                  : "Approve Submission"
        }
        message={
          reviewDialogAction === "request_changes" || reviewDialogAction === "reject"
            ? "Provide clear, actionable editorial notes for the contributor (minimum 5 characters)."
            : "Add an optional note for the audit trail."
        }
        confirmLabel={
          reviewDialogAction === "reject"
            ? "Confirm Rejection"
            : reviewDialogAction === "request_changes"
              ? "Send Feedback"
              : "Confirm"
        }
        variant={reviewDialogAction === "reject" ? "danger" : "primary"}
        busy={workflowBusy}
        onConfirm={handleEditorialDecision}
        onCancel={() => setReviewDialogAction(null)}
      >
        <div className="cms-field">
          <label htmlFor="cms-workflow-comment">Editorial Note</label>
          <textarea
            id="cms-workflow-comment"
            rows={4}
            className="cms-textarea"
            placeholder="Write context or revision instructions..."
            value={reviewComment}
            onChange={(e) => setReviewComment(e.target.value)}
          />
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={scheduleDialogOpen}
        title="Schedule Publication"
        message="Choose when this story should automatically enter the scheduled publishing state."
        confirmLabel="Schedule Story"
        busy={workflowBusy}
        onConfirm={handleScheduleSubmit}
        onCancel={() => setScheduleDialogOpen(false)}
      >
        <div className="cms-stack" style={{ gap: "0.75rem" }}>
          <div className="cms-field">
            <label htmlFor="cms-schedule-datetime">Publish Date & Time (Local)</label>
            <input
              id="cms-schedule-datetime"
              type="datetime-local"
              className="cms-input"
              value={scheduleInput}
              onChange={(e) => setScheduleInput(e.target.value)}
            />
          </div>
          <div className="cms-field">
            <label htmlFor="cms-schedule-note">Optional Note</label>
            <input
              id="cms-schedule-note"
              type="text"
              className="cms-input"
              value={reviewComment}
              onChange={(e) => setReviewComment(e.target.value)}
            />
          </div>
        </div>
      </ConfirmDialog>
    </div>
  )
}

export default CmsArticleEditorPage
