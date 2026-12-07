import argon2 from "argon2";
import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { assertSameOrigin, getRequestFingerprint, keyedHash, privateHeaders } from "@/lib/request-security";
import { createSession } from "@/lib/session";
import { securityConfig } from "@/lib/security-config";
import { runLoginAttempt } from "@/lib/login-attempt";

const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform(value => value.toLowerCase()),
  password: z.string().min(1).max(1024)
});
const dummyHash = argon2.hash(randomBytes(32), { type: argon2.argon2id });

function unauthorized() {
  return NextResponse.json(
    { error: { code: "INVALID_CREDENTIALS", message: "อีเมลหรือรหัสผ่านไม่ถูกต้อง" } },
    { status: 401, headers: privateHeaders }
  );
}

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
  } catch {
    return NextResponse.json({ error: { code: "INVALID_ORIGIN", message: "คำขอไม่ถูกต้อง" } }, { status: 403, headers: privateHeaders });
  }

  const parsed = loginSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return unauthorized();

  const fingerprint = getRequestFingerprint(request);
  const rateKey = keyedHash(`${parsed.data.email}|${fingerprint.ipHash || "no-trusted-ip"}`, securityConfig.sessionSecret);
  const userAgent = request.headers.get("user-agent")?.slice(0, 512) || null;
  const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });
  const passwordHash = user?.passwordHash || await dummyHash;
  const passwordValid = await argon2.verify(passwordHash, parsed.data.password).catch(() => false);
  try {
    const response = await runLoginAttempt(prisma, {
      email: parsed.data.email, rateKey, verifiedPasswordHash: passwordHash, passwordValid,
      ipHash: fingerprint.ipHash, userAgent
    }, async (transaction, currentUser) => {
      const result = NextResponse.json(
        { user: { id: currentUser.id, email: currentUser.email, name: currentUser.name, role: currentUser.role } },
        { headers: privateHeaders }
      );
      await createSession(request, result, currentUser.id, transaction);
      return result;
    });
    return response || unauthorized();
  } catch {
    return NextResponse.json(
      { error: { code: "LOGIN_TEMPORARILY_UNAVAILABLE", message: "ระบบเข้าสู่ระบบไม่พร้อมชั่วคราว กรุณาลองอีกครั้ง" } },
      { status: 503, headers: privateHeaders }
    );
  }
}
