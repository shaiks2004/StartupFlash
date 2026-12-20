const WORKFLOW_META = {
  published: { label: "Published", tone: "success" },
  draft: { label: "Draft", tone: "neutral" },
  in_review: { label: "In Review", tone: "amber" },
  changes_requested: { label: "Changes Requested", tone: "warning" },
  approved: { label: "Approved", tone: "teal" },
  scheduled: { label: "Scheduled", tone: "indigo" },
  archived: { label: "Archived", tone: "muted" },
  rejected: { label: "Archived / Rejected", tone: "muted" }
}

const ROLE_META = {
  admin: { label: "Super Admin", tone: "amber" },
  editor: { label: "Editor", tone: "indigo" },
  author: { label: "Internal Author", tone: "teal" },
  guest_author: { label: "Guest Author", tone: "neutral" }
}

const SYNC_META = {
  synced: { label: "Synced", tone: "success" },
  ban_pending: { label: "Ban Pending", tone: "warning" },
  unban_pending: { label: "Unban Pending", tone: "amber" },
  failed: { label: "Sync Failed", tone: "danger" },
  legacy_unlinked: { label: "Not Linked", tone: "muted" }
}

export function WorkflowStatusBadge({ status }) {
  const key = String(status || "draft").toLowerCase()
  const meta = WORKFLOW_META[key] || { label: key.replace(/_/g, " "), tone: "neutral" }
  return <span className={`cms-badge cms-badge-${meta.tone}`}>{meta.label}</span>
}

export function RoleBadge({ role }) {
  const key = String(role || "").toLowerCase()
  const meta = ROLE_META[key] || { label: key || "Contributor", tone: "neutral" }
  return <span className={`cms-badge cms-badge-${meta.tone}`}>{meta.label}</span>
}

export function SyncStatusBadge({ status }) {
  const key = String(status || "synced").toLowerCase()
  const meta = SYNC_META[key] || { label: key, tone: "neutral" }
  return <span className={`cms-badge cms-badge-${meta.tone}`}>{meta.label}</span>
}
