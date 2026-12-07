# Shared backend mirrors on Coolify

Prepared 2026-12-07 for Coolify v4.7.10; updated on 2026-12-08 with user-supplied networking evidence, direct read-only Coolify UI/terminal checks and a successful isolated PostgreSQL restore. [The audit and test report](coolify-mirror-audit.md) records healthy primary services, empty BullMQ snapshots, preserved paused metadata work, migration-history alignment with source `687cf371...`, explicit pool limits and restore/identity checks for the downloaded archive. Offsite/Redis recovery evidence, absence of manual schema drift, Coolify staging rendering and runtime canaries remain unverified. This is a preparation runbook, not deployment evidence; no production settings/deployment were changed.

## Architecture and boundaries

```text
storage.example.com     -> primary admin -> primary api
storage-02.example.com  -> mirror admin  -> mirror-api-internal:4000
                            |                    |
                            +---- PostgreSQL ----+
                                                 +---- shared Redis /0
                                                 +---- existing R2 bucket
Redis google-drive-import / media-processing ----> primary worker
PostgreSQL MetadataVideoTask --------------------> primary metadata-worker
canonical PLAYER_URL ----------------------------> existing Media Worker -> R2
```

Primary retains Redis, migration, bootstrap-admin, worker and metadata-worker. Mirrors contain **only admin and api**, with no persistent volumes, migration commands, bootstrap credentials or worker processes. Admin itself also uses PostgreSQL for authentication and server rendering. Each mirror owns its HTTPS domain and its project-scoped private network. It has one API instance; do not round-robin legacy cover-scan requests across APIs.

No database schema changes are introduced by this preparation. Existing IDs, ownership, public IDs, object keys, metadata, allowed domains and embed URLs remain in the shared database/bucket. Deleting or editing data in any mirror affects all applications: mirrors are not backups or tenant isolation.

## Release gates — stop before production until resolved

- Review and release the actual complete source tree. The workspace already had many unrelated tracked edits and untracked metadata modules. Building an isolated commit containing only the mirror files would omit existing dependencies. Current local code is **not** confirmed to match production `main`.
- Confirm primary schema/migration history matches the chosen application revision. Do not run migrations from a mirror to make it start. Keep N/N-1 API and worker payload/schema compatibility during rolling releases; additive expand/contract migrations belong to a separately approved primary release.
- Record verified PostgreSQL and Redis network membership, stable aliases, Redis DB index/password, database schema and worker revision. No network or alias is presumed to exist.
- Verify a restore from a recent PostgreSQL backup in an isolated environment and arrange offsite encrypted backups. The supplied December 6, 2026 / 434.63 MB / 27 executions / local-only / `0 20 * * *` facts are user-provided, not verified here. Confirm Coolify/server schedule timezone. A database dump does not back up R2 objects or Redis queues.
- Resolve or explicitly constrain the existing same-upload complete/abort race and concurrent login failure-counter race described in the audit before unrestricted multi-instance writes. A passing sequential upload test is insufficient evidence for these races.
- Confirm R2 CORS includes the exact new admin HTTPS origin, allowed PUT/GET/HEAD methods, required signed request headers and exposed `ETag`; preserve all existing allowed origins. This is a proposed live Cloudflare change requiring approval, not performed here.
- Use canonical `PLAYER_URL` initially. Existing edge code permits only `PLAYER_ORIGIN`; changing a mirror's player domain alone will cause media 403/CORS failures. Preserve embed URLs. An independent player requires a separately reviewed exact-origin allowlist change and Worker deployment, never `*` for video CORS.
- Primary and mirrors must run the new distributed limiter for a globally shared API budget. An old primary still uses its own memory counters; deploying only the mirror does not change it. Primary redeploy needs separate approval.
- Test trusted proxy handling on the real Coolify → Next → Nest chain. Confirm client IP is consistent across mirrors and spoofed X-Forwarded-For cannot choose the rate-limit identity. Keep API unexposed publicly. Current Nest trust-proxy is one hop; admin login uses the first forwarded address only when trusted proxy is enabled.
- Complete staging/browser/external-provider scenarios in the audit matrix. No untested production mirror is authorized by this document.

## Environment mapping

Use [.env.mirror.example](../.env.mirror.example) as a checklist, not as deployable secrets. Store secrets only in Coolify runtime variables. Never paste a resolved Compose config or unfiltered `docker inspect` into a public log. `.env.mirror.example` contains placeholders only; never commit a filled copy.

| Variables | Required relationship / purpose |
| --- | --- |
| `DATABASE_URL` | Same PostgreSQL database and schema as primary; private stable host, URL-encoded password, explicit `connection_limit=5&pool_timeout=20&connect_timeout=10` initially. Keep verified TLS parameters if configured. |
| `DIRECT_DATABASE_URL` | Same direct database, supplied for Prisma schema/tool compatibility. Runtime Prisma queries use `DATABASE_URL`; this does not authorize a mirror migration or create another pool by itself. |
| `SHARED_DATABASE_NETWORK` | Existing verified external Docker network reachable by PostgreSQL; attached to mirror admin and API. |
| `SHARED_REDIS_NETWORK` | Existing durable external network reachable by primary Redis; attached only to mirror API. Prefer separate DB and queue networks; if the names coincide, admin also shares Redis's network. |
| `SHARED_REDIS_URL` | Mapped to API `REDIS_URL`; exact primary Redis instance and DB index, normally `/0`. Do not use `localhost`, an unverified `redis` alias, or timestamped container name. |
| `REDIS_PASSWORD` | Same existing Redis password, provided separately from URL. Use `rediss://` if the verified Redis resource requires TLS. |
| `SESSION_SECRET`, `CSRF_SECRET`, `IP_HASH_SALT` | Copy existing values exactly across admin/API pairs and mirrors. Never generate replacement production keys. |
| `SESSION_COOKIE_NAME` | Preserve `__Host-video_session`: HTTPS Secure, Path=/, no Domain. Login cookies remain domain-specific. |
| `SESSION_TTL_SECONDS`, `SESSION_ABSOLUTE_TTL_SECONDS` | Match primary (defaults 3600 / 28800). Preserve expiry and revocation policy. |
| `MEDIA_SIGNING_SECRET`, `MEDIA_URL` | Same signing secret and existing Worker HTTPS URL. Rotating breaks existing signed URLs. |
| `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_S3_ENDPOINT` | Same account/bucket; optional endpoint falls back to account endpoint. No media copy or new bucket. |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Existing bucket-scoped permissions or separately provisioned equivalent scoped credentials; only API receives them. |
| `APP_URL`, `ADMIN_URL` | Unique mirror HTTPS origin, both e.g. `https://storage-02.example.com`; no path/trailing slash. |
| `PLAYER_URL` | Canonical existing player initially. Configurable only after Worker/CORS/staging gates are met. Generated embeds use this value. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_PICKER_API_KEY`, `GOOGLE_CLOUD_PROJECT_NUMBER` | Same existing Google OAuth client/project as primary and shared worker. Preserve existing callbacks and key restrictions. |
| `GOOGLE_TOKEN_ENCRYPTION_KEY` | Same existing AES-256-GCM key, exactly 64 hexadecimal characters, across every API and worker; tokens are stored encrypted in PostgreSQL. |
| `GOOGLE_OAUTH_REDIRECT_URI` | Unique exact `https://storage-02.example.com/backend/google-drive/callback`; add to the existing client, plus mirror origin to authorized JS origins and Picker key referrer restrictions. OAuth start and callback must use the same mirror. |
| `STORAGE_CAPACITY_BYTES` | Same accounting capacity policy; blank retains existing behavior. |
| `MEDIA_URL_TTL_SECONDS` | Default 600; existing API clamps expiry to the Worker's 900-second maximum. |
| `UPLOAD_MAX_FILE_BYTES` | Same limit as primary; default 21474836480 (20 GiB). |
| `UPLOAD_MULTIPART_THRESHOLD_BYTES` | Preserved default 104857600; current upload controller uses multipart sessions, do not infer a different transfer path from this variable alone. |
| `UPLOAD_PART_SIZE_BYTES` | Default 16777216; copy primary tuning, existing sessions keep their recorded part size. |
| `UPLOAD_URL_TTL_SECONDS`, `UPLOAD_SESSION_TTL_SECONDS` | Defaults 3600 / 86400; preserve primary tuning and retry behavior. |
| `UPLOAD_MAX_CONCURRENT_FILES`, `UPLOAD_MAX_CONCURRENT_PARTS` | Defaults 1 / 2; copy approved primary policy, aggregate load grows with mirrors. |

Compose fixes `NODE_ENV=production`, `TRUST_PROXY=true`, API `PORT=4000`, admin `PORT=3000`, `HOSTNAME=0.0.0.0`, `ENABLE_API_DOCS=false`, `STORAGE_DRIVER=r2`. `API_URL` and Docker build argument `INTERNAL_API_URL` are both `http://mirror-api-internal:4000`; **do not override one without the other**. Next rewrites are serialized at build time. No secret is a build argument.

Worker concurrency, transcode settings, `WORKER_TMP_DIR`, `METADATA_VIDEO_CONCURRENCY`, `METADATA_FRAME_CACHE_LIMIT` and bootstrap variables stay primary-only. Queue names remain `google-drive-import` / `media-processing`, BullMQ prefix remains `bull`, and job identifiers/payloads remain unchanged. The new API limiter uses a separate `3x-storage:rate-limit:` prefix shared by all updated APIs, not a mirror-specific prefix.

## Read-only production inventory (Linux server shell)

Confirm the SSH destination independently: this task names **168.146.98.132**; historical notes referred to a different IP. Do not reuse an old server address. These commands inspect only; do not run `up`, `restart`, `network connect`, prune, migration or volume removal during inventory.

```sh
docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Networks}}'
docker network ls
docker volume ls
# Fill exact container IDs from the above output (never guessed timestamps).
PG_CONTAINER='<verified-postgres-container-id>'
REDIS_CONTAINER='<verified-primary-redis-container-id>'
PRIMARY_API='<verified-primary-api-container-id>'
docker inspect "$PG_CONTAINER" --format '{{json .NetworkSettings.Networks}}'
docker inspect "$REDIS_CONTAINER" --format '{{json .NetworkSettings.Networks}}'
docker inspect "$REDIS_CONTAINER" --format '{{range .Mounts}}{{println .Type .Name .Destination}}{{end}}'
docker inspect "$PRIMARY_API" --format '{{index .Config.Labels "com.docker.compose.project"}}'
docker inspect "$PRIMARY_API" --format '{{index .Config.Labels "com.docker.compose.service"}}'
docker inspect "$PRIMARY_API" --format '{{.Image}}'
docker network inspect '<verified-network>' --format '{{json .Containers}}'
docker exec "$PG_CONTAINER" sh -lc 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -X -c "SELECT current_database(), current_schema(), version(); SHOW max_connections; SELECT state,count(*) FROM pg_stat_activity GROUP BY state;"'
docker exec "$PG_CONTAINER" sh -lc 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -X -c '\''SELECT migration_name,finished_at,rolled_back_at FROM "_prisma_migrations" ORDER BY started_at;'\'''
docker exec "$REDIS_CONTAINER" sh -lc 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --no-auth-warning PING'
docker exec "$REDIS_CONTAINER" sh -lc 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --no-auth-warning INFO memory'
docker exec "$REDIS_CONTAINER" sh -lc 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --no-auth-warning INFO persistence'
docker exec "$REDIS_CONTAINER" sh -lc 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --no-auth-warning INFO clients'
docker exec "$REDIS_CONTAINER" sh -lc 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --no-auth-warning CONFIG GET maxmemory-policy'
```

If container credential environment names differ, use the resource's secure console/authentication mechanism; never print secrets to debug. PostgreSQL commands above assume its existing configured user can read these views. Verify network reachability from the application too; database-local `psql` alone does not prove that.

Record: container/image IDs, Compose project labels, both network names, network ownership/lifecycle, stable DNS aliases, queue DB index, schema revision, max connections/current connections, Redis memory/eviction/persistence and mounted volume identity. Do not delete stale `postgres-data`/`minio-data` definitions; their failed volume backups do not establish anything about the standalone PostgreSQL backup.

## Durable networking and Redis choices

**Confirmed production blocker (user-supplied output, 2026-12-08):** both `coolify-redis` and `redis-ffaqwgx8hxlpijelgyjuokoe-20261112T094616` advertise `redis` on `coolify`. Do not set the mirror's shared Redis URL to `redis://redis:6379/0`. Both shared network variables can name `coolify`, but the Redis host must first become a unique persistent application alias. After the proposed alias is configured and verified, the intended URL is `redis://3x-storage-shared-redis:6379/0`; that hostname is **not currently provisioned**.

Keep Coolify's Redis unchanged. Prepare an application-only change adding the unique alias to its existing `coolify` attachment, preserving other aliases/network memberships and its existing data volume/password/DB index. Inspect Coolify's rendered network keys first; do not replace the primary Compose with a networking-only snippet. Review whether primary API/worker URLs should also use the unique alias. No network creation is indicated by the inventory, and no manual connect/disconnect/restart is part of the read-only investigation.

Read the current configuration locations without exposing environment values:

```sh
docker inspect redis-ffaqwgx8hxlpijelgyjuokoe-20261112T094616 --format 'project={{index .Config.Labels "com.docker.compose.project"}} config_files={{index .Config.Labels "com.docker.compose.project.config_files"}} working_dir={{index .Config.Labels "com.docker.compose.project.working_dir"}}'
```

The user subsequently confirmed that the artifact path is inaccessible. A read-only inspection of saved Coolify Compose shows no raw network declarations, with the rendered file attaching all seven services to `ffaqwgx8hxlpijelgyjuokoe` and `coolify`. Do not keep searching for or editing the artifact. Persist the final change in the repository source of truth, not the saved rendered Compose or generated deployment file.

### Prepared primary patch for the observed topology

Use [the isolated patch](patches/coolify-primary-shared-network.patch) for review against the intended primary release. It applies locally to recorded source commit `687cf3718d3957e7e00503aa35e4ea2e71f00595`; it contains only the required Dockerfile argument and primary network/internal URL changes, rather than the entire dirty workspace. The repository's primary Compose now contains those proposed changes too.

Local API/admin image builds from a full isolated archive of that commit plus this patch passed on December 8. The built admin's serialized backend rewrite was verified as `http://primary-api-internal:4000/api/v1/:path*`. This closes the primary build-URL check; the Coolify staging render and runtime checks in the rollout sequence are still required.

- Every primary service explicitly joins existing external network `coolify`; PostgreSQL/Redis connectivity is retained when automatic predefined-network attachment is disabled.
- Only primary Redis gains `3x-storage-shared-redis` on `coolify`. Primary API and worker use `redis://3x-storage-shared-redis:6379/0`.
- Primary admin and API additionally join project-scoped `primary_internal`; only API advertises `primary-api-internal` there. Admin runtime and Next build-time URL both use `http://primary-api-internal:4000`. This also prevents primary admin from selecting a mirror's generic `api` alias on `coolify`.
- Primary **Connect To Predefined Network must be OFF for the new definition**. In upstream parser v3+, leaving it on overwrites the destination-network aliases with null. That parser still adds its separate resource UUID network; no UUID is hard-coded in the patch. The user's read-only result confirms this resource has `compose_parsing_version="5"` and the setting is currently `true`, matching the reviewed parser branch. No parser-version change is needed. Keep the current setting until the coordinated approved rollout of the matching patch.
- No shared network, PostgreSQL or Redis resource is created. Compose creates one private primary network. Existing Redis/worker volume declarations, images, passwords, DB index, jobs, worker concurrency and all other service settings are unchanged.

Approved rollout sequence: verify parser/settings, Redis persistence backup/restore evidence, queue state and PostgreSQL migration history; prepare the isolated release and staging build/render; review that rendered Redis keeps the unique alias and all seven services keep both observed networks. Coordinate disabling the predefined-network setting with selecting the new revision and deploying primary; do not toggle it while an old/unrelated auto-deployment can run. Primary deployment can recreate Redis and runs its existing migration/bootstrap services, so review those effects, drain/record work and schedule the authorized maintenance window. No primary redeploy is authorized merely by receiving this patch.

After that approved primary rollout, verify DNS and authenticated Redis PING from API/worker, retained volume identity/queue counts, primary admin's private routing, existing media playback and PostgreSQL connectivity. Only then set mirror shared network variables to `coolify` and shared Redis URL to the unique alias. Mirror remains blocked by the other release gates.

Rollback of this **primary networking release** is distinct from stopping a mirror: first remove/stop mirror traffic so generic aliases cannot redirect primary requests, then restore the prior primary revision AND its previous predefined-network setting in a coordinated approved rollout. Retain the exact Redis volume, password and queue data; never restore Redis over writes made after rollout without reconciliation. Reverting only the setting or only the source can break connectivity. Do not delete any shared network/volume.

Private `default` is project-scoped; only the API has `mirror-api-internal` on it. Both services need the database network, but the API also needs queues. Docker automatically advertises `api` on shared networks, so **never route the mirror admin to `http://api:4000`**. The private alias is used at build time and runtime. Do not attach that alias to database/queue/proxy networks. No `ports` or fixed container names are defined.

Coolify may transform Compose or attach proxy/destination networks. Review its generated Compose and inspect the actual aliases before enabling traffic. Leave **Connect To Predefined Network off** unless review confirms its generated changes preserve the private network and alias; external DB/queue networks are already declared explicitly. The proxy must reach admin:3000 on this resource's private network. If v4.7.10 does not preserve this layout, stop and prepare a reviewed networking adjustment; do not flatten all services onto `coolify`.

If primary Redis has no durable alias/network, implementation stops at this gate. Proposed change, **not applied**, after explicit approval:

1. Choose a managed external network that survives primary Compose teardown; validate its subnet and name do not conflict.
2. Persist primary Redis membership in the deployment configuration, retaining its current default network for `redis:6379` access from primary workers/API. Add a unique alias such as `3x-storage-shared-redis` on the external queue network. Do not change its image, password, data volume or DB index.
3. Back up Redis persistence and inspect active/waiting jobs. Schedule an approved primary rollout with an outage/drain plan; a Compose network change can recreate Redis. A manual `docker network connect` is not a durable substitute.
4. Verify alias from both primary and mirror network contexts, then container recreation and server reboot in staging. Inventory networks after every Coolify upgrade.

Retaining primary Redis is a single failure domain: primary Redis restart/redeploy or server failure interrupts queues and rate limiting for all mirrors. AOF `everysec` can lose roughly the last second of acknowledged writes after a crash; it is not zero-loss HA. For stronger independent deployments, prefer a dedicated shared Redis resource with persistent storage, `noeviction`, monitoring and a backup/restore drill. That migration requires a separate approved plan: pause new producers, drain/record active work, preserve all BullMQ keys and DB index, snapshot persistence, restore isolated, verify queues/IDs, switch all producers/consumers together, then resume. Never split writers across old/new Redis or flush either. Retain old persistence for rollback; reconcile any jobs created after cutover before switching back.

## Coolify v4.7.10 deployment sequence

UI wording can vary; these steps target the version supplied by the user, not a verified live screenshot.

1. Complete the release gates and isolated staging tests; record a restore test and rollback revision. Obtain approval for any production networking, primary deployment, DNS or R2/Worker change.
2. Review the feature branch `feature/coolify-shared-backend-mirror`, merge through the normal approved release workflow, and use a verified tested SHA. Do not deploy the uncommitted workspace or automatically push to main.
3. In Coolify create **Project → 3x-storage-02**, choose its production environment, then **New Resource → Application → existing 3x-storage Git repository**. Do **not** create PostgreSQL or Redis resources for the mirror.
4. Select the verified server/destination. Build pack/strategy: **Docker Compose**; base directory `/`; Compose path **`/docker-compose.mirror.yml`**. Use the reviewed release branch/SHA (eventual `main` after approved merge).
5. Enter runtime variables from the mapping. Keep `SHARED_DATABASE_NETWORK` and `SHARED_REDIS_NETWORK` equal to verified existing network names. Review generated Compose: exactly two services, no migrate/bootstrap, no new volumes or published host ports, correct private alias.
6. Assign only **admin** a domain, `https://storage-02.example.com`, internal port **3000**. API port 4000 stays private. Preserve Compose tmpfs, read-only root, dropped capabilities, logging rotation and Dockerfile health checks. Add no persistent storage definitions.
7. After approved DNS changes, point the new A/AAAA/CNAME record at the correct ingress, preserving existing domains. If Cloudflare proxy is used, use **Full (strict)** with a valid origin certificate; no Flexible SSL. Confirm HTTPS redirects, certificate and `__Host-` cookies. Do not cache admin, `/api/*`, `/backend/*` or auth responses.
8. Add exact Google callback/origin/referrer entries to the existing client and the R2 CORS origin after approval; retain old entries. Use canonical player/media URLs without changing the Media Worker.
9. Deploy the tested mirror only. Its startup executes `node dist/main.js` and `node server.js`. The `api` image shares build stages with migration tooling but **does not run migration or bootstrap at startup**.
10. Verify health, DNS, authentication/roles, upload, queues, media and isolation below. Restrict initial access to canary operators until acceptance checks pass; stop the mirror if it harms shared-backend latency.
11. Add `3x-storage-03` through `-06` the same way, each with unique project/domain/OAuth callback, unchanged backend identities and its own private network. Recalculate capacity before each addition.

## Verification after an approved deployment

Read-only checks; use exact IDs from inventory. Health endpoints do DB/storage checks and no business writes.

```sh
MIRROR_ADMIN='<verified-mirror-admin-container-id>'
MIRROR_API='<verified-mirror-api-container-id>'
docker inspect "$MIRROR_ADMIN" --format '{{json .NetworkSettings.Networks}}'
docker inspect "$MIRROR_API" --format '{{json .NetworkSettings.Networks}}'
docker inspect "$MIRROR_API" --format '{{json .State.Health}}'
docker inspect "$MIRROR_ADMIN" --format '{{json .State.Health}}'
docker exec "$MIRROR_ADMIN" node -e 'require("dns").lookup("mirror-api-internal",{all:true},(e,a)=>{if(e)process.exitCode=1;else console.log(a)})'
docker exec "$MIRROR_ADMIN" node -e 'fetch("http://mirror-api-internal:4000/api/v1/health/ready",{signal:AbortSignal.timeout(12000)}).then(async r=>{console.log(r.status,await r.text());if(!r.ok)process.exitCode=1}).catch(()=>{process.exitCode=1})'
docker exec "$MIRROR_API" node -e 'const {PrismaClient}=require("@prisma/client");const p=new PrismaClient();p.$queryRawUnsafe("SELECT current_database() AS database, current_schema() AS schema").then(console.log).catch(()=>{process.exitCode=1}).finally(()=>p.$disconnect())'
curl --fail --silent --show-error https://storage-02.example.com/api/health
curl --fail --silent --show-error https://storage-02.example.com/backend/health/ready
```

Compare resolved private API addresses with this mirror's network IP, never just HTTP 200. Confirm both public health responses and backend Redis/storage status. Admin `/api/health` checks configuration+DB only; API `/api/v1/health/ready` checks DB, both queue connections and R2 HeadBucket. Liveness `/api/v1/health/live` does not prove dependencies are healthy. Health is exempt from API throttling; Redis outage fails throttled requests closed with 503.

Use staging fixtures for write tests: existing STAFF/ADMIN roles, two distinct accounts on primary/mirror, metadata edits, single/multipart upload and recovery, a Google Drive fixture import processed by the primary worker, shared metadata task ownership, signed media and old embeds. Test wrong origins/missing CSRF, rate limit across both domains, and same-upload concurrent complete/abort. Restart/redeploy/unavailable-mirror tests are staging-only until explicitly authorized. Verify worker counts remain one each, no bootstrap audit row/new admin and unchanged `_prisma_migrations` history after mirror redeploy.

## Capacity and operations

Prisma clients: one per API, one per admin, **two** in the shared worker (Drive and media), one metadata worker. With N app pairs and pool limit C, budget approximately `(2N + 3) * C` steady-state connections, plus migrations, bootstrap, monitoring, backup and administration. At N=6, C=5: **75**, plus at least 10 during one overlapping app rollout. A baseline of 100 max_connections leaves limited headroom; inspect actual RAM/load and reserve at least 20% for operations before scaling. Do not change production PostgreSQL automatically. Default Prisma pool sizing depends on CPUs; set explicit limits on all runtimes. Do not pool migration/session-lock traffic through an unverified proxy. Consider PgBouncer only as a separately tested topology change.

Each updated API has at least three Redis clients (two producers and limiter), plus shared worker/blocking connections. Measure `connected_clients`, `used_memory`, fragmentation, AOF growth and queue counts at peak. Set `noeviction`; eviction corrupts queue/limiter semantics. Size Redis maxmemory with host/AOF headroom; never solve pressure by deleting job keys. New limiter keys expire automatically and bound accepted hits per route/window. Rate limits are shared across updated APIs, so operators may observe 429 earlier than before.

One transcode worker and one metadata worker remain. Default Drive concurrency 2, media concurrency 1 and metadata concurrency 2 are retained; API mirroring does not add CPU capacity for them. Monitor queue age and disk/R2 bandwidth before changing concurrency. Worker tmp files are local to that worker and downloaded from R2; they are not API-container uploads. Restarting only a mirror leaves queued work with the primary workers.

Backup plan: encrypted offsite PostgreSQL backups with retention, checksum and periodic isolated restore; verify users/IDs/ownership/foreign keys, migrations, metadata and sampled R2 keys. Record RPO/RTO and restore duration. Maintain a separate R2 protection/backup strategy and Redis persistence backup. Never use production as a restore target for a drill. Drain synchronous scans before mirror maintenance: legacy in-memory scan IDs/caches disappear on restart; durable metadata jobs continue in PostgreSQL.

## Troubleshooting and rollback

| Symptom | Check / safe response |
| --- | --- |
| P1001 / unhealthy admin | Stable DB alias, both services' network membership, runtime URL/TLS/pool limits; primary DB being healthy does not prove mirror reachability. |
| Redis errors / 503 / jobs stranded | Same Redis endpoint, password, DB index and stable alias; `noeviction`, AOF health, worker revision. Producers fail in bounded time; workers retain reconnect behavior. A command may have reached Redis before a timeout, so retry with the same ID. |
| Admin talks to another app | Build-time rewrite and runtime API URL must use private alias; inspect Coolify-generated networks and DNS answers. Stop mirror traffic until corrected. |
| Google callback/token failure | Exact callback, same client/project and encryption key; start and return through same domain, verify SameSite flow in staging. |
| Upload browser CORS / ETag missing | R2 exact-origin CORS and allowed headers, admin CSP origin and signed URL expiry. Do not disable CSRF or use wildcard origin as a workaround. |
| Media 403 | Canonical player origin, signing secret, expiry, database allowed-domain policy and existing Worker revision. |
| Primary login revoked by mirror login | Existing global single-session policy in `createSession`; separate domain cookies do not override server revocation. Preserve policy; a change requires explicit design and tests. |
| Cover scan disappeared | Legacy in-memory scan state; rerun on the same mirror. Do not assume it is a durable shared job. |

Rollback is application-scoped and data-preserving:

1. Stop accepting new mirror traffic; finish active HTTP uploads/scans where possible. Keep primary API, Redis, PostgreSQL and shared workers running.
2. Stop only the mirror resource in Coolify or revert its image/release SHA to a previously tested compatible revision. DNS/route removal is a separate approved action. Never use Compose down on the primary or any `-v`/prune command.
3. Keep all database records, uploads, object keys, users, metadata and queues created through the mirror. Primary/shared workers can resume them using their existing IDs. Reconcile QUEUED DB imports against BullMQ after an outage; do not enqueue blindly or change queue names.
4. No database down-migration, restore-over-live, session-secret rotation, R2 deletion or shared Redis rollback is part of mirror rollback. Revocation/cleanup, if needed, must be separately scoped and approved.
5. Verify primary health, old embeds, queue progression and record identity after rollback. Retain logs and failed fixture IDs for diagnosis.

## References

Current [Coolify networking documentation](https://coolify.io/docs/core/networking-in-coolify) and [service networking](https://coolify.io/docs/services/configuration/networking) describe resource/destination networks; verify generated configuration on v4.7.10. [Prisma v6 connection pools](https://www.prisma.io/docs/orm/v6/prisma-client/setup-and-configuration/databases-connections/connection-pool) explain explicit pool limits. [BullMQ connections](https://docs.bullmq.io/guide/connections) and [production guidance](https://docs.bullmq.io/guide/going-to-production) distinguish HTTP producer retries from worker retries and require non-evicting Redis.
