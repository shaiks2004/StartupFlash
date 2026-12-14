
import { env } from "cloudflare:workers";
import { httpServerHandler } from "cloudflare:node";

import workerApp from "./worker-app.js";
import uploadManifest from "../migration/reports/tigris_upload_manifest.json";

const { createHyperdriveDatabase, createWorkerApp } = workerApp;

// Validate required Cloudflare bindings before starting the application.
if (!env.HYPERDRIVE?.connectionString) {
  throw new Error("Cloudflare Hyperdrive binding is missing");
}

if (!env.CORS_ORIGIN) {
  throw new Error("CORS_ORIGIN environment variable is missing");
}

// Create the Hyperdrive database adapter.
const database = createHyperdriveDatabase(
  env.HYPERDRIVE.connectionString
);

// Create the Express application using Worker-compatible dependencies.
const app = createWorkerApp({
  env,
  database,
  manifest: uploadManifest
});

// Start the Node HTTP server inside the Cloudflare Workers runtime.
app.listen(3000);

export default httpServerHandler({
  port: 3000
});
