const REDACTED_KEYS = new Set([
  "password",
  "passwordhash",
  "password_hash",
  "token",
  "tokenhash",
  "token_hash",
  "csrftoken",
  "csrf_token",
  "sessiontoken",
  "session_token",
  "invitationtoken",
  "invitation_token",
  "secret",
  "authorization",
  "cookie"
])

function normalizeInetAddress(value) {
  if (typeof value !== "string") return null
  const first = value.split(",")[0].trim()
  if (!first) return null
  // Reject ports on IPv4 like 1.2.3.4:1234 -> strip if unambiguous IPv4:port
  const ipv4Port = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(first)
  const candidate = ipv4Port ? ipv4Port[1] : first
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(candidate)) {
    const octets = candidate.split(".").map(Number)
    return octets.every((n) => n >= 0 && n <= 255) ? candidate : null
  }
  if (/^[0-9a-f:]+$/i.test(candidate) && candidate.includes(":") && candidate.length <= 45) {
    return candidate
  }
  return null
}

function sanitizeAuditDetails(details) {
  if (!details || typeof details !== "object" || Array.isArray(details)) return {}
  const cleaned = {}
  for (const [key, value] of Object.entries(details)) {
    const normalizedKey = key.toLowerCase()
    if (REDACTED_KEYS.has(normalizedKey) || /token|secret|password|cookie|authorization/i.test(key)) {
      continue
    }
    if (value === undefined) continue
    if (value === null || typeof value === "boolean" || typeof value === "number") {
      cleaned[key] = value
    } else if (typeof value === "string") {
      cleaned[key] = value.slice(0, 256)
    } else if (Array.isArray(value)) {
      cleaned[key] = value
        .filter((item) => ["string", "number", "boolean"].includes(typeof item))
        .slice(0, 20)
    }
  }
  return cleaned
}

const INSERT_AUDIT_LOG_SQL = `
INSERT INTO audit_logs (
  user_id,
  action,
  entity_type,
  entity_id,
  details,
  ip_address,
  user_agent
)
VALUES ($1, $2, $3, $4, $5::jsonb, $6::inet, $7)
`

function createAuditLogger({ query, logger = console } = {}) {
  if (typeof query !== "function") {
    throw new TypeError("A database query function is required for audit logging")
  }

  async function record({
    userId = null,
    action,
    entityType = null,
    entityId = null,
    details = {},
    ipAddress = null,
    userAgent = null
  }) {
    if (typeof action !== "string" || !action.trim()) {
      throw new TypeError("Audit action is required")
    }
    const safeIp = normalizeInetAddress(ipAddress)
    const safeUa = typeof userAgent === "string" ? userAgent.slice(0, 512) : null
    const safeDetails = sanitizeAuditDetails(details)

    await query(INSERT_AUDIT_LOG_SQL, [
      userId || null,
      action.trim().slice(0, 100),
      entityType ? String(entityType).slice(0, 100) : null,
      entityId || null,
      JSON.stringify(safeDetails),
      safeIp,
      safeUa
    ])
  }

  return {
    INSERT_AUDIT_LOG_SQL,
    record,
    async recordSafely(entry) {
      try {
        await record(entry)
      } catch (error) {
        logger.error("Audit log write failed", {
          action: entry?.action,
          code: typeof error?.code === "string" ? error.code : "UNKNOWN"
        })
      }
    }
  }
}

module.exports = {
  INSERT_AUDIT_LOG_SQL,
  createAuditLogger,
  normalizeInetAddress,
  sanitizeAuditDetails
}
