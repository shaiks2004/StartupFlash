import { useRef, useState } from "react"
import { useCmsApi } from "../../hooks/useCmsApi"
import { useToast } from "../../hooks/useToast"
import ConfirmDialog from "./ConfirmDialog"
import { isAiResponseCurrent } from "./cms-utils"

const AI_TABS = [
  { key: "headlines", label: "Headlines" },
  { key: "slug", label: "Slug" },
  { key: "tags", label: "Tags" },
  { key: "seo", label: "SEO" },
  { key: "analyze", label: "Quality" },
  { key: "links", label: "Internal Links" }
]

const EMPTY_RESULTS = {
  headlines: null,
  slug: null,
  tags: null,
  seo: null,
  analyze: null,
  links: null
}

function AiAssistantPanel({
  articleId = null,
  workflowStatus = "draft",
  isDirty = false,
  title = "",
  slug = "",
  excerpt = "",
  contentHtml = "",
  featuredMediaId = null,
  selectedTagIds = [],
  canManageTags = false,
  onApplyTitle,
  onApplySlug,
  onSelectExistingTag,
  onApproveNewTag,
  onApplySeo
}) {
  const cmsApi = useCmsApi()
  const toast = useToast()

  const [expanded, setExpanded] = useState(true)
  const [activeTab, setActiveTab] = useState("headlines")
  const [results, setResults] = useState(EMPTY_RESULTS)
  const [loadingTab, setLoadingTab] = useState("")
  const [errors, setErrors] = useState({})
  const [approvingTagSlug, setApprovingTagSlug] = useState("")
  const [pendingSlugConfirm, setPendingSlugConfirm] = useState(null)

  const requestTokensRef = useRef({})
  const latestArticleIdRef = useRef(articleId)
  latestArticleIdRef.current = articleId

  async function runAiAction(tabKey, extraOptions = {}) {
    const nextToken = (requestTokensRef.current[tabKey] || 0) + 1
    requestTokensRef.current[tabKey] = nextToken
    const requestArticleId = articleId || null

    setLoadingTab(tabKey)
    setErrors((prev) => ({ ...prev, [tabKey]: "" }))

    try {
      let data
      const commonPayload = {
        articleId: requestArticleId,
        title,
        excerpt,
        contentHtml
      }

      if (tabKey === "headlines") {
        data = await cmsApi.aiHeadlines(commonPayload)
      } else if (tabKey === "slug") {
        data = await cmsApi.aiSlug({
          articleId: requestArticleId,
          title,
          excerpt,
          currentSlug: slug,
          mode: extraOptions.mode || "ai"
        })
      } else if (tabKey === "tags") {
        data = await cmsApi.aiTags(commonPayload)
      } else if (tabKey === "seo") {
        data = await cmsApi.aiSeo(commonPayload)
      } else if (tabKey === "analyze") {
        data = await cmsApi.aiAnalyze({
          ...commonPayload,
          featuredMediaId
        })
      } else if (tabKey === "links") {
        data = await cmsApi.aiInternalLinks(commonPayload)
      }

      if (!isAiResponseCurrent({
        requestToken: nextToken,
        activeToken: requestTokensRef.current[tabKey],
        requestArticleId,
        currentArticleId: latestArticleIdRef.current || null
      })) {
        return
      }

      setResults((prev) => ({ ...prev, [tabKey]: data }))
    } catch (err) {
      if (!isAiResponseCurrent({
        requestToken: nextToken,
        activeToken: requestTokensRef.current[tabKey],
        requestArticleId,
        currentArticleId: latestArticleIdRef.current || null
      })) {
        return
      }
      setErrors((prev) => ({
        ...prev,
        [tabKey]: err.message || "Unable to generate AI suggestions."
      }))
    } finally {
      if (isAiResponseCurrent({
        requestToken: nextToken,
        activeToken: requestTokensRef.current[tabKey],
        requestArticleId,
        currentArticleId: latestArticleIdRef.current || null
      })) {
        setLoadingTab((curr) => (curr === tabKey ? "" : curr))
      }
    }
  }

  function dismissResult(tabKey) {
    setResults((prev) => ({ ...prev, [tabKey]: null }))
    setErrors((prev) => ({ ...prev, [tabKey]: "" }))
  }

  function dismissHeadlineAt(index) {
    setResults((prev) => {
      const current = prev.headlines?.suggestions || []
      const next = current.filter((_, idx) => idx !== index)
      return {
        ...prev,
        headlines: next.length ? { suggestions: next } : null
      }
    })
  }

  function handleCopy(text, label = "Copied to clipboard") {
    if (!text) return
    navigator.clipboard?.writeText(String(text))
    toast.info(label)
  }

  function requestApplySlug(slugData) {
    if (!slugData?.suggestedSlug) return
    if (workflowStatus === "published" || isDirty) {
      setPendingSlugConfirm(slugData)
      return
    }
    onApplySlug?.(slugData.suggestedSlug)
    toast.success("Slug updated in form. Save changes to persist.")
  }

  function confirmApplySlug() {
    if (!pendingSlugConfirm?.suggestedSlug) return
    onApplySlug?.(pendingSlugConfirm.suggestedSlug)
    setPendingSlugConfirm(null)
    toast.success("Slug updated in draft state. Review and Save Changes when ready.")
  }

  async function handleApproveNewTag(tagCandidate) {
    if (!canManageTags) {
      toast.error("Your role requires tag management permission to create new tags.")
      return
    }
    setApprovingTagSlug(tagCandidate.slug)
    try {
      const created = await cmsApi.createTag({
        name: tagCandidate.name,
        slug: tagCandidate.slug
      })
      onApproveNewTag?.(created)
      setResults((prev) => {
        if (!prev.tags) return prev
        return {
          ...prev,
          tags: {
            ...prev.tags,
            existingTags: [...(prev.tags.existingTags || []), created],
            suggestedNewTags: (prev.tags.suggestedNewTags || []).filter((t) => t.slug !== tagCandidate.slug)
          }
        }
      })
      toast.success(`Approved & created tag "${created.name}".`)
    } catch (err) {
      toast.error(err.message || "Unable to create tag")
    } finally {
      setApprovingTagSlug("")
    }
  }

  const activeError = errors[activeTab]
  const isBusy = loadingTab === activeTab
  const activeResult = results[activeTab]

  return (
    <section className="cms-card cms-ai-panel" aria-label="AI Editorial Assistant">
      <div className="cms-card-header" style={{ marginBottom: expanded ? "0.75rem" : 0 }}>
        <div>
          <span className="cms-badge cms-badge-amber">AI COPILOT</span>
          <h2 className="cms-card-title" style={{ marginTop: "0.35rem" }}>
            Editorial Intelligence Assistant
          </h2>
          <p className="cms-field-help">
            Advisory suggestions only — apply edits manually and save when ready.
          </p>
        </div>
        <button
          type="button"
          className="cms-btn cms-btn-secondary cms-btn-sm"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
        >
          {expanded ? "Collapse" : "Expand"}
        </button>
      </div>

      {expanded && (
        <div className="cms-stack" style={{ gap: "0.85rem" }}>
          <div className="cms-chip-list" role="tablist" aria-label="AI assistant sections">
            {AI_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.key}
                className={`cms-chip ${activeTab === tab.key ? "is-selected" : ""}`}
                onClick={() => setActiveTab(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="cms-row-actions">
            <button
              type="button"
              className="cms-btn cms-btn-gold cms-btn-sm"
              disabled={Boolean(loadingTab)}
              onClick={() => runAiAction(activeTab)}
            >
              {isBusy
                ? "Generating..."
                : (activeResult ? "Regenerate" : `Generate ${AI_TABS.find((t) => t.key === activeTab)?.label}`)}
            </button>

            {activeTab === "slug" && (
              <button
                type="button"
                className="cms-btn cms-btn-secondary cms-btn-sm"
                disabled={Boolean(loadingTab)}
                onClick={() => runAiAction("slug", { mode: "deterministic" })}
              >
                Deterministic Slug
              </button>
            )}

            {activeResult && (
              <button
                type="button"
                className="cms-btn cms-btn-secondary cms-btn-sm"
                onClick={() => dismissResult(activeTab)}
              >
                Dismiss
              </button>
            )}
          </div>

          {activeError && (
            <div className="cms-alert cms-alert-error" role="alert" style={{ marginBottom: 0 }}>
              {activeError}{" "}
              <button type="button" className="cms-text-link" onClick={() => runAiAction(activeTab)}>
                Retry
              </button>
            </div>
          )}

          {isBusy && (
            <div className="cms-stack" style={{ gap: "0.55rem" }} aria-busy="true">
              <div className="cms-skeleton" style={{ height: "22px", width: "75%" }} />
              <div className="cms-skeleton" style={{ height: "54px" }} />
              <div className="cms-skeleton" style={{ height: "54px" }} />
            </div>
          )}

          {!isBusy && activeTab === "headlines" && results.headlines?.suggestions && (
            <ul className="cms-timeline">
              {results.headlines.suggestions.map((item, idx) => (
                <li key={`${item.headline}-${idx}`}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem", flexWrap: "wrap" }}>
                    <span className="cms-badge cms-badge-neutral">{item.styleLabel}</span>
                    <div className="cms-row-actions">
                      <button
                        type="button"
                        className="cms-text-link"
                        onClick={() => handleCopy(item.headline, "Headline copied.")}
                      >
                        Copy
                      </button>
                      <button
                        type="button"
                        className="cms-btn cms-btn-primary cms-btn-sm"
                        onClick={() => {
                          onApplyTitle?.(item.headline)
                          toast.success("Headline updated in form.")
                        }}
                      >
                        Apply
                      </button>
                      <button
                        type="button"
                        className="cms-text-link"
                        onClick={() => dismissHeadlineAt(idx)}
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                  <strong style={{ display: "block", marginTop: "0.35rem", fontFamily: "var(--cms-serif)" }}>
                    {item.headline}
                  </strong>
                  <p className="cms-muted-note" style={{ marginTop: "0.2rem" }}>{item.rationale}</p>
                </li>
              ))}
            </ul>
          )}

          {!isBusy && activeTab === "slug" && results.slug && (
            <div className="cms-card" style={{ background: "var(--cms-surface-subtle)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem", flexWrap: "wrap" }}>
                <code>/{results.slug.suggestedSlug}</code>
                <span className={`cms-badge ${results.slug.available ? "cms-badge-success" : "cms-badge-warning"}`}>
                  {results.slug.available ? "Unique in Database" : "Slug Conflict"}
                </span>
              </div>
              <p className="cms-muted-note" style={{ marginTop: "0.45rem" }}>{results.slug.explanation}</p>
              {results.slug.publishedWarning && (
                <div className="cms-alert cms-alert-warning" style={{ marginTop: "0.55rem", marginBottom: 0 }}>
                  {results.slug.publishedWarning}
                </div>
              )}
              <div className="cms-row-actions" style={{ marginTop: "0.65rem" }}>
                <button
                  type="button"
                  className="cms-btn cms-btn-primary cms-btn-sm"
                  disabled={!results.slug.available}
                  onClick={() => requestApplySlug(results.slug)}
                >
                  Apply Slug
                </button>
                <button
                  type="button"
                  className="cms-btn cms-btn-secondary cms-btn-sm"
                  onClick={() => handleCopy(results.slug.suggestedSlug, "Slug copied.")}
                >
                  Copy Slug
                </button>
              </div>
            </div>
          )}

          {!isBusy && activeTab === "tags" && results.tags && (
            <div className="cms-stack" style={{ gap: "0.75rem" }}>
              <p className="cms-muted-note">{results.tags.relevanceReason}</p>
              <div>
                <strong style={{ fontSize: "0.82rem", display: "block", marginBottom: "0.35rem" }}>
                  Existing Taxonomy Matches
                </strong>
                {results.tags.existingTags?.length ? (
                  <div className="cms-chip-list">
                    {results.tags.existingTags.map((tag) => {
                      const alreadySelected = selectedTagIds.includes(tag.id)
                      return (
                        <button
                          key={tag.id}
                          type="button"
                          className={`cms-chip ${alreadySelected ? "is-selected" : ""}`}
                          onClick={() => {
                            onSelectExistingTag?.(tag.id)
                            if (!alreadySelected) toast.success(`Applied tag "${tag.name}".`)
                          }}
                        >
                          #{tag.name} {alreadySelected ? "✓" : "+ Apply"}
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <p className="cms-muted-note">No exact existing tags matched.</p>
                )}
              </div>

              {results.tags.suggestedNewTags?.length > 0 && (
                <div>
                  <strong style={{ fontSize: "0.82rem", display: "block", marginBottom: "0.35rem" }}>
                    Proposed New Tags (Requires Explicit Approval)
                  </strong>
                  <div className="cms-stack" style={{ gap: "0.45rem" }}>
                    {results.tags.suggestedNewTags.map((candidate) => (
                      <div
                        key={candidate.slug}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "0.5rem",
                          padding: "0.45rem 0.6rem",
                          borderRadius: "8px",
                          border: "1px solid var(--cms-border)"
                        }}
                      >
                        <span style={{ fontSize: "0.86rem" }}>
                          #{candidate.name} <span className="cms-muted-note">({candidate.slug})</span>
                        </span>
                        <button
                          type="button"
                          className="cms-btn cms-btn-secondary cms-btn-sm"
                          disabled={!canManageTags || approvingTagSlug === candidate.slug}
                          title={!canManageTags ? "Requires tags.manage permission" : "Create and select tag"}
                          onClick={() => handleApproveNewTag(candidate)}
                        >
                          {approvingTagSlug === candidate.slug ? "Creating..." : "Approve & Create"}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {!isBusy && activeTab === "seo" && results.seo && (
            <div className="cms-stack" style={{ gap: "0.65rem" }}>
              <div>
                <strong>Primary Keyword:</strong> <span className="cms-badge cms-badge-indigo">{results.seo.primaryKeyword}</span>
                <span className="cms-muted-note" style={{ marginLeft: "0.5rem" }}>Intent: {results.seo.searchIntent}</span>
              </div>
              {results.seo.secondaryKeywords?.length > 0 && (
                <div className="cms-chip-list">
                  {results.seo.secondaryKeywords.map((kw) => (
                    <span key={kw} className="cms-badge cms-badge-neutral">{kw}</span>
                  ))}
                </div>
              )}
              <div className="cms-card" style={{ background: "var(--cms-surface-subtle)", padding: "0.75rem" }}>
                <div style={{ fontSize: "0.84rem" }}>
                  <strong>SEO Title:</strong> {results.seo.seoTitle}
                </div>
                <div style={{ fontSize: "0.84rem", marginTop: "0.35rem" }}>
                  <strong>Meta Description:</strong> {results.seo.metaDescription}
                </div>
                <div style={{ fontSize: "0.84rem", marginTop: "0.35rem" }}>
                  <strong>Social Title:</strong> {results.seo.socialTitle}
                </div>
                <div style={{ fontSize: "0.84rem", marginTop: "0.35rem" }}>
                  <strong>Social Description:</strong> {results.seo.socialDescription}
                </div>
              </div>
              {results.seo.suggestedImprovements?.length > 0 && (
                <ul style={{ margin: 0, paddingLeft: "1.1rem", fontSize: "0.84rem" }}>
                  {results.seo.suggestedImprovements.map((tip, i) => <li key={i}>{tip}</li>)}
                </ul>
              )}
              <p className="cms-field-help">{results.seo.limitationNote}</p>
              <div className="cms-row-actions">
                <button
                  type="button"
                  className="cms-btn cms-btn-primary cms-btn-sm"
                  onClick={() => {
                    onApplySeo?.({
                      seoTitle: results.seo.seoTitle,
                      metaDescription: results.seo.metaDescription
                    })
                    toast.success("SEO title & description applied to form. Save changes to store.")
                  }}
                >
                  Apply SEO Fields
                </button>
                <button
                  type="button"
                  className="cms-btn cms-btn-secondary cms-btn-sm"
                  onClick={() => handleCopy(
                    `${results.seo.socialTitle}\n${results.seo.socialDescription}`,
                    "Social title & description copied."
                  )}
                >
                  Copy Social Snippet
                </button>
              </div>
            </div>
          )}

          {!isBusy && activeTab === "analyze" && results.analyze && (
            <div className="cms-stack" style={{ gap: "0.65rem" }}>
              <div className="cms-card" style={{ background: "var(--cms-surface-subtle)", padding: "0.75rem" }}>
                <strong>Overall Assessment</strong>
                <p className="cms-muted-note" style={{ marginTop: "0.25rem" }}>{results.analyze.overallAssessment}</p>
                <div style={{ fontSize: "0.83rem", marginTop: "0.45rem" }}>
                  <div><strong>Intro:</strong> {results.analyze.introductionQuality}</div>
                  <div><strong>Structure:</strong> {results.analyze.structure}</div>
                  <div><strong>Readability:</strong> {results.analyze.readability}</div>
                  <div><strong>Repetition:</strong> {results.analyze.repetition}</div>
                </div>
              </div>

              {results.analyze.duplicateAlerts?.length > 0 && (
                <div className="cms-alert cms-alert-warning" style={{ marginBottom: 0 }}>
                  <strong>Potential Duplicate / Overlapping Stories:</strong>
                  <ul style={{ margin: "0.35rem 0 0", paddingLeft: "1.1rem" }}>
                    {results.analyze.duplicateAlerts.map((dup) => (
                      <li key={dup.articleId}>
                        {dup.title} (<code>/{dup.slug}</code> · {dup.status}) — {dup.similarityReason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {results.analyze.claimsRequiringVerification?.length > 0 && (
                <div>
                  <strong style={{ fontSize: "0.84rem" }}>Claims Requiring Source Verification</strong>
                  <ul style={{ margin: "0.25rem 0 0", paddingLeft: "1.1rem", fontSize: "0.84rem" }}>
                    {results.analyze.claimsRequiringVerification.map((claim, i) => <li key={i}>{claim}</li>)}
                  </ul>
                </div>
              )}

              {results.analyze.metadataObservations?.length > 0 && (
                <div>
                  <strong style={{ fontSize: "0.84rem" }}>Metadata Observations</strong>
                  <ul style={{ margin: "0.25rem 0 0", paddingLeft: "1.1rem", fontSize: "0.84rem" }}>
                    {results.analyze.metadataObservations.map((obs, i) => <li key={i}>{obs}</li>)}
                  </ul>
                </div>
              )}

              {results.analyze.actionableImprovements?.length > 0 && (
                <div>
                  <strong style={{ fontSize: "0.84rem" }}>Suggested Improvements</strong>
                  <ul style={{ margin: "0.25rem 0 0", paddingLeft: "1.1rem", fontSize: "0.84rem" }}>
                    {results.analyze.actionableImprovements.map((imp, i) => <li key={i}>{imp}</li>)}
                  </ul>
                </div>
              )}
            </div>
          )}

          {!isBusy && activeTab === "links" && results.links && (
            results.links.recommendations?.length ? (
              <ul className="cms-timeline">
                {results.links.recommendations.map((rec) => (
                  <li key={rec.articleId}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem", flexWrap: "wrap" }}>
                      <strong>{rec.headline}</strong>
                      <div className="cms-row-actions">
                        <button
                          type="button"
                          className="cms-btn cms-btn-secondary cms-btn-sm"
                          onClick={() => handleCopy(`[${rec.suggestedAnchorText}](/article/${rec.slug})`, "Markdown link copied.")}
                        >
                          Copy Link
                        </button>
                      </div>
                    </div>
                    <div style={{ fontSize: "0.82rem", marginTop: "0.25rem" }}>
                      <strong>Suggested anchor:</strong> “{rec.suggestedAnchorText}” → <code>/article/{rec.slug}</code>
                    </div>
                    <p className="cms-muted-note" style={{ marginTop: "0.2rem" }}>{rec.relevanceExplanation}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="cms-muted-note">No matching published internal links found yet.</p>
            )
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingSlugConfirm)}
        title="Confirm Slug Update"
        message={
          workflowStatus === "published"
            ? `This article is already published. Replacing "/${slug}" with "/${pendingSlugConfirm?.suggestedSlug || ""}" changes the live public URL. Continue?`
            : `Replace current unsaved slug "/${slug}" with "/${pendingSlugConfirm?.suggestedSlug || ""}"?`
        }
        variant={workflowStatus === "published" ? "danger" : "primary"}
        confirmLabel="Apply Suggested Slug"
        onConfirm={confirmApplySlug}
        onCancel={() => setPendingSlugConfirm(null)}
      />
    </section>
  )
}

export default AiAssistantPanel
