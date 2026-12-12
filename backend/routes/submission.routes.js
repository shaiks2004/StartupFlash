const express = require("express")

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const FEATURED_FIELDS = {
  firstName: { required: true, maxLength: 100 },
  lastName: { required: true, maxLength: 100 },
  email: { required: true, maxLength: 320 },
  phone: { required: true, maxLength: 50 },
  companyName: { required: true, maxLength: 200 },
  website: { required: true, maxLength: 2048 },
  linkedin: { required: false, maxLength: 2048 },
  category: { required: true, maxLength: 100 },
  description: { required: false, maxLength: 5000 }
}

function createSubmissionRouter({
  store,
  newsletterWebhookUrl = "",
  fetchImpl = fetch,
  logger = console
}) {
  if (!store || typeof store.subscribe !== "function" || typeof store.saveFeatured !== "function") {
    throw new TypeError("A submission store is required")
  }

  const router = express.Router()

  router.post("/newsletter", async (req, res) => {
    const rawEmail = req.body?.email
    const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : ""
    const termsAccepted = req.body?.termsAccepted === true

    if (!email) return res.status(400).json({ error: "Email is required" })
    if (email.length > 320 || !EMAIL_REGEX.test(email)) {
      return res.status(400).json({ error: "Please enter a valid email address" })
    }
    if (!termsAccepted) {
      return res.status(400).json({ error: "Terms & Conditions approval is required" })
    }

    try {
      const result = await store.subscribe(email)
      if (result === "existing") {
        return res.status(200).json({ message: "You are already subscribed" })
      }

      if (newsletterWebhookUrl) {
        const response = await fetchImpl(newsletterWebhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, source: "startupflash-web" }),
          signal: AbortSignal.timeout(10000)
        })
        if (!response.ok) throw new Error("Newsletter integration request failed")
      }

      return res.status(201).json({ message: "Subscription successful" })
    } catch (error) {
      logger.error("/api/newsletter failed", {
        code: typeof error.code === "string" ? error.code : "UNKNOWN"
      })
      return res.status(500).json({
        error: "Failed to subscribe",
        details: "Subscription failed"
      })
    }
  })

  router.post("/get-featured", async (req, res) => {
    const submission = {}
    for (const [field, rules] of Object.entries(FEATURED_FIELDS)) {
      const value = req.body?.[field]
      if (value !== undefined && value !== null && typeof value !== "string") {
        return res.status(400).json({ error: `${field} must be a string` })
      }
      const normalized = typeof value === "string" ? value.trim() : ""
      if (rules.required && !normalized) {
        return res.status(400).json({ error: `${field} is required` })
      }
      if (normalized.length > rules.maxLength) {
        return res.status(400).json({ error: `${field} is too long` })
      }
      submission[field] = normalized
    }

    if (!EMAIL_REGEX.test(submission.email)) {
      return res.status(400).json({ error: "Please enter a valid email address" })
    }
    if (req.body?.termsAccepted !== true && req.body?.termsAccepted !== "true") {
      return res.status(400).json({ error: "Terms & Conditions approval is required" })
    }
    submission.email = submission.email.toLowerCase()

    try {
      await store.saveFeatured(submission)
      return res.status(201).json({ message: "Submission received" })
    } catch (error) {
      logger.error("/api/get-featured failed", {
        code: typeof error.code === "string" ? error.code : "UNKNOWN"
      })
      return res.status(500).json({
        error: "Failed to submit feature request",
        details: "Submission failed"
      })
    }
  })

  return router
}

module.exports = { createSubmissionRouter }
