const assert = require("node:assert/strict")
const http = require("node:http")
const test = require("node:test")
const express = require("express")
const {
  CANONICAL_ORIGIN,
  PUBLIC_STATIC_PATHS,
  createSitemapService
} = require("../services/sitemap.service")
const { createSitemapRouter } = require("../routes/sitemap.routes")

const logger = { error() {} }

test("sitemap includes canonical public static pages, categories, and published articles while excluding private routes", async () => {
  const service = createSitemapService({
    getPool: () => ({
      async query(sql) {
        if (sql.includes("FROM categories AS c")) {
          return {
            rows: [
              { slug: "funding", modified_at: "2026-04-01T10:00:00.000Z" },
              { slug: "founders", modified_at: "2026-04-02T12:30:00.000Z" }
            ]
          }
        }
        return {
          rows: [
            {
              slug: "seed-round-insight",
              published_at: "2026-04-01T08:00:00.000Z",
              modified_at: "2026-04-02T09:00:00.000Z"
            }
          ]
        }
      }
    })
  })

  const xml = await service.generateXml()
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])

  const expectedStatic = [
    "/",
    "/about-us",
    "/contact",
    "/editorial-policy",
    "/privacy",
    "/disclaimer",
    "/terms",
    "/advertise",
    "/get-featured"
  ]

  assert.deepEqual(PUBLIC_STATIC_PATHS, expectedStatic)
  for (const path of expectedStatic) {
    assert.ok(locs.includes(`${CANONICAL_ORIGIN}${path}`), `Missing static route in sitemap: ${path}`)
  }

  assert.ok(locs.includes(`${CANONICAL_ORIGIN}/category/funding`))
  assert.ok(locs.includes(`${CANONICAL_ORIGIN}/category/founders`))
  assert.ok(locs.includes(`${CANONICAL_ORIGIN}/article/seed-round-insight`))

  // Exclude private, search, and duplicate alias URLs
  for (const excluded of [
    "/login",
    "/accept-invitation",
    "/admin",
    "/workspace",
    "/search",
    "/aboutus",
    "/cookies",
    `${CANONICAL_ORIGIN}/funding`,
    `${CANONICAL_ORIGIN}/founders`
  ]) {
    assert.ok(
      !locs.some((loc) => loc === excluded || loc.endsWith(excluded) && excluded.startsWith("/")),
      `Unexpected excluded URL in sitemap: ${excluded}`
    )
  }

  // Every URL must use canonical startupflash.in HTTPS origin
  for (const loc of locs) {
    assert.ok(loc.startsWith(`${CANONICAL_ORIGIN}/`), `Non-canonical sitemap URL: ${loc}`)
  }
})

test("GET /api/v1/sitemap.xml responds with HTTP 200 and application/xml", async () => {
  const service = createSitemapService({
    getPool: () => ({
      async query(sql) {
        if (sql.includes("FROM categories AS c")) {
          return { rows: [{ slug: "funding", modified_at: null }] }
        }
        return { rows: [] }
      }
    })
  })

  const app = express()
  app.use("/api/v1/sitemap.xml", createSitemapRouter(service, logger))
  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/sitemap.xml`, {
      headers: { Connection: "close" }
    })
    assert.equal(response.status, 200)
    assert.match(response.headers.get("content-type"), /application\/xml/)
    const body = await response.text()
    assert.match(body, /https:\/\/startupflash\.in\/editorial-policy/)
    assert.match(body, /https:\/\/startupflash\.in\/category\/funding/)
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})
