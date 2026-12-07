import type { Prisma, PrismaClient } from "@prisma/client";

type Attempt = {
  email: string;
  rateKey: string;
  verifiedPasswordHash: string;
  passwordValid: boolean;
  ipHash: string | null;
  userAgent: string | null;
};

// Serialize by account across IPs and application instances. Password hashing
// happens before this short transaction; recheck the exact hash under the lock.
export async function runLoginAttempt<T>(
  prisma: PrismaClient,
  input: Attempt,
  onSuccess: (transaction: Prisma.TransactionClient, user: { id: string; email: string; name: string; role: "SYSTEM" | "ADMIN" | "STAFF" }) => Promise<T>
): Promise<T | null> {
  return prisma.$transaction(async transaction => {
    await transaction.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'");
    await transaction.$queryRaw`SELECT pg_advisory_xact_lock(35711, hashtext(${input.email}))::text AS locked`;
    const user = await transaction.user.findUnique({ where: { email: input.email } });
    const rate = await transaction.authRateLimit.findUnique({ where: { key: input.rateKey } });
    const now = new Date();
    const locked = Boolean((user?.lockedUntil && user.lockedUntil > now) || (rate?.blockedUntil && rate.blockedUntil > now));
    const valid = input.passwordValid && user?.passwordHash === input.verifiedPasswordHash;
    if (!user || !user.active || locked || !valid) {
      if (user && !locked) {
        const failures = user.failedLoginCount + 1;
        await transaction.user.update({ where: { id: user.id }, data: {
          failedLoginCount: failures,
          lockedUntil: failures >= 5 ? new Date(now.getTime() + 15 * 60_000) : null
        } });
      }
      const currentWindow = Boolean(rate && now.getTime() - rate.windowStartedAt.getTime() < 15 * 60_000);
      const failures = currentWindow ? rate!.failures + 1 : 1;
      const values = {
        failures,
        windowStartedAt: currentWindow ? rate!.windowStartedAt : now,
        blockedUntil: failures >= 5 ? new Date(now.getTime() + 15 * 60_000) : null
      };
      await transaction.authRateLimit.upsert({ where: { key: input.rateKey }, create: { key: input.rateKey, ...values }, update: values });
      await transaction.auditLog.create({ data: {
        actorUserId: user?.id, action: "LOGIN_FAILURE", entityType: "User", entityId: user?.id,
        metadataJson: { reason: locked ? "LOCKED" : "INVALID_CREDENTIALS" },
        ipHash: input.ipHash, userAgent: input.userAgent
      } });
      return null;
    }
    await transaction.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: now } });
    await transaction.authRateLimit.deleteMany({ where: { key: input.rateKey } });
    await transaction.auditLog.create({ data: {
      actorUserId: user.id, action: "LOGIN_SUCCESS", entityType: "User", entityId: user.id,
      metadataJson: {}, ipHash: input.ipHash, userAgent: input.userAgent
    } });
    // Session revocation and creation commit with the account lock held, so
    // simultaneous successful logins retain the existing one-session policy.
    return onSuccess(transaction, user);
  }, { maxWait: 5_000, timeout: 20_000 });
}
