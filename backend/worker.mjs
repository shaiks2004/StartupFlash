import { env } from "cloudflare:workers"
import { httpServerHandler } from "cloudflare:node"
import { createRequire } from "node:module"

process.env.STARTUPFLASH_WORKER = "true"

const require = createRequire(import.meta.url)
const { createHyperdriveDatabase, createWorkerApp } = require("./worker-app.js")
const uploadManifest = require("../migration/reports/tigris_upload_manifest.json")

const database = createHyperdriveDatabase(env.HYPERDRIVE.connectionString)
const app = createWorkerApp({
  env,
  database,
  manifest: uploadManifest
})

app.listen(3000)

export default httpServerHandler({ port: 3000 })
