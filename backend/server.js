const path = require("path")
const fs = require("fs/promises")
const isTestExecution = process.env.NODE_ENV === "test"
  || process.env.NODE_TEST_CONTEXT !== undefined

if (!isTestExecution) {
  require("dotenv").config()
  require("dotenv").config({ path: path.resolve(__dirname, "../.env") })
}

const express = require("express")
const cors = require("cors")
const axios = require("axios")
const crypto = require("crypto")
const { databasePool, getDatabasePool } = require("./config/database")
const { createAiRepository } = require("./repositories/ai.repository")
const { createAuthRepository } = require("./repositories/auth.repository")
const { createArticleRepository } = require("./repositories/article.repository")
const { createCmsContentRepository } = require("./repositories/cms-content.repository")
const { createAdminRouter } = require("./routes/admin.routes")
const { createArticleRouter } = require("./routes/article.routes")
const { createAuthRouter } = require("./routes/auth.routes")
const { createCategoryRouter } = require("./routes/category.routes")
const { createCmsAiRouter } = require("./routes/cms-ai.routes")
const { createCmsRouter } = require("./routes/cms.routes")
const { createMediaRouter } = require("./routes/media.routes")
const { tigrisMediaService } = require("./services/tigris-media.service")
const { createSitemapRouter } = require("./routes/sitemap.routes")
const { createAiEditorialService } = require("./services/ai-editorial.service")
const { createAiEmbeddingService } = require("./services/ai-embedding.service")
const { createAiRecommendationService } = require("./services/ai-recommendation.service")
const { createArticleService } = require("./services/article.service")
const { createAuditLogger } = require("./services/audit-log.service")
const { createAuthService } = require("./services/auth.service")
const { createGeminiClient } = require("./services/gemini.client")
const { createResendMailService } = require("./services/resend-mail.service")
const { createSupabaseAuthClient } = require("./services/supabase-auth.client")
const { createSupabaseJwtVerifier } = require("./services/supabase-jwt.service")

const app = express()

const CORS_ORIGIN = process.env.CORS_ORIGIN || ""
const allowedOrigins = CORS_ORIGIN
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean)
const authAllowedOrigins = allowedOrigins.length > 0
  ? allowedOrigins
  : ["http://localhost:5173", "http://127.0.0.1:5173"]

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
      return callback(null, true)
    }

    return callback(new Error("Not allowed by CORS"))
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
app.use(express.json())

const serverDbQuery = (text, values) => getDatabasePool().query(text, values)
const aiRepository = createAiRepository({ query: serverDbQuery })
const articleRepository = createArticleRepository({ query: serverDbQuery })
const articleService = createArticleService(articleRepository, { env: process.env })
const authRepository = createAuthRepository({ getPool: getDatabasePool })
const cmsContentRepository = createCmsContentRepository({ getPool: getDatabasePool })
const auditLogger = createAuditLogger({ query: serverDbQuery })
const geminiClient = createGeminiClient({ env: process.env })
const aiEditorialService = createAiEditorialService({
  geminiClient,
  aiRepository,
  cmsContentRepository,
  env: process.env
})
const aiRecommendationService = createAiRecommendationService({
  aiRepository,
  geminiClient,
  env: process.env
})
const aiEmbeddingService = createAiEmbeddingService({
  geminiClient,
  aiRepository,
  onIndexed: () => aiRecommendationService.invalidateCache()
})
const supabaseClient = createSupabaseAuthClient({ env: process.env })
const jwtVerifier = createSupabaseJwtVerifier({ env: process.env })
const mailService = createResendMailService({ env: process.env })
const authService = createAuthService({
  authRepository,
  supabaseClient,
  jwtVerifier,
  mailService,
  auditLogger,
  env: process.env
})

app.use("/api/v1/auth", createAuthRouter({
  authService,
  allowedOrigins: authAllowedOrigins,
  env: process.env
}))
app.use("/api/v1/admin", createAdminRouter({
  authService,
  allowedOrigins: authAllowedOrigins,
  env: process.env
}))
app.use("/api/v1/cms/ai", createCmsAiRouter({
  authService,
  aiEditorialService,
  aiEmbeddingService,
  aiRepository,
  allowedOrigins: authAllowedOrigins,
  env: process.env
}))
app.use("/api/v1/cms", createCmsRouter({
  authService,
  cmsContentRepository,
  mediaService: tigrisMediaService,
  onArticleLifecycleEvent: async ({ articleId, status }) => {
    aiRecommendationService.invalidateCache()
    await aiEmbeddingService.markPendingForArticle(articleId).catch(() => {})
    if (status === "publish" && geminiClient.getConfig().isConfigured) {
      Promise.resolve(aiEmbeddingService.indexArticle(articleId)).catch(() => {})
    }
  },
  allowedOrigins: authAllowedOrigins,
  env: process.env
}))
app.use("/api/v1/articles", createArticleRouter(articleService, console, {
  recommendationService: aiRecommendationService
}))
app.use("/api/v1/categories", createCategoryRouter())
app.use("/api/v1/media", createMediaRouter(tigrisMediaService))
app.use("/api/v1/sitemap.xml", createSitemapRouter())

app.get("/api/health", async (_req, res) => {
  if (!databasePool) {
    return res.status(503).json({
      status: "degraded",
      database: "not_configured"
    })
  }

  try {
    await databasePool.query("SELECT 1")
    return res.json({ status: "ok", database: "ok" })
  } catch {
    return res.status(503).json({
      status: "degraded",
      database: "unavailable"
    })
  }
})

/* ===================================
   ENV VARIABLES
=================================== */

const WORDPRESS_URL =
  process.env.WP_BASE_URL || "https://cms.thestartupflash.in/wp-json/wp/v2"

const USERNAME = process.env.WP_USERNAME
const APPLICATION_PASSWORD = process.env.WP_APP_PASSWORD

const TOKEN = Buffer.from(`${USERNAME || ""}:${APPLICATION_PASSWORD || ""}`).toString("base64")
const NEWSLETTER_WEBHOOK_URL = process.env.NEWSLETTER_WEBHOOK_URL || ""
const DATA_DIRECTORY = path.resolve(__dirname, "data")
const SUBSCRIBERS_FILE = path.join(DATA_DIRECTORY, "subscribers.json")
const FEATURED_SUBMISSIONS_FILE = path.join(DATA_DIRECTORY, "featured-submissions.json")
let dataWriteQueue = Promise.resolve()

const ALLOWED_STATUS = new Set(["draft", "publish"])

const normalizeArray = (value) => {
  if (!value) {
    return undefined
  }

  if (Array.isArray(value)) {
    const parsed = value.map(Number).filter(Number.isInteger)
    return parsed.length ? parsed : undefined
  }

  const parsed = String(value)
    .split(",")
    .map((item) => Number(item.trim()))
    .filter(Number.isInteger)

  return parsed.length ? parsed : undefined
}

const mapWpError = (error, fallbackMessage) => {
  const status = error?.response?.status || 500
  const wpMessage =
    error?.response?.data?.message ||
    error?.response?.data?.error ||
    fallbackMessage

  return { status, message: wpMessage }
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const readJsonArray = async (filePath) => {
  try {
    const contents = await fs.readFile(filePath, "utf8")
    const data = JSON.parse(contents)

    if (!Array.isArray(data)) {
      throw new Error(`Invalid data format in ${path.basename(filePath)}`)
    }

    return data
  } catch (error) {
    if (error.code === "ENOENT") {
      return []
    }

    throw error
  }
}

const writeJsonArray = async (filePath, data) => {
  await fs.mkdir(DATA_DIRECTORY, { recursive: true })
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`

  await fs.writeFile(temporaryPath, `${JSON.stringify(data, null, 2)}\n`, "utf8")
  await fs.rename(temporaryPath, filePath)
}

// Serializes read-modify-write operations so rapid requests cannot overwrite data.
const withDataWriteLock = (operation) => {
  const queuedOperation = dataWriteQueue.then(operation)
  dataWriteQueue = queuedOperation.catch(() => {})
  return queuedOperation
}

/* ===================================
   PUBLIC POSTS
=================================== */

app.get("/api/posts", async (req, res) => {
  try {
    const response = await axios.get(`${WORDPRESS_URL}/posts`, {
      params: {
        ...req.query,
        per_page: req.query.per_page || "10",
        _embed: 1
      }
    })

    res.json(response.data)
  } catch (error) {
    const mapped = mapWpError(error, "Failed to fetch posts")
    console.error("/api/posts failed", { status: mapped.status, message: mapped.message })

    res.status(mapped.status).json({
      error: "Failed to fetch posts",
      details: mapped.message
    })
  }
})

/* ===================================
   CATEGORIES
=================================== */

app.get("/api/categories", async (req, res) => {
  try {
    const response = await axios.get(`${WORDPRESS_URL}/categories?per_page=100`)
    res.json(response.data)
  } catch (error) {
    const mapped = mapWpError(error, "Failed to fetch categories")
    console.error("/api/categories failed", { status: mapped.status, message: mapped.message })

    res.status(mapped.status).json({
      error: "Failed to fetch categories",
      details: mapped.message
    })
  }
})

/* ===================================
   SINGLE POST
=================================== */

app.get("/api/posts/:id", async (req, res) => {
  try {
    const response = await axios.get(`${WORDPRESS_URL}/posts/${req.params.id}?_embed`)
    res.json(response.data)
  } catch (error) {
    const mapped = mapWpError(error, "Failed to fetch post")
    console.error("/api/posts/:id failed", {
      postId: req.params.id,
      status: mapped.status,
      message: mapped.message
    })

    res.status(mapped.status).json({
      error: "Failed to fetch post",
      details: mapped.message
    })
  }
})

/* ===================================
   CREATE POST
=================================== */

app.post("/api/create-post", async (req, res) => {
  try {
    const publishToken = process.env.WP_PUBLISH_API_TOKEN
    const providedToken = req.get("authorization")?.replace(/^Bearer\s+/i, "") || ""

    if (!publishToken) {
      return res.status(503).json({
        error: "Publishing is disabled",
        details: "Publishing authentication is not configured"
      })
    }

    const providedBuffer = Buffer.from(providedToken)
    const expectedBuffer = Buffer.from(publishToken)
    if (
      providedBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(providedBuffer, expectedBuffer)
    ) {
      return res.status(401).json({ error: "Unauthorized" })
    }

    const title = String(req.body?.title || "").trim()
    const content = String(req.body?.content || "").trim()
    const excerpt = String(req.body?.excerpt || "").trim()
    const status = String(req.body?.status || "publish").trim().toLowerCase()
    const categories = normalizeArray(req.body?.categories)
    const tags = normalizeArray(req.body?.tags)

    if (!title) {
      return res.status(400).json({ error: "Title is required" })
    }

    if (!content) {
      return res.status(400).json({ error: "Content is required" })
    }

    if (!ALLOWED_STATUS.has(status)) {
      return res.status(400).json({
        error: "Invalid status",
        details: "Allowed values: draft, publish"
      })
    }

    if (!USERNAME || !APPLICATION_PASSWORD) {
      return res.status(500).json({
        error: "Publishing is not configured",
        details: "Missing WP_USERNAME or WP_APP_PASSWORD"
      })
    }

    const response = await axios.post(
      `${WORDPRESS_URL}/posts`,
      {
        title,
        content,
        excerpt: excerpt || undefined,
        categories,
        tags,
        status
      },
      {
        headers: {
          Authorization: `Basic ${TOKEN}`,
          "Content-Type": "application/json"
        }
      }
    )

    res.status(201).json({
      message: "Post created successfully",
      post: response.data
    })
  } catch (error) {
    const mapped = mapWpError(error, "Failed to create post")
    console.error("/api/create-post failed", {
      status: mapped.status,
      message: mapped.message
    })

    res.status(mapped.status).json({
      error: "Failed to create post",
      details: mapped.message
    })
  }
})

/* ===================================
   NEWSLETTER
=================================== */

app.post("/api/newsletter", async (req, res) => {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase()
    const termsAccepted = req.body?.termsAccepted === true

    if (!email) {
      return res.status(400).json({ error: "Email is required" })
    }

    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).json({ error: "Please enter a valid email address" })
    }

    if (!termsAccepted) {
      return res.status(400).json({ error: "Terms & Conditions approval is required" })
    }

    const result = await withDataWriteLock(async () => {
      const subscribers = await readJsonArray(SUBSCRIBERS_FILE)

      if (subscribers.includes(email)) {
        return "existing"
      }

      if (NEWSLETTER_WEBHOOK_URL) {
        await axios.post(
          NEWSLETTER_WEBHOOK_URL,
          { email, source: "startupflash-web" },
          { timeout: 10000 }
        )
      }

      subscribers.push(email)
      await writeJsonArray(SUBSCRIBERS_FILE, subscribers)
      return "created"
    })

    if (result === "existing") {
      return res.status(200).json({ message: "You are already subscribed" })
    }

    console.log("/api/newsletter subscribed", { email })

    return res.status(201).json({ message: "Subscription successful" })
  } catch (error) {
    const details = error?.response?.data?.message || error?.message || "Subscription failed"
    console.error("/api/newsletter failed", { message: details })

    return res.status(500).json({
      error: "Failed to subscribe",
      details
    })
  }
})

/* ===================================
   GET FEATURED SUBMISSIONS
=================================== */

app.post("/api/get-featured", async (req, res) => {
  try {
    const fields = [
      "firstName",
      "lastName",
      "email",
      "phone",
      "companyName",
      "website",
      "linkedin",
      "category",
      "description",
      "termsAccepted"
    ]
    const submission = Object.fromEntries(
      fields.map((field) => [field, String(req.body?.[field] || "").trim()])
    )
    const requiredFields = [
      "firstName",
      "lastName",
      "email",
      "phone",
      "companyName",
      "website",
      "category"
    ]
    const missingField = requiredFields.find((field) => !submission[field])

    if (missingField) {
      return res.status(400).json({ error: `${missingField} is required` })
    }

    if (!EMAIL_REGEX.test(submission.email)) {
      return res.status(400).json({ error: "Please enter a valid email address" })
    }

    if (submission.termsAccepted !== "true") {
      return res.status(400).json({ error: "Terms & Conditions approval is required" })
    }

    await withDataWriteLock(async () => {
      const submissions = await readJsonArray(FEATURED_SUBMISSIONS_FILE)
      submissions.push({ ...submission, submittedAt: new Date().toISOString() })
      await writeJsonArray(FEATURED_SUBMISSIONS_FILE, submissions)
    })

    return res.status(201).json({ message: "Submission received" })
  } catch (error) {
    console.error("/api/get-featured failed", { message: error.message })

    return res.status(500).json({
      error: "Failed to submit feature request",
      details: error.message || "Submission failed"
    })
  }
})

app.use((error, _req, res, _next) => {
  const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600
    ? error.status
    : 500
  console.error("Unhandled request error", {
    status,
    name: error.name || "Error",
    code: error.code
  })

  if (res.headersSent) {
    return
  }

  return res.status(status).json({
    error: status < 500 ? "Invalid request" : "Internal server error"
  })
})

/* ===================================
   SERVER
=================================== */

const PORT = Number(process.env.PORT) || 5000

const server = app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`)
})

const shutdown = () => {
  server.close(async () => {
    if (databasePool) {
      await databasePool.end()
    }
    process.exit(0)
  })
}

process.once("SIGINT", shutdown)
process.once("SIGTERM", shutdown)
