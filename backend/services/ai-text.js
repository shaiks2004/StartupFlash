const crypto = require("node:crypto")

const HTML_ENTITY_MAP = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&mdash;": "—",
  "&ndash;": "–"
}

const MAX_EMBEDDING_CHARS = 22000
const MAX_COPILOT_BODY_CHARS = 12000
const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "about", "over", "after",
  "before", "will", "have", "has", "been", "are", "was", "were", "their", "they", "them",
  "how", "what", "when", "where", "why", "who", "its", "more", "than", "also", "other",
  "startup", "startups", "company", "companies", "india", "indian", "news", "report"
])

function stripHtmlToPlainText(html = "") {
  if (typeof html !== "string" || !html) return ""
  let cleaned = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<\/(p|div|h[1-6]|li|blockquote|section|article|tr|br)\s*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")

  cleaned = cleaned.replace(/&(nbsp|amp|lt|gt|quot|#39|apos|mdash|ndash);/gi, (match) =>
    HTML_ENTITY_MAP[match.toLowerCase()] || " "
  )
  cleaned = cleaned.replace(/&#(\d+);/g, (_m, dec) => {
    const code = Number(dec)
    return code >= 32 && code <= 126 ? String.fromCharCode(code) : " "
  })

  return cleaned
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim()
}

function truncateText(text = "", maxChars = MAX_COPILOT_BODY_CHARS) {
  const normalized = String(text || "").trim()
  if (normalized.length <= maxChars) return normalized
  const slice = normalized.slice(0, maxChars)
  const lastSpace = slice.lastIndexOf(" ")
  return (lastSpace > maxChars * 0.7 ? slice.slice(0, lastSpace) : slice).trim()
}

function extractImageAltsFromHtml(html = "") {
  const results = []
  const imgRegex = /<img\b[^>]*>/gi
  let match
  while ((match = imgRegex.exec(String(html || ""))) !== null) {
    const tag = match[0]
    const altMatch = /\balt\s*=\s*["']([^"']*)["']/i.exec(tag)
    const alt = altMatch ? altMatch[1].trim() : ""
    results.push({ hasAlt: alt.length > 0, alt })
  }
  return results
}

function extractKeywords(text = "", limit = 12) {
  const counts = new Map()
  const tokens = String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token) && !/^\d+$/.test(token))

  for (const token of tokens) {
    counts.set(token, (counts.get(token) || 0) + 1)
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([word]) => word)
}

function tokenizeTitleForSimilarity(title = "") {
  return new Set(
    String(title || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((word) => word.length >= 3 && !STOP_WORDS.has(word))
  )
}

function jaccardSimilarity(setA, setB) {
  if (!setA || !setB || setA.size === 0 || setB.size === 0) return 0
  let intersection = 0
  for (const item of setA) {
    if (setB.has(item)) intersection += 1
  }
  const union = setA.size + setB.size - intersection
  return union === 0 ? 0 : intersection / union
}

function normalizeUrlSlug(input = "") {
  const raw = String(input || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .trim()
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "")

  const seen = new Set()
  const deduped = []
  for (const token of raw.split("-").filter(Boolean)) {
    if (!seen.has(token)) {
      seen.add(token)
      deduped.push(token)
    }
  }
  return deduped.join("-").slice(0, 140).replace(/-+$/g, "")
}

function sanitizeUntrustedPromptInput(value, maxChars = MAX_COPILOT_BODY_CHARS) {
  const stripped = stripHtmlToPlainText(String(value || ""))
  return truncateText(
    stripped
      .replace(/<\/?untrusted_article_content>/gi, "")
      .replace(/\u0000/g, ""),
    maxChars
  )
}

function buildEmbeddingDocument({
  title = "",
  excerpt = "",
  contentHtml = "",
  categories = [],
  tags = [],
  authorName = "",
  provider = "google_gemini",
  model = "gemini-embedding-001",
  dimensions = 1536
} = {}) {
  const cleanTitle = truncateText(stripHtmlToPlainText(title), 400)
  const cleanExcerpt = truncateText(stripHtmlToPlainText(excerpt), 1200)
  const cleanBody = stripHtmlToPlainText(contentHtml)
  const categoryText = (Array.isArray(categories) ? categories : [])
    .map((c) => (typeof c === "string" ? c : c?.name))
    .filter(Boolean)
    .join(", ")
  const tagText = (Array.isArray(tags) ? tags : [])
    .map((t) => (typeof t === "string" ? t : t?.name))
    .filter(Boolean)
    .join(", ")

  const headerParts = [
    `Title: ${cleanTitle}`,
    categoryText ? `Categories: ${categoryText}` : "",
    tagText ? `Tags: ${tagText}` : "",
    authorName ? `Author: ${truncateText(stripHtmlToPlainText(authorName), 120)}` : "",
    cleanExcerpt ? `Summary: ${cleanExcerpt}` : ""
  ].filter(Boolean)

  const header = headerParts.join("\n")
  const remainingChars = Math.max(1000, MAX_EMBEDDING_CHARS - header.length - 12)
  const bodySection = truncateText(cleanBody, remainingChars)
  const canonicalText = bodySection ? `${header}\n\n${bodySection}` : header

  const contentHash = crypto
    .createHash("sha256")
    .update(`${provider}:${model}:${dimensions}:${canonicalText}`)
    .digest("hex")

  return {
    canonicalText,
    contentHash,
    cleanTitle,
    cleanExcerpt,
    cleanBody: bodySection
  }
}

function l2NormalizeVector(values) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new TypeError("Embedding vector values must be a non-empty array")
  }
  let sumSq = 0
  const numeric = values.map((val) => {
    const num = Number(val)
    if (!Number.isFinite(num)) {
      throw new TypeError("Embedding vector contains non-finite numbers")
    }
    sumSq += num * num
    return num
  })
  const norm = Math.sqrt(sumSq)
  if (norm === 0) return numeric
  return numeric.map((v) => v / norm)
}

function formatPgVectorLiteral(values) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new TypeError("Embedding vector values must be a non-empty array")
  }
  const normalized = values.map((val) => {
    const num = Number(val)
    if (!Number.isFinite(num)) {
      throw new TypeError("Embedding vector contains non-finite numbers")
    }
    return Number(num.toFixed(8))
  })
  return `[${normalized.join(",")}]`
}

module.exports = {
  MAX_COPILOT_BODY_CHARS,
  MAX_EMBEDDING_CHARS,
  buildEmbeddingDocument,
  extractImageAltsFromHtml,
  extractKeywords,
  formatPgVectorLiteral,
  jaccardSimilarity,
  l2NormalizeVector,
  normalizeUrlSlug,
  sanitizeUntrustedPromptInput,
  stripHtmlToPlainText,
  tokenizeTitleForSimilarity,
  truncateText
}
