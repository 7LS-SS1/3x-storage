# Mirror preparation audit and validation

Historical preparation evidence follows. For the current isolated release, concurrency fixes, backup drill and Coolify resource status, see [December 8 release record](coolify-mirror-release-2026-12-08.md). Earlier statements that no production configuration was changed describe those earlier checkpoints.

Initial preparation: 2026-12-07, local working tree in `D:\developer\3x-storage`. Initial branch `agent/prefer-hlsjs`; preparation branch `feature/coolify-shared-backend-mirror`. No AGENTS.md was found in the repository or its checked parent directories. Existing dirty files/untracked metadata implementation were retained. Production was subsequently inspected read-only through the authenticated Coolify UI/terminal on December 8 (Asia/Bangkok), as recorded below. No deployment, main push, secret rotation, business-data mutation, queue mutation or volume cleanup was performed.

## Production inventory supplied by the user — 2026-12-08

Initial evidence: pasted read-only `docker ps`, network/volume listings, targeted network-alias inspections and sanitized API connection URL output supplied by the user. Later direct read-only observations are separately recorded below.

- Application PostgreSQL is `8hswaw218guytbyqvtkzcufn:5432`, database `video`, on network `coolify`. This matches the running API's DATABASE_URL host/path. Its resource alias does not contain a deployment timestamp.
- Application Redis is `redis-ffaqwgx8hxlpijelgyjuokoe-20261112T094616`, port 6379, DB 0. It mounts `ffaqwgx8hxlpijelgyjuokoe_redis-data` at `/data`, and joins both `coolify` and `ffaqwgx8hxlpijelgyjuokoe`.
- **Confirmed DNS collision:** `coolify-redis` and application Redis both advertise alias `redis` on `coolify`. Therefore `SHARED_REDIS_URL=redis://redis:6379/0` is not a safe mirror configuration on that shared network. Authentication does not make ambiguous DNS correct.
- The running primary API also has `REDIS_URL=redis://redis:6379/0`. These inspections do not establish which endpoint its existing connection selected or prove an existing outage. Review primary API/worker connectivity as part of an approved alias correction.
- `SHARED_DATABASE_NETWORK=coolify` and `SHARED_REDIS_NETWORK=coolify` match observed membership, but deployment remains blocked until Redis has a verified unique persistent alias. The proposed `3x-storage-shared-redis` alias does **not** yet exist.
- Do not modify Coolify's own Redis/aliases. Preserve the application's Redis volume, password, DB index and all queue keys. Do not use a container IP or timestamped name as a durable workaround.
- Subsequent user output confirms saved raw Compose has no explicit networks; saved rendered Compose attaches all seven services to external networks `ffaqwgx8hxlpijelgyjuokoe` and `coolify`. The old `/artifacts/...` path is inaccessible on the host. No generated file or Coolify record was edited.
- The upstream v4.7.10 `applicationParser` (parser version 3+) unconditionally replaces the predefined destination-network entry with null when `settings.connect_to_docker_network` is enabled. Adding aliases to `coolify` while leaving that setting enabled can lose the alias. Its separate automatic resource UUID network remains attached when the predefined-network setting is disabled. The user subsequently supplied `compose_parsing_version="5"` and `connect_to_docker_network=true`; version 5 enters the reviewed `>=3` parser branch. This closes the parser-selection uncertainty without changing that setting or parser version.
- A second DNS issue must be addressed before adding mirrors: primary admin still targets generic `api` at both build/runtime. Mirror API also advertises `api` on the shared database network. The prepared patch therefore routes primary admin to a primary-private API alias as well as introducing the Redis alias.
- Prepared local primary networking changes and isolated [patch](patches/coolify-primary-shared-network.patch). All seven services explicitly retain `coolify`; Redis advertises `3x-storage-shared-redis` there, API/worker use it, and primary admin/API share a project-scoped `primary_internal` network with `primary-api-internal`. Docker build/runtime API URLs match. This is the necessary compatibility exception to leaving primary Compose unchanged. No production change is applied. The patch must be paired with disabling primary **Connect To Predefined Network** in an approved coordinated release; do not toggle the setting ahead of that release.

Backup recovery, production schema checks, external-provider canaries and the source-level concurrency gates below remain unresolved by this networking evidence.

## Direct read-only production checks — 2026-12-08 Asia/Bangkok

Access: authenticated Coolify v4.7.10 at the user-confirmed `http://168.144.98.132:8000/`, project `3x-storage`, primary resource `ffaqwgx8hxlpijelgyjuokoe`, database resource `8hswaw218guytbyqvtkzcufn`. Server time was `2026-12-07 18:48:09 UTC` during inspection, corresponding to December 8 in Bangkok. Values below are snapshots, not continuous monitoring or authorization to deploy.

### Application, database and queues

- Coolify shows two resources in this environment (primary application and PostgreSQL), both Running. Latest successful deployment is source `687cf3718d3957e7e00503aa35e4ea2e71f00595`. No staging/mirror resource was observed in this environment.
- Docker reports primary admin/API/worker/metadata-worker/Redis and PostgreSQL healthy. Internal admin `/api/health` and API `/api/v1/health/ready` both return HTTP 200. This is not a public-domain HTTPS/browser canary.
- Advanced settings show Auto deploy = Deploy on push (webhooks), managed Compose, and predefined Coolify network connected. A push/setting change must therefore be coordinated; no settings were changed.
- PostgreSQL database `video`: `max_connections=100`, 20 current connections including inspection/background sessions. Admin, API, worker and metadata-worker each have `connection_limit=5` and `pool_timeout=20` in runtime DATABASE_URL. DIRECT_DATABASE_URL has neither parameter. Six app pairs still need capacity/rolling-overlap planning; one low-load snapshot does not certify six-instance capacity.
- All 10 `_prisma_migrations` rows are finished and not rolled back. Sorted migration-name/SHA256 pairs have aggregate MD5 `c61eee7c3ce0e2b632dcca2bce474581`, exactly matching migration files in source commit `687cf371...`. This verifies recorded migration history, not absence of manual schema drift. Queries used `default_transaction_read_only=on` and a 5-second statement timeout.
- Current working-tree migration fingerprint differs (`a080203403b9fdf9b9447184079150ef`). The pre-existing `20260730090000_management_console/migration.sql` has a content difference; three other files differ only in line endings. Those unrelated edits were preserved. Use the isolated source-plus-network-patch release, not the entire dirty working tree.
- Application Redis was queried through its exact current container DNS name from API, avoiding ambiguous `redis`. That timestamped name was used only for this diagnostic. AOF enabled, `appendfsync=everysec`, `maxmemory-policy=noeviction`, `maxmemory=0`, last AOF write/rewrite status `ok`, pending fsync 0, last RDB save status `ok`. Observed memory 1.53 MB, AOF size 20,987,078 bytes, 6 clients/2 blocked clients including inspection. Persistence health is not a Redis backup/restore test.
- Both `bull:google-drive-import` and `bull:media-processing` had zero wait, active, paused, delayed, failed, completed, waiting-children and prioritized entries in this snapshot. Read commands were LLEN/ZCARD/INFO/CONFIG GET; no queue constructors, claims, retry, removal, flush or enqueue was used.
- Metadata jobs: 1 PAUSED and 3 COMPLETED. All 1,172 PENDING tasks belong to the PAUSED job; no RUNNING task appeared. FAILED totals 636 (519 under COMPLETED jobs, 117 under PAUSED), DONE 6,926 and SKIPPED 571. Preserve this paused work; no resume/retry/cleanup was performed. Empty BullMQ does not imply all application work is finished.
- Server root/data filesystem: 309 GB total, 24 GB used, 286 GB available (8% used). RAM: 15,991 MiB total, 13,171 MiB available; no swap. These are point-in-time readings.

### Backup integrity and remaining recovery evidence

- PostgreSQL schedule enabled for `video`, cron `0 20 * * *`, timezone UTC (03:00 next day Bangkok), 27 executions. Latest recorded success ended `2026-12-06 20:01:07 UTC` / `2026-12-07 03:01:07` Bangkok, duration 57 seconds, UI size 434.63 MB. The next scheduled UTC run had not arrived at inspection time; no missed-run conclusion is warranted.
- Schedule is Local only; UI states no validated S3 storage. Missing-backup alert and all displayed local/S3 retention values are 0. Coolify also displayed no notification channel enabled. No backup settings were modified.
- Verified file exists at `/data/coolify/backups/databases/root-team-0/3x-storage-postgres-8hswaw218guytbyqvtkzcufn/pg-dump-video-1796587210-mudi3hhd1k5lejhekjuazlry.dmp`, size 455,738,234 bytes. SHA256: `fce56aff929cf90dfd760963cf67b4bf116d44342b2cfe2da1535fb2c1113d70`.
- `pg_restore --list` reads the archive: CUSTOM format, gzip, dump version 1.16-0, PostgreSQL/pg_dump 17.11, 185 TOC entries. Full `pg_restore --file=/dev/null` decoded the archive with exit 0, without a database connection or SQL execution. This verifies archive readability/decompression; it does **not** prove SQL restore, constraints, identities or recoverability in a new database.
- Application storage-backup UI still has only the two enabled, failed legacy `postgres-data`/`minio-data` schedules. No Redis volume-backup schedule is shown there. That does not rule out an external backup process; independent Redis backup/restore evidence is still required. No legacy definitions were deleted.
- Browser Download backup did not produce a download handle within 60 seconds. Inspection of Chrome's internal download page was denied by browser URL policy; no workaround was attempted. The user subsequently completed the download manually, enabling the isolated restore drill recorded below. No restore into production was performed.

**Gate status:** live resource identity, health, queue snapshot, pool configuration, recorded migration/source alignment and the isolated PostgreSQL restore below are checked. Offsite backup, Redis recovery evidence, Coolify staging render/runtime canary, upload/login concurrency fixes and approved coordinated rollout remain open. No production deploy is recommended by these checks alone.

## Isolated PostgreSQL restore drill — 2026-12-08 Asia/Bangkok

**Result: PASS.** The user-downloaded `pg-dump-video-1796587210-mudi3hhd1k5lejhekjuazlry.dmp` is 455,738,234 bytes and its SHA256 exactly matches the server archive recorded above. The drill used only local Docker Desktop (`npipe:////./pipe/dockerDesktopLinuxEngine`), with network `none`, no published ports, a read-only mount of this exact backup file, and a new dedicated data volume. No application, worker, migration or bootstrap process was started against the restored data.

- Restore target: empty database `mirror_restore_check` in container `3x-mirror-restore-20261208-8aefafd9`; volume `3x-mirror-restore-20261208-8aefafd9-data`.
- Engine: local PostgreSQL **17.10**, image `sha256:dc17045ccfd343b49600570ea734b9c4991cf1c3f3302e67df51e3b402dd55c4`. The source archive was produced by 17.11. This is a verified same-major-version local restore, not a drill on the production server or its exact patch version.
- `pg_restore --exit-on-error --single-transaction -U postgres --dbname=mirror_restore_check /backup/input.dmp` completed with exit **0** in **138.20 seconds**. No `--no-owner`, `--no-acl`, trigger disabling, schema migration, or record rewriting was used. The elapsed time is the restore command only, not end-to-end disaster-recovery RTO.
- Restored **29 tables**, **33 foreign keys**, **0 unvalidated constraints**, and **0 invalid/unready indexes**. The 10 migration rows are finished/not rolled back and retain fingerprint `c61eee7c3ce0e2b632dcca2bce474581`.
- Independently extracted selected fields from archive COPY data and compared sorted per-row SHA256 digests with COPY output from the restored database. All 12 table comparisons pass. These fields cover IDs, public video IDs, ownership, storage keys, video title/description, WordPress mappings, metadata batch/row/change/job/task relationships and states, and migration IDs/names/checksums. Exact field lists and digests are retained in the evidence artifact; this is not a claim that every column was individually hashed.

| Compared table | Rows matching archive |
| --- | ---: |
| User | 2 |
| Video | 4,285 |
| VideoFile | 568,932 |
| UploadSession / UploadPart | 0 / 0 |
| WordPressMetadataSource | 1,433 |
| MetadataImportBatch / MetadataImportRow | 7 / 1,845 |
| MetadataChange | 2,641 |
| MetadataVideoJob / MetadataVideoTask | 4 / 9,305 |
| _prisma_migrations | 10 |

The 1,172 pending metadata tasks still belong to the PAUSED job after restore. They were not resumed. Empty upload tables provide no real in-flight multipart recovery coverage. This is recovery of the December 6 UTC archive, not of changes made since that backup. R2 objects, Redis, public HTTPS, sessions/login behavior and media playback were not restored or exercised by this drill.

The first fixture attempt stopped before restore because its readiness check accepted PostgreSQL's temporary initialization server before the target database existed. The check was corrected to wait on loopback TCP (the final server), and the same identified empty local fixture was verified before retry. Final container state is **exited**, network remains `none`, and no ports are published. Its dedicated volume and the original backup are retained; no volume cleanup occurred.

Evidence: [sanitized restore report](../artifacts/mirror-restore/20261208-8aefafd9.json), containing counts, selected-field digests, isolation and execution results, without record contents or credentials. The one-off verification script and initialization-attempt log are retained under `%TEMP%\3x-mirror-restore-20261208-foqw3dmo`. The PostgreSQL archive restore gate is closed for this tested file; offsite/Redis recovery and the other production gates remain open.

## Audit before changes

| Area / actual source | Verified finding and decision |
| --- | --- |
| Manifests and `pnpm-lock.yaml` | Locked Next 15.5.22, React 19.2.8, Nest 11.1.28, Prisma 6.19.3, BullMQ 5.81.2, ioredis 5.11.1, Throttler 6.5.0, TypeScript 5.9.3, Vitest 3.2.7; pnpm 11.11.0. Docker Node 22.22.0; host validation Node 24.17.0. Ranges in package.json are not the exact installed versions. |
| Dockerfile / Compose files | Targets workspace/build/runtime/admin/api/metadata-worker/worker/migrate. Primary has 7 services and only Redis/worker tmp volumes; standalone PostgreSQL is not in that file. Local development Compose includes PostgreSQL/Redis/MinIO and is not suitable for mirrors. Dockerfile build stage generates Prisma clients; startup is separate from migrations. |
| PrismaService / admin lib/prisma / workers | API and admin each own a pool; media and Drive modules each instantiate a worker pool; metadata worker has one pool. Shared database/schema supports normal concurrent SQL access. Defaults follow PostgreSQL transaction isolation (normally READ COMMITTED); some metadata export operations explicitly use RepeatableRead. No universal optimistic version check exists. |
| Prisma schema/migrations | Unique user email, session token hash, public video ID, storage keys, upload file IDs, `(uploadSessionId,partNumber)`, OAuth state hash, Google connection user, metadata job actor/batch and task identity. No new migration needed. Existing schema includes local uncommitted metadata migrations; production revision must be checked. |
| API startup | Nest validates security/storage/HTTPS variables; CORS exact ADMIN_URL/PLAYER_URL origins; proxy trust one hop. Runtime uses DATABASE_URL; direct URL remains provided because schema references it. |
| Admin startup / proxy | Next standalone rewrites `/backend/*` at build time. Merely changing runtime API_URL does not update those rewrites. Added a build argument retaining primary's default and a mirror-private alias. |
| Sessions/auth/authorization | Sessions, revocations, roles and users live in PostgreSQL; Argon2 password verification. Shared HMAC secrets preserve device and CSRF validation. `__Host-` cookies have Secure/Path=/, no Domain, SameSite Strict. Existing login revokes all other sessions for that account, including on primary; retained to avoid weakening security. Different domain cookies do not mean simultaneous sessions. |
| Login abuse counters | `apps/admin/app/api/auth/login/route.ts` reads then writes failedLoginCount and AuthRateLimit failures. Simultaneous requests can lose increments. This is an existing concurrency weakness, **not fixed by the API Redis limiter**. Requires transactional per-account/rate-key serialization and real concurrent login tests before unrestricted multi-instance production. |
| CSRF | API guard requires exact admin origin, matching cookie/header token and DB HMAC; admin auth requires same origin/fetch-site. No permissive origin or auth changes made. CORS is not authentication. |
| API throttling | Was process-local Nest storage. Now atomic Redis rolling windows with Redis server time, a shared namespace, bounded storage and fail-closed 503. Per-route limits and existing SkipThrottle decorators remain; upload part endpoints/playback already bypass this limiter. Health explicitly bypasses throttling. Do not describe every endpoint as globally rate-limited. |
| Redis clients | Previously API producers retried indefinitely. Now maxRetriesPerRequest=1, no offline queue, 5-second connect/command timeouts; this bounds HTTP failure and readiness queue probes. Worker retry settings remain unchanged. Timed-out commands may have executed; retries must use stable job IDs. |
| BullMQ contracts | Prefix `bull`; `google-drive-import` (`transfer`, `{importId}`, job ID importId, 4 attempts/exponential 5 s); `media-processing` (`transcode-hls`, `{videoId}`, `video-<id>`, API path 3 attempts/exponential 10 s). Completed jobs can be removed and recreated; workers are at-least-once, not exactly-once. Worker completion path enqueues media separately and does not use all producer retry options. |
| Queue/database atomicity | DB writes and Redis enqueue are separate; no transactional outbox. A crash in between may leave DB work without a queue job. Existing retry paths help, but no universal reconciliation scheduler was found. Concurrent terminal-job remove/re-enqueue and duplicate Google file submissions need staging tests; do not claim global business-level deduplication from BullMQ jobId alone. |
| Worker payloads/files | Jobs carry DB IDs, no originating app URL or API-local file path. Worker downloads originals from shared R2 into its own temporary directory and writes deterministic HLS/poster paths. Drive tokens/metadata come from shared DB. Retain one worker to avoid added retry/write contention. |
| Metadata worker | PostgreSQL advisory transaction lock, SKIP LOCKED, 90-second leases, token checks, capped concurrency and persisted frames. Safe atomic claiming; lease expiration may repeat computation, token checks guard final application. No mirror worker added. |
| Local-only state | Legacy MetadataCoverService and MetadataVideoService scan Maps, image/source caches, Next cache and upload UI progress. A scan must remain on one mirror and is lost on API restart; durable metadata-video jobs are separate. No cross-instance local filesystem requirement for standard R2 uploads. |
| Uploads/multipart | UploadSession/UploadPart in PostgreSQL, random file IDs and video-scoped object keys, direct presigned R2 parts. Sequential resume/complete and duplicate completed requests are supported. **Existing same-session concurrent complete/abort is not fully fenced**: a request reading COMPLETING can also continue; abort/expiry can race complete and final video state. A sequential integration test is not a proof for that race. |
| Concurrent metadata edits/deletion | Transactions protect many multirow changes; normal title/description updates are last-writer-wins. Multiple domains do not create isolated copies. Deletion/storage operations have shared effects and DB/R2 cannot form one transaction. Race/deletion canaries must use fixture records only. |
| Google OAuth | PKCE/state/usedAt claim in PostgreSQL, encrypted verifier/refresh token, same client/encryption key required by shared worker. Callback is domain-specific; token state does not encode a portable redirect URI. OAuth must return to originating mirror; SameSite cookie behavior requires browser verification. |
| Media / existing embeds | API signs original/HLS/poster URLs with shared secret; edge verifies signature/expiry and currently one exact PLAYER_ORIGIN. Player TTL max 900 seconds. Allowed-domain records and global allowAllDomains setting live in DB. Canonical PLAYER_URL avoids changing embeds or edge config. Direct `/embed` on a mirror domain is not guaranteed playable with the old Worker. |
| Health and schedules | API readiness DB+Redis queues+HeadBucket; admin readiness config+DB; metadata heartbeat probes DB; worker health checks Redis only (not proof of job progress). Metadata processor polling/cache trimming run only in primary metadata-worker. No new scheduler introduced. |

## Architecture decisions and remaining blockers

1. Primary Compose was retained byte-for-byte during the December 7 preparation. The December 8 confirmed DNS collisions justify a focused primary networking patch, preserving all unrelated pre-existing edits. Mirror services still reuse Docker targets/security/tmpfs/logging/ports/restarts. `INTERNAL_API_URL` defaults to old `http://api:4000` for other builds; primary and mirror now specify distinct private API aliases.
2. Give the mirror a private `mirror-api-internal` alias solely on its project network. Both services need DB access; only API gets the Redis network and R2 private keys. Generic shared `api` aliases are never used for mirror routing. Coolify's generated topology still needs live verification.
3. Shared Redis and unchanged queue namespace preserve worker compatibility. Distributed limiter changes source for all updated APIs, not production automatically. An old primary's counters remain independent until an approved rollout.
4. Canonical player domain is the initial supported choice. R2 CORS, DNS/TLS, Google callback/key restrictions, stable backend aliases, backup recovery and actual production schema/version are unresolved infrastructure gates.
5. Unrestricted simultaneous writes against the same upload and concurrent login lockout are known code-level gates, not hidden behind successful Compose validation. Resolving those safely needs a focused state-machine/transaction change and mixed-version deployment plan; no destructive migration or broad rewrite was performed here.

## Files in this preparation

| File | Change |
| --- | --- |
| `docker-compose.mirror.yml` | Two-service mirror, shared backend URLs/external networks, isolated API alias, no volumes/migrations/bootstrap. |
| `docker-compose.coolify.yml` | December 8: explicit shared-network membership, unique Redis alias and primary-private API routing; requires coordinated Coolify setting change before deployment. |
| `docs/patches/coolify-primary-shared-network.patch` | Isolated primary Compose + Dockerfile build-argument change; `git apply --check` and application passed in a temporary copy of recorded production source commit `687cf3718d3957e7e00503aa35e4ea2e71f00595`. Does not include unrelated mirror rate-limiter or metadata changes. |
| `scripts/check-primary-mirror-network.cjs` | Native Compose validation (removes only Coolify's exclude_from_hc extension in a temporary file); checks network/URL/volume contracts and optional before/after comparison of every other field. |
| `scripts/check-primary-mirror-dns.cjs` | Local Docker HTTP/DNS stubs reproduce duplicate api/redis aliases and verify unique endpoint routing; creates/removes only labelled fixture containers/networks, with no volumes or host ports. |
| `.env.mirror.example` | Placeholder-only shared/domain-specific/upload/Google settings. |
| `Dockerfile` | One configurable internal API build URL; primary default retained. File was already dirty before task. |
| `apps/api/src/app.module.ts` | Bind Redis throttler storage; retain existing uncommitted metadata providers. |
| `apps/api/src/shared-throttler.ts` | Atomic rolling-window Redis throttler, expiry, shared keys, fail-closed behavior and connection cleanup. |
| `apps/api/src/redis-connection.ts` | HTTP producer finite retry/connect/command failure; worker factory untouched. |
| `apps/api/src/health.controller.ts` | Exempt health from limiter so outages can be diagnosed. |
| `apps/api/src/mirror.integration.test.ts` | Two real isolated Prisma clients and Redis clients, mock object storage/provider processor; no production env fallback. |
| `scripts/check-mirror-compose.cjs` | Render/validate two project configurations and enforce service/network/security boundaries; no resources created. |
| `scripts/check-mirror-runtime.cjs` | Explicit local-fixture HTTP/Docker checks for login, roles, private DNS, metadata, CSRF/CORS, stop/start isolation and unchanged users/migrations. Refuses remote Docker contexts and non-fixture databases. |
| `docs/coolify-mirror-deployment.md` | Environment mapping, read-only inventory, Coolify steps, approved networking alternative, backups, sizing, canary and rollback. |
| `docs/coolify-mirror-audit.md` | Audit, test evidence and explicit remaining gates. |

No commit/push/merge is performed. Proposed commit message: `feat(deploy): prepare shared-backend Coolify mirrors with isolated routing and Redis throttling`. Because Dockerfile/app.module.ts already contain unrelated work, review hunks and stage explicit paths; do not `git add .`. A runnable release also needs the existing metadata implementation reviewed/released, not accidentally discarded.

## Required scenario matrix

“Local” below is not a production/browser result. The new fixture suite uses a real local PostgreSQL 17 database and Redis 7.4 DB 15; R2 operations and the queue processor are mocked. Additional HTTP tests run two full Docker admin/API pairs against those fixtures. Real external providers, TLS and the actual Coolify proxy still require staging checks.

| # | Scenario | Evidence / remaining action |
| --- | --- | --- |
| 1 | Same database | Local two-client read/write test passes. Verify live database/schema/host identities before deployment. |
| 2 | Existing user authenticates | Same fixture account successfully logs in via HTTP on both Docker app pairs; session cookie security attributes and existing cross-login revocation verified. Browser/HTTPS canary still required. |
| 3 | Roles/permissions | Local session guard reads STAFF role; real HTTP STAFF request to user administration returns 403, ADMIN accesses fixture metadata. Browser canary required. |
| 4 | Shared video visibility | Local same publicId/owner from two clients passes. |
| 5 | Metadata consistency | Local cross-client title update passes; concurrent edits remain last-writer-wins. |
| 6 | Mirror upload | Local seeded upload session/part and completion with mock storage passes; browser initiation and real test-bucket upload pending. |
| 7 | Multipart consistency | Sequential cross-client recording/completion/idempotent repeat passes; same-session complete/abort race remains a release gate. |
| 8 | Mirror Drive import | Real BullMQ producer -> shared queue-name worker with stub processor passes. Actual Drive download/encryption/R2 completion by production-equivalent worker pending. |
| 9 | Metadata not duplicated | Real PostgreSQL concurrent claim test grants one lease to one task. Full crash/lease-expiry media processing staging test pending. |
| 10 | Existing media URLs | No IDs/URLs/signing contract changed; existing playback/player/edge unit tests pass. Existing deployed embeds not requested/read live. |
| 11 | Signed URLs/domains | Existing edge/API signing/domain tests pass; actual CDN/R2/player domain canary pending. |
| 12 | CSRF/CORS | Real shared session CSRF rejection for wrong origin passes; Docker HTTP missing-CSRF write returns 403 and untrusted Origin is rejected without an allowed-origin header. Browser preflight/real proxy still pending. |
| 13 | Rate limiting | Real Redis concurrent clients accept exactly 5/12, block survives client recreation, expiry resets budget; old primary upgrade and login counter race still gated. |
| 14 | Redis failure | Disconnected limiter returns 503; readiness failure path tested, API retries bounded by source config. Network partition/recovery staging pending. |
| 15 | PostgreSQL failure | Readiness exception maps to 503 in test; startup explicitly connects Prisma. Real network outage/recovery staging pending. |
| 16 | Mirror restart isolation | Docker fixture B admin/API stopped and restarted while A health and authenticated metadata remained available; B session persists. Actual Coolify canary pending. |
| 17 | No mirror migrations | Compose structural check passes; local Docker restart AND forced container recreation preserve exact `_prisma_migrations` history/checksums/timestamps. Live deployment comparison pending. |
| 18 | No bootstrap | Compose structural check excludes bootstrap; local Docker restart/recreation preserves user count. Live audit comparison pending. |
| 19 | Concurrent writes | Real two-client atomic increment test preserves 20 updates and owner. Not a universal race proof; upload/login/last-writer-wins limitations above. |
| 20 | Mirror unavailable | Stopped Docker fixture B leaves A healthy and authenticated reads working. Shared backend remains a common dependency; actual server/proxy canary pending. |

## Reproduce local checks safely

First `node scripts/check-mirror-compose.cjs` and `docker compose --env-file .env.mirror.example -f docker-compose.mirror.yml config --quiet`. These are configuration-only. Do not use the example file to start production.

Use a disposable local PostgreSQL fixture named **mirror_test** on **127.0.0.1:15439** and Redis on **127.0.0.1:16389**, DB **15**, with fixture-only credentials. Apply repository migrations only to that explicitly isolated database. The new suite rejects other host/port/database values, does not load `.env` and performs no resets/flushes/truncation. It leaves fixture records for inspection. Run once per fresh fixture DB (the metadata claiming test assumes no unrelated pending tasks).

```powershell
$env:MIRROR_TEST_DATABASE_URL='postgresql://mirror_test:FIXTURE_PASSWORD@127.0.0.1:15439/mirror_test'
$env:MIRROR_TEST_REDIS_URL='redis://:FIXTURE_PASSWORD@127.0.0.1:16389/15'
Set-Location D:\developer\3x-storage\apps\api
node node_modules/vitest/vitest.mjs run src/mirror.integration.test.ts
```

Existing integration suites are opt-in and some contain TRUNCATE cleanup; they were not enabled. Do not point them at production. Standard `pnpm test` runs safe defaults. Host pnpm initially attempted an automatic dependency refresh and aborted due to no TTY; running with `pnpm_config_verify_deps_before_run=false` uses installed dependencies without modifying the lockfile/node_modules. Frozen-lockfile Docker build is the independent dependency/install check.

## Validation results

- `docker compose --env-file .env.mirror.example -f docker-compose.mirror.yml config --quiet`: passed.
- `node scripts/check-mirror-compose.cjs`: passed for two independently named projects.
- Existing `pnpm test`: **196 passed, 38 skipped**. The skipped opt-in integration coverage is not counted as passed.
- New isolated `mirror.integration.test.ts`: **7 passed** using PostgreSQL 17 and Redis 7.4; no production endpoints or data.
- `pnpm lint` and `pnpm typecheck`: passed. Repository lint is TypeScript/schema validation, not a separate ESLint policy. API typecheck was repeated after adding the new test file and passed.
- `pnpm build`: shared/player/database/API/worker build and edge Wrangler dry-run passed; admin compilation/type checking/static generation passed, but Windows standalone packaging failed with **EPERM creating symlinks** in `.next/standalone`. Windows permissions were not changed and the failure is not counted as a pass.
- `docker compose --env-file .env.mirror.example -f docker-compose.mirror.yml build api admin`: **passed**, including frozen-lockfile install, Linux Next standalone packaging, Prisma generation and both final images. API image `sha256:449eac76148f224ba7af7fa53ee29f21f935be0cc7509daba1ff5fab0dfa4ca7`; admin image `sha256:c71ecf34c6bb94b2aae770a7e1e24ecf5d74561ade576f2a1d4f686d4f70cfec`. Local image IDs are not deployed revision evidence.
- Primary Compose SHA256 at task start and after **December 7** preparation: `D6C2C381835D711170ED576B7FD20FC6CBE5BC842DA3D48684B0311A2826E3D8` (identical then). December 8's reviewed network patch intentionally changes this file; the earlier hash is historical baseline evidence.
- `git diff --check` on modified tracked source files passed. No commit/push/deploy was performed.

`node scripts/check-mirror-runtime.cjs --local-fixtures-only`: **passed** with two full Docker app pairs. Verified private alias resolves exclusively to the matching API, HTTP password login, secure cookie attributes, STAFF restrictions, metadata consistency, CSRF/CORS rejection, unavailable-mirror isolation, restart and forced container recreation with persistent sessions and unchanged user counts/migration history. This is HTTP testing with manually forwarded cookies, not a real-browser HTTPS/OAuth test.

The local storage stub must have both `mirror-test-storage` and `mirror-fixture.mirror-test-storage` aliases because the R2 client uses virtual-hosted bucket addressing. Its health initially returned 503 with the missing bucket alias, then 200 after the **test-only** alias was corrected; no application security or production topology was changed.

Runtime fixtures use Compose projects `3x-mirror-runtime-a` and `3x-mirror-runtime-b`, loopback admin ports 13039/13040, external local network `3x-mirror-test-backend-20261207`, PostgreSQL alias `mirror-test-postgres`, Redis alias `mirror-test-redis`, and local HTTP storage endpoint `http://mirror-test-storage:9000`. Temporary fixture env/override files live outside the repository under `%TEMP%\3x-mirror-runtime`; they contain fixture credentials only. The runtime script must never be repurposed with production project names, env files or remote Docker contexts.

After validation, only the seven containers created for these fixtures were stopped. No Docker volume was deleted. The pre-existing tracked admin tsbuildinfo was restored from the task-start snapshot after build/typecheck. Existing unrelated workspace changes remain intact.

**Readiness:** repository preparation, documented local checks and the isolated PostgreSQL archive restore above are delivered; unrestricted production multi-instance acceptance is **not certified**. The upload/login concurrency gates, actual production schema/network/alias compatibility, offsite/Redis recovery evidence, R2 CORS, Google provider/browser flow and approved rollout remain outstanding. No production approval is requested until those prerequisites are concrete and verified.

### December 8 network-patch checks

- `node scripts/check-primary-mirror-network.cjs --baseline <task snapshot>`: passed. After excluding only intended networks/internal URL/build-argument differences, the complete rendered primary configuration equals the pre-patch version, including all images, mounts/volumes, credentials placeholders, worker settings, dependencies and migration/bootstrap commands.
- `node scripts/check-mirror-compose.cjs`: passed again.
- `node scripts/check-primary-mirror-dns.cjs`: passed. Six local HTTP stub containers on three isolated fixture networks prove primary admin selects primary API, mirror admin selects mirror API, and both API fixtures select application Redis's unique alias despite competing generic aliases. This does not test Redis protocol, application code, Coolify's full parser, or production routing. Fixture resources are cleaned up without volume operations.
- Isolated patch applied successfully to a full temporary archive of recorded image/source SHA `687cf3718d3957e7e00503aa35e4ea2e71f00595`, without unrelated workspace changes. Its patched primary Compose matches the proposed repository Compose. Patch SHA256: `9DF0FE7DE30D548E689EFEE9B888EA198759E0CB24B0FCCE25258CF718025350`. Check it again against the selected release checkout if that revision changes.
- Full local Linux Docker build of primary `api` and `admin` from that isolated source plus patch: **passed**. Native Compose validation removed only Coolify's `exclude_from_hc` extension in a temporary copy and used placeholder environment values. Frozen-lockfile installation, application compilation, Next standalone packaging and Prisma client generation completed. This build does not connect to production or execute database migrations.
- Local image IDs: API `sha256:66a987c2ec682b27823d04ef0b1d7e48eb74d54bf1ce27b832eb14141c52c420`; admin `sha256:e57d0d37642b6bc5ef9c0e5553dc51becea7c3e5fc0c09193e97f318edd35bd5`. Their commands remain `node dist/main.js` and `node server.js`, respectively.
- Reading the built admin's `.next/routes-manifest.json` in a disposable container with `--network none`: **passed**. The serialized `/backend/:path*` destination is exactly `http://primary-api-internal:4000/api/v1/:path*`. The inspection container was removed automatically.
- Full application runtime checks recorded above predate the primary network patch. A Coolify staging render with parser version 5 and the proposed setting OFF, plus application routing/queue checks, remain pre-production gates. Local image builds and Docker DNS fixtures are not production deployment evidence.

Parser evidence: [Coolify v4.7.10 bootstrap/helpers/parsers.php](https://github.com/coollabsio/coolify/blob/v4.7.10/bootstrap/helpers/parsers.php), `applicationParser` network collection and predefined-network handling. Source review, not execution of its database-mutating `parse()` method on production.
