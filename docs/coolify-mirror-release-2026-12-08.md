# Shared backend mirror release — December 8, 2026

This release is isolated in `codex/shared-backend-mirror-release`, based on the actual deployed source `687cf3718d3957e7e00503aa35e4ea2e71f00595`. It excludes unrelated changes in the original working tree and newer undeployed main commits. The historical audit describes earlier preparation; this file records the current release.

## Implementation

- Mirror Compose runs only admin and API. PostgreSQL, Redis DB 0, R2 and the media Worker remain shared. No mirror migrations, bootstrap, worker or data volume.
- Primary receives a unique shared Redis alias and a private admin-to-API alias. Pair its Compose revision with predefined-network attachment OFF; retain its resource UUID, Redis volume and worker count.
- API rate limits share an atomic Redis rolling window. HTTP producer failures are bounded; workers retain their original retry behavior.
- Password login uses an account-scoped PostgreSQL advisory transaction lock. Failure counters and successful session revocation/creation commit together. The existing global single-session policy is preserved.
- Multipart part writes, completion, abort and expiry use a transaction-scoped upload lock. Busy requests return retryable 503; terminal conflicts remain 409. R2 calls have bounded timeouts. Completion can recover an already stored object after database rollback without changing video/file IDs or object keys. Queue insertion follows the database commit and retains the existing stable job ID/retry model; this is not a distributed transaction or outbox.
- Frozen-lockfile installation remains mandatory. Build-script execution disables pnpm's automatic dependency reinstallation after that install.
- Schema and all ten migration files are unchanged from the deployed commit.

## Verified locally

- API regression: 115 passed, 48 skipped; admin regression: 32 passed, 4 skipped. Opt-in suites are not counted as passes.
- Worker/shared/player/edge regression: another 51 passed (198 standard tests total).
- Explicit isolated PostgreSQL 17 / Redis 7.4 tests: shared backend suite 7 passed, upload concurrency 4 passed, login concurrency 4 passed.
- Updated concurrency suites passed again after retryable-busy behavior and deterministic expiry-clock correction. Both application typechecks pass.
- Full repository `pnpm lint` passed (TypeScript checks and Prisma schema validation). Its first invocation required the repository's `.env` file, so the successful rerun used a temporary fixture-only `.env`, removed afterward. No production credentials were used.
- Mirror scope/network checks and primary network checks pass.
- API image built successfully: `sha256:0d498a0684e712357e2030313a3ebff9ca20f9a97b7bfcb81477c82bcd851fbd`; both isolated API containers become healthy.
- Pausing the isolated Redis returns readiness 503 in 5,123 ms and a throttled request 503 in 5,158 ms. Stopping isolated PostgreSQL returns readiness 503 in 177 ms. Both recover after dependencies resume, without restarting the API or restoring data.
- Full Linux API and both admin image variants built successfully. The primary admin image embeds `primary-api-internal`; the mirror admin image embeds `mirror-api-internal`. Their Next rewrite manifests were inspected.
- Two real Docker application pairs passed HTTP acceptance for login, existing roles, global session revocation, shared metadata, CSRF/CORS rejection, private DNS, mirror stop/restart and forced recreation. Primary stayed healthy while the mirror was unavailable; users, sessions and migration history survived mirror recreation. These checks used isolated fixtures, not production users.

Tests use only the loopback `mirror_test` fixture on ports 15439/16389. No production records were created for tests.

## Recovery evidence

The PostgreSQL archive was downloaded and fully restored into an isolated PostgreSQL 17 fixture. The archive SHA256 is `fce56aff929cf90dfd760963cf67b4bf116d44342b2cfe2da1535fb2c1113d70`. Restore took 138.20 seconds; 29 tables, 33 foreign keys and selected identity-field digests across 12 tables passed. The fixture is stopped; the archive and volume are retained. See the historical audit for scope and counts. Recurring encrypted offsite backups are still an operational follow-up.

Redis was snapshotted with BGSAVE through its authenticated application connection, without stopping or flushing production. Saved at `/data/coolify/backups/redis/3x-mirror-20261208/dump.rdb`, 323 bytes, SHA256 `cb712f5f7162cf2da7fb85f0e4131a78f264e5c61db6913186f2f86119651b55`. `redis-check-rdb` passed and an isolated, network-disabled Redis 7.4.12 loaded both BullMQ metadata keys. The third key was an expiring key that had expired by the restore check. No pending jobs were in this snapshot. Both restore containers are stopped and retained. This is a local server snapshot, not a recurring offsite Redis backup.

## Coolify preparation

- Primary: `ffaqwgx8hxlpijelgyjuokoe`, PostgreSQL: `8hswaw218guytbyqvtkzcufn`.
- Mirror: `nsou2ythudbgkxbh73eovou9`, named `3x-storage-mirror-sokgunpai`; cloned settings without volume data. Manual deployments only, predefined-network attachment OFF. It is deployed and internally healthy; public DNS/TLS acceptance is pending.
- Mirror admin domain / APP_URL / ADMIN_URL: `https://sokgunpai.com`, internal admin port 3000. API is routed through `/backend` to its private alias.
- Canonical PLAYER_URL remains `https://3x-storage.168.144.98.132.sslip.io`; MEDIA_URL remains `https://video-storage-edge.teddystar888.workers.dev`.
- Shared network variables are `coolify`; Redis URL is `redis://3x-storage-shared-redis:6379/0`. This alias requires the primary rollout before starting the mirror.
- Mirror Google callback: `https://sokgunpai.com/backend/google-drive/callback`. Provider allowlist/real OAuth acceptance is not yet verified.
- All five required Google credential/project/encryption settings are empty in the cloned production environment. The existing Google import feature is therefore not configured; mirroring does not create credentials. No OAuth connection was claimed as working.
- DNS lookup currently returns NXDOMAIN and Coolify reports DNS mismatch. User was asked to point the apex A record to `168.144.98.132`. Cloudflare CORS is user-managed as explicitly requested.

Release commit `944b967ea17483e6f4a3a733d6dc4dc1b8329067` was pushed to the isolated branch and the remote SHA verified. Main was not changed. The mirror points to that branch and `/docker-compose.mirror.yml`; its scheduled backup count is zero.

Coolify v4.7.10 successfully rendered both definitions on the undeployed draft resource with predefined-network attachment OFF. The primary definition retained all seven services, unique Redis alias, primary-private API alias and UUID-scoped volumes. It was then replaced with the mirror definition: only admin/API, private `mirror-api-internal` on the default network, external database/queue networks, resource network and Traefik route for `sokgunpai.com` to admin:3000; no workers or volumes. No primary record was parsed/modified for this check.

Production preflight at approximately 03:06 Bangkok: 2 users, 4,285 videos, zero upload sessions, ten completed migrations with zero incomplete entries; metadata jobs remain one PAUSED and three COMPLETED. Both BullMQ queues have zero jobs across all inspected states; API readiness returns 200 for database, Redis, both queues and storage.

An existing HLS media canary authorized successfully (HTTP 201), but the unchanged Cloudflare Media Worker returned HTTP 403 when the signed manifest was requested with the canonical player origin. This occurred before any primary deployment. Two ordinary expiring playback-session records were created by these authorization probes; no video/file/ownership metadata or counters were changed. This evidence does not certify current playback and is not a mirror regression. Cloudflare configuration was not changed.

## Rollout controls and current checkpoint

Image/runtime validation and actual primary generated Compose inspection passed. Immediately before rollout, queues and uploads were empty, the metadata job remained paused, and primary readiness passed. The primary's optional `BOOTSTRAP_SYSTEM_EMAIL` trigger was cleared and read back as empty, so redeployment does not reset the existing SYSTEM password or revoke sessions. Authentication secrets and the account remain unchanged.

Primary was changed to manual deployments, branch `codex/shared-backend-mirror-release`, pinned SHA `944b967ea17483e6f4a3a733d6dc4dc1b8329067`, with predefined-network attachment OFF. Its rendered Compose retains the exact existing Redis volume `ffaqwgx8hxlpijelgyjuokoe_redis-data` and worker temporary volume. Deployment `hwwtzxwnrt577eb8dumk5sbg` ran from approximately 03:26 to 03:32 Bangkok on December 8 and completed successfully. The previous containers stayed healthy during build; container replacement took approximately 24 seconds until admin startup (not a measured zero-downtime rollout).

The preflight identity report is retained on the server at `/data/coolify/backups/redis/3x-mirror-20261208/preflight.json`, alongside `postflight.json`. They compare equal in every recorded field after sorting task-status groups: two accounts (including password hashes and roles), 4,285 video IDs/public IDs/owners, 568,932 files, 43 authentication sessions including token hashes/revocation state, 15 bootstrap audit rows, zero uploads and unchanged metadata task counts. No sensitive record contents are printed in these reports.

Primary postflight: all five long-running services healthy; exactly one worker and one metadata worker. Migration and bootstrap containers exited 0; logs say no pending migrations and SYSTEM bootstrap skipped. Ten completed migrations remain. Redis is mounted to the original volume and authenticated queue reads through `3x-storage-shared-redis` pass; both BullMQ queues remain empty. Admin resolves `primary-api-internal` to its own API at `172.21.0.2`. Direct/internal rewritten and public HTTPS admin/API readiness all return 200, with database, Redis, R2 and queues ready. The same existing media canary still authorizes with 201 and returns the pre-existing Worker 403; this additional probe creates one ordinary expiring playback session only.

Mirror deployment `muaqa2tgqeewcgahw1qrnzdv` ran from approximately 03:34 to 03:39 Bangkok from the same pinned SHA; Coolify reports Success and Running. Its build has only non-secret infrastructure/metadata build arguments plus the private API URL. Exactly two containers run, both healthy, with no persistent data mounts, new Docker volumes or published host ports. No mirror migration/bootstrap/worker containers exist.

Mirror postflight: admin resolves its private API to `172.23.0.2`, matching that API's private network address. Admin health, direct API readiness and Next `/backend/health/ready` all return 200; PostgreSQL, Redis, R2 and both queues are ready. Production primary readiness remains 200 after mirror startup, and primary private DNS still resolves to its own `172.21.0.2`. The shared worker authenticates to Redis and returns PONG. Shared runtime database, Redis, authentication/signing and R2 configuration compares equal without printing credentials. Coolify injects resource-level variables beyond the Compose service list, so both admin containers also inherit some existing unused resource variables; Compose-only variable scoping is not a guarantee of runtime isolation.

`mirror-postflight.json` matches every recorded preflight identity/count field, including accounts/password hashes/roles, video IDs/owners, authentication sessions/revocation state, files and metadata tasks. Migrations remain ten completed/zero incomplete; bootstrap audit count remains 15. Both shared BullMQ queues remain empty. PostgreSQL reports database `video`, max_connections 100 and 14 connections at this quiet snapshot; this is not a load/capacity benchmark.

The server proxy recognizes Host `sokgunpai.com` on HTTP and returns 302 to its HTTPS URL. Public DNS still returns NXDOMAIN from 1.1.1.1; public HTTPS, browser login/upload, real Google import and authorized-media playback are not certified. No certificate validation was bypassed. The user must finish DNS and their planned Cloudflare configuration before those checks can pass. Existing Google credentials are empty, and the Media Worker 403 predates this rollout.

The seven local application/backend/storage fixture containers were stopped after verification, retaining their data volumes and images. Unrelated WordPress containers were left running. Production applications remain running.

Both Coolify applications remain pinned to application commit `944b967...` with manual deployments. A subsequent documentation-only commit on the release branch does not change their pinned runtime source. Main and the original dirty workspace implementation were not deployed or merged.

Keep externally dependent upload/OAuth checks explicitly pending until DNS/TLS/CORS/provider configuration is ready. Rollback must stop mirror traffic first and pair the prior primary revision with its former network setting; keep bootstrap disabled to preserve accounts/sessions, and never restore a database/Redis snapshot over new writes or remove shared volumes. Redis still belongs to the primary lifecycle, so future primary redeploys can briefly affect all mirrors; this design is not high availability.
