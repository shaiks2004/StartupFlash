
import { env } from "cloudflare:workers";
import { httpServerHandler } from "cloudflare:node";

import uploadManifest from "../migration/reports/tigris_upload_manifest.json";

process.env.STARTUPFLASH_WORKER = "true";

if (!env.CORS_ORIGIN) {
  throw new Error("CORS_ORIGIN environment variable is missing");
}

const workerAppModule = await import("./worker-app.js");

const workerApp = workerAppModule.default ?? workerAppModule;

const {
  createHyperdriveDatabase,
  createWorkerApp
} = workerApp;

if (
  typeof createHyperdriveDatabase !== "function" ||
  typeof createWorkerApp !== "function"
) {
  throw new Error("Worker application exports are invalid");
}

// Pass a function so Hyperdrive is accessed only during request handling.
const database = createHyperdriveDatabase(
  () => env.HYPERDRIVE.connectionString
);

const app = createWorkerApp({
  env,
  database,
  manifest: uploadManifest
});

app.listen(3000);

export default httpServerHandler({
  port: 3000
});
