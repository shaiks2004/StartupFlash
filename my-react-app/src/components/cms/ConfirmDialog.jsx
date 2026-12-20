import { useEffect } from "react"

function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  variant = "primary",
  busy = false,
  onConfirm,
  onCancel,
  children = null
}) {
  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !busy) {
        onCancel?.()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [busy, onCancel, open])

  if (!open) return null

  return (
    <div
      className="cms-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cms-confirm-dialog-title"
      onClick={() => { if (!busy) onCancel?.() }}
    >
      <div className="cms-modal-card" onClick={(event) => event.stopPropagation()}>
        <div className="cms-modal-header">
          <h2 id="cms-confirm-dialog-title">{title}</h2>
          <button
            type="button"
            className="cms-icon-btn"
            aria-label="Close dialog"
            disabled={busy}
            onClick={onCancel}
          >
            ×
          </button>
        </div>
        <div className="cms-modal-body">
          {message && <p className="cms-modal-message">{message}</p>}
          {children}
        </div>
        <div className="cms-modal-footer">
          <button
            type="button"
            className="cms-btn cms-btn-secondary"
            disabled={busy}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`cms-btn ${variant === "danger" ? "cms-btn-danger" : "cms-btn-primary"}`}
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? "Working..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

export default ConfirmDialog
