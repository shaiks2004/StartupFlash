
import { env } from "cloudflare:workers";
import { httpServerHandler } from "cloudflare:node";

import uploadManifest from "../migration/reports/tigris_upload_manifest.json";

// IMPORTANT: Set this BEFORE loading worker-app.js.
// Its dependencies include config/database.js, which must not load dotenv.
process.env.STARTUPFLASH_WORKER = "true";

if (!env.HYPERDRIVE?.connectionString) {
  throw new Error("Cloudflare Hyperdrive binding is missing");
}

if (!env.CORS_ORIGIN) {
  throw new Error("CORS_ORIGIN environment variable is missing");
}

// Dynamically import after setting the Worker runtime flag.
// This preserves the initialization order required by database.js.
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

const database = createHyperdriveDatabase(
  env.HYPERDRIVE.connectionString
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
