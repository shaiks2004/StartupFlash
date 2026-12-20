# StartupFlash Tigris Media Storage & Backup Runbook

## 1. Bucket & Prefix Organization

- **Storage Provider:** Tigris S3-compatible object storage
- **Endpoint:** `https://t3.storage.dev`
- **Region:** `auto`
- **Bucket:** `startupflash-media`

### Unified Prefix Policy (Zero-Downtime Compatibility)

| Prefix | Status | Contents | Public URL Pattern | Notes |
|---|---|---|---|---|
| `wordpress/uploads/` & `wordpress/inline/` | **Active (Immutable Legacy)** | Migrated WordPress attachments (`367`) & loose inline assets (`3`) | `/api/v1/media/attachments/:id`, `/api/v1/media/by-path?path=...` | Must **not** be renamed/moved in place without a separate approved manifest + DB relocation migration. |
| `cms/uploads/` | **Active (Legacy Phase 2 Uploads)** | Initial CMS assets uploaded before prefix unification (`4` objects in `2026/12/`) | `/api/v1/media/assets/:assetId` | Retained cleanly in place with zero moves or duplicates; resolved identically alongside `media/cms/uploads/`. |
| `media/cms/uploads/` | **Active (Default New CMS Uploads)** | All new CMS uploads (`media/cms/uploads/YYYY/MM/<uuid>.<ext>`) | `/api/v1/media/assets/:assetId` | Enforced by `CMS_UPLOAD_KEY_PREFIX` in `backend/services/tigris-media.core.js`. |
| `media/wordpress/` | **Reserved Unified Target** | Target namespace if WordPress objects are ever formally migrated in a future change | Preserved `/api/v1/media/attachments/:id` & `/by-path` | Only populate via an explicit dual-key manifest + Neon update plan; never rename live keys directly. |
| `media/backups/` | **Backup Snapshot Prefix** | Point-in-time non-destructive archive copies (`wordpress/`, `cms/`, `full/`) | Not publicly served (`media.repository.js` denies non-delivery prefixes) | Isolated from public media endpoints. |

---

## 2. Prefix Compatibility Guarantees

- **WordPress media (`wordpress/*`)** continues to use `FIND_MEDIA_BY_ATTACHMENT_ID_SQL`, `FIND_MEDIA_BY_RELATIVE_PATH_SQL`, and `tigris_upload_manifest.json` verification unchanged.
- **CMS media (`media/cms/uploads/*` and `cms/uploads/*`)** resolves by UUID (`media.id`) via `GET /api/v1/media/assets/:assetId`.
- `media/backups/` objects are **never** queryable or deliverable through `/api/v1/media/attachments/:id`, `/api/v1/media/assets/:assetId`, or `/api/v1/media/by-path`.

---

## 3. Non-Destructive Backup Procedures

All commands below read from production prefixes without modifying, moving, or deleting source objects. Configure S3 credentials via local shell environment variables (never commit credentials to Git).

Required environment variables:
- `AWS_ACCESS_KEY_ID` (Tigris access key)
- `AWS_SECRET_ACCESS_KEY` (Tigris secret key)
- `AWS_ENDPOINT_URL_S3=https://t3.storage.dev`
- `AWS_REGION=auto`

### A. Backup WordPress Media Only

- **To off-site local/external encrypted archive:**
  ```bash
  aws s3 sync s3://startupflash-media/wordpress/ ./backups/tigris/wordpress-$(date -u +%F)/ --endpoint-url https://t3.storage.dev
  ```
- **Or in-bucket snapshot under `media/backups/` (read-copy only):**
  ```bash
  aws s3 sync s3://startupflash-media/wordpress/ s3://startupflash-media/media/backups/wordpress/$(date -u +%F)/ --endpoint-url https://t3.storage.dev
  ```

### B. Backup CMS Media Only (Covers Both `media/cms/` and Legacy `cms/`)

- **To off-site local/external archive:**
  ```bash
  STAMP=$(date -u +%F)
  aws s3 sync s3://startupflash-media/media/cms/ "./backups/tigris/cms-$STAMP/media-cms/" --endpoint-url https://t3.storage.dev
  aws s3 sync s3://startupflash-media/cms/ "./backups/tigris/cms-$STAMP/legacy-cms/" --endpoint-url https://t3.storage.dev
  ```
- **Or in-bucket snapshot under `media/backups/cms/`:**
  ```bash
  STAMP=$(date -u +%F)
  aws s3 sync s3://startupflash-media/media/cms/ "s3://startupflash-media/media/backups/cms/$STAMP/media-cms/" --endpoint-url https://t3.storage.dev
  aws s3 sync s3://startupflash-media/cms/ "s3://startupflash-media/media/backups/cms/$STAMP/legacy-cms/" --endpoint-url https://t3.storage.dev
  ```

### C. Backup Complete Production Media Bucket (Excluding Existing Backups)

```bash
STAMP=$(date -u +%F)
aws s3 sync s3://startupflash-media/ "./backups/tigris/full-$STAMP/" \
  --exclude "media/backups/*" \
  --endpoint-url https://t3.storage.dev
```

For in-bucket full snapshot:

```bash
STAMP=$(date -u +%F)
aws s3 sync s3://startupflash-media/ "s3://startupflash-media/media/backups/full/$STAMP/" \
  --exclude "media/backups/*" \
  --endpoint-url https://t3.storage.dev
```

### D. Companion Database Metadata Snapshot

Always pair every media backup with a read-only Neon schema + media/article metadata snapshot (`pg_dump` using a read-only or pooled connection string) so `media.id`, `storage_key`, `mime_type`, `file_size_bytes`, and `articles.featured_media_id` stay recoverable together:

```bash
pg_dump --no-owner --no-acl -t media -t media_variants -t articles -t article_media "$DATABASE_URL" > "./backups/neon/media-metadata-$(date -u +%F).sql"
```
