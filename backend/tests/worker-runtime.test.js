const assert = require("node:assert/strict")
const { spawn } = require("node:child_process")
const net = require("node:net")
const path = require("node:path")
const test = require("node:test")

const backendDirectory = path.resolve(__dirname, "..")
const wranglerCli = path.join(backendDirectory, "node_modules", "wrangler", "bin", "wrangler.js")

function workerProcessEnvironment() {
  const allowed = [
    "PATH",
    "Path",
    "SystemRoot",
    "WINDIR",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "HOME",
    "APPDATA",
    "LOCALAPPDATA",
    "COMSPEC"
  ]
  const env = {}
  for (const name of allowed) {
    if (process.env[name]) env[name] = process.env[name]
  }
  env.NO_COLOR = "1"
  env.WRANGLER_SEND_METRICS = "false"
  return env
}

async function findAvailablePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const port = server.address().port
  await new Promise((resolve, reject) => server.close((error) =>
    error ? reject(error) : resolve()
  ))
  return port
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

test("Express API runs in the local Cloudflare Workers runtime", {
  timeout: 60000
}, async (t) => {
  const port = await findAvailablePort()
  const child = spawn(process.execPath, [
    wranglerCli,
    "dev",
    "--local",
    "--config",
    path.join(backendDirectory, "wrangler.test.jsonc"),
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
    "--show-interactive-dev-session=false"
  ], {
    cwd: backendDirectory,
    env: workerProcessEnvironment(),
    stdio: ["ignore", "pipe", "pipe"]
  })

  let output = ""
  const appendOutput = (chunk) => {
    output = `${output}${chunk}`.slice(-8000)
  }
  child.stdout.on("data", appendOutput)
  child.stderr.on("data", appendOutput)
  t.after(() => {
    if (child.exitCode === null) child.kill("SIGTERM")
  })

  const baseUrl = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 45000
  let health
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      assert.fail(`Wrangler exited before becoming ready:\n${output}`)
    }
    try {
      health = await fetch(`${baseUrl}/api/health`)
      break
    } catch {
      await sleep(250)
    }
  }
  assert.ok(health, `Wrangler did not become ready:\n${output}`)
  assert.equal(health.status, 200)
  assert.deepEqual(await health.json(), { status: "ok", database: "ok" })

  const articles = await fetch(`${baseUrl}/api/v1/articles?page=1&limit=12`)
  assert.equal(articles.status, 200)
  const articlePayload = await articles.json()
  assert.equal(articlePayload.pagination.total, 0)
  assert.deepEqual(articlePayload.data, [])

  const categories = await fetch(`${baseUrl}/api/v1/categories`)
  assert.equal(categories.status, 200)
  assert.deepEqual((await categories.json()).data, [])

  const allowedOrigin = await fetch(`${baseUrl}/api/newsletter`, {
    method: "POST",
    headers: {
      Origin: "https://startupflash.in",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ email: "reader@example.test", termsAccepted: true })
  })
  assert.equal(allowedOrigin.status, 201)
  assert.equal(
    allowedOrigin.headers.get("access-control-allow-origin"),
    "https://startupflash.in"
  )
  assert.deepEqual(await allowedOrigin.json(), { message: "Subscription successful" })

  const duplicate = await fetch(`${baseUrl}/api/newsletter`, {
    method: "POST",
    headers: {
      Origin: "https://startupflash.in",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ email: "existing@example.test", termsAccepted: true })
  })
  assert.equal(duplicate.status, 200)
  assert.deepEqual(await duplicate.json(), { message: "You are already subscribed" })

  const featured = await fetch(`${baseUrl}/api/get-featured`, {
    method: "POST",
    headers: {
      Origin: "https://startupflash.in",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      firstName: "Test",
      lastName: "Submitter",
      email: "test@example.test",
      phone: "0000000000",
      companyName: "Test Company",
      website: "https://example.test",
      linkedin: "",
      category: "companies",
      description: "",
      termsAccepted: true
    })
  })
  assert.equal(featured.status, 201)
  assert.deepEqual(await featured.json(), { message: "Submission received" })

  const rejectedOrigin = await fetch(`${baseUrl}/api/v1/categories`, {
    headers: { Origin: "https://not-startupflash.example" }
  })
  assert.equal(rejectedOrigin.status, 403)

  const clientInit = await fetch(`${baseUrl}/__test/s3-client-init`)
  assert.equal(clientInit.status, 200)
  assert.deepEqual(await clientInit.json(), {
    bucket: "startupflash-media",
    runtime: "browser"
  })

  const mediaSuccess = await fetch(`${baseUrl}/api/v1/media/attachments/4344`)
  assert.equal(mediaSuccess.status, 200)
  assert.equal(mediaSuccess.headers.get("content-type"), "image/webp")
  const contentLength = mediaSuccess.headers.get("content-length")
  if (contentLength !== null) {
    assert.equal(contentLength, "12")
  } else {
    assert.equal(mediaSuccess.headers.get("transfer-encoding"), "chunked")
  }
  assert.equal(mediaSuccess.headers.get("etag"), '"mock-webp-etag"')
  assert.equal(mediaSuccess.headers.get("x-content-type-options"), "nosniff")
  assert.deepEqual(
    new Uint8Array(await mediaSuccess.arrayBuffer()),
    new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])
  )

  const mediaNotModified = await fetch(`${baseUrl}/api/v1/media/attachments/4344`, {
    headers: { "If-None-Match": '"mock-webp-etag"' }
  })
  assert.equal(mediaNotModified.status, 304)

  const mediaInvalidId = await fetch(`${baseUrl}/api/v1/media/attachments/0`)
  assert.equal(mediaInvalidId.status, 400)
  assert.deepEqual(await mediaInvalidId.json(), {
    error: { code: "invalid_media_id", message: "A valid attachment ID is required" }
  })

  const mediaMissing = await fetch(`${baseUrl}/api/v1/media/attachments/999999`)
  assert.equal(mediaMissing.status, 404)
  assert.deepEqual(await mediaMissing.json(), {
    error: { code: "media_not_found", message: "Image not found" }
  })
})
