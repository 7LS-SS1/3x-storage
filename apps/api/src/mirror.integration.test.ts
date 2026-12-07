import "reflect-metadata";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import { SharedThrottlerStorage } from "./shared-throttler";
import { AdminSessionGuard, CsrfGuard } from "./admin-auth.guard";
import { UploadsController } from "./uploads.controller";
import { MetadataVideoJobs } from "./metadata-video-jobs.service";
import { DriveImportQueueService } from "./drive-import-queue.service";
import { HealthController } from "./health.controller";

// Explicit local fixtures only; never fall back to repository .env credentials.
const databaseUrl = process.env.MIRROR_TEST_DATABASE_URL;
const redisUrl = process.env.MIRROR_TEST_REDIS_URL;
if (databaseUrl && (new URL(databaseUrl).hostname !== "127.0.0.1" || new URL(databaseUrl).port !== "15439" || new URL(databaseUrl).pathname !== "/mirror_test")) throw new Error("Expected isolated mirror_test PostgreSQL on 127.0.0.1:15439");
if (redisUrl && (new URL(redisUrl).hostname !== "127.0.0.1" || new URL(redisUrl).port !== "16389" || new URL(redisUrl).pathname !== "/15")) throw new Error("Expected isolated Redis on 127.0.0.1:16389/15");

describe.skipIf(!databaseUrl || !redisUrl)("two mirror clients with shared local PostgreSQL and Redis", () => {
  const id = randomUUID();
  const primary = new PrismaClient({ datasources: { db: { url: databaseUrl || "postgresql://invalid/unused" } } });
  const mirror = new PrismaClient({ datasources: { db: { url: databaseUrl || "postgresql://invalid/unused" } } });
  let limitA: SharedThrottlerStorage, limitB: SharedThrottlerStorage;
  let userId: string;
  const context = (request: unknown) => ({ switchToHttp: () => ({ getRequest: () => request }) }) as never;
  const connectLimiter = async (storage: SharedThrottlerStorage) => {
    const client = (storage as unknown as { redis: Redis }).redis;
    if (client.status !== "ready") await new Promise<void>((resolve, reject) => { client.once("ready", resolve); client.once("error", reject); });
  };

  beforeAll(async () => {
    vi.stubEnv("LOCAL_REDIS_URL", redisUrl!);
    vi.stubEnv("SESSION_SECRET", "s".repeat(32));
    vi.stubEnv("CSRF_SECRET", "c".repeat(32));
    vi.stubEnv("LOCAL_ADMIN_URL", "http://mirror.example.test");
    await Promise.all([primary.$connect(), mirror.$connect()]);
    const user = await primary.user.create({ data: { email: `${id}@example.test`, name: "Mirror fixture", role: "STAFF", passwordHash: "fixture-not-for-login" } });
    userId = user.id;
    limitA = new SharedThrottlerStorage(); limitB = new SharedThrottlerStorage();
    await Promise.all([connectLimiter(limitA), connectLimiter(limitB)]);
  });
  afterAll(async () => {
    limitA?.onModuleDestroy(); limitB?.onModuleDestroy();
    await Promise.all([primary.$disconnect(), mirror.$disconnect()]);
    vi.unstubAllEnvs();
  });

  it("shares identity, metadata and atomic concurrent writes without changing ownership", async () => {
    const video = await primary.video.create({ data: { title: "Primary", uploadedById: userId } });
    expect((await mirror.video.findUniqueOrThrow({ where: { id: video.id } })).publicId).toBe(video.publicId);
    await mirror.video.update({ where: { id: video.id }, data: { title: "Mirror edit" } });
    await Promise.all(Array.from({ length: 20 }, (_, index) => (index % 2 ? primary : mirror).video.update({ where: { id: video.id }, data: { playCount: { increment: 1 } } })));
    expect(await primary.video.findUniqueOrThrow({ where: { id: video.id } })).toMatchObject({ title: "Mirror edit", playCount: 20n, uploadedById: userId });
  });

  it("validates shared sessions, current roles, CSRF and revocation on both clients", async () => {
    const token = randomBytes(32).toString("base64url"), csrf = randomBytes(32).toString("base64url");
    const session = await primary.session.create({ data: { userId, tokenHash: createHash("sha256").update(token).digest("hex"), csrfHash: createHmac("sha256", "c".repeat(32)).update(csrf).digest("hex"), expiresAt: new Date(Date.now() + 3_600_000), absoluteExpiresAt: new Date(Date.now() + 28_800_000) } });
    const request = { method: "POST", headers: { cookie: `video_session=${token}; video_csrf=${csrf}`, origin: "http://mirror.example.test", "x-csrf-token": csrf }, auth: { sessionId: session.id, user: { role: "" } } };
    const guard = new AdminSessionGuard(mirror as never);
    expect(await guard.canActivate(context(request))).toBe(true);
    expect(request.auth.user.role).toBe("STAFF");
    expect(await new CsrfGuard(mirror as never).canActivate(context(request))).toBe(true);
    request.headers.origin = "http://evil.example.test";
    await expect(new CsrfGuard(mirror as never).canActivate(context(request))).rejects.toThrow();
    await primary.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    await expect(guard.canActivate(context(request))).rejects.toThrow();
  });

  it("resumes mirror multipart state from another API and completes against mock object storage", async () => {
    const video = await mirror.video.create({ data: { title: "Upload", uploadedById: userId } });
    const upload = await mirror.uploadSession.create({ data: { videoId: video.id, uploadedById: userId, fileId: randomUUID(), storageKey: `fixture/${id}.mp4`, storageUploadId: randomUUID(), originalFilename: "fixture.mp4", extension: ".mp4", mimeType: "video/mp4", sizeBytes: 12n, partSizeBytes: 16_777_216, expectedParts: 1, expiresAt: new Date(Date.now() + 60_000) } });
    const storage = { headObject: vi.fn().mockResolvedValue({ exists: true, sizeBytes: 12, contentType: "video/mp4" }) };
    const queue = { enqueue: vi.fn().mockResolvedValue(undefined) };
    const request = { auth: { user: { id: userId } }, headers: {} } as never;
    const parts = [{ partNumber: 1, etag: "fixture-etag", sizeBytes: 12 }];
    await new UploadsController(mirror as never, storage as never, queue as never).recordPart(request, upload.id, parts[0]);
    const api = new UploadsController(primary as never, storage as never, queue as never);
    expect(await api.complete(request, upload.id, { parts })).toMatchObject({ completed: true, videoId: video.id });
    expect(await api.complete(request, upload.id, { parts })).toMatchObject({ idempotent: true });
    expect(await mirror.uploadPart.count({ where: { uploadSessionId: upload.id } })).toBe(1);
    expect((await mirror.uploadSession.findUniqueOrThrow({ where: { id: upload.id } })).status).toBe("COMPLETED");
  });

  it("atomically claims metadata work once across two consumers", async () => {
    const batch = await primary.metadataImportBatch.create({ data: { actorUserId: userId, filename: "fixture.json", format: "json", headerJson: {} } });
    const job = await primary.metadataVideoJob.create({ data: { batchId: batch.id, actorUserId: userId, threshold: 80, samples: 12 } });
    const task = await primary.metadataVideoTask.create({ data: { jobId: job.id, kind: "SOURCE", refId: id } });
    const claims = await Promise.all([new MetadataVideoJobs(primary as never).claim(2), new MetadataVideoJobs(mirror as never).claim(2)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(claims.find(Boolean)?.id).toBe(task.id);
  });

  it("shares a rolling rate limit under concurrent requests, expiry and restart", async () => {
    const key = `fixture-${id}`;
    const results = await Promise.all(Array.from({ length: 12 }, (_, index) => (index % 2 ? limitA : limitB).increment(key, 500, 5, 500, "default")));
    expect(results.filter(result => !result.isBlocked)).toHaveLength(5);
    limitB.onModuleDestroy(); limitB = new SharedThrottlerStorage(); await connectLimiter(limitB);
    expect((await limitB.increment(key, 500, 5, 500, "default")).isBlocked).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 600));
    expect((await limitB.increment(key, 500, 5, 500, "default")).isBlocked).toBe(false);
  });

  it("delivers a mirror-produced job to the shared queue with its existing name and payload", async () => {
    const connection = new Redis(redisUrl!, { maxRetriesPerRequest: null });
    const queue = new Queue("google-drive-import", { connection });
    const processed: string[] = [];
    const worker = new Worker("google-drive-import", async job => { processed.push(job.data.importId); return { fixture: true }; }, { connection });
    const producer = new DriveImportQueueService();
    try {
      await worker.waitUntilReady();
      await (producer as unknown as { connection: Redis }).connection.ping();
      await producer.enqueue(id);
      await vi.waitFor(() => expect(processed).toEqual([id]), { timeout: 5000 });
      expect(await queue.getJobCounts("waiting", "active")).toMatchObject({ waiting: 0, active: 0 });
    } finally { await producer.onModuleDestroy(); await worker.close(); await queue.close(); connection.disconnect(); }
  });

  it("fails closed on Redis failure and reports backend readiness failures", async () => {
    const broken = new SharedThrottlerStorage(); await connectLimiter(broken); broken.onModuleDestroy();
    await expect(broken.increment(id, 1000, 1, 1000, "default")).rejects.toMatchObject({ status: 503 });
    const response = { status: vi.fn() };
    const failed = { health: vi.fn().mockRejectedValue(new Error("fixture offline")) };
    const health = new HealthController({ $queryRaw: vi.fn().mockRejectedValue(new Error("fixture offline")) } as never, failed as never, failed as never, failed as never);
    expect(await health.ready(response as never)).toMatchObject({ status: "not-ready", services: { database: false, redis: false, storage: false } });
    expect(response.status).toHaveBeenCalledWith(503);
  });
});
