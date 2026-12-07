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
- Explicit isolated PostgreSQL 17 / Redis 7.4 tests: shared backend suite 7 passed, upload concurrency 4 passed, login concurrency 4 passed.
- Updated concurrency suites passed again after retryable-busy behavior and deterministic expiry-clock correction. Both application typechecks pass.
- Mirror scope/network checks and primary network checks pass.
- Full Linux image builds and refreshed HTTP runtime acceptance: pending at this checkpoint.

Tests use only the loopback `mirror_test` fixture on ports 15439/16389. No production records were created for tests.

## Recovery evidence

The PostgreSQL archive was downloaded and fully restored into an isolated PostgreSQL 17 fixture. The archive SHA256 is `fce56aff929cf90dfd760963cf67b4bf116d44342b2cfe2da1535fb2c1113d70`. Restore took 138.20 seconds; 29 tables, 33 foreign keys and selected identity-field digests across 12 tables passed. The fixture is stopped; the archive and volume are retained. See the historical audit for scope and counts. Recurring encrypted offsite backups are still an operational follow-up.

Redis was snapshotted with BGSAVE through its authenticated application connection, without stopping or flushing production. Saved at `/data/coolify/backups/redis/3x-mirror-20261208/dump.rdb`, 323 bytes, SHA256 `cb712f5f7162cf2da7fb85f0e4131a78f264e5c61db6913186f2f86119651b55`. `redis-check-rdb` passed and an isolated, network-disabled Redis 7.4.12 loaded both BullMQ metadata keys. The third key was an expiring key that had expired by the restore check. No pending jobs were in this snapshot. Both restore containers are stopped and retained. This is a local server snapshot, not a recurring offsite Redis backup.

## Coolify preparation

- Primary: `ffaqwgx8hxlpijelgyjuokoe`, PostgreSQL: `8hswaw218guytbyqvtkzcufn`.
- Draft mirror: `nsou2ythudbgkxbh73eovou9`, named `3x-storage-mirror-sokgunpai`; cloned settings without volume data. Manual deployments only, predefined-network attachment OFF. It has not been deployed at this checkpoint.
- Mirror admin domain / APP_URL / ADMIN_URL: `https://sokgunpai.com`, internal admin port 3000. API is routed through `/backend` to its private alias.
- Canonical PLAYER_URL remains `https://3x-storage.168.144.98.132.sslip.io`; MEDIA_URL remains `https://video-storage-edge.teddystar888.workers.dev`.
- Shared network variables are `coolify`; Redis URL is `redis://3x-storage-shared-redis:6379/0`. This alias requires the primary rollout before starting the mirror.
- Mirror Google callback: `https://sokgunpai.com/backend/google-drive/callback`. Provider allowlist/real OAuth acceptance is not yet verified.
- DNS lookup currently returns NXDOMAIN and Coolify reports DNS mismatch. User was asked to point the apex A record to `168.144.98.132`. Cloudflare CORS is user-managed as explicitly requested.

## Remaining rollout controls

Finish image/runtime validation and inspect Coolify's generated Compose before deploying. Recheck queues, active uploads, paused metadata jobs and primary health immediately before rollout. Primary's existing bootstrap script resets the configured SYSTEM password and revokes sessions: disable its optional bootstrap trigger for this release, while preserving the account and all authentication secrets. Do not silently execute that reset.

After deployment, verify exact source SHA, private DNS, authenticated Redis PING, volume identity, worker count, migration history, primary/mirror readiness and existing media. Keep externally dependent upload/OAuth checks explicitly pending until DNS/TLS/CORS/provider configuration is ready. Rollback must stop mirror traffic first and pair the prior primary revision with its former network setting; never restore a database/Redis snapshot over new writes or remove shared volumes.
