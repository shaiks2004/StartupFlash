#!/usr/bin/env node
const path = require("node:path")
require("dotenv").config({ path: path.resolve(__dirname, "../.env") })

const { createGeminiClient } = require("../services/gemini.client")
const { HEADLINES_JSON_SCHEMA, validateHeadlinesResponse } = require("../services/ai-schemas")

async function main() {
  if (process.env.GEMINI_LIVE_SMOKE !== "true") {
    console.log("Skipped live Gemini smoke test (set GEMINI_LIVE_SMOKE=true to run explicitly).")
    return
  }

  const client = createGeminiClient({ env: process.env })
  const cfg = client.getConfig()
  if (!cfg.isConfigured) {
    throw new Error("GEMINI_API_KEY must be set in backend/.env for live smoke test")
  }

  const headlineRes = await client.createStructuredResponse({
    instructions: "Return 3 factual startup news headlines grounded in the input text using the JSON schema.",
    input: "StartupFlash announced a Bengaluru startup journalism copilot powered by Gemini Free Tier.",
    jsonSchemaName: "startupflash_smoke_headlines",
    schema: HEADLINES_JSON_SCHEMA,
    maxOutputTokens: 500
  })
  const validated = validateHeadlinesResponse(headlineRes.parsed)

  const embedRes = await client.createEmbedding({
    input: "StartupFlash AI editorial workflow test document in Bengaluru.",
    taskType: "RETRIEVAL_DOCUMENT"
  })
  const vectorNorm = Math.hypot(...embedRes.embedding)

  console.log("Live Gemini smoke test passed:", {
    provider: headlineRes.provider,
    textModel: headlineRes.model,
    headlineCount: validated.suggestions.length,
    embeddingModel: embedRes.model,
    dimensions: embedRes.dimensions,
    normalizedNorm: Number(vectorNorm.toFixed(6)),
    textTokens: headlineRes.usage,
    embedTokens: embedRes.usage
  })
}

main().catch((error) => {
  console.error("Live Gemini smoke test failed:", error.message)
  process.exitCode = 1
})
