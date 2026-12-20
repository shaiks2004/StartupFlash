
import { httpServerHandler } from "cloudflare:node";
import { GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { FetchHttpHandler } from "@smithy/fetch-http-handler";

process.env.STARTUPFLASH_WORKER = "true";

// Dynamically load the CommonJS application after setting the Worker flag.
const workerAppModule = await import("../worker-app.js");
const tigrisMediaModule = await import("../services/tigris-media.core.js");
const mediaCacheModule = await import("../services/media-cache.js");
const authCryptoModule = await import("../services/auth-crypto.js");

const {
  createHyperdriveDatabase,
  createWorkerApp
} = workerAppModule.default ?? workerAppModule;
const { createTigrisMediaClient } = tigrisMediaModule.default ?? tigrisMediaModule;
const {
  createWorkerFetchHandler,
  invalidateMediaCacheEntry
} = mediaCacheModule.default ?? mediaCacheModule;
const { toBase64Url } = authCryptoModule.default ?? authCryptoModule;

class TestClient {
  async connect() {}

  async query(text, values = []) {
    if (text === "BEGIN" || text === "COMMIT" || text === "ROLLBACK") {
      return { rowCount: 0, rows: [] };
    }

    if (text.includes("FROM auth_rate_limits")) {
      return { rowCount: 0, rows: [] };
    }

    if (text.includes("INSERT INTO auth_rate_limits") && String(values[0] || "").startsWith("ai_")) {
      return { rowCount: 1, rows: [{ attempts: 1 }] };
    }

    if (text.includes("INSERT INTO ai_usage_logs")) {
      return { rowCount: 1, rows: [] };
    }

    if (text.includes("FROM articles") && text.includes("lower(slug) = lower($1)")) {
      return { rowCount: 0, rows: [] };
    }

    if (text.includes("WHERE a.slug = $1") && text.includes("a.status = 'publish'")) {
      if (values[0] === "worker-ai-origin-story") {
        return {
          rowCount: 1,
          rows: [{
            id: "77777777-7777-4777-8777-777777777771",
            title: "Worker AI Origin Story",
            slug: "worker-ai-origin-story",
            published_at: "2026-12-10T00:00:00.000Z",
            category_slugs: ["ai-deeptech"],
            tag_slugs: ["ai"]
          }]
        };
      }
      return { rowCount: 0, rows: [] };
    }

    if (text.includes("WITH target AS") && text.includes("ON ae.embedding_provider = $2")) {
      return {
        rowCount: 1,
        rows: [{
          id: "77777777-7777-4777-8777-777777777772",
          legacy_wp_id: null,
          title: "Cloudflare Edge AI Inference Adoption",
          slug: "cloudflare-edge-ai-inference",
          excerpt: "How startups deploy inference at the edge.",
          published_at: "2026-12-09T00:00:00.000Z",
          modified_at: "2026-12-09T00:00:00.000Z",
          cosine_similarity: 0.91,
          author: { id: "22222222-2222-4222-8222-222222222222", displayName: "Worker Guest Author", slug: "worker-guest-author" },
          categories: [{ id: "88888888-8888-4888-8888-888888888881", name: "AI & DeepTech", slug: "ai-deeptech" }],
          tag_slugs: ["ai"],
          featured_image: null
        }]
      };
    }

    if (text.includes("WHERE a.id <> $1") && text.includes("a.status = 'publish'")) {
      return {
        rowCount: 2,
        rows: [
          {
            id: "77777777-7777-4777-8777-777777777773",
            legacy_wp_id: null,
            title: "Fintech Infrastructure Funding Roundup",
            slug: "fintech-infra-funding-roundup",
            excerpt: "Payments startups attract growth capital.",
            published_at: "2026-12-08T00:00:00.000Z",
            modified_at: "2026-12-08T00:00:00.000Z",
            cosine_similarity: null,
            author: { id: "22222222-2222-4222-8222-222222222222", displayName: "Worker Guest Author", slug: "worker-guest-author" },
            categories: [{ id: "88888888-8888-4888-8888-888888888882", name: "Fintech", slug: "fintech" }],
            tag_slugs: ["fintech"],
            featured_image: null
          },
          {
            id: "77777777-7777-4777-8777-777777777774",
            legacy_wp_id: null,
            title: "Enterprise SaaS Profitability Trends",
            slug: "enterprise-saas-profitability",
            excerpt: "SaaS founders focus on net dollar retention.",
            published_at: "2026-12-07T00:00:00.000Z",
            modified_at: "2026-12-07T00:00:00.000Z",
            cosine_similarity: null,
            author: { id: "22222222-2222-4222-8222-222222222222", displayName: "Worker Guest Author", slug: "worker-guest-author" },
            categories: [{ id: "88888888-8888-4888-8888-888888888883", name: "SaaS", slug: "saas" }],
            tag_slugs: ["saas"],
            featured_image: null
          }
        ]
      };
    }

    if (text.includes("DELETE FROM auth_rate_limits") || text.includes("INSERT INTO auth_rate_limits")
      || text.includes("INSERT INTO audit_logs") || text.includes("UPDATE users SET last_login_at")
      || text.includes("UPDATE user_sessions\nSET last_seen_at")) {
      return { rowCount: 1, rows: [] };
    }

    if (text.includes("FROM users AS u") && text.includes("WHERE u.supabase_user_id = $1")) {
      if (values[0] === "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa") {
        return {
          rowCount: 1,
          rows: [{
            id: "11111111-1111-4111-8111-111111111111",
            email: "guest@startupflash.in",
            display_name: "Worker Guest Author",
            is_active: true,
            deactivated_at: null,
            last_login_at: null,
            supabase_user_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            auth_provider: "supabase",
            supabase_sync_status: "synced",
            author_id: "22222222-2222-4222-8222-222222222222",
            author_slug: "worker-guest-author",
            author_display_name: "Worker Guest Author",
            author_contributor_type: "guest",
            roles: ["guest_author"],
            permissions: ["articles.read.own", "articles.create", "articles.update.own", "media.manage.own"]
          }]
        };
      }
      return { rowCount: 0, rows: [] };
    }

    if (text.includes("FROM users AS u") && text.includes("WHERE lower(u.email) = lower($1)")) {
      return { rowCount: 0, rows: [] };
    }

    if (text.includes("INSERT INTO user_sessions")) {
      const [
        id, userId, tokenHash, csrfTokenHash, expiresAt, _ip, _ua,
        authProvider, supabaseSid, refreshEnc, accessEnc, accessExp
      ] = values;
      workerAuthState.sessions.set(tokenHash, {
        session_id: id,
        id: "11111111-1111-4111-8111-111111111111",
        user_id: userId,
        csrf_token_hash: csrfTokenHash,
        expires_at: expiresAt,
        revoked_at: null,
        session_auth_provider: authProvider || "supabase",
        auth_provider: authProvider || "supabase",
        supabase_user_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        supabase_session_id: supabaseSid || null,
        supabase_refresh_token_enc: refreshEnc || null,
        supabase_access_token_enc: accessEnc || null,
        access_token_expires_at: accessExp || null,
        token_generation: 1,
        refresh_lease_id: null,
        refresh_lease_until: null,
        email: "guest@startupflash.in",
        display_name: "Worker Guest Author",
        is_active: true,
        deactivated_at: null,
        last_login_at: null,
        author_id: "22222222-2222-4222-8222-222222222222",
        author_slug: "worker-guest-author",
        author_display_name: "Worker Guest Author",
        author_contributor_type: "guest",
        roles: ["guest_author"],
        permissions: ["articles.read.own", "articles.create", "articles.update.own", "media.manage.own"]
      });
      return { rowCount: 1, rows: [{ id, expires_at: expiresAt, token_generation: 1 }] };
    }

    if (text.includes("FROM user_sessions AS s") && text.includes("WHERE s.token_hash = $1")) {
      const sess = workerAuthState.sessions.get(values[0]);
      return sess ? { rowCount: 1, rows: [sess] } : { rowCount: 0, rows: [] };
    }

    if (text.includes("FROM user_sessions AS s") && text.includes("FOR UPDATE OF s")) {
      const sess = [...workerAuthState.sessions.values()].find((s) => s.session_id === values[0]);
      if (!sess) return { rowCount: 0, rows: [] };
      return {
        rowCount: 1,
        rows: [{
          ...sess,
          id: sess.session_id,
          session_not_expired: true,
          access_still_fresh: false,
          lease_active: false
        }]
      };
    }

    if (text.includes("UPDATE user_sessions") && text.includes("refresh_lease_id = $2")) {
      const sess = [...workerAuthState.sessions.values()].find((s) => s.session_id === values[0]);
      if (!sess) return { rowCount: 0, rows: [] };
      sess.refresh_lease_id = values[1];
      sess.refresh_lease_until = new Date(Date.now() + 15000).toISOString();
      return { rowCount: 1, rows: [] };
    }

    if (text.includes("token_generation = token_generation + 1")) {
      const [sessionId, refreshEnc, accessEnc, accessExp, supabaseSid, leaseId, expectedGen] = values;
      const sess = [...workerAuthState.sessions.values()].find((s) => s.session_id === sessionId);
      if (!sess
        || sess.revoked_at
        || sess.supabase_session_id !== supabaseSid
        || sess.refresh_lease_id !== leaseId
        || Number(sess.token_generation) !== Number(expectedGen)) {
        return { rowCount: 0, rows: [] };
      }
      sess.supabase_refresh_token_enc = refreshEnc;
      sess.supabase_access_token_enc = accessEnc;
      sess.access_token_expires_at = accessExp;
      sess.token_generation += 1;
      sess.refresh_lease_id = null;
      sess.refresh_lease_until = null;
      return { rowCount: 1, rows: [{ id: sess.session_id, token_generation: sess.token_generation }] };
    }

    if (text.includes("UPDATE user_sessions") && text.includes("WHERE token_hash = $1")) {
      const sess = workerAuthState.sessions.get(values[0]);
      if (!sess || sess.revoked_at) return { rowCount: 0, rows: [] };
      sess.revoked_at = new Date().toISOString();
      sess.supabase_refresh_token_enc = null;
      sess.supabase_access_token_enc = null;
      return { rowCount: 1, rows: [{ id: sess.session_id, user_id: sess.user_id }] };
    }

    if (text.includes("FROM articles AS a") && text.includes("WHERE a.id = $1")) {
      if (values[0] === "44444444-4444-4444-8444-444444444444") {
        return {
          rowCount: 1,
          rows: [{
            id: "44444444-4444-4444-8444-444444444444",
            title: "Other Writer Article",
            author_id: "99999999-9999-4999-8999-999999999999",
            owner_user_id: "99999999-9999-4999-8999-999999999991"
          }]
        };
      }
      return { rowCount: 0, rows: [] };
    }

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
      if (values[0] === "55555555-5555-4555-8555-555555555551") {
        return {
          rowCount: 1,
          rows: [{
            id: "55555555-5555-4555-8555-555555555551",
            original_relative_path: "2026/12/55555555-5555-4555-8555-555555555551.png",
            storage_provider: "tigris",
            storage_key: "cms/uploads/2026/12/55555555-5555-4555-8555-555555555551.png",
            mime_type: "image/png",
            file_size_bytes: String(MOCK_PNG_BYTES.byteLength)
          }]
        };
      }
      if (values[0] === "55555555-5555-4555-8555-555555555552") {
        return {
          rowCount: 1,
          rows: [{
            id: "55555555-5555-4555-8555-555555555552",
            original_relative_path: "2026/12/55555555-5555-4555-8555-555555555552.jpg",
            storage_provider: "tigris",
            storage_key: "media/cms/uploads/2026/12/55555555-5555-4555-8555-555555555552.jpg",
            mime_type: "image/jpeg",
            file_size_bytes: String(MOCK_JPEG_BYTES.byteLength)
          }]
        };
      }
      if (values[0] === "55555555-5555-4555-8555-555555555553") {
        return {
          rowCount: 1,
          rows: [{
            id: "55555555-5555-4555-8555-555555555553",
            original_relative_path: "2026/12/snap.png",
            storage_provider: "tigris",
            storage_key: "media/backups/cms/2026-12-20/snap.png",
            mime_type: "image/png",
            file_size_bytes: String(MOCK_PNG_BYTES.byteLength)
          }]
        };
      }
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

const MOCK_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0,
  0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01
]);

const counters = {
  dbMediaQueries: 0,
  s3Head: 0,
  s3Get: 0,
  jwksFetches: 0
};

const mockState = {
  bytes: MOCK_WEBP_BYTES,
  etag: '"mock-webp-etag"',
  failNext3879: false
};

const workerAuthState = {
  sessions: new Map(),
  refreshTokens: new Map(),
  keyPairPromise: null
};

async function getWorkerEs256Pair() {
  if (!workerAuthState.keyPairPromise) {
    workerAuthState.keyPairPromise = (async () => {
      const kid = `worker-es256-${crypto.randomUUID()}`;
      const pair = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"]
      );
      const pub = await crypto.subtle.exportKey("jwk", pair.publicKey);
      return {
        kid,
        privateKey: pair.privateKey,
        publicJwk: {
          ...pub,
          kid,
          alg: "ES256",
          use: "sig",
          key_ops: ["verify"],
          ext: true
        }
      };
    })();
  }
  return workerAuthState.keyPairPromise;
}

async function signWorkerEs256Jwt({ sub, email, sessionId }) {
  const kp = await getWorkerEs256Pair();
  const nowSec = Math.floor(Date.now() / 1000);
  const encJson = (obj) => toBase64Url(new TextEncoder().encode(JSON.stringify(obj)));
  const input = `${encJson({ alg: "ES256", typ: "JWT", kid: kp.kid })}.${encJson({
    iss: "https://tjbsjybtpcbduwevgjlq.supabase.co/auth/v1",
    aud: "authenticated",
    sub,
    session_id: sessionId,
    email,
    role: "authenticated",
    iat: nowSec,
    exp: nowSec + 3600
  })}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      kp.privateKey,
      new TextEncoder().encode(input)
    )
  );
  return `${input}.${toBase64Url(sig)}`;
}

async function mockWorkerFetch(url, init = {}) {
  const targetUrl = String(url);
  if (targetUrl === "https://tjbsjybtpcbduwevgjlq.supabase.co/auth/v1/.well-known/jwks.json") {
    counters.jwksFetches += 1;
    const kp = await getWorkerEs256Pair();
    return new Response(JSON.stringify({ keys: [kp.publicJwk] }), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=600" }
    });
  }
  if (targetUrl === "https://tjbsjybtpcbduwevgjlq.supabase.co/auth/v1/token?grant_type=password") {
    const body = JSON.parse(init.body || "{}");
    if (body.email !== "guest@startupflash.in" || body.password !== "WorkerAuthPass!2026") {
      return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
    }
    const sid = crypto.randomUUID();
    const rt = `wrt_${crypto.randomUUID()}`;
    workerAuthState.refreshTokens.set(rt, { sub: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: body.email, sessionId: sid });
    const jwt = await signWorkerEs256Jwt({
      sub: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      email: body.email,
      sessionId: sid
    });
    return new Response(JSON.stringify({
      access_token: jwt,
      refresh_token: rt,
      user: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: body.email }
    }), { status: 200 });
  }
  if (targetUrl === "https://tjbsjybtpcbduwevgjlq.supabase.co/auth/v1/token?grant_type=refresh_token") {
    const body = JSON.parse(init.body || "{}");
    const rec = workerAuthState.refreshTokens.get(body.refresh_token);
    if (!rec) return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
    workerAuthState.refreshTokens.delete(body.refresh_token);
    const nextRt = `wrt_${crypto.randomUUID()}`;
    workerAuthState.refreshTokens.set(nextRt, rec);
    const jwt = await signWorkerEs256Jwt(rec);
    return new Response(JSON.stringify({
      access_token: jwt,
      refresh_token: nextRt,
      user: { id: rec.sub, email: rec.email }
    }), { status: 200 });
  }
  if (targetUrl.startsWith("https://tjbsjybtpcbduwevgjlq.supabase.co/auth/v1/logout")) {
    return new Response(null, { status: 204 });
  }
  if (targetUrl === "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent") {
    return new Response(JSON.stringify({
      modelVersion: "gemini-3.5-flash-lite",
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [{
            text: JSON.stringify({
              suggestedSlug: "worker-ai-origin-story-brief",
              explanation: "Concise worker-verified Gemini slug."
            })
          }]
        }
      }],
      usageMetadata: { promptTokenCount: 85, candidatesTokenCount: 22 }
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  return new Response(null, { status: 204 });
}

const testTigrisEnv = {
  CORS_ORIGIN: "https://startupflash.in",
  TIGRIS_BUCKET_NAME: "startupflash-media",
  TIGRIS_ENDPOINT: "https://t3.storage.dev",
  TIGRIS_REGION: "auto",
  TIGRIS_ACCESS_KEY_ID: "test-access-key",
  TIGRIS_SECRET_ACCESS_KEY: "test-secret-key",
  SUPABASE_URL: "https://tjbsjybtpcbduwevgjlq.supabase.co",
  SUPABASE_ANON_KEY: "worker-test-anon-key",
  SUPABASE_SECRET_KEY: "worker-test-secret-key",
  AUTH_TOKEN_ENCRYPTION_KEY: "worker-test-aes-gcm-encryption-key-32-chars!",
  AUTH_CSRF_SECRET: "worker-test-csrf-hmac-secret-key-32-chars!!",
  GEMINI_API_KEY: "worker-test-gemini-key",
  GEMINI_TEXT_MODEL: "gemini-3.5-flash-lite",
  GEMINI_EMBEDDING_MODEL: "gemini-embedding-001"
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
    } else if (url.pathname === "/startupflash-media/cms/uploads/2026/12/55555555-5555-4555-8555-555555555551.png") {
      payload = MOCK_PNG_BYTES;
      contentType = "image/png";
      etag = '"mock-cms-legacy-png"';
    } else if (url.pathname === "/startupflash-media/media/cms/uploads/2026/12/55555555-5555-4555-8555-555555555552.jpg") {
      payload = MOCK_JPEG_BYTES;
      contentType = "image/jpeg";
      etag = '"mock-cms-unified-jpg"';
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
  fetchImpl: mockWorkerFetch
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
  counters.jwksFetches = 0;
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
