
import { httpServerHandler } from "cloudflare:node";
import { GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { FetchHttpHandler } from "@smithy/fetch-http-handler";

process.env.STARTUPFLASH_WORKER = "true";

// Dynamically load the CommonJS application after setting the Worker flag.
const workerAppModule = await import("../worker-app.js");
const tigrisMediaModule = await import("../services/tigris-media.core.js");

const {
  createHyperdriveDatabase,
  createWorkerApp
} = workerAppModule.default ?? workerAppModule;
const { createTigrisMediaClient } = tigrisMediaModule.default ?? tigrisMediaModule;

class TestClient {
  async connect() {}

  async query(text, values = []) {
    if (text.includes("INSERT INTO newsletter_subscriptions")) {
      return {
        rowCount: values[0] === "existing@example.test" ? 0 : 1,
        rows: values[0] === "existing@example.test" ? [] : [{ id: "test-id" }]
      };
    }

    if (text.includes("INSERT INTO featured_submissions")) {
      return { rowCount: 1, rows: [] };
    }

    if (text.includes("WITH filtered_articles")) {
      return { rowCount: 1, rows: [{ total: "0", id: null }] };
    }

    if (text.includes("FROM categories AS c")) {
      return { rowCount: 0, rows: [] };
    }

    if (text.includes("FROM media")) {
      if (values[0] === "4344") {
        return {
          rowCount: 1,
          rows: [{
            id: "media-4344",
            legacy_wp_attachment_id: "4344",
            original_relative_path: "2026/12/19422.webp",
            storage_provider: "tigris",
            storage_key: "wordpress/uploads/2026/12/19422.webp",
            mime_type: "image/webp",
            file_size_bytes: "12"
          }]
        };
      }
      return { rowCount: 0, rows: [] };
    }

    if (text.includes("SELECT 1")) {
      return { rowCount: 1, rows: [{ "?column?": 1 }] };
    }

    if (text.includes("FROM articles")) {
      return { rowCount: 0, rows: [] };
    }

    throw new Error("Unexpected test query");
  }

  async end() {}
}

const database = createHyperdriveDatabase(
  "postgresql://test:test@127.0.0.1:5432/test",
  { Client: TestClient }
);

const MOCK_WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46,
  0x04, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50
]);

const testTigrisEnv = {
  CORS_ORIGIN: "https://startupflash.in",
  TIGRIS_BUCKET_NAME: "startupflash-media",
  TIGRIS_ENDPOINT: "https://t3.storage.dev",
  TIGRIS_REGION: "auto",
  TIGRIS_ACCESS_KEY_ID: "test-access-key",
  TIGRIS_SECRET_ACCESS_KEY: "test-secret-key"
};

const tigrisRequestHandler = new FetchHttpHandler({
  requestTimeout: 15000,
  async customFetch(request) {
    const url = new URL(request.url);
    const authorization = request.headers.get("authorization") || "";
    if (!authorization.startsWith("AWS4-HMAC-SHA256 ")) {
      return new Response("Missing signature", { status: 403 });
    }
    if (url.pathname !== "/startupflash-media/wordpress/uploads/2026/12/19422.webp") {
      return new Response(null, { status: 404 });
    }
    const headers = {
      "content-type": "image/webp",
      "content-length": String(MOCK_WEBP_BYTES.byteLength),
      etag: '"mock-webp-etag"'
    };
    if (request.method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }
    if (request.method === "GET") {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(MOCK_WEBP_BYTES);
          controller.close();
        }
      });
      return new Response(stream, { status: 200, headers });
    }
    return new Response(null, { status: 405 });
  }
});

const app = createWorkerApp({
  env: testTigrisEnv,
  database,
  manifest: {
    uploaded: [{
      source_type: "attachment",
      attachment_id: 4344,
      relative_path: "2026/12/19422.webp",
      key: "wordpress/uploads/2026/12/19422.webp",
      status: "uploaded_verified"
    }]
  },
  s3: {
    S3Client,
    HeadObjectCommand,
    GetObjectCommand,
    FetchHttpHandler
  },
  requestHandler: tigrisRequestHandler,
  logger: { error() {} },
  fetchImpl: async () => new Response(null, { status: 204 })
});

app.get("/__test/s3-client-init", (_req, res) => {
  const connection = createTigrisMediaClient(testTigrisEnv, {
    S3Client,
    FetchHttpHandler
  });
  res.json({
    bucket: connection.bucket,
    runtime: connection.client.config.runtime
  });
});

app.listen(3000);

export default httpServerHandler({ port: 3000 });
