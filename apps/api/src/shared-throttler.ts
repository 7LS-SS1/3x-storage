import { Injectable, Module, OnModuleDestroy, ServiceUnavailableException } from "@nestjs/common";
import type { ThrottlerStorage } from "@nestjs/throttler";
import { createHash } from "node:crypto";
import { createRedisConnection } from "./redis-connection";

// One atomic rolling window across all API instances. Redis time avoids clock
// skew. Keys deliberately contain no application domain or deployment ID.
export const RATE_LIMIT_SCRIPT = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local ttl, limit, duration = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
local blocked = redis.call('PTTL', KEYS[2])
if blocked > 0 then
  return {limit + 1, math.max(0, redis.call('PTTL', KEYS[1])), 1, blocked}
end
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - ttl)
local count = redis.call('ZCARD', KEYS[1]) + 1
if count > limit then
  redis.call('SET', KEYS[2], '1', 'PX', duration)
  redis.call('DEL', KEYS[1])
  return {count, ttl, 1, duration}
end
redis.call('ZADD', KEYS[1], now, time[1] .. ':' .. time[2] .. ':' .. count)
redis.call('PEXPIRE', KEYS[1], ttl)
local first = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
return {count, math.max(0, tonumber(first[2]) + ttl - now), 0, 0}
`;

@Injectable()
export class SharedThrottlerStorage implements ThrottlerStorage, OnModuleDestroy {
  private readonly redis = createRedisConnection();

  async increment(key: string, ttl: number, limit: number, blockDuration: number, name: string) {
    const identity = createHash("sha256").update(`${name}:${key}`).digest("hex");
    const prefix = `3x-storage:rate-limit:{${identity}}`;
    try {
      const [totalHits, remaining, blocked, blockRemaining] = await this.redis.eval(
        RATE_LIMIT_SCRIPT, 2, `${prefix}:hits`, `${prefix}:block`, ttl, limit, blockDuration
      ) as [number, number, number, number];
      return {
        totalHits,
        timeToExpire: Math.ceil(remaining / 1000),
        isBlocked: blocked === 1,
        timeToBlockExpire: Math.ceil(blockRemaining / 1000)
      };
    } catch {
      // Never silently switch to per-process counters when Redis is unavailable.
      throw new ServiceUnavailableException("Rate limiting temporarily unavailable");
    }
  }

  onModuleDestroy() { this.redis.disconnect(); }
}

@Module({ providers: [SharedThrottlerStorage], exports: [SharedThrottlerStorage] })
export class SharedThrottlerModule {}
