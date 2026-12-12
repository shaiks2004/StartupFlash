# Backend API

## Public articles

The read-only public article endpoints are:

- `GET /api/v1/articles`
- `GET /api/v1/articles/:slug`
- `GET /api/v1/categories`
- `GET /api/v1/media/attachments/:attachmentId`
- `GET /api/v1/media/by-path?path=<WordPress uploads path>`
- `GET /api/v1/sitemap.xml`

The listing accepts `page` (default `1`), `limit` (default `10`, maximum `50`), an optional category slug, and an optional case-insensitive substring `search` over titles, excerpts, and article HTML. Published posts and pages are available; drafts and future content are not. Pages must be integers from `1` through `1000`; higher values return HTTP 400. This bounds the maximum listing offset to `49,950` rows at the maximum page size. Requests within the page limit but beyond the available results return an empty article list and the correct pagination totals.

`GET /api/v1/categories` returns `{ data: [...] }` with category IDs, legacy WordPress term IDs, names, slugs, descriptions, and counts of publicly published posts. Categories with no public posts are included with a count of zero.

Article media URLs are returned only when they use HTTPS and their exact hostname is listed in `PUBLIC_MEDIA_HOSTS`. Set it to a comma-separated list of trusted hostnames; include `:PORT` to allow a nonstandard port. No media host is trusted by default.

### Local development and media delivery

1. Keep the existing Neon and Tigris settings in `backend/.env`; never put credentials in the frontend.
2. From `backend/`, run `npm start`. The default local port is `5000`.
3. From `my-react-app/`, run `npm run dev`. Vite proxies `/api/*` and `/sitemap.xml` to the backend port inherited by the frontend process, then `backend/.env` `PORT`, or `5000` when neither is set. Set `VITE_DEV_API_PROXY_TARGET` only if the backend uses another local origin. Leave `VITE_API_BASE_URL` blank for this same-origin proxy.

The media endpoints resolve only Tigris-backed attachment rows with keys under `wordpress/uploads/`, metadata-matched derivatives, and loose inline images marked `uploaded_verified` in the migration manifest. They never accept an arbitrary object key and never upload objects. Credentials are used only by the backend. Responses are image-type checked and include `nosniff`, an ETag, and browser caching headers. Missing/unverified media returns 404. SVG responses are sandboxed by a restrictive content security policy.

The local sitemap contains the published post/page and category routes read from Neon. Existing Vercel and PHP sitemap integrations remain separate deployment paths.

## Testing

Run unit tests with `npm test` from `backend/`. The unit-test preload sets test mode; database configuration and the server entry point skip dotenv loading, and the database pool refuses access even if `DATABASE_URL` is present.

PostgreSQL integration tests are separate: run `npm run test:integration` only when `STARTUPFLASH_TEST_DATABASE_URL` is explicitly supplied. The guard accepts only a loopback address and the database name `startupflash_test` or `startupflash_cms_test`; it rejects remote/Neon hosts, other database names, and URL query options before creating a pool. The integration runner requires the existing 0001 schema, uses a read-only transaction, and does not create, migrate, or seed a database.
