const crypto = require("crypto")
const fs = require("fs/promises")
const path = require("path")
const { getDatabasePool } = require("../config/database")

const migrationsDirectory = path.join(__dirname, "migrations")
const migrationNamePattern = /^\d{4}_[a-z0-9_-]+\.sql$/

async function runMigrations({ pool: providedPool, closePool = true } = {}) {
  const pool = providedPool || getDatabasePool()
  const client = await pool.connect()

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        migration_name TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `)

    const files = (await fs.readdir(migrationsDirectory))
      .filter((name) => migrationNamePattern.test(name))
      .sort()

    for (const name of files) {
      const contents = await fs.readFile(path.join(migrationsDirectory, name), "utf8")
      const checksum = crypto
        .createHash("sha256")
        .update(contents.replace(/\r\n/g, "\n"))
        .digest("hex")

      await client.query("BEGIN")
      try {
        await client.query("SELECT pg_advisory_xact_lock(74839201, 1)")
        const applied = await client.query(
          "SELECT checksum FROM schema_migrations WHERE migration_name = $1",
          [name]
        )

        if (applied.rowCount) {
          if (applied.rows[0].checksum !== checksum) {
            throw new Error(`Applied migration checksum changed: ${name}`)
          }
          await client.query("COMMIT")
          console.log(`Already applied: ${name}`)
          continue
        }

        await client.query(contents)
        await client.query(
          "INSERT INTO schema_migrations (migration_name, checksum) VALUES ($1, $2)",
          [name, checksum]
        )
        await client.query("COMMIT")
      } catch (error) {
        await client.query("ROLLBACK")
        throw error
      }
      console.log(`Applied: ${name}`)
    }
  } finally {
    client.release()
    if (closePool && !providedPool) {
      await pool.end()
    }
  }
}

if (require.main === module) {
  runMigrations().catch((error) => {
    const code = error.code ? ` (${error.code})` : ""
    console.error(`Database migrations failed${code}. Check DATABASE_URL and migration SQL.`)
    process.exitCode = 1
  })
}

module.exports = { runMigrations }
