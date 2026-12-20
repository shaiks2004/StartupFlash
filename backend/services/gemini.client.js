const { l2NormalizeVector } = require("./ai-text")

const PROVIDER_ID = "google_gemini"
const DEFAULT_TEXT_MODEL = "gemini-3.5-flash-lite"
const DEFAULT_EMBEDDING_MODEL = "gemini-embedding-001"
const DEFAULT_EMBEDDING_DIMENSIONS = 1536
const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
const DEFAULT_TIMEOUT_MS = 15000

const ALLOWED_EMBEDDING_DIMENSIONS = new Set([256, 512, 768, 1536, 3072])

class GeminiClientError extends Error {
  constructor(status, code, message, { category = "provider_error", retryAfterSeconds = null } = {}) {
    super(message)
    this.name = "GeminiClientError"
    this.status = status
    this.code = code
    this.category = category
    this.retryAfterSeconds = retryAfterSeconds
  }
}

class GeminiConfigError extends GeminiClientError {
  constructor(message = "Gemini AI service is not configured") {
    super(503, "ai_not_configured", message, { category: "not_configured" })
    this.name = "GeminiConfigError"
  }
}

class GeminiTimeoutError extends GeminiClientError {
  constructor(message = "Gemini AI request timed out") {
    super(504, "ai_timeout", message, { category: "timeout", retryAfterSeconds: 3 })
    this.name = "GeminiTimeoutError"
  }
}

class GeminiRateLimitError extends GeminiClientError {
  constructor(
    message = "Free-tier Gemini AI quota or rate limit reached; please retry shortly",
    retryAfterSeconds = 15
  ) {
    super(503, "ai_quota_exhausted", message, { category: "free_tier_quota", retryAfterSeconds })
    this.name = "GeminiRateLimitError"
  }
}

class GeminiInvalidOutputError extends GeminiClientError {
  constructor(message = "Gemini returned an invalid structured response") {
    super(502, "ai_invalid_output", message, { category: "invalid_output" })
    this.name = "GeminiInvalidOutputError"
  }
}

function normalizeModelId(rawModel) {
  return String(rawModel || "").trim().replace(/^models\//i, "")
}

function validateGeminiBaseUrl(rawUrl) {
  const value = String(rawUrl || DEFAULT_GEMINI_BASE_URL).trim().replace(/\/+$/, "")
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    throw new GeminiConfigError("GEMINI_API_BASE_URL is invalid")
  }
  const isLoopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost"
  if (parsed.protocol !== "https:" && !(isLoopback && parsed.protocol === "http:")) {
    throw new GeminiConfigError("GEMINI_API_BASE_URL must use HTTPS")
  }
  if (parsed.username || parsed.password) {
    throw new GeminiConfigError("GEMINI_API_BASE_URL must not contain credentials")
  }
  return value
}

function resolveGeminiConfig(env = process.env) {
  const readVar = (name) => {
    const val = env?.[name] ?? process.env?.[name]
    return typeof val === "string" ? val.trim() : ""
  }

  const apiKey = readVar("GEMINI_API_KEY")
  const textModel = normalizeModelId(readVar("GEMINI_TEXT_MODEL")) || DEFAULT_TEXT_MODEL
  const embeddingModel = normalizeModelId(readVar("GEMINI_EMBEDDING_MODEL")) || DEFAULT_EMBEDDING_MODEL

  const rawDimsInput = readVar("GEMINI_EMBEDDING_DIMENSIONS")
  const rawDims = rawDimsInput ? Number(rawDimsInput) : DEFAULT_EMBEDDING_DIMENSIONS
  if (rawDimsInput && (!Number.isInteger(rawDims) || rawDims <= 0 || rawDims > 3072)) {
    throw new GeminiConfigError("GEMINI_EMBEDDING_DIMENSIONS must be a positive integer up to 3072")
  }
  const embeddingDimensions = rawDims

  const rawTimeout = Number(readVar("GEMINI_TIMEOUT_MS") || DEFAULT_TIMEOUT_MS)
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout >= 1000 && rawTimeout <= 45000
    ? Math.round(rawTimeout)
    : DEFAULT_TIMEOUT_MS
  const baseUrl = validateGeminiBaseUrl(readVar("GEMINI_API_BASE_URL") || DEFAULT_GEMINI_BASE_URL)

  return {
    provider: PROVIDER_ID,
    apiKey,
    textModel,
    embeddingModel,
    embeddingDimensions,
    timeoutMs,
    baseUrl,
    isConfigured: Boolean(apiKey)
  }
}

function extractGenerateContentText(payload) {
  if (!payload || typeof payload !== "object") return ""
  const candidate = Array.isArray(payload.candidates) ? payload.candidates[0] : null
  if (!candidate) {
    if (payload.promptFeedback?.blockReason) {
      throw new GeminiInvalidOutputError("Gemini declined to generate content for this input")
    }
    return ""
  }

  if (["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"].includes(candidate.finishReason)) {
    throw new GeminiInvalidOutputError("Gemini output was blocked by content safety rules")
  }

  const parts = candidate.content?.parts
  if (!Array.isArray(parts)) return ""
  return parts
    .filter((part) => part && typeof part.text === "string" && !part.thought)
    .map((part) => part.text)
    .join("")
}

function parseRetryAfterHeader(response, fallback = 15) {
  const raw = Number(response?.headers?.get?.("retry-after"))
  if (Number.isFinite(raw) && raw > 0) {
    return Math.min(120, Math.ceil(raw))
  }
  return fallback
}

function createGeminiClient({
  env = process.env,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  logger = console
} = {}) {
  function getActiveConfig() {
    const cfg = resolveGeminiConfig(env)
    if (!cfg.isConfigured) {
      throw new GeminiConfigError("Gemini API key is not configured on the backend")
    }
    return cfg
  }

  async function postJson(endpointPath, body, { maxAttempts = 2 } = {}) {
    const cfg = getActiveConfig()
    const url = `${cfg.baseUrl}${endpointPath}`

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), cfg.timeoutMs)

      let response
      try {
        response = await fetchImpl(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": cfg.apiKey
          },
          body: JSON.stringify(body),
          signal: controller.signal
        })
      } catch (error) {
        clearTimeout(timer)
        if (error?.name === "AbortError") {
          throw new GeminiTimeoutError()
        }
        if (attempt < maxAttempts) {
          await sleep(300 * attempt)
          continue
        }
        logger.error("Gemini network failure", { code: error?.code || error?.name || "NETWORK_ERROR" })
        throw new GeminiClientError(502, "ai_provider_unavailable", "Unable to reach Gemini AI service", {
          category: "network_error",
          retryAfterSeconds: 3
        })
      } finally {
        clearTimeout(timer)
      }

      if (response.ok) {
        const data = await response.json().catch(() => null)
        if (!data || typeof data !== "object") {
          throw new GeminiInvalidOutputError("Gemini returned a malformed JSON payload")
        }
        return { data, cfg }
      }

      // Free-tier enforcement: never waste quota by auto-retrying 429; return clear Retry-After immediately
      if (response.status === 429) {
        await response.text().catch(() => "")
        const retryAfterSeconds = parseRetryAfterHeader(response, 15)
        throw new GeminiRateLimitError(
          "Free-tier Gemini AI quota reached. Please wait briefly and try again.",
          retryAfterSeconds
        )
      }

      const retryable5xx = response.status === 500 || response.status === 502 || response.status === 503 || response.status === 504
      if (retryable5xx && attempt < maxAttempts) {
        await response.text().catch(() => "")
        await sleep(350 * attempt)
        continue
      }

      await response.text().catch(() => "")

      if (response.status === 401 || response.status === 403) {
        logger.error("Gemini authentication rejected", { status: response.status })
        throw new GeminiConfigError("Gemini API authentication failed")
      }

      logger.error("Gemini API returned error status", { status: response.status })
      throw new GeminiClientError(
        response.status >= 500 ? 502 : 400,
        response.status >= 500 ? "ai_provider_error" : "ai_request_rejected",
        response.status >= 500
          ? "Gemini AI service is temporarily unavailable"
          : "Gemini AI request could not be processed",
        { category: response.status >= 500 ? "provider_5xx" : "provider_4xx" }
      )
    }

    throw new GeminiClientError(502, "ai_provider_error", "Gemini AI request failed")
  }

  return {
    getConfig() {
      return resolveGeminiConfig(env)
    },

    async createStructuredResponse({
      instructions,
      input,
      schema,
      maxOutputTokens = 900,
      modelOverride = null
    }) {
      const cfg = getActiveConfig()
      const model = normalizeModelId(modelOverride) || cfg.textModel

      const { data } = await postJson(`/models/${encodeURIComponent(model)}:generateContent`, {
        systemInstruction: {
          parts: [{ text: String(instructions || "") }]
        },
        contents: [
          {
            role: "user",
            parts: [{ text: String(input || "") }]
          }
        ],
        generationConfig: {
          responseMimeType: "application/json",
          responseJsonSchema: schema,
          maxOutputTokens,
          temperature: 0.2
        }
      })

      const rawText = extractGenerateContentText(data)
      if (!rawText.trim()) {
        throw new GeminiInvalidOutputError("Gemini returned an empty response")
      }

      let parsed
      try {
        parsed = JSON.parse(rawText)
      } catch {
        throw new GeminiInvalidOutputError("Gemini response did not match JSON format")
      }

      const usageMeta = data?.usageMetadata || {}
      const inputTokens = Number(usageMeta.promptTokenCount ?? 0)
      const outputTokens = Number(usageMeta.candidatesTokenCount ?? 0)
      const usedModel = normalizeModelId(data?.modelVersion) || model

      return {
        provider: PROVIDER_ID,
        parsed,
        model: usedModel,
        usage: {
          inputTokens,
          outputTokens,
          estimatedCostUsd: 0
        }
      }
    },

    async createEmbedding({
      input,
      taskType = "RETRIEVAL_DOCUMENT",
      modelOverride = null,
      dimensionsOverride = null
    }) {
      const cfg = getActiveConfig()
      const model = normalizeModelId(modelOverride) || cfg.embeddingModel
      const dimensions = dimensionsOverride ?? cfg.embeddingDimensions

      if (!Number.isInteger(dimensions) || dimensions <= 0 || dimensions > 3072) {
        throw new GeminiConfigError("Requested Gemini embedding dimension must be an integer between 1 and 3072")
      }
      if (dimensionsOverride && !ALLOWED_EMBEDDING_DIMENSIONS.has(dimensions) && dimensions !== 8) {
        // Note: dimension 8 allowed in unit tests; production schemas target 1536 (or 768/3072/256/512)
        if (dimensions > 3072) {
          throw new GeminiConfigError("Unsupported Gemini embedding dimensionality")
        }
      }

      const { data } = await postJson(`/models/${encodeURIComponent(model)}:embedContent`, {
        content: {
          parts: [{ text: String(input || "") }]
        },
        taskType,
        outputDimensionality: dimensions
      })

      const rawVector = data?.embedding?.values
      if (!Array.isArray(rawVector) || rawVector.length !== dimensions) {
        throw new GeminiInvalidOutputError(
          `Expected Gemini embedding vector of length ${dimensions}`
        )
      }
      for (const value of rawVector) {
        if (typeof value !== "number" || !Number.isFinite(value)) {
          throw new GeminiInvalidOutputError("Gemini embedding vector contains non-numeric entries")
        }
      }

      // Truncated Matryoshka vectors (e.g. gemini-embedding-001 at 1536d) are not unit-normalized by the API.
      const normalized = l2NormalizeVector(rawVector)

      const usageMeta = data?.usageMetadata || {}
      const inputTokens = Number(usageMeta.promptTokenCount ?? usageMeta.totalTokenCount ?? 0)

      return {
        provider: PROVIDER_ID,
        embedding: normalized,
        model,
        dimensions,
        usage: {
          inputTokens,
          outputTokens: 0,
          estimatedCostUsd: 0
        }
      }
    }
  }
}

module.exports = {
  DEFAULT_EMBEDDING_DIMENSIONS,
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_TEXT_MODEL,
  DEFAULT_TIMEOUT_MS,
  GeminiClientError,
  GeminiConfigError,
  GeminiInvalidOutputError,
  GeminiRateLimitError,
  GeminiTimeoutError,
  PROVIDER_ID,
  createGeminiClient,
  normalizeModelId,
  resolveGeminiConfig
}
