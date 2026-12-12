const test = require("node:test")
const assert = require("node:assert/strict")
const { validateTestDatabaseUrl } = require("../integration/database-url-guard")

test("requires an explicit URL for the test database", () => {
  assert.throws(() => validateTestDatabaseUrl(undefined), /explicitly supplied test database/)
})

test("rejects Neon and all other remote database hosts before connecting", () => {
  const remoteUrls = [
    "postgresql://test:test@ep-example-pooler.us-east-1.aws.neon.tech/startupflash_test",
    "postgresql://test:test@db.example.test/startupflash_test"
  ]

  for (const url of remoteUrls) {
    assert.throws(() => validateTestDatabaseUrl(url), /loopback host/)
  }
})

test("rejects local URLs that do not name an approved test database", () => {
  assert.throws(
    () => validateTestDatabaseUrl("postgresql://test:test@127.0.0.1/production"),
    /database name must be/
  )
  assert.throws(
    () => validateTestDatabaseUrl("postgresql://test:test@localhost/startupflash_test"),
    /loopback host/
  )
})

test("accepts only explicit loopback test database URLs", () => {
  assert.equal(
    validateTestDatabaseUrl("postgresql://test:test@127.0.0.1:5432/startupflash_test"),
    "postgresql://test:test@127.0.0.1:5432/startupflash_test"
  )
})
