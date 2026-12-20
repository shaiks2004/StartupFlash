import { useCallback, useEffect, useState } from "react"
import { Helmet } from "react-helmet-async"
import { useAuth } from "../../hooks/useAuth"
import { useCmsApi } from "../../hooks/useCmsApi"
import { useToast } from "../../hooks/useToast"
import { resolveMediaDeliveryUrl } from "../../services/api"
import ConfirmDialog from "../../components/cms/ConfirmDialog"
import { formatBytes, formatCmsDate, readImageDimensionsFromFile } from "../../components/cms/cms-utils"

function CmsMediaPage({ mode = "admin" }) {
  const cmsApi = useCmsApi()
  const toast = useToast()
  const { hasPermission } = useAuth()
  const canUpload = hasPermission("media.upload")

  const [items, setItems] = useState([])
  const [pagination, setPagination] = useState({ page: 1, limit: 24, total: 0, totalPages: 1 })
  const [searchInput, setSearchInput] = useState("")
  const [appliedSearch, setAppliedSearch] = useState("")
  const [mimeFilter, setMimeFilter] = useState("")
  const [viewMode, setViewMode] = useState("grid")
  const [page, setPage] = useState(1)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")

  const [dragging, setDragging] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploadAlt, setUploadAlt] = useState("")
  const [uploadCaption, setUploadCaption] = useState("")

  const [editTarget, setEditTarget] = useState(null)
  const [editAlt, setEditAlt] = useState("")
  const [editCaption, setEditCaption] = useState("")
  const [savingMeta, setSavingMeta] = useState(false)

  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)

  const loadMedia = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const res = await cmsApi.listMedia({
        page,
        limit: 24,
        search: appliedSearch,
        mimeType: mimeFilter
      })
      setItems(res.items || [])
      setPagination(res.pagination || { page: 1, limit: 24, total: 0, totalPages: 1 })
    } catch (err) {
      setError(err.message || "Unable to load media library")
    } finally {
      setLoading(false)
    }
  }, [appliedSearch, cmsApi, mimeFilter, page])

  useEffect(() => {
    const timer = Promise.resolve().then(() => loadMedia())
    return () => { void timer }
  }, [loadMedia])

  async function processFileUpload(file) {
    if (!file) return
    const allowed = ["image/png", "image/jpeg", "image/webp", "image/avif"]
    if (!allowed.includes(file.type)) {
      toast.error("Unsupported file type. Upload PNG, JPEG, WebP, or AVIF images only.")
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error("File exceeds the 5 MB upload limit.")
      return
    }

    setUploading(true)
    setUploadProgress(5)
    try {
      const dims = await readImageDimensionsFromFile(file)
      await cmsApi.uploadMedia(file, {
        altText: uploadAlt.trim(),
        caption: uploadCaption.trim(),
        width: dims.width,
        height: dims.height,
        onProgress: (pct) => setUploadProgress(pct)
      })
      toast.success("Image uploaded to Tigris media storage.")
      setUploadAlt("")
      setUploadCaption("")
      setPage(1)
      await loadMedia()
    } catch (err) {
      toast.error(err.message || "Upload failed")
    } finally {
      setUploading(false)
      setUploadProgress(0)
    }
  }

  async function saveMetadata() {
    if (!editTarget) return
    setSavingMeta(true)
    try {
      const updated = await cmsApi.updateMedia(editTarget.id, {
        altText: editAlt.trim(),
        caption: editCaption.trim()
      })
      setItems((prev) => prev.map((m) => (m.id === updated.id ? updated : m)))
      setEditTarget(null)
      toast.success("Media metadata updated.")
    } catch (err) {
      toast.error(err.message || "Failed to update media metadata")
    } finally {
      setSavingMeta(false)
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await cmsApi.deleteMedia(deleteTarget.id)
      setDeleteTarget(null)
      toast.success("Unreferenced media asset deleted.")
      await loadMedia()
    } catch (err) {
      toast.error(err.message || "Cannot delete media asset")
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="cms-stack">
      <Helmet>
        <title>{mode === "admin" ? "Media Library" : "My Media"} | StartupFlash CMS</title>
      </Helmet>

      <div className="cms-page-header">
        <div>
          <p className="cms-page-kicker">TIGRIS OBJECT STORAGE</p>
          <h1 className="cms-page-title">{mode === "admin" ? "Media Library" : "My Media Assets"}</h1>
          <p className="cms-page-subtitle">
            {mode === "admin"
              ? "Manage editorial imagery and legacy WordPress assets safely via Tigris."
              : "Upload and manage your own editorial images. Unreferenced assets you uploaded can be removed."}
          </p>
        </div>

        <div className="cms-row-actions">
          <button
            type="button"
            className={`cms-btn cms-btn-sm ${viewMode === "grid" ? "cms-btn-primary" : "cms-btn-secondary"}`}
            onClick={() => setViewMode("grid")}
          >
            Grid View
          </button>
          <button
            type="button"
            className={`cms-btn cms-btn-sm ${viewMode === "list" ? "cms-btn-primary" : "cms-btn-secondary"}`}
            onClick={() => setViewMode("list")}
          >
            List View
          </button>
        </div>
      </div>

      {canUpload && (
        <section className="cms-card cms-stack">
          <div className="cms-filter-bar" style={{ marginBottom: 0 }}>
            <input
              type="text"
              className="cms-input"
              placeholder="Alt text for uploaded image"
              value={uploadAlt}
              onChange={(e) => setUploadAlt(e.target.value)}
              disabled={uploading}
            />
            <input
              type="text"
              className="cms-input"
              placeholder="Optional photo credit or caption"
              value={uploadCaption}
              onChange={(e) => setUploadCaption(e.target.value)}
              disabled={uploading}
            />
          </div>

          <div
            className={`cms-dropzone ${dragging ? "is-dragging" : ""}`}
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragging(false)
              const dropped = e.dataTransfer?.files?.[0]
              if (dropped) processFileUpload(dropped)
            }}
          >
            <p style={{ margin: "0 0 0.65rem", fontWeight: 600 }}>
              Drag & drop PNG, JPEG, WebP, or AVIF image (max 5 MB)
            </p>
            <label className="cms-btn cms-btn-gold" style={{ cursor: uploading ? "not-allowed" : "pointer" }}>
              {uploading ? `Uploading (${uploadProgress}%)` : "Select Image File"}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/avif"
                disabled={uploading}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ""
                  if (file) processFileUpload(file)
                }}
                style={{ display: "none" }}
              />
            </label>
            {uploading && (
              <div className="cms-progress-bar" style={{ maxWidth: "420px", margin: "0.8rem auto 0" }}>
                <div className="cms-progress-fill" style={{ width: `${uploadProgress}%` }} />
              </div>
            )}
          </div>
        </section>
      )}

      <section className="cms-card">
        <form
          className="cms-filter-bar"
          onSubmit={(e) => {
            e.preventDefault()
            setPage(1)
            setAppliedSearch(searchInput.trim())
          }}
        >
          <input
            type="search"
            className="cms-input"
            placeholder="Search by alt text or filename..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
          <select
            className="cms-select"
            value={mimeFilter}
            aria-label="Filter by MIME type"
            onChange={(e) => {
              setPage(1)
              setMimeFilter(e.target.value)
            }}
          >
            <option value="">All image types</option>
            <option value="image/jpeg">JPEG</option>
            <option value="image/png">PNG</option>
            <option value="image/webp">WebP</option>
            <option value="image/avif">AVIF</option>
          </select>
          <button type="submit" className="cms-btn cms-btn-secondary">
            Search
          </button>
        </form>

        {error && <div className="cms-alert cms-alert-error">{error}</div>}

        {loading ? (
          <div className="cms-media-grid">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="cms-skeleton" style={{ height: "180px" }} />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="cms-empty-state">
            <h3>No media assets found</h3>
            <p>Upload a new image above or adjust your search filter.</p>
          </div>
        ) : viewMode === "grid" ? (
          <div className="cms-media-grid">
            {items.map((item) => {
              const url = resolveMediaDeliveryUrl(item.mediaUrl) || item.mediaUrl || ""
              return (
                <article key={item.id} className="cms-media-card">
                  <div className="cms-media-preview">
                    {url ? (
                      <img src={url} alt={item.altText || item.originalRelativePath || "Media"} loading="lazy" />
                    ) : (
                      <div className="cms-thumb-placeholder" style={{ width: "100%", height: "100%" }}>No preview</div>
                    )}
                  </div>
                  <div className="cms-media-body">
                    <span className="cms-media-name">
                      {item.altText || item.originalRelativePath || "Untitled"}
                    </span>
                    <span className="cms-media-meta">
                      {item.mimeType || "image"} · {formatBytes(item.fileSizeBytes)}
                    </span>
                    <span className="cms-media-meta">
                      Used in {item.associatedArticles} article{item.associatedArticles === 1 ? "" : "s"}
                    </span>
                    <div className="cms-row-actions" style={{ marginTop: "auto", paddingTop: "0.35rem" }}>
                      <button
                        type="button"
                        className="cms-btn cms-btn-secondary cms-btn-sm"
                        onClick={() => {
                          setEditTarget(item)
                          setEditAlt(item.altText || "")
                          setEditCaption(item.caption || "")
                        }}
                      >
                        Edit Meta
                      </button>
                      <button
                        type="button"
                        className="cms-btn cms-btn-danger cms-btn-sm"
                        disabled={item.associatedArticles > 0}
                        title={item.associatedArticles > 0 ? "Detach from articles before deleting" : "Delete unreferenced asset"}
                        onClick={() => setDeleteTarget(item)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        ) : (
          <div className="cms-table-wrap">
            <table className="cms-table">
              <thead>
                <tr>
                  <th>Asset</th>
                  <th>Type & Size</th>
                  <th>Dimensions</th>
                  <th>Usage</th>
                  <th>Uploaded</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const url = resolveMediaDeliveryUrl(item.mediaUrl) || item.mediaUrl || ""
                  return (
                    <tr key={item.id}>
                      <td>
                        <div className="cms-article-cell">
                          {url ? (
                            <img src={url} alt={item.altText || "Preview"} className="cms-thumb" loading="lazy" />
                          ) : (
                            <div className="cms-thumb-placeholder">Img</div>
                          )}
                          <div>
                            <strong>{item.altText || "Untitled asset"}</strong>
                            <span className="cms-slug-sub">{item.originalRelativePath}</span>
                          </div>
                        </div>
                      </td>
                      <td>{item.mimeType || "—"} · {formatBytes(item.fileSizeBytes)}</td>
                      <td>{item.width && item.height ? `${item.width}×${item.height}` : "—"}</td>
                      <td>{item.associatedArticles} article(s)</td>
                      <td>{formatCmsDate(item.createdAt)}</td>
                      <td>
                        <div className="cms-row-actions">
                          <button
                            type="button"
                            className="cms-btn cms-btn-secondary cms-btn-sm"
                            onClick={() => {
                              setEditTarget(item)
                              setEditAlt(item.altText || "")
                              setEditCaption(item.caption || "")
                            }}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="cms-btn cms-btn-danger cms-btn-sm"
                            disabled={item.associatedArticles > 0}
                            onClick={() => setDeleteTarget(item)}
                          >
                            Delete
                          </button>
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
              Page {pagination.page} of {pagination.totalPages} · {pagination.total} assets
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

      <ConfirmDialog
        open={Boolean(editTarget)}
        title="Edit Media Metadata"
        message={editTarget?.originalRelativePath || ""}
        confirmLabel="Save Metadata"
        busy={savingMeta}
        onConfirm={saveMetadata}
        onCancel={() => setEditTarget(null)}
      >
        <div className="cms-stack" style={{ gap: "0.75rem" }}>
          <div className="cms-field">
            <label htmlFor="media-edit-alt">Alt Text</label>
            <input
              id="media-edit-alt"
              type="text"
              className="cms-input"
              value={editAlt}
              onChange={(e) => setEditAlt(e.target.value)}
            />
          </div>
          <div className="cms-field">
            <label htmlFor="media-edit-caption">Caption</label>
            <input
              id="media-edit-caption"
              type="text"
              className="cms-input"
              value={editCaption}
              onChange={(e) => setEditCaption(e.target.value)}
            />
          </div>
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete Media Asset"
        message={`Permanently remove database record for "${deleteTarget?.altText || deleteTarget?.originalRelativePath}"?`}
        variant="danger"
        confirmLabel="Delete Asset"
        busy={deleting}
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  )
}

export default CmsMediaPage
