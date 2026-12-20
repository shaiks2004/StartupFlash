# StartupFlash AI — Google Gemini Free Tier Architecture & Operations Guide

## 1. Architecture Overview

StartupFlash AI integrates directly into the existing Express 5 (`backend/worker-app.js` / `backend/server.js`), Cloudflare Workers (`workerd`), Neon PostgreSQL (`Hyperdrive`), and React 18 CMS architecture using **Google Gemini Developer API (Free Tier only)**:

- **Gemini Integration (`backend/services/gemini.client.js`):**
  - Worker-native `fetch` client calling Google Gemini REST endpoints with `x-goog-api-key` authentication (never query-string keys, never called from React):
    - `POST /v1beta/models/{model}:generateContent` (`systemInstruction` + `generationConfig.responseMimeType = "application/json"` + `responseJsonSchema`) for structured editorial Copilot tasks.
    - `POST /v1beta/models/{model}:embedContent` (`outputDimensionality: 1536`, `taskType: "RETRIEVAL_DOCUMENT"`) for semantic article embeddings, followed by unit **L2 normalization** (`l2NormalizeVector`) because truncated `1536`-dimensional `gemini-embedding-001` Matryoshka vectors are not auto-normalized by the API.
  - Zero fallback to OpenAI or any paid provider.
- **Database Migrations (`0008` + `0009`):**
  - `0008_ai_editorial_and_embeddings.sql`: enables `pgvector`, creates `article_embeddings` (`vector(1536)` + HNSW cosine index `vector_cosine_ops` + lock-token fencing) and `ai_usage_logs`.
  - `0009_ai_gemini_provider_identity.sql`: strictly additive provider isolation adding `embedding_provider` (`'openai'` default for preserved historical rows, `'google_gemini'` for Gemini) and `ai_usage_logs.provider`, plus unique index `article_embeddings_article_provider_model_unique`.
  - Every vector lookup filters strictly on `(embedding_provider, embedding_model, embedding_dimensions)` so OpenAI and Gemini vectors never mix.
- **Editorial Copilot (`/api/v1/cms/ai/*`):**
  - Authenticated CMS endpoints enforcing session auth, CSRF, exact `Origin` validation, article ownership/RBAC checks, `<untrusted_article_content>` prompt fencing, strict JSON schema validation, and conservative per-user (`12/min`) and per-IP (`24/min`) rate limits via `auth_rate_limits`.
- **Contextual Recommendations (`GET /api/v1/articles/:slug/related`):**
  - Public read-only endpoint making zero Gemini calls per page view; filters strictly to published posts, combines `pgvector` cosine distance with category/tag/title/freshness scoring + diversity re-ranking, and degrades gracefully to SQL `metadata_fallback` when embeddings/extensions are unavailable.

---

## 2. Environment Variables & Cloudflare Secrets

| Variable | Secret? | Default / Verified Value | Purpose |
|---|---|---|---|
| `GEMINI_API_KEY` | **Yes (Secret)** | `npx wrangler secret put GEMINI_API_KEY` | Google AI Studio Free Tier key |
| `GEMINI_TEXT_MODEL` | No | `gemini-3.5-flash-lite` | Active free-tier structured JSON generation model |
| `GEMINI_EMBEDDING_MODEL` | No | `gemini-embedding-001` | Active free-tier MRL embedding model (`1536d`) |
| `GEMINI_EMBEDDING_DIMENSIONS` | No | `1536` | Must match `vector(1536)` schema column |
| `GEMINI_API_BASE_URL` | No | `https://generativelanguage.googleapis.com/v1beta` | HTTPS Gemini Developer API base URL |
| `GEMINI_TIMEOUT_MS` | No | `15000` | Per-request timeout (ms) |
| `AI_RATE_LIMIT_USER_PER_MINUTE` | No | `12` | Conservative free-tier per-user limit |
| `AI_RATE_LIMIT_IP_PER_MINUTE` | No | `24` | Conservative free-tier per-IP limit |

Never enable Cloud Billing for paid usage if operating strictly under the free-tier mandate, and never commit `GEMINI_API_KEY` or `.env`.

---

## 3. Free-Tier Restrictions & Data Privacy Limitations

1. **Free usage is NOT unlimited:** Gemini Developer API Free Tier enforces project-wide Requests Per Minute (RPM), Tokens Per Minute (TPM), and daily Requests Per Day (RPD — resetting at midnight Pacific Time). Exact active caps are governed per project in Google AI Studio.
2. **Quota Exhaustion Handling:** Exceeding RPM/TPM/RPD returns HTTP `429`. StartupFlash AI never burns extra RPM retrying `429` errors; it immediately returns HTTP `503 ai_quota_exhausted` with a bounded `Retry-After` header, and the batch backfill script stops early (`stoppedEarlyReason: "free_tier_quota_exhausted"`) while preserving completed articles.
3. **Data Privacy Trade-Off (Google Free Tier Terms):** Under Google's Gemini API Free Tier terms (when Cloud Billing is disabled), prompts and responses submitted through Google AI Studio may be logged/reviewed by Google to improve Google products. Avoid submitting confidential/unpublished embargoed material, secrets, PII, or credentials into AI Copilot prompts.
4. **Non-AI Workflows Unaffected:** Article creation, editing, saving, media uploads, editorial review, and public article rendering remain 100% functional if `GEMINI_API_KEY` is missing or quota is exhausted.

---

## 4. Database Migration & Backfill Commands

1. Apply migrations `0008` and `0009` cleanly when authorized:
   ```powershell
   cd backend; npm run db:migrate; npm run db:verify
   ```
2. Backfill published corpus using Gemini (`--dry-run` first, conservative `1000ms` spacing):
   ```powershell
   cd backend
   node scripts/backfill-embeddings.js --dry-run --limit=50
   node scripts/backfill-embeddings.js --limit=15 --delay-ms=1000
   node scripts/backfill-embeddings.js --retry-failed --limit=15
   ```
3. Optional live API smoke test (explicit opt-in only):
   ```powershell
   cd backend
   $env:GEMINI_LIVE_SMOKE="true"
   node scripts/ai-smoke-test.js
   ```
