const crypto = require("node:crypto")
const readline = require("node:readline")
const { getDatabasePool } = require("../config/database")
const { createAuditLogger } = require("../services/audit-log.service")
const { SupabaseAuthError, createSupabaseAuthClient } = require("../services/supabase-auth.client")

const SUPER_ADMIN_ADVISORY_LOCK_ARGS = [88421002, 1]
const BOOTSTRAP_SLOT = "initial_super_admin"
const BOOTSTRAP_STALE_SECONDS = 60
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

class BootstrapError extends Error {
  constructor(code, message) {
    super(message)
    this.name = "BootstrapError"
    this.code = code
  }
}

function slugifyDisplayName(value) {
  const base = String(value || "admin")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return `${base || "admin"}-${crypto.randomBytes(3).toString("hex")}`
}

async function runInTransaction({ pool, query }, work) {
  if (pool) {
    const client = await pool.connect()
    try {
      await client.query("BEGIN")
      const result = await work((text, values) => client.query(text, values))
      await client.query("COMMIT")
      return result
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }
  await query("BEGIN")
  try {
    const result = await work(query)
    await query("COMMIT")
    return result
  } catch (error) {
    await query("ROLLBACK").catch(() => {})
    throw error
  }
}

async function bootstrapInitialSuperAdmin({
  pool = null,
  query: injectedQuery = null,
  supabaseClient,
  email: rawEmail,
  displayName: rawDisplayName,
  password = null,
  linkSupabaseUserId = null,
  lockWindowSeconds = BOOTSTRAP_STALE_SECONDS,
  operationId: providedOperationId = null
} = {}) {
  const query = injectedQuery || (pool ? (text, values) => pool.query(text, values) : null)
  if (typeof query !== "function") {
    throw new TypeError("Database pool or query function is required")
  }
  if (!supabaseClient) {
    throw new TypeError("supabaseClient is required")
  }

  const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : ""
  if (!email || email.length > 320 || !EMAIL_REGEX.test(email)) {
    throw new BootstrapError("invalid_email", "A valid email address is required")
  }
  const displayName = typeof rawDisplayName === "string" ? rawDisplayName.trim() : ""
  if (displayName.length < 2 || displayName.length > 120) {
    throw new BootstrapError("invalid_display_name", "Display name must be between 2 and 120 characters")
  }
  if (linkSupabaseUserId) {
    if (!UUID_REGEX.test(linkSupabaseUserId)) {
      throw new BootstrapError("invalid_supabase_id", "linkSupabaseUserId must be a valid UUID")
    }
  } else if (typeof password !== "string" || password.length < 12 || password.length > 1024) {
    throw new BootstrapError("weak_password", "Bootstrap password must be between 12 and 1024 characters")
  }

  const operationId = providedOperationId || crypto.randomUUID()

  // TX1: Short atomic reservation under advisory lock (commits BEFORE calling Supabase)
  await runInTransaction({ pool, query }, async (txQuery) => {
    await txQuery("SELECT pg_advisory_xact_lock($1, $2)", SUPER_ADMIN_ADVISORY_LOCK_ARGS)

    const existingAdmin = await txQuery(
      `SELECT u.id
       FROM users AS u
       JOIN user_roles AS ur ON ur.user_id = u.id
       JOIN roles AS r ON r.id = ur.role_id
       WHERE r.name = 'admin'
         AND u.is_active = TRUE
         AND u.deactivated_at IS NULL
       LIMIT 1`
    )
    if (existingAdmin.rows[0]) {
      throw new BootstrapError("already_bootstrapped", "An active Super Admin already exists")
    }

    const existingEmail = await txQuery(
      "SELECT id FROM users WHERE lower(email) = lower($1) LIMIT 1",
      [email]
    )
    if (existingEmail.rows[0]) {
      throw new BootstrapError("user_already_exists", "A CMS user with this email already exists")
    }

    const slotRes = await txQuery(
      `SELECT operation_id, status, supabase_user_id, updated_at
       FROM cms_bootstrap_operations
       WHERE singleton_slot = $1
       FOR UPDATE`,
      [BOOTSTRAP_SLOT]
    )
    const slot = slotRes.rows[0]
    if (slot) {
      if (slot.status === "completed") {
        throw new BootstrapError("already_bootstrapped", "Initial Super Admin bootstrap already completed")
      }
      const updatedMs = slot.updated_at ? new Date(slot.updated_at).getTime() : 0
      if (
        ["reserved", "supabase_created"].includes(slot.status)
        && updatedMs > 0
        && Date.now() - updatedMs < lockWindowSeconds * 1000
      ) {
        throw new BootstrapError("bootstrap_in_progress", "Initial Super Admin bootstrap is already in progress")
      }

      await txQuery(
        `UPDATE cms_bootstrap_operations
         SET
           operation_id = $2,
           email = lower($3),
           status = 'reserved',
           last_error_code = NULL,
           started_at = now(),
           updated_at = now()
         WHERE singleton_slot = $1`,
        [BOOTSTRAP_SLOT, operationId, email]
      )
    } else {
      await txQuery(
        `INSERT INTO cms_bootstrap_operations (singleton_slot, operation_id, email, status)
         VALUES ($1, $2, lower($3), 'reserved')`,
        [BOOTSTRAP_SLOT, operationId, email]
      )
    }
  })

  let supabaseUserId = null
  let createdFreshInSupabase = false
  const auditLogger = createAuditLogger({ query })

  try {
    if (linkSupabaseUserId) {
      const existing = await supabaseClient.getAdminUserById({ userId: linkSupabaseUserId })
      if (!existing?.id || String(existing.email || "").trim().toLowerCase() !== email) {
        throw new BootstrapError(
          "supabase_identity_mismatch",
          "Specified Supabase user ID was not found or email does not match"
        )
      }
      supabaseUserId = existing.id
    } else {
      try {
        const created = await supabaseClient.createAdminUser({
          email,
          password,
          emailConfirm: true,
          appMetadata: {
            sf_bootstrap_slot: BOOTSTRAP_SLOT,
            sf_bootstrap_operation_id: operationId
          }
        })
        supabaseUserId = created.id
        createdFreshInSupabase = true
      } catch (error) {
        if (!(error instanceof SupabaseAuthError) || error.category !== "conflict") {
          throw error
        }
        const existing = await supabaseClient.findAdminUserByEmail({ email })
        if (!existing || existing.app_metadata?.sf_bootstrap_slot !== BOOTSTRAP_SLOT) {
          throw new BootstrapError(
            "email_exists_in_supabase",
            "An unrelated Supabase account already uses this email. Pass --link-supabase-user-id to adopt without changing its password."
          )
        }
        // Crash recovery for an unadopted bootstrap-tagged identity
        try {
          await supabaseClient.signInWithPassword({ email, password })
          await supabaseClient.updateAdminUserById({
            userId: existing.id,
            attributes: {
              app_metadata: {
                sf_bootstrap_slot: BOOTSTRAP_SLOT,
                sf_bootstrap_operation_id: operationId
              }
            }
          })
          supabaseUserId = existing.id
        } catch (signInErr) {
          if (signInErr instanceof SupabaseAuthError && signInErr.category === "invalid_grant") {
            const neonAdopted = await query(
              "SELECT id FROM users WHERE supabase_user_id = $1 OR lower(email) = lower($2) LIMIT 1",
              [existing.id, email]
            )
            if (neonAdopted.rows[0]) {
              throw new BootstrapError("already_bootstrapped", "Supabase identity is already linked in Neon")
            }
            await supabaseClient.updateAdminUserById({
              userId: existing.id,
              attributes: {
                password,
                email_confirm: true,
                app_metadata: {
                  sf_bootstrap_slot: BOOTSTRAP_SLOT,
                  sf_bootstrap_operation_id: operationId
                }
              }
            })
            supabaseUserId = existing.id
          } else {
            throw signInErr
          }
        }
      }
    }

    // TX2: Fenced identity checkpoint
    const checkpoint = await query(
      `UPDATE cms_bootstrap_operations
       SET
         supabase_user_id = $2,
         status = 'supabase_created',
         updated_at = now()
       WHERE singleton_slot = $1
         AND operation_id = $3
         AND status = 'reserved'
       RETURNING operation_id, supabase_user_id`,
      [BOOTSTRAP_SLOT, supabaseUserId, operationId]
    )
    if (!checkpoint.rows[0]) {
      throw new BootstrapError("stale_bootstrap_operation", "Bootstrap reservation was superseded")
    }

    // TX3: Fenced atomic completion inside Neon
    const completed = await runInTransaction({ pool, query }, async (txQuery) => {
      await txQuery("SELECT pg_advisory_xact_lock($1, $2)", SUPER_ADMIN_ADVISORY_LOCK_ARGS)

      const existingAdmin = await txQuery(
        `SELECT u.id
         FROM users AS u
         JOIN user_roles AS ur ON ur.user_id = u.id
         JOIN roles AS r ON r.id = ur.role_id
         WHERE r.name = 'admin'
           AND u.is_active = TRUE
           AND u.deactivated_at IS NULL
         LIMIT 1`
      )
      if (existingAdmin.rows[0]) {
        throw new BootstrapError("already_bootstrapped", "An active Super Admin already exists")
      }

      const claimed = await txQuery(
        `UPDATE cms_bootstrap_operations
         SET
           status = 'completed',
           completed_at = now(),
           updated_at = now()
         WHERE singleton_slot = $1
           AND operation_id = $2
           AND status = 'supabase_created'
           AND supabase_user_id = $3
         RETURNING operation_id`,
        [BOOTSTRAP_SLOT, operationId, supabaseUserId]
      )
      if (!claimed.rows[0]) {
        throw new BootstrapError("stale_bootstrap_operation", "Bootstrap reservation could not be finalized")
      }

      const adminRoleRes = await txQuery("SELECT id FROM roles WHERE name = 'admin' LIMIT 1")
      const adminRole = adminRoleRes.rows[0]
      if (!adminRole) {
        throw new BootstrapError("missing_admin_role", "The 'admin' role does not exist")
      }

      const userRes = await txQuery(
        `INSERT INTO users (
           email,
           password_hash,
           display_name,
           supabase_user_id,
           auth_provider,
           supabase_sync_status,
           is_active
         )
         VALUES (lower($1), NULL, $2, $3, 'supabase', 'synced', TRUE)
         RETURNING id, email, display_name, supabase_user_id, auth_provider, is_active`,
        [email, displayName, supabaseUserId]
      )
      const user = userRes.rows[0]

      await txQuery(
        "INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)",
        [user.id, adminRole.id]
      )

      const authorRes = await txQuery(
        `INSERT INTO authors (user_id, display_name, slug, email, contributor_type)
         VALUES ($1, $2, $3, lower($4), 'internal')
         RETURNING id, slug, contributor_type`,
        [user.id, displayName, slugifyDisplayName(displayName), email]
      )

      await txQuery(
        "UPDATE cms_bootstrap_operations SET neon_user_id = $2 WHERE singleton_slot = $1 AND operation_id = $3",
        [BOOTSTRAP_SLOT, user.id, operationId]
      )

      return {
        user,
        author: authorRes.rows[0],
        operationId
      }
    })

    await auditLogger.recordSafely({
      userId: completed.user.id,
      action: "admin.super_admin_bootstrapped",
      entityType: "user",
      entityId: completed.user.id,
      details: { operationId, linkedExisting: Boolean(linkSupabaseUserId) }
    })

    return completed
  } catch (error) {
    if (createdFreshInSupabase && supabaseUserId) {
      const neonCheck = await query(
        "SELECT id FROM users WHERE supabase_user_id = $1 LIMIT 1",
        [supabaseUserId]
      ).catch(() => ({ rows: [{ id: "unknown" }] }))
      const remote = await supabaseClient.getAdminUserById({ userId: supabaseUserId }).catch(() => null)
      if (!neonCheck.rows[0] && remote?.app_metadata?.sf_bootstrap_operation_id === operationId) {
        await supabaseClient.deleteAdminUserById({ userId: supabaseUserId }).catch(() => {})
      }
    }

    await query(
      `UPDATE cms_bootstrap_operations
       SET
         status = 'failed',
         last_error_code = $2,
         updated_at = now()
       WHERE singleton_slot = $1
         AND operation_id = $3
         AND status <> 'completed'`,
      [BOOTSTRAP_SLOT, String(error?.code || "bootstrap_failed").slice(0, 64), operationId]
    ).catch(() => {})

    throw error
  }
}

function parseCliArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith("--")) continue
    const key = token.slice(2)
    const next = argv[i + 1]
    if (next && !next.startsWith("--")) {
      args[key] = next
      i += 1
    } else {
      args[key] = true
    }
  }
  return args
}

function promptHidden(questionText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    })
    rl.stdoutMuted = true
    rl._writeToOutput = function writeMuted(stringToWrite) {
      if (!rl.stdoutMuted) {
        process.stdout.write(stringToWrite)
      }
    }
    rl.question(questionText, (answer) => {
      rl.close()
      process.stdout.write("\n")
      resolve(answer)
    })
  })
}

async function runCli() {
  const args = parseCliArgs(process.argv.slice(2))
  const email = args.email || process.env.BOOTSTRAP_ADMIN_EMAIL
  const displayName = args["display-name"] || process.env.BOOTSTRAP_ADMIN_NAME || "Super Admin"
  const linkSupabaseUserId = args["link-supabase-user-id"] || null

  if (!email) {
    console.error("Usage: node scripts/bootstrap-super-admin.js --email admin@startupflash.in --display-name \"Name\" [--link-supabase-user-id UUID]")
    process.exitCode = 1
    return
  }

  let password = process.env.BOOTSTRAP_ADMIN_PASSWORD || null
  if (!linkSupabaseUserId && !password) {
    password = await promptHidden("Enter initial Super Admin password (min 12 chars): ")
  }

  const pool = getDatabasePool()
  const supabaseClient = createSupabaseAuthClient({ env: process.env })
  try {
    const result = await bootstrapInitialSuperAdmin({
      pool,
      supabaseClient,
      email,
      displayName,
      password,
      linkSupabaseUserId
    })
    console.log(JSON.stringify({
      bootstrapped: true,
      userId: result.user.id,
      email: result.user.email,
      supabaseUserId: result.user.supabase_user_id,
      operationId: result.operationId
    }))
  } finally {
    await pool.end()
  }
}

if (require.main === module) {
  runCli().catch((error) => {
    console.error("Bootstrap failed", {
      code: error?.code || "UNKNOWN",
      message: error?.message || "Unexpected error"
    })
    process.exitCode = 1
  })
}

module.exports = {
  BOOTSTRAP_SLOT,
  BootstrapError,
  bootstrapInitialSuperAdmin
}
