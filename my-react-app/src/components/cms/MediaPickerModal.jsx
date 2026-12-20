import { useCallback, useEffect, useState } from "react"
import { useCmsApi } from "../../hooks/useCmsApi"
import { useToast } from "../../hooks/useToast"
import { resolveMediaDeliveryUrl } from "../../services/api"
import { formatBytes, readImageDimensionsFromFile } from "./cms-utils"

function MediaPickerModal({
  open,
  title = "Select Media",
  onSelect,
  onClose
}) {
  const cmsApi = useCmsApi()
  const toast = useToast()

  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(false)
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1, total: 0 })
  const [error, setError] = useState("")

  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [altText, setAltText] = useState("")
  const [caption, setCaption] = useState("")

  const loadLibrary = useCallback(async (targetPage = page, targetSearch = search) => {
    setLoading(true)
    setError("")
    try {
      const res = await cmsApi.listMedia({ page: targetPage, limit: 12, search: targetSearch })
      setItems(res.items || [])
      setPagination(res.pagination || { page: targetPage, totalPages: 1, total: 0 })
    } catch (err) {
      setError(err.message || "Unable to load media library")
    } finally {
      setLoading(false)
    }
  }, [cmsApi, page, search])

  useEffect(() => {
    if (!open) return undefined
    let active = true
    cmsApi.listMedia({ page: 1, limit: 12, search })
      .then((res) => {
        if (!active) return
        setPage(1)
        setError("")
        setItems(res.items || [])
        setPagination(res.pagination || { page: 1, totalPages: 1, total: 0 })
      })
      .catch((err) => {
        if (active) setError(err.message || "Unable to load media library")
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [cmsApi, open]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !uploading) {
        onClose?.()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [onClose, open, uploading])

  async function handleFileUpload(event) {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file) return

    setUploading(true)
    setUploadProgress(5)
    try {
      const dims = await readImageDimensionsFromFile(file)
      const created = await cmsApi.uploadMedia(file, {
        altText: altText.trim(),
        caption: caption.trim(),
        width: dims.width,
        height: dims.height,
        onProgress: (pct) => setUploadProgress(pct)
      })
      toast.success("Image uploaded to Tigris media storage.")
      setAltText("")
      setCaption("")
      onSelect?.(created)
    } catch (err) {
      toast.error(err.message || "Failed to upload image")
    } finally {
      setUploading(false)
      setUploadProgress(0)
    }
  }

  if (!open) return null

  return (
    <div
      className="cms-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cms-media-picker-title"
      onClick={() => { if (!uploading) onClose?.() }}
    >
      <div className="cms-modal-card cms-modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="cms-modal-header">
          <h2 id="cms-media-picker-title">{title}</h2>
          <button
            type="button"
            className="cms-icon-btn"
            aria-label="Close media picker"
            disabled={uploading}
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="cms-modal-body cms-stack">
          <div className="cms-card" style={{ background: "var(--cms-surface-subtle)" }}>
            <div className="cms-card-header" style={{ marginBottom: "0.65rem" }}>
              <strong style={{ fontSize: "0.9rem" }}>Upload new image (PNG, JPEG, WebP, AVIF up to 5MB)</strong>
            </div>
            <div className="cms-filter-bar" style={{ marginBottom: "0.65rem" }}>
              <input
                type="text"
                className="cms-input"
                placeholder="Alt text for accessibility (recommended)"
                value={altText}
                onChange={(e) => setAltText(e.target.value)}
                disabled={uploading}
              />
              <input
                type="text"
                className="cms-input"
                placeholder="Optional caption"
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                disabled={uploading}
              />
              <label className="cms-btn cms-btn-gold" style={{ cursor: uploading ? "not-allowed" : "pointer" }}>
                {uploading ? `Uploading ${uploadProgress}%` : "Choose Image"}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/avif"
                  onChange={handleFileUpload}
                  disabled={uploading}
                  style={{ display: "none" }}
                />
              </label>
            </div>
            {uploading && (
              <div className="cms-progress-bar" aria-label="Upload progress">
                <div className="cms-progress-fill" style={{ width: `${uploadProgress}%` }} />
              </div>
            )}
          </div>

          <form
            className="cms-filter-bar"
            onSubmit={(e) => {
              e.preventDefault()
              setPage(1)
              loadLibrary(1, search)
            }}
          >
            <input
              type="search"
              className="cms-input"
              placeholder="Search existing images by alt text or path..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button type="submit" className="cms-btn cms-btn-secondary">
              Search Library
            </button>
          </form>

          {error && <div className="cms-alert cms-alert-error">{error}</div>}

          {loading ? (
            <div className="cms-media-grid">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="cms-card">
                  <div className="cms-skeleton" style={{ height: "110px", marginBottom: "0.6rem" }} />
                  <div className="cms-skeleton" style={{ width: "70%" }} />
                </div>
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="cms-empty-state">
              <h3>No media found</h3>
              <p>Upload a new image above or clear your search filter.</p>
            </div>
          ) : (
            <div className="cms-media-grid">
              {items.map((item) => {
                const resolvedUrl = resolveMediaDeliveryUrl(item.mediaUrl) || item.mediaUrl || ""
                return (
                  <div key={item.id} className="cms-media-card">
                    <div className="cms-media-preview">
                      {resolvedUrl ? (
                        <img
                          src={resolvedUrl}
                          alt={item.altText || item.originalRelativePath || "Media asset"}
                          loading="lazy"
                        />
                      ) : (
                        <div className="cms-thumb-placeholder" style={{ width: "100%", height: "100%" }}>
                          No preview
                        </div>
                      )}
                    </div>
                    <div className="cms-media-body">
                      <span className="cms-media-name">
                        {item.altText || item.originalRelativePath || "Untitled asset"}
                      </span>
                      <span className="cms-media-meta">
                        {item.mimeType || "image"} · {formatBytes(item.fileSizeBytes)}
                      </span>
                      <button
                        type="button"
                        className="cms-btn cms-btn-primary cms-btn-sm"
                        style={{ marginTop: "auto" }}
                        onClick={() => onSelect?.(item)}
                      >
                        Use Image
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {pagination.totalPages > 1 && (
            <div className="cms-pagination">
              <span>
                Page {pagination.page} of {pagination.totalPages} ({pagination.total} items)
              </span>
              <div className="cms-row-actions">
                <button
                  type="button"
                  className="cms-btn cms-btn-secondary cms-btn-sm"
                  disabled={pagination.page <= 1 || loading}
                  onClick={() => {
                    const prev = Math.max(1, pagination.page - 1)
                    setPage(prev)
                    loadLibrary(prev, search)
                  }}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="cms-btn cms-btn-secondary cms-btn-sm"
                  disabled={pagination.page >= pagination.totalPages || loading}
                  onClick={() => {
                    const next = Math.min(pagination.totalPages, pagination.page + 1)
                    setPage(next)
                    loadLibrary(next, search)
                  }}
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export default MediaPickerModal
