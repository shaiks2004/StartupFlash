
import { httpServerHandler } from "cloudflare:node";

process.env.STARTUPFLASH_WORKER = "true";

// Dynamically load the CommonJS application after setting the Worker flag.
const workerAppModule = await import("../worker-app.js");

const {
  createHyperdriveDatabase,
  createWorkerApp
} = workerAppModule.default ?? workerAppModule;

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

const app = createWorkerApp({
  env: { CORS_ORIGIN: "https://startupflash.in" },
  database,
  manifest: { uploaded: [] },
  logger: { error() {} },
  fetchImpl: async () => new Response(null, { status: 204 })
});

app.listen(3000);

export default httpServerHandler({ port: 3000 });
