const { GeminiInvalidOutputError } = require("./gemini.client")
const { normalizeUrlSlug } = require("./ai-text")

function ensureObject(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new GeminiInvalidOutputError(`Expected ${name} object`)
  }
  return value
}

function cleanString(value, { min = 1, max = 500, field = "field" } = {}) {
  if (typeof value !== "string") {
    throw new GeminiInvalidOutputError(`Invalid string for ${field}`)
  }
  const trimmed = value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim()
  if (trimmed.length < min) {
    throw new GeminiInvalidOutputError(`${field} is unexpectedly empty`)
  }
  return trimmed.slice(0, max)
}

function cleanOptionalStringArray(list, { maxItems = 10, itemMax = 200 } = {}) {
  if (!Array.isArray(list)) return []
  return list
    .filter((v) => typeof v === "string" && v.trim())
    .map((v) => v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, itemMax))
    .slice(0, maxItems)
}

// Strict OpenAI JSON Schemas (strict: true requires additionalProperties: false and all keys listed in required)
const HEADLINES_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["suggestions"],
  properties: {
    suggestions: {
      type: "array",
      minItems: 3,
      maxItems: 5,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["headline", "rationale", "styleLabel"],
        properties: {
          headline: { type: "string" },
          rationale: { type: "string" },
          styleLabel: { type: "string" }
        }
      }
    }
  }
}

const SLUG_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["suggestedSlug", "explanation"],
  properties: {
    suggestedSlug: { type: "string" },
    explanation: { type: "string" }
  }
}

const TAGS_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["matchedExistingTagNames", "suggestedNewTagNames", "relevanceReason"],
  properties: {
    matchedExistingTagNames: { type: "array", items: { type: "string" } },
    suggestedNewTagNames: { type: "array", items: { type: "string" } },
    relevanceReason: { type: "string" }
  }
}

const SEO_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "primaryKeyword",
    "secondaryKeywords",
    "searchIntent",
    "seoTitle",
    "metaDescription",
    "socialTitle",
    "socialDescription",
    "suggestedImprovements",
    "limitationNote"
  ],
  properties: {
    primaryKeyword: { type: "string" },
    secondaryKeywords: { type: "array", items: { type: "string" } },
    searchIntent: { type: "string" },
    seoTitle: { type: "string" },
    metaDescription: { type: "string" },
    socialTitle: { type: "string" },
    socialDescription: { type: "string" },
    suggestedImprovements: { type: "array", items: { type: "string" } },
    limitationNote: { type: "string" }
  }
}

const QUALITY_ANALYSIS_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "overallAssessment",
    "introductionQuality",
    "structure",
    "readability",
    "repetition",
    "missingContext",
    "claimsRequiringVerification",
    "grammarAndClarity",
    "actionableImprovements"
  ],
  properties: {
    overallAssessment: { type: "string" },
    introductionQuality: { type: "string" },
    structure: { type: "string" },
    readability: { type: "string" },
    repetition: { type: "string" },
    missingContext: { type: "array", items: { type: "string" } },
    claimsRequiringVerification: { type: "array", items: { type: "string" } },
    grammarAndClarity: { type: "array", items: { type: "string" } },
    actionableImprovements: { type: "array", items: { type: "string" } }
  }
}

const INTERNAL_LINKS_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["recommendations"],
  properties: {
    recommendations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["articleId", "suggestedAnchorText", "relevanceExplanation"],
        properties: {
          articleId: { type: "string" },
          suggestedAnchorText: { type: "string" },
          relevanceExplanation: { type: "string" }
        }
      }
    }
  }
}

function validateHeadlinesResponse(raw) {
  const obj = ensureObject(raw, "headlines")
  if (!Array.isArray(obj.suggestions) || obj.suggestions.length < 1) {
    throw new GeminiInvalidOutputError("Expected headline suggestions array")
  }
  const suggestions = obj.suggestions.slice(0, 5).map((item, idx) => {
    const entry = ensureObject(item, `suggestions[${idx}]`)
    return {
      headline: cleanString(entry.headline, { min: 5, max: 200, field: "headline" }),
      rationale: cleanString(entry.rationale, { min: 3, max: 320, field: "rationale" }),
      styleLabel: cleanString(entry.styleLabel, { min: 2, max: 60, field: "styleLabel" })
    }
  })
  if (suggestions.length < 3) {
    throw new GeminiInvalidOutputError("Headline generator returned fewer than 3 suggestions")
  }
  return { suggestions }
}

function validateSlugResponse(raw) {
  const obj = ensureObject(raw, "slug")
  const normalized = normalizeUrlSlug(cleanString(obj.suggestedSlug, { min: 2, max: 180, field: "suggestedSlug" }))
  if (!normalized || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(normalized)) {
    throw new GeminiInvalidOutputError("Suggested slug failed URL-safety validation")
  }
  return {
    suggestedSlug: normalized,
    explanation: cleanString(obj.explanation, { min: 3, max: 320, field: "explanation" })
  }
}

function validateTagsResponse(raw) {
  const obj = ensureObject(raw, "tags")
  return {
    matchedExistingTagNames: cleanOptionalStringArray(obj.matchedExistingTagNames, { maxItems: 8, itemMax: 80 }),
    suggestedNewTagNames: cleanOptionalStringArray(obj.suggestedNewTagNames, { maxItems: 6, itemMax: 60 }),
    relevanceReason: cleanString(obj.relevanceReason, { min: 3, max: 350, field: "relevanceReason" })
  }
}

function validateSeoResponse(raw) {
  const obj = ensureObject(raw, "seo")
  return {
    primaryKeyword: cleanString(obj.primaryKeyword, { min: 2, max: 100, field: "primaryKeyword" }),
    secondaryKeywords: cleanOptionalStringArray(obj.secondaryKeywords, { maxItems: 8, itemMax: 80 }),
    searchIntent: cleanString(obj.searchIntent, { min: 2, max: 120, field: "searchIntent" }),
    seoTitle: cleanString(obj.seoTitle, { min: 5, max: 120, field: "seoTitle" }),
    metaDescription: cleanString(obj.metaDescription, { min: 10, max: 220, field: "metaDescription" }),
    socialTitle: cleanString(obj.socialTitle, { min: 5, max: 140, field: "socialTitle" }),
    socialDescription: cleanString(obj.socialDescription, { min: 10, max: 260, field: "socialDescription" }),
    suggestedImprovements: cleanOptionalStringArray(obj.suggestedImprovements, { maxItems: 8, itemMax: 240 }),
    limitationNote: cleanString(obj.limitationNote, { min: 5, max: 320, field: "limitationNote" })
  }
}

function validateQualityAnalysisResponse(raw) {
  const obj = ensureObject(raw, "qualityAnalysis")
  return {
    overallAssessment: cleanString(obj.overallAssessment, { min: 5, max: 500, field: "overallAssessment" }),
    introductionQuality: cleanString(obj.introductionQuality, { min: 5, max: 400, field: "introductionQuality" }),
    structure: cleanString(obj.structure, { min: 5, max: 400, field: "structure" }),
    readability: cleanString(obj.readability, { min: 5, max: 400, field: "readability" }),
    repetition: cleanString(obj.repetition, { min: 3, max: 400, field: "repetition" }),
    missingContext: cleanOptionalStringArray(obj.missingContext, { maxItems: 8, itemMax: 240 }),
    claimsRequiringVerification: cleanOptionalStringArray(obj.claimsRequiringVerification, { maxItems: 10, itemMax: 260 }),
    grammarAndClarity: cleanOptionalStringArray(obj.grammarAndClarity, { maxItems: 8, itemMax: 240 }),
    actionableImprovements: cleanOptionalStringArray(obj.actionableImprovements, { maxItems: 8, itemMax: 240 })
  }
}

function validateInternalLinksResponse(raw, authorizedCandidatesById) {
  const obj = ensureObject(raw, "internalLinks")
  if (!Array.isArray(obj.recommendations)) {
    throw new GeminiInvalidOutputError("Expected recommendations array")
  }
  const seenIds = new Set()
  const recommendations = []
  for (const item of obj.recommendations) {
    if (!item || typeof item !== "object") continue
    const candidate = authorizedCandidatesById.get(String(item.articleId || "").trim())
    if (!candidate || seenIds.has(candidate.id)) continue
    seenIds.add(candidate.id)
    recommendations.push({
      articleId: candidate.id,
      headline: candidate.title,
      slug: candidate.slug,
      suggestedAnchorText: cleanString(item.suggestedAnchorText, { min: 2, max: 140, field: "suggestedAnchorText" }),
      relevanceExplanation: cleanString(item.relevanceExplanation, { min: 3, max: 280, field: "relevanceExplanation" })
    })
    if (recommendations.length >= 5) break
  }
  return { recommendations }
}

module.exports = {
  HEADLINES_JSON_SCHEMA,
  INTERNAL_LINKS_JSON_SCHEMA,
  QUALITY_ANALYSIS_JSON_SCHEMA,
  SEO_JSON_SCHEMA,
  SLUG_JSON_SCHEMA,
  TAGS_JSON_SCHEMA,
  validateHeadlinesResponse,
  validateInternalLinksResponse,
  validateQualityAnalysisResponse,
  validateSeoResponse,
  validateSlugResponse,
  validateTagsResponse
}
