import { afterAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { runLoginAttempt } from "./login-attempt";

const url = process.env.MIRROR_TEST_DATABASE_URL;
if (url && (new URL(url).hostname !== "127.0.0.1" || new URL(url).port !== "15439" || new URL(url).pathname !== "/mirror_test")) throw new Error("Local mirror_test fixture required");

describe.skipIf(!url)("login serialization across instances", { timeout: 30_000 }, () => {
  const clients = [0, 1].map(() => new PrismaClient({ datasources: { db: { url: url || "postgresql://invalid/unused" } } }));
  afterAll(async () => { await Promise.all(clients.map(client => client.$disconnect())); });
  const createUser = () => clients[0]!.user.create({ data: { email: `${randomUUID()}@example.test`, name: "Concurrency fixture", passwordHash: "verified-fixture-hash" } });

  it("keeps all failures and enforces the account threshold across IPs", async () => {
    const user = await createUser();
    const keys = [randomUUID(), randomUUID()];
    const results = await Promise.all(Array.from({ length: 12 }, (_, n) => runLoginAttempt(clients[n % 2]!, {
      email: user.email, rateKey: keys[n % 2]!, verifiedPasswordHash: user.passwordHash,
      passwordValid: false, ipHash: `fixture-${n % 2}`, userAgent: null
    }, async () => { throw new Error("Invalid login accepted"); })));
    expect(results.every(result => result === null)).toBe(true);
    const current = await clients[0]!.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(current.failedLoginCount).toBe(5);
    expect(current.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
    const rates = await clients[1]!.authRateLimit.findMany({ where: { key: { in: keys } } });
    expect(rates.map(rate => rate.failures).sort()).toEqual([6, 6]);
    expect(await clients[0]!.auditLog.count({ where: { actorUserId: user.id, action: "LOGIN_FAILURE" } })).toBe(12);
    expect(await runLoginAttempt(clients[0]!, { email: user.email, rateKey: keys[0]!, verifiedPasswordHash: user.passwordHash, passwordValid: true, ipHash: null, userAgent: null }, async () => true)).toBeNull();
  });

  it("does not lose simultaneous first failures for an unknown account", async () => {
    const email = `${randomUUID()}@example.test`, rateKey = randomUUID();
    await Promise.all(Array.from({ length: 10 }, (_, n) => runLoginAttempt(clients[n % 2]!, {
      email, rateKey, verifiedPasswordHash: "dummy", passwordValid: false, ipHash: null, userAgent: null
    }, async () => true)));
    expect((await clients[0]!.authRateLimit.findUniqueOrThrow({ where: { key: rateKey } })).failures).toBe(10);
  });

  it("commits session revocation/creation with the account lock", async () => {
    const user = await createUser();
    const results = await Promise.all(Array.from({ length: 6 }, (_, n) => runLoginAttempt(clients[n % 2]!, {
      email: user.email, rateKey: randomUUID(), verifiedPasswordHash: user.passwordHash,
      passwordValid: true, ipHash: null, userAgent: null
    }, async transaction => {
      await transaction.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      return transaction.session.create({ data: { userId: user.id, tokenHash: randomUUID(), csrfHash: randomUUID(), expiresAt: new Date(Date.now() + 60_000), absoluteExpiresAt: new Date(Date.now() + 60_000) } });
    })));
    expect(results.every(Boolean)).toBe(true);
    expect(await clients[0]!.session.count({ where: { userId: user.id, revokedAt: null } })).toBe(1);
    expect(await clients[0]!.session.count({ where: { userId: user.id } })).toBe(6);
    expect(await clients[0]!.auditLog.count({ where: { actorUserId: user.id, action: "LOGIN_SUCCESS" } })).toBe(6);
  });

  it("rejects a password changed after verification", async () => {
    const user = await createUser();
    await clients[0]!.user.update({ where: { id: user.id }, data: { passwordHash: "new-fixture-hash" } });
    expect(await runLoginAttempt(clients[1]!, {
      email: user.email, rateKey: randomUUID(), verifiedPasswordHash: user.passwordHash,
      passwordValid: true, ipHash: null, userAgent: null
    }, async () => true)).toBeNull();
  });
});
