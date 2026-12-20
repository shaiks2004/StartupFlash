#!/usr/bin/env node
const path = require("node:path")
require("dotenv").config({ path: path.resolve(__dirname, "../.env") })

const { getDatabasePool } = require("../config/database")
const { createAiRepository } = require("../repositories/ai.repository")
const { createGeminiClient } = require("../services/gemini.client")
const { createAiEmbeddingService } = require("../services/ai-embedding.service")

function parseArgs(argv = []) {
  const args = {
    dryRun: false,
    retryFailed: false,
    forceReindex: false,
    limit: 15,
    delayMs: 1000
  }
  for (const token of argv) {
    if (token === "--dry-run") args.dryRun = true
    else if (token === "--retry-failed") args.retryFailed = true
    else if (token === "--force") args.forceReindex = true
    else if (token.startsWith("--limit=")) {
      const n = Number(token.slice("--limit=".length))
      if (Number.isInteger(n) && n > 0 && n <= 100) args.limit = n
    } else if (token.startsWith("--delay-ms=")) {
      const ms = Number(token.slice("--delay-ms=".length))
      if (Number.isInteger(ms) && ms >= 0 && ms <= 10000) args.delayMs = ms
    }
  }
  return args
}

async function runBackfill(cliArgs = parseArgs(process.argv.slice(2))) {
  const pool = getDatabasePool()
  const aiRepository = createAiRepository({
    query: (text, values) => pool.query(text, values)
  })
  const geminiClient = createGeminiClient({ env: process.env })
  const embeddingService = createAiEmbeddingService({
    geminiClient,
    aiRepository
  })

  try {
    const status = await embeddingService.getStatus()
    console.log("Current Gemini embedding status:", JSON.stringify(status))

    if (!cliArgs.dryRun && !geminiClient.getConfig().isConfigured) {
      throw new Error("GEMINI_API_KEY is required unless --dry-run is specified")
    }

    const result = await embeddingService.processPendingBatch({
      ...cliArgs,
      onProgress({ index, total, outcome, candidate }) {
        console.log(`[${index}/${total}] ${candidate.slug} -> ${outcome.status}${outcome.errorCode ? ` (${outcome.errorCode})` : ""}`)
      }
    })
    console.log("Backfill summary:", JSON.stringify(result, null, 2))
    return result
  } finally {
    await pool.end()
  }
}

if (require.main === module) {
  runBackfill().catch((error) => {
    console.error("Gemini embedding backfill failed:", error.message)
    process.exitCode = 1
  })
}

module.exports = { parseArgs, runBackfill }
