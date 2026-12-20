import { useCallback, useEffect, useState } from "react"
import { Helmet } from "react-helmet-async"
import { Link } from "react-router-dom"
import { useAuth } from "../../hooks/useAuth"
import { useCmsApi } from "../../hooks/useCmsApi"
import { resolveMediaDeliveryUrl } from "../../services/api"
import { formatCmsDate } from "../../components/cms/cms-utils"
import { RoleBadge, WorkflowStatusBadge } from "../../components/cms/WorkflowStatusBadge"

const STATUS_OPTIONS = [
  { value: "all", label: "All statuses" },
  { value: "published", label: "Published" },
  { value: "draft", label: "Draft" },
  { value: "in_review", label: "In Review" },
  { value: "changes_requested", label: "Changes Requested" },
  { value: "approved", label: "Approved" },
  { value: "scheduled", label: "Scheduled" },
  { value: "archived", label: "Archived" }
]

const SORT_OPTIONS = [
  { value: "updated_desc", label: "Recently updated" },
  { value: "published_desc", label: "Published date (newest)" },
  { value: "updated_asc", label: "Oldest updated" },
  { value: "title_asc", label: "Title (A–Z)" }
]

function CmsArticlesPage({ mode = "admin" }) {
  const cmsApi = useCmsApi()
  const { hasPermission } = useAuth()
  const canReadAll = mode === "admin" && hasPermission("articles.read")
  const canCreate = hasPermission("articles.create")
  const basePath = mode === "admin" ? "/admin/articles" : "/workspace/articles"

  const [articles, setArticles] = useState([])
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, totalPages: 1 })
  const [categories, setCategories] = useState([])
  const [authors, setAuthors] = useState([])

  const [searchInput, setSearchInput] = useState("")
  const [appliedSearch, setAppliedSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState("all")
  const [categoryFilter, setCategoryFilter] = useState("")
  const [authorFilter, setAuthorFilter] = useState("")
  const [sortOrder, setSortOrder] = useState("updated_desc")
  const [page, setPage] = useState(1)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")

  useEffect(() => {
    let active = true
    async function loadFilters() {
      try {
        const [cats, auths] = await Promise.all([
          cmsApi.listCategories().catch(() => []),
          canReadAll ? cmsApi.listAuthors().catch(() => []) : Promise.resolve([])
        ])
        if (!active) return
        setCategories(Array.isArray(cats) ? cats : [])
        setAuthors(Array.isArray(auths) ? auths : [])
      } catch {
        // Non-blocking filter metadata failure
      }
    }
    loadFilters()
    return () => { active = false }
  }, [canReadAll, cmsApi])

  const loadArticles = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const res = await cmsApi.listArticles({
        page,
        limit: 20,
        search: appliedSearch,
        status: statusFilter,
        category: categoryFilter,
        authorId: canReadAll ? authorFilter : "",
        sort: sortOrder
      })
      setArticles(res.items || [])
      setPagination(res.pagination || { page: 1, limit: 20, total: 0, totalPages: 1 })
    } catch (err) {
      setError(err.message || "Unable to load articles.")
    } finally {
      setLoading(false)
    }
  }, [appliedSearch, authorFilter, canReadAll, categoryFilter, cmsApi, page, sortOrder, statusFilter])

  useEffect(() => {
    const timer = Promise.resolve().then(() => loadArticles())
    return () => { void timer }
  }, [loadArticles])

  function handleSearchSubmit(event) {
    event.preventDefault()
    setPage(1)
    setAppliedSearch(searchInput.trim())
  }

  return (
    <div className="cms-stack">
      <Helmet>
        <title>{mode === "admin" ? "All Articles" : "My Articles"} | StartupFlash CMS</title>
      </Helmet>

      <div className="cms-page-header">
        <div>
          <p className="cms-page-kicker">{mode === "admin" ? "EDITORIAL CATALOG" : "MY STORIES"}</p>
          <h1 className="cms-page-title">{mode === "admin" ? "All Articles" : "My Articles"}</h1>
          <p className="cms-page-subtitle">
            {pagination.total} article{pagination.total === 1 ? "" : "s"} across published stories, drafts, and review queues.
          </p>
        </div>
        <div className="cms-page-actions">
          {canCreate && (
            <Link to={`${basePath}/new`} className="cms-btn cms-btn-gold">
              + New Article
            </Link>
          )}
        </div>
      </div>

      <section className="cms-card">
        <form className="cms-filter-bar" onSubmit={handleSearchSubmit}>
          <input
            type="search"
            className="cms-input"
            placeholder="Search by title or slug..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            aria-label="Search articles"
          />

          <select
            className="cms-select"
            value={statusFilter}
            aria-label="Filter by workflow status"
            onChange={(e) => {
              setPage(1)
              setStatusFilter(e.target.value)
            }}
          >
            {STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>

          <select
            className="cms-select"
            value={categoryFilter}
            aria-label="Filter by category"
            onChange={(e) => {
              setPage(1)
              setCategoryFilter(e.target.value)
            }}
          >
            <option value="">All categories</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.slug}>{cat.name}</option>
            ))}
          </select>

          {canReadAll && (
            <select
              className="cms-select"
              value={authorFilter}
              aria-label="Filter by author"
              onChange={(e) => {
                setPage(1)
                setAuthorFilter(e.target.value)
              }}
            >
              <option value="">All authors</option>
              {authors.map((author) => (
                <option key={author.id} value={author.id}>
                  {author.displayName} ({author.contributorType === "guest" ? "Guest" : "Internal"})
                </option>
              ))}
            </select>
          )}

          <select
            className="cms-select"
            value={sortOrder}
            aria-label="Sort articles"
            onChange={(e) => {
              setPage(1)
              setSortOrder(e.target.value)
            }}
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>

          <button type="submit" className="cms-btn cms-btn-secondary">
            Filter
          </button>
        </form>

        {error && (
          <div className="cms-alert cms-alert-error" role="alert">
            {error}{" "}
            <button type="button" className="cms-text-link" onClick={loadArticles}>
              Retry
            </button>
          </div>
        )}

        {loading ? (
          <div className="cms-stack" style={{ gap: "0.7rem" }}>
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="cms-skeleton" style={{ height: "46px" }} />
            ))}
          </div>
        ) : articles.length === 0 ? (
          <div className="cms-empty-state">
            <h3>No articles match these filters</h3>
            <p>Try clearing search criteria or start a fresh story.</p>
            {canCreate && (
              <Link to={`${basePath}/new`} className="cms-btn cms-btn-primary">
                Create Article
              </Link>
            )}
          </div>
        ) : (
          <div className="cms-table-wrap">
            <table className="cms-table">
              <thead>
                <tr>
                  <th>Article</th>
                  <th>Status</th>
                  <th>Author</th>
                  <th>Categories</th>
                  <th>Updated</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {articles.map((article) => {
                  const thumbUrl = resolveMediaDeliveryUrl(article.featuredImage?.mediaUrl)
                  return (
                    <tr key={article.id}>
                      <td>
                        <div className="cms-article-cell">
                          {thumbUrl ? (
                            <img
                              src={thumbUrl}
                              alt={article.featuredImage?.altText || article.title}
                              className="cms-thumb"
                              loading="lazy"
                            />
                          ) : (
                            <div className="cms-thumb-placeholder">No img</div>
                          )}
                          <div>
                            <Link to={`${basePath}/${article.id}/edit`} className="cms-article-title-link">
                              {article.title}
                            </Link>
                            <span className="cms-slug-sub">/{article.slug}</span>
                          </div>
                        </div>
                      </td>
                      <td>
                        <WorkflowStatusBadge status={article.workflowStatus} />
                      </td>
                      <td>
                        <div>{article.author_display_name || "Unassigned"}</div>
                        {article.author_contributor_type && (
                          <div style={{ marginTop: "0.2rem" }}>
                            <RoleBadge
                              role={article.author_contributor_type === "guest" ? "guest_author" : "author"}
                            />
                          </div>
                        )}
                      </td>
                      <td>
                        {article.categories?.length > 0
                          ? article.categories.map((c) => c.name).join(", ")
                          : <span className="cms-muted-note">Uncategorized</span>}
                      </td>
                      <td>
                        <div>{formatCmsDate(article.updated_at)}</div>
                        {article.published_at && (
                          <span className="cms-slug-sub">
                            Pub: {formatCmsDate(article.published_at)}
                          </span>
                        )}
                      </td>
                      <td>
                        <div className="cms-row-actions">
                          <Link
                            to={`${basePath}/${article.id}/edit`}
                            className="cms-btn cms-btn-secondary cms-btn-sm"
                          >
                            Edit
                          </Link>
                          {article.workflowStatus === "published" && (
                            <a
                              href={`/article/${article.slug}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="cms-btn cms-btn-secondary cms-btn-sm"
                            >
                              Live ↗
                            </a>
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

        {pagination.totalPages > 1 && (
          <div className="cms-pagination">
            <span>
              Page {pagination.page} of {pagination.totalPages} · {pagination.total} total articles
            </span>
            <div className="cms-row-actions">
              <button
                type="button"
                className="cms-btn cms-btn-secondary cms-btn-sm"
                disabled={pagination.page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </button>
              <button
                type="button"
                className="cms-btn cms-btn-secondary cms-btn-sm"
                disabled={pagination.page >= pagination.totalPages || loading}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}

export default CmsArticlesPage
