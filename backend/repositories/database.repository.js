const { getDatabasePool } = require("../config/database")

const CONNECTION_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "53300",
  "57P01",
  "57P02",
  "57P03"
])
const CONNECTION_ERROR_MESSAGES = new Set([
  "timeout exceeded when trying to connect",
  "connection terminated due to connection timeout",
  "timeout expired",
  "connection terminated unexpectedly"
])

class DatabaseUnavailableError extends Error {
  constructor() {
    super("Article database is unavailable")
    this.name = "DatabaseUnavailableError"
    this.code = "DATABASE_UNAVAILABLE"
  }
}

function isConnectionFailure(error) {
  const seen = new Set()
  let current = error
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current)
    const code = current.code
    if (typeof code === "string"
      && (code.startsWith("08")
        || CONNECTION_ERROR_CODES.has(code)
        || /^(ECONN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND)/.test(code))) {
      return true
    }

    if (typeof current.message === "string"
      && CONNECTION_ERROR_MESSAGES.has(current.message.toLowerCase())) {
      return true
    }
    current = current.cause
  }
  return false
}

function createDatabaseQuery({ getPool = getDatabasePool, query: injectedQuery } = {}) {
  return async function query(text, values) {
    if (injectedQuery) {
      try {
        return await injectedQuery(text, values)
      } catch (error) {
        if (isConnectionFailure(error)) {
          throw new DatabaseUnavailableError()
        }
        throw error
      }
    }

    let pool
    try {
      pool = getPool()
    } catch {
      throw new DatabaseUnavailableError()
    }

    try {
      return await pool.query(text, values)
    } catch (error) {
      if (isConnectionFailure(error)) {
        throw new DatabaseUnavailableError()
      }
      throw error
    }
  }
}

module.exports = {
  createDatabaseQuery,
  DatabaseUnavailableError,
  isConnectionFailure
}
