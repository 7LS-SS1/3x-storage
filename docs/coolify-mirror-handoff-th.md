# ผลติดตั้ง Shared Backend Mirror — 8 ธันวาคม 2026

ติดตั้ง Primary และ Mirror `sokgunpai.com` บน Coolify สำเร็จแล้ว ทั้งสองชุด Healthy และใช้ PostgreSQL, Redis, R2 และ worker เดิมร่วมกัน แต่ **ยังเปิดรับรองการใช้งานผ่านโดเมนใหม่ไม่ได้** เพราะ DNS ยังเป็น NXDOMAIN และยังมีงาน Cloudflare/Google ภายนอกที่ต้องตั้งค่า

## ผลการตรวจสอบและสิ่งที่เปลี่ยน

- Deploy จาก commit `944b967ea17483e6f4a3a733d6dc4dc1b8329067` ใน branch `codex/shared-backend-mirror-release` ซึ่งแยกจาก source ที่ใช้งานจริงก่อนหน้า `687cf371...` ไม่ได้นำงานค้างใน workspace หรือ main รุ่นใหม่ไป deploy
- Primary มี Redis, migrate, bootstrap-admin, API, admin, worker และ metadata-worker ตามเดิม เพิ่มชื่อ Redis ที่ไม่ชนกับ Coolify และเครือข่ายส่วนตัวระหว่าง admin/API
- Mirror มีเฉพาะ admin/API ไม่มี PostgreSQL, Redis, worker, migration, bootstrap หรือ volume ข้อมูลเพิ่ม
- แก้ API rate limit ให้ใช้ Redis ร่วมกัน และกำหนดเวลาเมื่อ Redis สำหรับ HTTP ไม่ตอบ
- ล็อก transaction ของการ login และ multipart upload เพื่อป้องกันการเขียนสถานะทับกันข้าม instance พร้อมทดสอบ concurrent complete/abort และการกู้สถานะหลัง R2 สำเร็จแต่ฐานข้อมูล rollback
- ไม่เปลี่ยน Prisma schema หรือ migration ทั้งสิบไฟล์ ไม่เปลี่ยน session/signing secrets, object keys, PLAYER_URL หรือ Media Worker
- ปิด trigger bootstrap ของ Primary โดยทำ `BOOTSTRAP_SYSTEM_EMAIL` ให้ว่าง เพื่อไม่ให้สคริปต์เดิม reset รหัสผ่าน SYSTEM หรือ revoke session ตอน redeploy; log ยืนยันว่าข้าม bootstrap
- ทั้งสองแอปตั้ง Manual deployments และ pin application SHA ข้างต้น การ push เอกสารเพิ่มภายหลังไม่เปลี่ยน source ที่กำลังรัน

## หลักฐานจาก Production

Primary deployment `hwwtzxwnrt577eb8dumk5sbg` สำเร็จประมาณ 03:32 น. และ Mirror deployment `muaqa2tgqeewcgahw1qrnzdv` สำเร็จประมาณ 03:39 น. ตามเวลาไทย ระบบเดิมยังทำงานระหว่าง build; ช่วงเปลี่ยน container Primary ใช้ประมาณ 24 วินาทีจน admin เริ่มทำงาน จึงไม่อ้างว่าเป็น zero downtime

เทียบรายงานก่อน deploy กับหลัง Primary และหลัง Mirror แล้ว ทุก field ที่บันทึกตรงกัน:

| รายการ | ผล |
| --- | --- |
| ผู้ใช้/รหัสผ่าน/role | 2 บัญชีและ digest เดิม |
| Video ID/public ID/เจ้าของ | 4,285 รายการและ digest เดิม |
| VideoFile | 568,932 รายการ |
| Authentication sessions | 43 รายการและ digest สถานะ revoke เดิม |
| Bootstrap audit | 15 รายการเท่าเดิม |
| Upload sessions | 0 |
| Metadata tasks | DONE 6,926; FAILED 636; PENDING 1,172; SKIPPED 571 เท่าเดิม |
| Metadata jobs | PAUSED 1; COMPLETED 3 เท่าเดิม |
| Migration | สำเร็จ 10; ค้าง 0; ไม่มี migration ใหม่ |
| BullMQ | ทั้งสองคิวไม่มีงานค้าง ณ เวลาตรวจ |

รายงานบน server: `/data/coolify/backups/redis/3x-mirror-20261208/{preflight,postflight,mirror-postflight}.json` มีเฉพาะจำนวนและ digest ไม่แสดงรหัสผ่านหรือ token

Primary admin ยัง resolve API ของตัวเอง; Mirror admin resolve API ของ Mirror เท่านั้น ทุก readiness ภายในตอบ 200 และ Primary health ผ่าน HTTPS จริงยังตอบ 200 หลังเปิด Mirror Shared worker เชื่อม Redis แบบมี authentication ได้ PONG และ Redis ใช้ volume เดิม `ffaqwgx8hxlpijelgyjuokoe_redis-data` ไม่มีการเปิดพอร์ตฐานข้อมูล/Redis เพิ่ม

## ผลการทดสอบ

- Regression ปกติผ่าน 198 tests; อีก 52 tests เป็น skip จึงไม่รวมเป็นผ่าน
- PostgreSQL/Redis integration ผ่าน 7 tests; upload concurrency 4; login concurrency 4
- Full repository lint/type checks และ Prisma schema validation ผ่าน
- Build Linux Docker image ของ API และ admin ทั้ง Primary/Mirror ผ่าน
- HTTP สองชุดแอปบน fixture ผ่าน login/roles/session revocation, shared metadata, CSRF/CORS rejection, private DNS และหยุด/เริ่ม/สร้าง Mirror ใหม่โดย Primary ยัง Healthy
- จำลอง Redis ล่ม: API ตอบ 503 ภายในประมาณ 5.2 วินาที; PostgreSQL ล่ม: readiness 503 และกลับมาทำงานได้เมื่อ dependency กลับมา
- Compose checks และ generated Compose ของ Coolify ผ่าน; fixture ทั้งหมดใช้ฐานข้อมูล/Redis/storage ทดสอบแยก และหยุดแล้วโดยเก็บ volume ไว้
- PostgreSQL backup 434.63 MiB ถูก restore ใน PostgreSQL 17 แยกจริง ตรวจ 29 ตาราง, 33 foreign keys และ identity digest 12 ตารางผ่าน; Redis snapshot ตรวจและโหลดใน Redis แยกผ่าน

## ค่าที่ตั้งแล้วใน Coolify

| ตัวแปร/ค่า | Mirror |
| --- | --- |
| APP_URL, ADMIN_URL | `https://sokgunpai.com` |
| PLAYER_URL | `https://3x-storage.168.144.98.132.sslip.io` |
| MEDIA_URL | `https://video-storage-edge.teddystar888.workers.dev` |
| GOOGLE_OAUTH_REDIRECT_URI | `https://sokgunpai.com/backend/google-drive/callback` |
| SHARED_DATABASE_NETWORK, SHARED_REDIS_NETWORK | `coolify` |
| SHARED_REDIS_URL | `redis://3x-storage-shared-redis:6379/0` |
| Compose | `/docker-compose.mirror.yml` |
| Predefined network | OFF / Use the stack network only |
| Admin port | 3000 ภายใน |

Database URLs, Redis password, authentication/signing keys, R2 credentials และนโยบาย upload คัดค่าจาก Primary และเทียบ runtime แล้วตรงกัน ไม่ได้สร้างรหัสใหม่ ดู mapping ครบใน `.env.mirror.example` และ `coolify-mirror-deployment.md`

## งานภายนอกที่ยังเหลือ

1. ตั้ง DNS A ของ `sokgunpai.com` (`@`) ไป `168.144.98.132` แล้วตรวจ DNS และใบรับรอง HTTPS ของ Coolify ปัจจุบัน 1.1.1.1 ยังตอบ NXDOMAIN; proxy ภายในรู้จัก Host แล้วและ redirect HTTP ไป HTTPS
2. ตั้ง Cloudflare CORS ตามที่ผู้ใช้รับไปทำ โดยเพิ่ม origin `https://sokgunpai.com` และรักษา origins เดิม/สิทธิ์ที่จำเป็นสำหรับ upload และอ่าน ETag จากนั้นทดสอบ login/upload จากเบราว์เซอร์จริง
3. Media canary เดิม authorize ได้ 201 แต่ Media Worker ตอบ 403 ทั้งก่อนและหลัง deploy ต้องตรวจ policy/signing/origin ฝั่ง media เพิ่ม ไม่ควรถือว่าเป็นเพียงปัญหา CORS โดยไม่มีหลักฐาน งานนี้ไม่ได้แก้ Cloudflare
4. Google credential/project/encryption settings เดิมทั้งห้าค่ายังว่าง จึงยังไม่พร้อม OAuth/Drive import จริง แม้ callback ของ Mirror จะตั้งแล้ว ต้องตั้งค่าชุดเดิมให้ API/worker ใช้ร่วมกันและเพิ่ม callback/origin/referrer ที่ Google
5. จัด backup แบบเข้ารหัสนอกเครื่องและทดสอบ restore เป็นระยะ ปัจจุบัน backup ฐานข้อมูลและ Redis snapshot ที่ตรวจอยู่ในเครื่อง ไม่ใช่ระบบ offsite อัตโนมัติ

## ความเสี่ยงและขอบเขต

Mirror ใช้ข้อมูลจริงร่วมกัน การแก้/ลบผ่านแอปใดมีผลร่วมกันทั้งหมด และนโยบายเดิมยังเป็นหนึ่ง active session ต่อบัญชี: login อีกโดเมนอาจ revoke session เดิม ไม่มี cross-domain automatic login

Redis ยังผูกกับ lifecycle ของ Primary การ redeploy Primary หรือ server ล่มจึงอาจกระทบทุก Mirror การย้ายเป็น dedicated Redis/HA เป็นงานแยกที่ยังไม่ได้ทำ PostgreSQL มี max_connections 100; ขณะตรวจมี 14 connections แต่ไม่ใช่ load test เมื่อขยายเป็นหกคู่แอป pool 5 จะใช้เพดานประมาณ 75 connections บวก rollout/maintenance ต้องวัดและเตรียม headroom ก่อนขยาย

Queue enqueue กับ DB commit ยังไม่ใช่ distributed transaction/outbox และ legacy synchronous scan/cache บางส่วนอยู่ในหน่วยความจำ ต้องใช้งานต่อที่ instance เดิมและอาจต้องเริ่ม scan ใหม่หลัง restart; durable metadata jobs ใช้ฐานข้อมูลเดิม

## การเพิ่ม Mirror ตัวถัดไปและคำสั่งตรวจ

คู่มือ `coolify-mirror-deployment.md` มีขั้นตอนเต็มสำหรับสร้าง Project `3x-storage-02`: เลือก Git repository/release เดิม, Docker Compose `/docker-compose.mirror.yml`, ตั้ง shared variables เดิมและโดเมนใหม่, ปิด predefined-network attachment, ตรวจ generated Compose ว่ามีสอง services แล้ว deploy โดยไม่สร้างฐานข้อมูลเพิ่ม Mirror แรกนี้ถูก clone ไว้ใน Project 3x-storage เดิม ชื่อ `3x-storage-mirror-sokgunpai`

ไม่ต้องรันคำสั่งแก้ข้อมูลบน server เพิ่มเพื่อเริ่ม Mirror ที่ติดตั้งแล้ว หลัง DNS/TLS พร้อม ใช้คำสั่งอ่านอย่างเดียว:

```sh
curl --fail --silent --show-error https://sokgunpai.com/api/health
curl --fail --silent --show-error https://sokgunpai.com/backend/health/ready
docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Networks}}'
```

## Rollback

หยุดรับงานใหม่จาก Mirror แล้ว Stop เฉพาะ resource `3x-storage-mirror-sokgunpai` ข้อมูล/ผู้ใช้/ไฟล์/คิวที่สร้างไปแล้วต้องคงอยู่ให้ Primary ใช้ต่อ ไม่ลบ volume, ไม่ flush Redis, ไม่ restore backup ทับข้อมูลใหม่ และไม่ลบ R2

หากจำเป็นต้องย้อน Primary ด้วย ให้หยุด Mirror ก่อน แล้วจับคู่ source เดิม `687cf3718d3957e7e00503aa35e4ea2e71f00595` กับ network setting เดิมใน maintenance window โดยคง bootstrap trigger ว่างไว้ ตรวจ worker/volume/queues/health/data identity หลังย้อน ดูรายละเอียดในคู่มือก่อนดำเนินการ

## ไฟล์ส่งมอบ

- Compose/environment: `docker-compose.mirror.yml`, `.env.mirror.example`, `docker-compose.coolify.yml`, `Dockerfile`
- Login/session: `apps/admin/app/api/auth/login/route.ts`, `apps/admin/lib/login-attempt.ts`, `apps/admin/lib/session.ts`, `apps/admin/lib/login-attempt.integration.test.ts`
- API/concurrency: `apps/api/src/app.module.ts`, `health.controller.ts`, `redis-connection.ts`, `shared-throttler.ts`, `storage.service.ts`, `uploads.controller.ts`, `mirror.integration.test.ts`, `uploads-concurrency.integration.test.ts`
- Checks: `scripts/check-mirror-compose.cjs`, `check-mirror-runtime.cjs`, `check-primary-mirror-dns.cjs`, `check-primary-mirror-network.cjs`
- เอกสาร: `docs/coolify-mirror-audit.md` (หลักฐานก่อนแก้), `coolify-mirror-deployment.md` (ขั้นตอน/variables/rollback), `coolify-mirror-release-2026-12-08.md` (ผล release ปัจจุบัน), `coolify-mirror-handoff-th.md` (รายงานนี้), `docs/patches/coolify-primary-shared-network.patch` (patch เครือข่ายสำหรับอ้างอิงย้อนหลัง)

Commit application ที่ deploy: `feat: support shared backend mirrors with serialized login and uploads` ไม่ได้ merge หรือ push เข้า main และไม่ได้ commit งานค้างอื่นของผู้ใช้
