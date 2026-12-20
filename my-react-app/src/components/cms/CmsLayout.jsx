import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Helmet } from "react-helmet-async"
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom"
import { useAuth } from "../../hooks/useAuth"
import { useCmsApi } from "../../hooks/useCmsApi"
import { getRoleDisplayLabel } from "../../services/auth-api"
import { formatCmsDate } from "./cms-utils"
import { ToastProvider } from "./ToastContext"
import { RoleBadge, WorkflowStatusBadge } from "./WorkflowStatusBadge"
import "../../styles/pages/cms.css"

function buildBreadcrumbs(pathname, isEditorialStaff) {
  const clean = pathname.replace(/\/+$/, "") || "/workspace"
  const segments = clean.split("/").filter(Boolean)
  const crumbs = []
  const homePath = isEditorialStaff ? "/admin" : "/workspace"

  if (segments[0] === "admin") {
    crumbs.push({ label: "Editorial Desk", to: "/admin" })
    if (segments[1] === "articles") {
      crumbs.push({ label: "Articles", to: "/admin/articles" })
      if (segments[2] === "new") crumbs.push({ label: "New Article", to: clean })
      else if (segments[3] === "edit") crumbs.push({ label: "Edit Article", to: clean })
    } else if (segments[1] === "review") {
      crumbs.push({ label: "Review Queue", to: clean })
    } else if (segments[1] === "users") {
      crumbs.push({ label: "Users & Roles", to: clean })
    } else if (segments[1] === "invitations") {
      crumbs.push({ label: "Invitations", to: clean })
    } else if (segments[1] === "media") {
      crumbs.push({ label: "Media Library", to: clean })
    } else if (segments[1] === "categories") {
      crumbs.push({ label: "Categories & Tags", to: clean })
    } else if (segments[1] === "settings") {
      crumbs.push({ label: "Platform Settings", to: clean })
    }
  } else if (segments[0] === "workspace") {
    crumbs.push({ label: "Writer Workspace", to: "/workspace" })
    if (segments[1] === "articles") {
      crumbs.push({ label: "My Articles", to: "/workspace/articles" })
      if (segments[2] === "new") crumbs.push({ label: "Write Story", to: clean })
      else if (segments[3] === "edit") crumbs.push({ label: "Edit Story", to: clean })
    } else if (segments[1] === "submissions") {
      crumbs.push({ label: "Submissions", to: clean })
    } else if (segments[1] === "media") {
      crumbs.push({ label: "Media Library", to: clean })
    } else if (segments[1] === "profile") {
      crumbs.push({ label: "Profile", to: clean })
    }
  } else {
    crumbs.push({ label: "CMS", to: homePath })
  }

  return crumbs
}

function NavIcon({ name }) {
  const icons = {
    dashboard: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z" />
      </svg>
    ),
    articles: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-2 14H7v-2h10v2zm0-4H7v-2h10v2zm0-4H7V7h10v2z" />
      </svg>
    ),
    write: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 000-1.41l-2.34-2.34a1 1 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" />
      </svg>
    ),
    review: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
      </svg>
    ),
    media: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z" />
      </svg>
    ),
    taxonomy: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M17.63 5.84C17.27 5.33 16.67 5 16 5L5 5.01C3.9 5.01 3 5.9 3 7v10c0 1.1.9 1.99 2 1.99L16 19c.67 0 1.27-.33 1.63-.84L22 12l-4.37-6.16z" />
      </svg>
    ),
    users: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5s-3 1.34-3 3 1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z" />
      </svg>
    ),
    invite: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M20 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4l-8 5-8-5V6l8 5 8-5v2z" />
      </svg>
    ),
    settings: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 00.12-.61l-1.92-3.32a.488.488 0 00-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 00-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.488.488 0 00-.59.22L2.74 8.87a.49.49 0 00.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 00-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.49.49 0 00-.12-.61l-2.01-1.58zM12 15.6A3.6 3.6 0 1112 8.4a3.6 3.6 0 010 7.2z" />
      </svg>
    ),
    profile: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z" />
      </svg>
    )
  }
  return <span className="cms-nav-icon">{icons[name] || icons.articles}</span>
}

function CmsLayoutShell() {
  const { user, hasAnyPermission, hasPermission, hasRole, logout } = useAuth()
  const cmsApi = useCmsApi()
  const location = useLocation()
  const navigate = useNavigate()

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [profileMenuOpen, setProfileMenuOpen] = useState(false)
  const [priorityQueue, setPriorityQueue] = useState([])
  const [notificationsLoading, setNotificationsLoading] = useState(false)

  const notifRef = useRef(null)
  const profileRef = useRef(null)

  const isEditorialStaff = hasRole("admin")
    || hasRole("editor")
    || hasAnyPermission(["articles.publish", "articles.review", "users.read", "invitations.create", "categories.manage"])

  const primaryRole = user?.roles?.[0] || "author"
  const breadcrumbs = useMemo(
    () => buildBreadcrumbs(location.pathname, isEditorialStaff),
    [isEditorialStaff, location.pathname]
  )

  const loadNotifications = useCallback(async () => {
    setNotificationsLoading(true)
    try {
      const summary = await cmsApi.getDashboard()
      setPriorityQueue(Array.isArray(summary?.priorityQueue) ? summary.priorityQueue : [])
    } catch {
      // Keep UI functional even if notification polling fails silently
    } finally {
      setNotificationsLoading(false)
    }
  }, [cmsApi])

  useEffect(() => {
    let active = true
    cmsApi.getDashboard()
      .then((summary) => {
        if (!active) return
        setPriorityQueue(Array.isArray(summary?.priorityQueue) ? summary.priorityQueue : [])
      })
      .catch(() => {})
    return () => { active = false }
  }, [cmsApi, location.pathname])

  useEffect(() => {
    function handleOutsideClick(event) {
      if (notifRef.current && !notifRef.current.contains(event.target)) {
        setNotificationsOpen(false)
      }
      if (profileRef.current && !profileRef.current.contains(event.target)) {
        setProfileMenuOpen(false)
      }
    }
    document.addEventListener("mousedown", handleOutsideClick)
    return () => document.removeEventListener("mousedown", handleOutsideClick)
  }, [])

  const navGroups = useMemo(() => {
    const groups = []

    if (isEditorialStaff) {
      const deskItems = [
        { to: "/admin", label: "Dashboard", icon: "dashboard", end: true },
        { to: "/admin/articles", label: "All Articles", icon: "articles", end: true }
      ]
      if (hasPermission("articles.create")) {
        deskItems.push({ to: "/admin/articles/new", label: "New Article", icon: "write" })
      }
      if (hasAnyPermission(["articles.review", "articles.publish"])) {
        deskItems.push({ to: "/admin/review", label: "Editorial Review", icon: "review", badgeCount: priorityQueue.length || 0 })
      }
      if (hasAnyPermission(["media.manage.own", "settings.manage"])) {
        deskItems.push({ to: "/admin/media", label: "Media Library", icon: "media" })
      }
      if (hasAnyPermission(["categories.manage", "tags.manage"])) {
        deskItems.push({ to: "/admin/categories", label: "Categories & Tags", icon: "taxonomy" })
      }
      groups.push({ heading: "Editorial Desk", items: deskItems })

      const adminItems = []
      if (hasPermission("users.read")) {
        adminItems.push({ to: "/admin/users", label: "Users & Roles", icon: "users" })
      }
      if (hasPermission("invitations.create")) {
        adminItems.push({ to: "/admin/invitations", label: "Invitations", icon: "invite" })
      }
      if (hasAnyPermission(["settings.manage", "audit.read"])) {
        adminItems.push({ to: "/admin/settings", label: "Settings & Audit", icon: "settings" })
      }
      if (adminItems.length > 0) {
        groups.push({ heading: "Administration", items: adminItems })
      }

      groups.push({
        heading: "Contributor",
        items: [
          { to: "/workspace", label: "My Workspace", icon: "dashboard", end: true },
          { to: "/workspace/profile", label: "My Profile", icon: "profile" }
        ]
      })
    } else {
      const writerItems = [
        { to: "/workspace", label: "Workspace", icon: "dashboard", end: true },
        { to: "/workspace/articles", label: "My Articles", icon: "articles", end: true }
      ]
      if (hasPermission("articles.create")) {
        writerItems.push({ to: "/workspace/articles/new", label: "Write Article", icon: "write" })
      }
      writerItems.push({ to: "/workspace/submissions", label: "Submissions", icon: "review", badgeCount: priorityQueue.length || 0 })
      if (hasPermission("media.manage.own")) {
        writerItems.push({ to: "/workspace/media", label: "My Media", icon: "media" })
      }
      writerItems.push({ to: "/workspace/profile", label: "Profile", icon: "profile" })
      groups.push({ heading: "Writer Studio", items: writerItems })
    }

    return groups
  }, [hasAnyPermission, hasPermission, isEditorialStaff, priorityQueue.length])

  async function handleSignOut() {
    await logout()
    navigate("/login", { replace: true })
  }

  return (
    <div className={`cms-shell ${sidebarCollapsed ? "cms-sidebar-collapsed" : ""}`}>
      <Helmet>
        <meta name="robots" content="noindex,nofollow" />
      </Helmet>

      {mobileNavOpen && (
        <div
          className="cms-sidebar-overlay"
          aria-hidden="true"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      <aside className={`cms-sidebar ${mobileNavOpen ? "is-mobile-open" : ""}`} aria-label="CMS navigation">
        <div className="cms-sidebar-brand">
          <Link to={isEditorialStaff ? "/admin" : "/workspace"} className="cms-brand-link">
            <span className="cms-brand-mark" aria-hidden="true">SF</span>
            <span className="cms-brand-text">
              <strong>StartupFlash</strong>
              <small>Editorial CMS</small>
            </span>
          </Link>
          <button
            type="button"
            className="cms-collapse-btn"
            aria-label={sidebarCollapsed ? "Expand navigation" : "Collapse navigation"}
            onClick={() => setSidebarCollapsed((prev) => !prev)}
          >
            {sidebarCollapsed ? "»" : "«"}
          </button>
        </div>

        <nav className="cms-nav">
          {navGroups.map((group) => (
            <div key={group.heading} className="cms-nav-group">
              <p className="cms-nav-heading">{group.heading}</p>
              <ul>
                {group.items.map((item) => (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      end={item.end}
                      className={({ isActive }) => `cms-nav-link ${isActive ? "is-active" : ""}`}
                      title={sidebarCollapsed ? item.label : undefined}
                      onClick={() => setMobileNavOpen(false)}
                    >
                      <NavIcon name={item.icon} />
                      <span className="cms-nav-label">{item.label}</span>
                      {Number(item.badgeCount) > 0 && (
                        <span className="cms-nav-pill">{item.badgeCount}</span>
                      )}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        <div className="cms-sidebar-footer">
          <Link to="/" className="cms-public-site-link">
            <span>View Public Publication</span>
            <span aria-hidden="true">↗</span>
          </Link>
        </div>
      </aside>

      <div className="cms-main-column">
        <header className="cms-topbar">
          <div className="cms-topbar-left">
            <button
              type="button"
              className="cms-mobile-menu-btn"
              aria-label="Open navigation menu"
              aria-expanded={mobileNavOpen}
              onClick={() => setMobileNavOpen((prev) => !prev)}
            >
              ☰
            </button>
            <nav className="cms-breadcrumbs" aria-label="Breadcrumb">
              {breadcrumbs.map((crumb, index) => (
                <span key={crumb.to} className="cms-breadcrumb-item">
                  {index > 0 && <span className="cms-breadcrumb-sep" aria-hidden="true">/</span>}
                  {index === breadcrumbs.length - 1 ? (
                    <span className="cms-breadcrumb-current">{crumb.label}</span>
                  ) : (
                    <Link to={crumb.to}>{crumb.label}</Link>
                  )}
                </span>
              ))}
            </nav>
          </div>

          <div className="cms-topbar-right">
            <RoleBadge role={primaryRole} />

            <div className="cms-popover-wrap" ref={notifRef}>
              <button
                type="button"
                className="cms-topbar-btn"
                aria-label="Editorial notifications"
                aria-expanded={notificationsOpen}
                onClick={() => {
                  const next = !notificationsOpen
                  setNotificationsOpen(next)
                  if (next) loadNotifications()
                }}
              >
                <span aria-hidden="true">🔔</span>
                {priorityQueue.length > 0 && (
                  <span className="cms-notif-dot">{priorityQueue.length}</span>
                )}
              </button>

              {notificationsOpen && (
                <div className="cms-popover-card" role="region" aria-label="Editorial queue updates">
                  <div className="cms-popover-header">
                    <strong>Editorial Attention</strong>
                    <button type="button" className="cms-text-link" onClick={loadNotifications}>
                      Refresh
                    </button>
                  </div>
                  {notificationsLoading ? (
                    <p className="cms-muted-note">Loading queue...</p>
                  ) : priorityQueue.length === 0 ? (
                    <p className="cms-muted-note">No pending review submissions or revisions.</p>
                  ) : (
                    <ul className="cms-notif-list">
                      {priorityQueue.slice(0, 6).map((item) => (
                        <li key={item.id}>
                          <Link
                            to={isEditorialStaff ? "/admin/review" : `/workspace/articles/${item.id}/edit`}
                            className="cms-notif-item"
                            onClick={() => setNotificationsOpen(false)}
                          >
                            <span className="cms-notif-title">{item.title}</span>
                            <span className="cms-notif-meta">
                              <WorkflowStatusBadge status={item.workflowStatus} />
                              <span>{formatCmsDate(item.updatedAt)}</span>
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            <div className="cms-popover-wrap" ref={profileRef}>
              <button
                type="button"
                className="cms-profile-trigger"
                aria-expanded={profileMenuOpen}
                onClick={() => setProfileMenuOpen((prev) => !prev)}
              >
                <span className="cms-avatar" aria-hidden="true">
                  {(user?.displayName || user?.email || "U").slice(0, 1).toUpperCase()}
                </span>
                <span className="cms-profile-meta">
                  <strong>{user?.displayName || "Contributor"}</strong>
                  <small>{getRoleDisplayLabel(user?.roles || [])}</small>
                </span>
              </button>

              {profileMenuOpen && (
                <div className="cms-popover-card cms-profile-menu">
                  <div className="cms-profile-summary">
                    <strong>{user?.displayName}</strong>
                    <span>{user?.email}</span>
                  </div>
                  <Link to="/workspace/profile" className="cms-menu-item" onClick={() => setProfileMenuOpen(false)}>Profile & Permissions</Link>
                  <Link to="/" className="cms-menu-item" onClick={() => setProfileMenuOpen(false)}>Public Website</Link>
                  <button type="button" className="cms-menu-item cms-menu-danger" onClick={handleSignOut}>
                    Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="cms-main-content">
          <Outlet />
        </main>
      </div>
    </div>
  )
}

function CmsLayout() {
  return (
    <ToastProvider>
      <CmsLayoutShell />
    </ToastProvider>
  )
}

export default CmsLayout
