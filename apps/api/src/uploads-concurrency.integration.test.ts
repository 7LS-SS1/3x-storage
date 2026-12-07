import "reflect-metadata";
import { afterAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { UploadsController } from "./uploads.controller";

const url = process.env.MIRROR_TEST_DATABASE_URL;
if (url && (new URL(url).hostname !== "127.0.0.1" || new URL(url).port !== "15439" || new URL(url).pathname !== "/mirror_test")) throw new Error("Local mirror_test fixture required");
const barrier = () => { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; };

describe.skipIf(!url)("multipart serialization across API instances", { timeout: 30_000 }, () => {
  const a = new PrismaClient({ datasources: { db: { url: url || "postgresql://invalid/unused" } } });
  const b = new PrismaClient({ datasources: { db: { url: url || "postgresql://invalid/unused" } } });
  afterAll(async () => { await Promise.all([a.$disconnect(), b.$disconnect()]); });
  const queue = { enqueue: vi.fn().mockResolvedValue(undefined) };
  const parts = [{ partNumber: 1, etag: "fixture-etag", sizeBytes: 12 }];
  async function fixture(expiresAt = new Date(Date.now() + 60_000)) {
    const user = await a.user.create({ data: { email: `${randomUUID()}@example.test`, name: "Upload fixture", passwordHash: "fixture" } });
    const video = await a.video.create({ data: { title: "Upload race fixture", status: "UPLOADING", uploadedById: user.id } });
    const session = await a.uploadSession.create({ data: { videoId: video.id, uploadedById: user.id, fileId: randomUUID(), storageKey: `fixture/${randomUUID()}.mp4`, storageUploadId: randomUUID(), originalFilename: "fixture.mp4", extension: ".mp4", mimeType: "video/mp4", sizeBytes: 12n, partSizeBytes: 16_777_216, expectedParts: 1, expiresAt } });
    const request = { auth: { user: { id: user.id } }, headers: {} } as never;
    return { user, video, session, request };
  }
  function storageFixture() {
    let exists = false;
    return {
      headObject: vi.fn(async () => ({ exists, sizeBytes: exists ? 12 : 0, contentType: "video/mp4" })),
      completeMultipartUpload: vi.fn(async () => { exists = true; }),
      abortMultipartUpload: vi.fn(async () => undefined),
      presignPart: vi.fn(async () => "https://fixture.invalid/part"),
      storeObject: () => { exists = true; }
    };
  }

  it("fences complete, abort, expiry and part writes while one completion owns the session", async () => {
    const f = await fixture();
    const storage = storageFixture(), entered = barrier(), finish = barrier();
    storage.completeMultipartUpload.mockImplementation(async () => { entered.release(); await finish.promise; storage.storeObject(); });
    const primary = new UploadsController(a as never, storage as never, queue as never);
    const mirror = new UploadsController(b as never, storage as never, queue as never);
    const completion = primary.complete(f.request, f.session.id, { parts });
    try {
      await entered.promise;
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(f.session.expiresAt.getTime() + 1));
      for (const action of [
        () => mirror.complete(f.request, f.session.id, { parts }),
        () => mirror.abort(f.request, f.session.id),
        () => mirror.getStatus(f.request, f.session.id),
        () => mirror.recordPart(f.request, f.session.id, parts[0]),
        () => mirror.presign(f.request, f.session.id, { partNumbers: [1] })
      ]) await expect(action()).rejects.toMatchObject({ status: 503 });
    } finally { vi.useRealTimers(); finish.release(); }
    expect(await completion).toMatchObject({ completed: true, idempotent: false });
    expect(storage.completeMultipartUpload).toHaveBeenCalledTimes(1);
    expect(storage.abortMultipartUpload).not.toHaveBeenCalled();
    expect(await a.video.findUniqueOrThrow({ where: { id: f.video.id } })).toMatchObject({ publicId: f.video.publicId, uploadedById: f.user.id, status: "UPLOADED" });
    expect(await mirror.complete(f.request, f.session.id, { parts })).toMatchObject({ idempotent: true });
    expect(await a.auditLog.count({ where: { entityId: f.video.id, action: "VIDEO_UPLOAD_COMPLETED" } })).toBe(1);
  });

  it("keeps an abort winner terminal when a concurrent complete retries", async () => {
    const f = await fixture(); const storage = storageFixture(), entered = barrier(), finish = barrier();
    storage.abortMultipartUpload.mockImplementation(async () => { entered.release(); await finish.promise; });
    const primary = new UploadsController(a as never, storage as never, queue as never);
    const mirror = new UploadsController(b as never, storage as never, queue as never);
    const abort = primary.abort(f.request, f.session.id);
    try { await entered.promise; await expect(mirror.complete(f.request, f.session.id, { parts })).rejects.toMatchObject({ status: 503 }); }
    finally { finish.release(); }
    expect(await abort).toMatchObject({ aborted: true });
    await expect(mirror.complete(f.request, f.session.id, { parts })).rejects.toMatchObject({ status: 409 });
    expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
    expect((await a.uploadSession.findUniqueOrThrow({ where: { id: f.session.id } })).status).toBe("ABORTED");
  });

  it("recovers the same stored object after a real DB rollback without letting expiry/abort destroy it", async () => {
    const f = await fixture(); const storage = storageFixture();
    const interrupted = { $transaction: (work: Parameters<typeof a.$transaction>[0], options: unknown) => a.$transaction(async transaction => {
      await (work as (tx: unknown) => Promise<unknown>)(transaction);
      throw new Error("fixture crash before commit");
    }, options as never) };
    await expect(new UploadsController(interrupted as never, storage as never, queue as never).complete(f.request, f.session.id, { parts })).rejects.toThrow("fixture crash");
    expect((await a.uploadSession.findUniqueOrThrow({ where: { id: f.session.id } })).status).toBe("INITIATED");
    await a.uploadSession.update({ where: { id: f.session.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const mirror = new UploadsController(b as never, storage as never, queue as never);
    await expect(mirror.abort(f.request, f.session.id)).rejects.toMatchObject({ status: 409 });
    await expect(mirror.getStatus(f.request, f.session.id)).rejects.toMatchObject({ status: 409 });
    expect(storage.abortMultipartUpload).not.toHaveBeenCalled();
    expect(await mirror.complete(f.request, f.session.id, { parts })).toMatchObject({ completed: true });
    expect(storage.completeMultipartUpload).toHaveBeenCalledTimes(1);
    expect(await a.videoFile.findUniqueOrThrow({ where: { id: f.session.fileId } })).toMatchObject({ videoId: f.video.id, storageKey: f.session.storageKey });
    expect(await a.auditLog.count({ where: { entityId: f.video.id, action: "VIDEO_UPLOAD_COMPLETED" } })).toBe(1);
  });

  it("commits expiry only after confirmed storage cancellation, and leaves state retryable on storage failure", async () => {
    const f = await fixture(new Date(Date.now() - 1000)); const storage = storageFixture();
    const api = new UploadsController(a as never, storage as never, queue as never);
    storage.abortMultipartUpload.mockRejectedValueOnce(new Error("fixture storage unavailable"));
    await expect(api.getStatus(f.request, f.session.id)).rejects.toThrow("fixture storage unavailable");
    expect((await a.uploadSession.findUniqueOrThrow({ where: { id: f.session.id } })).status).toBe("INITIATED");
    await expect(api.getStatus(f.request, f.session.id)).rejects.toMatchObject({ status: 409 });
    expect((await a.uploadSession.findUniqueOrThrow({ where: { id: f.session.id } })).status).toBe("EXPIRED");
    expect((await a.video.findUniqueOrThrow({ where: { id: f.video.id } })).status).toBe("FAILED");
  });
});
