const assert = require("node:assert/strict")
const http = require("node:http")
const test = require("node:test")
const express = require("express")
const { createSubmissionRouter } = require("../routes/submission.routes")
const { createNeonSubmissionStore } = require("../services/submission-store")

async function startServer(store, t, options = {}) {
  const app = express()
  app.use(express.json())
  app.use("/api", createSubmissionRouter({
    store,
    logger: { error() {} },
    ...options
  }))
  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => new Promise((resolve, reject) => server.close((error) =>
    error ? reject(error) : resolve()
  )))
  return `http://127.0.0.1:${server.address().port}/api`
}

test("newsletter endpoint preserves created and duplicate response contracts", async (t) => {
  const calls = []
  const baseUrl = await startServer({
    async subscribe(email) {
      calls.push(email)
      return email === "existing@example.test" ? "existing" : "created"
    },
    async saveFeatured() {}
  }, t)

  const created = await fetch(`${baseUrl}/newsletter`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "  Reader@Example.test ", termsAccepted: true })
  })
  assert.equal(created.status, 201)
  assert.deepEqual(await created.json(), { message: "Subscription successful" })
  assert.deepEqual(calls, ["reader@example.test"])

  const existing = await fetch(`${baseUrl}/newsletter`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "existing@example.test", termsAccepted: true })
  })
  assert.equal(existing.status, 200)
  assert.deepEqual(await existing.json(), { message: "You are already subscribed" })
})

test("featured submission validates fields and preserves its success response", async (t) => {
  const received = []
  const baseUrl = await startServer({
    async subscribe() {
      return "created"
    },
    async saveFeatured(submission) {
      received.push(submission)
    }
  }, t)
  const body = {
    firstName: "Ari",
    lastName: "Founder",
    email: "ARI@example.test",
    phone: "1234567890",
    companyName: "Example Co",
    website: "https://example.test",
    linkedin: "",
    category: "companies",
    description: "",
    termsAccepted: true
  }

  const response = await fetch(`${baseUrl}/get-featured`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  })
  assert.equal(response.status, 201)
  assert.deepEqual(await response.json(), { message: "Submission received" })
  assert.equal(received[0].email, "ari@example.test")

  const invalid = await fetch(`${baseUrl}/get-featured`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, companyName: 42 })
  })
  assert.equal(invalid.status, 400)
  assert.deepEqual(await invalid.json(), { error: "companyName must be a string" })
  assert.equal(received.length, 1)
})

test("Neon submission store uses parameterized inserts and case-insensitive idempotency", async () => {
  const calls = []
  const store = createNeonSubmissionStore(async (sql, values) => {
    calls.push({ sql, values })
    return { rowCount: 1, rows: [{ id: "test-id" }] }
  })
  const newsletter = await store.subscribe("reader@example.test")
  await store.saveFeatured({
    firstName: "Ari",
    lastName: "Founder",
    email: "ari@example.test",
    phone: "1234567890",
    companyName: "Example Co",
    website: "https://example.test",
    linkedin: "",
    category: "companies",
    description: ""
  })

  assert.equal(newsletter, "created")
  assert.match(calls[0].sql, /ON CONFLICT \(\(lower\(email\)\)\) DO NOTHING/)
  assert.match(calls[0].sql, /VALUES \(\$1, TRUE\)/)
  assert.deepEqual(calls[0].values, ["reader@example.test"])
  assert.match(calls[1].sql, /VALUES \(\$1, \$2, \$3, \$4, \$5, \$6, \$7, \$8, \$9, TRUE\)/)
  assert.deepEqual(calls[1].values, [
    "Ari",
    "Founder",
    "ari@example.test",
    "1234567890",
    "Example Co",
    "https://example.test",
    "",
    "companies",
    ""
  ])
})
