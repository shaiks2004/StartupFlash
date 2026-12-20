const { AsyncLocalStorage } = require("node:async_hooks")
const express = require("express")
const cors = require("cors")
const { Client } = require("pg")
const { createArticleController } = require("./controllers/article.controller")
const { createCategoryController } = require("./controllers/category.controller")
const { createMediaController } = require("./controllers/media.controller")
const { createArticleRepository } = require("./repositories/article.repository")
const { createAiRepository } = require("./repositories/ai.repository")
const { createAuthRepository } = require("./repositories/auth.repository")
const { createCategoryRepository } = require("./repositories/category.repository")
const { createCmsContentRepository } = require("./repositories/cms-content.repository")
const { createDatabaseQuery, DatabaseUnavailableError } = require("./repositories/database.repository")
const { createMediaRepository } = require("./repositories/media.repository")
const { createAdminRouter } = require("./routes/admin.routes")
const { createArticleRouter } = require("./routes/article.routes")
const { createAuthRouter } = require("./routes/auth.routes")
const { createCategoryRouter } = require("./routes/category.routes")
const { createCmsAiRouter } = require("./routes/cms-ai.routes")
const { createCmsRouter } = require("./routes/cms.routes")
const { createMediaRouter } = require("./routes/media.routes")
const { createSitemapRouter } = require("./routes/sitemap.routes")
const { createSubmissionRouter } = require("./routes/submission.routes")
const { createAiEditorialService } = require("./services/ai-editorial.service")
const { createAiEmbeddingService } = require("./services/ai-embedding.service")
const { createAiRecommendationService } = require("./services/ai-recommendation.service")
const { createAuditLogger } = require("./services/audit-log.service")
const { createAuthService } = require("./services/auth.service")
const { createGeminiClient } = require("./services/gemini.client")
const { createResendMailService } = require("./services/resend-mail.service")
const { createSupabaseAuthClient } = require("./services/supabase-auth.client")
const { createSupabaseJwtVerifier } = require("./services/supabase-jwt.service")
const { createNeonSubmissionStore } = require("./services/submission-store")
const { createArticleService } = require("./services/article.service")
const { createCategoryService } = require("./services/category.service")
const { createSitemapService } = require("./services/sitemap.service")
const { createTigrisMediaService } = require("./services/tigris-media.core")

function createHyperdriveDatabase(connectionStringSource, options = {}) {
  if (
    typeof connectionStringSource !== "string" &&
    typeof connectionStringSource !== "function"
  ) {
    throw new Error("Cloudflare Hyperdrive binding is required")
  }

  const ClientClass = options.Client || Client
  const context = options.context || new AsyncLocalStorage()

  function getConnectionString() {
    const connectionString =
      typeof connectionStringSource === "function"
        ? connectionStringSource()
        : connectionStringSource

    if (typeof connectionString !== "string" || !connectionString) {
      throw new Error("Cloudflare Hyperdrive connection string is unavailable")
    }

    return connectionString
  }

  async function query(text, values) {
    const client = context.getStore()
    if (!client) throw new DatabaseUnavailableError()
    return client.query(text, values)
  }

  async function runInTransaction(work) {
    const client = context.getStore()
    if (!client || typeof client.query !== "function") {
      throw new DatabaseUnavailableError()
    }
    const txQuery = (text, values) => client.query(text, values)
    await txQuery("BEGIN")
    try {
      const result = await work(txQuery)
      await txQuery("COMMIT")
      return result
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {})
      throw error
    }
  }

  function middleware(_req, res, next) {
    let client

    try {
      // Access Hyperdrive only during request handling.
      client = new ClientClass({
        connectionString: getConnectionString()
      })
    } catch (error) {
      console.error("Hyperdrive initialization failed", {
        message: error.message
      })
      return next(new DatabaseUnavailableError())
    }

    client.connect().then(() => {
      let closing

      const release = () => {
        if (!closing) {
          closing = client.end().catch((error) => {
            console.error("Hyperdrive client close failed", {
              code: typeof error.code === "string" ? error.code : "UNKNOWN"
            })
          })
        }
        return closing
      }

      res.once("finish", release)
      res.once("close", release)
      context.run(client, next)
    }).catch((error) => {
      client.end().catch((closeError) => {
        console.error("Hyperdrive client close failed", {
          code: typeof closeError.code === "string" ? closeError.code : "UNKNOWN"
        })
      })
      next(new DatabaseUnavailableError())
    })
  }

  return { middleware, query, runInTransaction }
}


function createWorkerApp({
  env = {},
  database,
  query: injectedQuery,
  manifest,
  s3,
  requestHandler,
  logger = console,
  fetchImpl = fetch,
  supabaseClient: injectedSupabaseClient,
  jwtVerifier: injectedJwtVerifier,
  mailService: injectedMailService
} = {}) {
  const query = injectedQuery || database?.query
  const databaseMiddleware = database?.middleware
  if (typeof query !== "function" || typeof databaseMiddleware !== "function") {
    throw new TypeError("Worker database query and request middleware are required")
  }
  if (!manifest || !Array.isArray(manifest.uploaded)) {
    throw new TypeError("The verified Tigris upload manifest is required")
  }
  if (process.env.STARTUPFLASH_WORKER === "true" && (!s3
    || typeof s3.S3Client !== "function"
    || typeof s3.HeadObjectCommand !== "function"
    || typeof s3.GetObjectCommand !== "function")) {
    throw new TypeError("Worker ESM S3 client exports are required")
  }

  const databaseOptions = {
    query,
    ...(typeof database?.runInTransaction === "function"
      ? { runInTransaction: database.runInTransaction }
      : {})
  }
  const articleRepository = createArticleRepository(databaseOptions)
  const aiRepository = createAiRepository(databaseOptions)
  const authRepository = createAuthRepository(databaseOptions)
  const categoryRepository = createCategoryRepository(databaseOptions)
  const cmsContentRepository = createCmsContentRepository(databaseOptions)
  const mediaRepository = createMediaRepository(databaseOptions)
  const auditLogger = createAuditLogger({ query, logger })
  const geminiClient = createGeminiClient({ env, fetchImpl, logger })
  const aiEditorialService = createAiEditorialService({
    geminiClient,
    aiRepository,
    cmsContentRepository,
    env,
    logger
  })
  const aiRecommendationService = createAiRecommendationService({
    aiRepository,
    geminiClient,
    env
  })
  const aiEmbeddingService = createAiEmbeddingService({
    geminiClient,
    aiRepository,
    onIndexed: () => aiRecommendationService.invalidateCache(),
    logger
  })
  const supabaseClient = injectedSupabaseClient || createSupabaseAuthClient({
    env,
    fetchImpl
  })
  const jwtVerifier = injectedJwtVerifier || createSupabaseJwtVerifier({
    env,
    fetchImpl
  })
  const mailService = injectedMailService || createResendMailService({
    env,
    fetchImpl
  })
  const authService = createAuthService({
    authRepository,
    supabaseClient,
    jwtVerifier,
    mailService,
    auditLogger,
    env
  })
  const articleService = createArticleService(articleRepository, { env })
  const categoryService = createCategoryService(categoryRepository)
  const sitemapService = createSitemapService(databaseOptions)
  const mediaService = createTigrisMediaService(mediaRepository, {
    env,
    manifest,
    s3,
    requestHandler
  })
  const submissionStore = createNeonSubmissionStore(query)
  const allowedOrigins = String(env.CORS_ORIGIN || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)

  const app = express()
  app.disable("x-powered-by")
  app.use(cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true)
      const error = new Error("Origin is not allowed")
      error.status = 403
      return callback(error)
    },
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "X-CSRF-Token",
      "Range",
      "If-None-Match",
      "X-Media-Alt-Text",
      "X-Media-Caption",
      "X-Media-Width",
      "X-Media-Height"
    ]
  }))
  app.use("/api/v1/cms/articles", express.json({ limit: "512kb" }))
  app.use(express.json({ limit: "32kb" }))

  app.use("/api/v1", databaseMiddleware)
  app.use("/api/v1/auth", createAuthRouter({
    authService,
    allowedOrigins,
    env,
    logger
  }))
  app.use("/api/v1/admin", createAdminRouter({
    authService,
    allowedOrigins,
    env,
    logger
  }))
  app.use("/api/v1/cms/ai", createCmsAiRouter({
    authService,
    aiEditorialService,
    aiEmbeddingService,
    aiRepository,
    allowedOrigins,
    env,
    logger
  }))
  app.use("/api/v1/cms", createCmsRouter({
    authService,
    cmsContentRepository,
    mediaService,
    onArticleLifecycleEvent: async ({ articleId, status }) => {
      aiRecommendationService.invalidateCache()
      await aiEmbeddingService.markPendingForArticle(articleId).catch(() => {})
      if (status === "publish" && geminiClient.getConfig().isConfigured) {
        Promise.resolve(aiEmbeddingService.indexArticle(articleId)).catch(() => {})
      }
    },
    allowedOrigins,
    env,
    logger
  }))
  app.use("/api/v1/articles", createArticleRouter(
    articleService,
    logger,
    { recommendationService: aiRecommendationService }
  ))
  app.use("/api/v1/categories", createCategoryRouter(
    categoryService,
    logger
  ))
  app.use("/api/v1/media", createMediaRouter(mediaService, logger))
  app.use("/api/v1/sitemap.xml", createSitemapRouter(sitemapService, logger))

  app.get("/api/health", databaseMiddleware, async (_req, res) => {
    try {
      await query("SELECT 1")
      return res.json({ status: "ok", database: "ok" })
    } catch {
      return res.status(503).json({
        status: "degraded",
        database: "unavailable"
      })
    }
  })

  app.use("/api/newsletter", databaseMiddleware)
  app.use("/api/get-featured", databaseMiddleware)
  app.use("/api", createSubmissionRouter({
    store: submissionStore,
    newsletterWebhookUrl: env.NEWSLETTER_WEBHOOK_URL || "",
    fetchImpl,
    logger
  }))

  app.use((error, _req, res, _next) => {
    const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600
      ? error.status
      : 500
    logger.error("Unhandled Worker request error", {
      status,
      code: typeof error.code === "string" ? error.code : "UNKNOWN"
    })
    if (res.headersSent) return
    return res.status(status).json({
      error: status < 500 ? "Invalid request" : "Internal server error"
    })
  })

  return app
}

module.exports = {
  createHyperdriveDatabase,
  createWorkerApp
}
