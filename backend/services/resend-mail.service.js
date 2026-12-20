const DEFAULT_RESEND_TIMEOUT_MS = 5000
const DEFAULT_FROM_EMAIL = "StartupFlash <no-reply@auth.startupflash.in>"

class EmailDeliveryError extends Error {
  constructor(code, message, { retryable = false } = {}) {
    super(message)
    this.name = "EmailDeliveryError"
    this.code = code
    this.status = 502
    this.retryable = retryable
  }
}

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function resolveFrontendOrigin(env = {}) {
  const configured = String(env.FRONTEND_BASE_URL || "").trim()
  if (configured) return configured.replace(/\/+$/, "")
  const corsOrigin = String(env.CORS_ORIGIN || "")
    .split(",")
    .map((item) => item.trim())
    .find(Boolean)
  return (corsOrigin || "https://startupflash.in").replace(/\/+$/, "")
}

function buildInvitationAcceptUrl({ rawToken, env = {} }) {
  const origin = resolveFrontendOrigin(env)
  return `${origin}/accept-invitation#token=${encodeURIComponent(rawToken)}`
}

function createResendMailService({
  env = {},
  fetchImpl = fetch,
  timeoutMs = DEFAULT_RESEND_TIMEOUT_MS
} = {}) {
  const apiKey = String(env.RESEND_API_KEY || "").trim()
  const fromEmail = String(env.RESEND_FROM_EMAIL || DEFAULT_FROM_EMAIL).trim()

  return {
    isConfigured() {
      return Boolean(apiKey)
    },

    async sendContributorInvitation({
      toEmail,
      roleName,
      contributorType,
      rawToken,
      expiresAt
    }) {
      if (!apiKey) {
        throw new EmailDeliveryError("email_not_configured", "Resend API key is not configured")
      }

      const inviteUrl = buildInvitationAcceptUrl({ rawToken, env })
      const roleLabel = roleName === "guest_author" ? "Guest Author" : "Internal Author"
      const profileLabel = contributorType === "guest" ? "Guest Contributor" : "Internal Contributor"

      const html = [
        "<div style=\"font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#111827;\">",
        "<h2 style=\"margin-bottom:12px;\">You are invited to StartupFlash CMS</h2>",
        `<p>You have been invited to join StartupFlash as <strong>${escapeHtml(roleLabel)}</strong> (${escapeHtml(profileLabel)}).</p>`,
        `<p style="margin:24px 0;"><a href="${escapeHtml(inviteUrl)}" style="background:#111827;color:#ffffff;padding:12px 20px;text-decoration:none;border-radius:6px;display:inline-block;">Accept Invitation</a></p>`,
        `<p style="font-size:13px;color:#4b5563;">This single-use invitation expires at ${escapeHtml(expiresAt)}. If you did not expect this email, you can ignore it.</p>`,
        "</div>"
      ].join("")

      const text = [
        "You are invited to StartupFlash CMS.",
        `Role: ${roleLabel} (${profileLabel})`,
        `Open this single-use link to set your display name and password: ${inviteUrl}`,
        `Expires at: ${expiresAt}`
      ].join("\n\n")

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), Math.max(500, timeoutMs))

      let response
      try {
        response = await fetchImpl("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            Accept: "application/json"
          },
          body: JSON.stringify({
            from: fromEmail,
            to: [toEmail],
            subject: "Invitation to StartupFlash CMS",
            html,
            text
          }),
          signal: controller.signal
        })
      } catch (error) {
        const timedOut = error?.name === "AbortError"
        throw new EmailDeliveryError(
          timedOut ? "email_timeout" : "email_network_error",
          timedOut ? "Email delivery request timed out" : "Email delivery request failed",
          { retryable: true }
        )
      } finally {
        clearTimeout(timer)
      }

      const payload = await response.json().catch(() => ({}))
      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500
        throw new EmailDeliveryError(
          response.status === 429 ? "email_rate_limited" : "email_delivery_failed",
          "Unable to send invitation email",
          { retryable }
        )
      }

      return {
        provider: "resend",
        messageId: payload?.id || null
      }
    }
  }
}

module.exports = {
  DEFAULT_FROM_EMAIL,
  EmailDeliveryError,
  buildInvitationAcceptUrl,
  createResendMailService
}
