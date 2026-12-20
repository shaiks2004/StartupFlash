import { useCallback, useMemo, useRef, useState } from "react"
import { ToastContext } from "./toast-context"

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([])
  const idCounterRef = useRef(1)

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((item) => item.id !== id))
  }, [])

  const pushToast = useCallback(({
    title = "",
    message,
    variant = "info",
    durationMs = 4500
  }) => {
    const id = `toast-${idCounterRef.current++}`
    setToasts((prev) => [...prev.slice(-3), { id, title, message, variant }])
    if (durationMs > 0) {
      setTimeout(() => {
        dismissToast(id)
      }, durationMs)
    }
    return id
  }, [dismissToast])

  const value = useMemo(() => ({
    pushToast,
    dismissToast,
    success: (message, title = "Saved") => pushToast({ title, message, variant: "success" }),
    error: (message, title = "Action failed") => pushToast({ title, message, variant: "error", durationMs: 6500 }),
    warning: (message, title = "Attention") => pushToast({ title, message, variant: "warning", durationMs: 5500 }),
    info: (message, title = "Notice") => pushToast({ title, message, variant: "info" })
  }), [dismissToast, pushToast])

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="cms-toast-viewport" aria-live="polite" aria-atomic="true">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role={toast.variant === "error" ? "alert" : "status"}
            className={`cms-toast cms-toast-${toast.variant}`}
          >
            <div className="cms-toast-body">
              {toast.title && <strong className="cms-toast-title">{toast.title}</strong>}
              <p className="cms-toast-message">{toast.message}</p>
            </div>
            <button
              type="button"
              className="cms-toast-close"
              aria-label="Dismiss notification"
              onClick={() => dismissToast(toast.id)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}
