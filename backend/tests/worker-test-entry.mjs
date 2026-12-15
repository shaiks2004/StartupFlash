
import { httpServerHandler } from "cloudflare:node";
import { GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { FetchHttpHandler } from "@smithy/fetch-http-handler";

process.env.STARTUPFLASH_WORKER = "true";

// Dynamically load the CommonJS application after setting the Worker flag.
const workerAppModule = await import("../worker-app.js");
const tigrisMediaModule = await import("../services/tigris-media.core.js");
const mediaCacheModule = await import("../services/media-cache.js");

const {
  createHyperdriveDatabase,
  createWorkerApp
} = workerAppModule.default ?? workerAppModule;
const { createTigrisMediaClient } = tigrisMediaModule.default ?? tigrisMediaModule;
const {
  createWorkerFetchHandler,
  invalidateMediaCacheEntry
} = mediaCacheModule.default ?? mediaCacheModule;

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

    if (text.includes("FROM media_variants AS mv")) {
      counters.dbMediaQueries += 1;
      const [attachmentId, width, format] = values;
      if (attachmentId === "3879" && width === 320 && format === "webp") {
        return {
          rowCount: 1,
          rows: [{
            media_id: "media-3879",
            source_type: "attachment",
            original_relative_path: "2026/05/ChatGPT-Image-May-3-2026-06_18_22-PM.png",
            width: 320,
            height: 213,
            format: "webp",
            variant_storage_key: "derived/attachments/3879/v1/320w.webp",
            variant_mime_type: "image/webp",
            variant_file_size_bytes: String(MOCK_WEBP_BYTES.byteLength),
            variant_version: "v1",
            legacy_wp_attachment_id: "3879",
            original_storage_key: "wordpress/uploads/2026/05/ChatGPT-Image-May-3-2026-06_18_22-PM.png"
          }]
        };
      }
      return { rowCount: 0, rows: [] };
    }

    if (text.includes("FROM media")) {
      counters.dbMediaQueries += 1;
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
            file_size_bytes: String(mockState.bytes.byteLength)
          }]
        };
      }
      if (values[0] === "3879") {
        return {
          rowCount: 1,
          rows: [{
            id: "media-3879",
            legacy_wp_attachment_id: "3879",
            original_relative_path: "2026/05/ChatGPT-Image-May-3-2026-06_18_22-PM.png",
            storage_provider: "tigris",
            storage_key: "wordpress/uploads/2026/05/ChatGPT-Image-May-3-2026-06_18_22-PM.png",
            mime_type: "image/png",
            file_size_bytes: String(MOCK_PNG_BYTES.byteLength)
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

const MOCK_WEBP_V2_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46,
  0x06, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50,
  0x01, 0x02
]);

const MOCK_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47,
  0x0d, 0x0a, 0x1a, 0x0a
]);

const counters = {
  dbMediaQueries: 0,
  s3Head: 0,
  s3Get: 0
};

const mockState = {
  bytes: MOCK_WEBP_BYTES,
  etag: '"mock-webp-etag"',
  failNext3879: false
};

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
    if (request.method === "HEAD") counters.s3Head += 1;
    if (request.method === "GET") counters.s3Get += 1;

    const url = new URL(request.url);
    const authorization = request.headers.get("authorization") || "";
    if (!authorization.startsWith("AWS4-HMAC-SHA256 ")) {
      return new Response("Missing signature", { status: 403 });
    }

    let payload;
    let contentType;
    let etag;
    if (url.pathname === "/startupflash-media/wordpress/uploads/2026/12/19422.webp") {
      payload = mockState.bytes;
      contentType = "image/webp";
      etag = mockState.etag;
    } else if (url.pathname === "/startupflash-media/derived/attachments/3879/v1/320w.webp") {
      payload = MOCK_WEBP_BYTES;
      contentType = "image/webp";
      etag = '"mock-3879-320w-webp"';
    } else if (url.pathname === "/startupflash-media/wordpress/uploads/2026/05/ChatGPT-Image-May-3-2026-06_18_22-PM.png") {
      if (mockState.failNext3879) {
        mockState.failNext3879 = false;
        return new Response(null, { status: 403 });
      }
      payload = MOCK_PNG_BYTES;
      contentType = "image/png";
      etag = '"mock-3879-etag"';
    } else {
      return new Response(null, { status: 404 });
    }

    if (request.headers.get("if-none-match") === etag) {
      return new Response(null, { status: 304, headers: { etag } });
    }

    const rangeHeader = request.headers.get("range");
    if (rangeHeader && request.method === "GET") {
      const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
      if (match) {
        const start = Number(match[1]);
        const end = Number(match[2]);
        const slice = payload.slice(start, end + 1);
        return new Response(slice, {
          status: 206,
          headers: {
            "content-type": contentType,
            "content-length": String(slice.byteLength),
            "content-range": `bytes ${start}-${end}/${payload.byteLength}`,
            etag
          }
        });
      }
    }

    const headers = {
      "content-type": contentType,
      "content-length": String(payload.byteLength),
      etag
    };
    if (request.method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }
    if (request.method === "GET") {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(payload);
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
    uploaded: [
      {
        source_type: "attachment",
        attachment_id: 4344,
        relative_path: "2026/12/19422.webp",
        key: "wordpress/uploads/2026/12/19422.webp",
        status: "uploaded_verified"
      },
      {
        source_type: "attachment",
        attachment_id: 3879,
        relative_path: "2026/05/ChatGPT-Image-May-3-2026-06_18_22-PM.png",
        key: "wordpress/uploads/2026/05/ChatGPT-Image-May-3-2026-06_18_22-PM.png",
        status: "uploaded_verified"
      }
    ]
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

app.get("/__test/metrics", (_req, res) => {
  res.json(counters);
});

app.post("/__test/reset-metrics", (_req, res) => {
  counters.dbMediaQueries = 0;
  counters.s3Head = 0;
  counters.s3Get = 0;
  res.json({ ok: true });
});

app.post("/__test/fail-next-3879", (_req, res) => {
  mockState.failNext3879 = true;
  res.json({ ok: true });
});

app.post("/__test/replace-4344", async (req, res) => {
  mockState.bytes = MOCK_WEBP_V2_BYTES;
  mockState.etag = '"mock-webp-etag-v2"';
  const targetUrl = new URL("/api/v1/media/attachments/4344", `${req.protocol}://${req.get("host") || "127.0.0.1"}`);
  const deleted = await invalidateMediaCacheEntry(caches.default, targetUrl.toString());
  res.json({ ok: true, deleted });
});

app.listen(3000);

const nodeHandler = httpServerHandler({ port: 3000 });

export default {
  fetch: createWorkerFetchHandler({
    nodeHandler,
    env: testTigrisEnv
  })
};
