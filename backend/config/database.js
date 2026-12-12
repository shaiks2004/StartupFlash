const path = require("path")
const isTestExecution = process.env.NODE_ENV === "test"
  || process.env.NODE_TEST_CONTEXT !== undefined

if (!isTestExecution && process.env.STARTUPFLASH_WORKER !== "true") {
  require("dotenv").config({ path: path.resolve(__dirname, "../.env") })
}

const { Pool } = require("pg")

const validateDatabaseUrl = (value) => {
  if (!value) {
    throw new Error("DATABASE_URL is required for database operations")
  }

  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL")
  }

  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error("DATABASE_URL must use the PostgreSQL protocol")
  }

  if (!url.hostname.toLowerCase().includes("pooler")) {
    throw new Error("DATABASE_URL must use the Neon pooled connection host")
  }

  if (!url.username || !url.password || !url.pathname || url.pathname === "/") {
    throw new Error("DATABASE_URL must include database credentials and a database name")
  }

  const sslMode = url.searchParams.get("sslmode")
  if (!["require", "verify-ca", "verify-full"].includes(sslMode)) {
    throw new Error("DATABASE_URL must enable TLS with sslmode=require or stronger")
  }

  return url
}

const databaseUrl = isTestExecution ? undefined : process.env.DATABASE_URL
let databasePool = null

if (databaseUrl) {
  validateDatabaseUrl(databaseUrl)
  const verifiedConnectionString = new URL(databaseUrl)
  verifiedConnectionString.searchParams.set("sslmode", "verify-full")

  databasePool = new Pool({
    connectionString: verifiedConnectionString.toString(),
    ssl: { rejectUnauthorized: true },
    max: 10,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    application_name: "startupflash-backend"
  })

  databasePool.on("error", () => {
    console.error("An idle PostgreSQL connection failed")
  })
}

const getDatabasePool = () => {
  if (isTestExecution) {
    throw new Error("Database access is disabled during test execution")
  }
  if (!databasePool) {
    throw new Error("Database is not configured; set DATABASE_URL in backend/.env")
  }
  return databasePool
}

module.exports = {
  databasePool,
  getDatabasePool,
  validateDatabaseUrl
}
