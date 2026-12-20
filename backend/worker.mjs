
import { env } from "cloudflare:workers";
import { httpServerHandler } from "cloudflare:node";
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { FetchHttpHandler } from "@smithy/fetch-http-handler";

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
const mediaCacheModule = await import("./services/media-cache.js");
const { createWorkerFetchHandler } = mediaCacheModule.default ?? mediaCacheModule;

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
  manifest: uploadManifest,
  s3: {
    S3Client,
    HeadObjectCommand,
    GetObjectCommand,
    PutObjectCommand,
    FetchHttpHandler
  }
});

app.listen(3000);

const nodeHandler = httpServerHandler({
  port: 3000
});

export default {
  fetch: createWorkerFetchHandler({
    nodeHandler,
    env
  })
};
