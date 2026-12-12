const test = require("node:test")
const assert = require("node:assert/strict")
const { spawnSync } = require("node:child_process")
const {
  databasePool,
  getDatabasePool,
  validateDatabaseUrl
} = require("../config/database")

const validUrl =
  "postgresql://user:password@ep-example-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require"

test("accepts a TLS-enabled Neon pooled connection URL", () => {
  const parsed = validateDatabaseUrl(validUrl)
  assert.equal(parsed.hostname, "ep-example-pooler.us-east-1.aws.neon.tech")
})

test("rejects a direct Neon connection host", () => {
  assert.throws(
    () => validateDatabaseUrl(
      "postgresql://user:password@ep-example.us-east-1.aws.neon.tech/neondb?sslmode=require"
    ),
    /pooled connection host/
  )
})

test("rejects a PostgreSQL URL without TLS", () => {
  assert.throws(
    () => validateDatabaseUrl(
      "postgresql://user:password@ep-example-pooler.us-east-1.aws.neon.tech/neondb"
    ),
    /enable TLS/
  )
})

test("rejects malformed or non-PostgreSQL connection URLs", () => {
  assert.throws(() => validateDatabaseUrl(""), /required for database operations/)
  assert.throws(() => validateDatabaseUrl("not a url"), /valid PostgreSQL/)
  assert.throws(
    () => validateDatabaseUrl("https://example.com"),
    /PostgreSQL protocol/
  )
})

test("disables database access during unit tests", () => {
  assert.equal(databasePool, null)
  assert.throws(getDatabasePool, /Database access is disabled during test execution/)
})

test("test mode ignores DATABASE_URL and never creates a database pool", () => {
  const configPath = require.resolve("../config/database")
  const script = `
    const Module = require("node:module")
    const originalLoad = Module._load
    Module._load = function(request, parent, isMain) {
      if (request === "dotenv") throw new Error("dotenv must not load during tests")
      return originalLoad.call(this, request, parent, isMain)
    }
    const config = require(${JSON.stringify(configPath)})
    if (config.databasePool !== null) process.exit(1)
    try {
      config.getDatabasePool()
      process.exit(2)
    } catch (error) {
      if (!error.message.includes("Database access is disabled during test execution")) process.exit(3)
    }
  `
  const result = spawnSync(process.execPath, ["-e", script], {
    encoding: "utf8",
    env: {
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: validUrl
    }
  })

  assert.equal(result.status, 0, result.stderr)
})
