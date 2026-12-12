const TEST_DATABASE_NAMES = new Set([
  "startupflash_test",
  "startupflash_cms_test"
])

function isLoopbackHost(hostname) {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  if (normalized === "::1") return true

  const octets = normalized.split(".")
  return octets.length === 4
    && octets[0] === "127"
    && octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)
}

function validateTestDatabaseUrl(value) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("Set STARTUPFLASH_TEST_DATABASE_URL to an explicitly supplied test database")
  }

  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error("STARTUPFLASH_TEST_DATABASE_URL must be a valid PostgreSQL URL")
  }

  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error("The integration database URL must use the PostgreSQL protocol")
  }
  if (!isLoopbackHost(url.hostname)) {
    throw new Error("The integration database must use a loopback host; remote databases are forbidden")
  }
  if (url.search || url.hash) {
    throw new Error("The integration database URL must not contain query or fragment options")
  }

  let databaseName
  try {
    databaseName = decodeURIComponent(url.pathname.slice(1))
  } catch {
    throw new Error("The integration database URL has an invalid database name")
  }
  if (!TEST_DATABASE_NAMES.has(databaseName)) {
    throw new Error("The integration database name must be startupflash_test or startupflash_cms_test")
  }

  return value
}

module.exports = { validateTestDatabaseUrl }
