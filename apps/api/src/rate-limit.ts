import type { Redis } from "ioredis";

/** 固定窗口计数。返回 0 表示放行，否则是还要等的秒数。 */
export async function hit(redis: Redis, key: string, limit: number, windowSeconds: number): Promise<number> {
    const k = `rl:${key}`;
    const results = await redis.multi().incr(k).ttl(k).exec();
    const count = Number(results?.[0]?.[1] ?? 0);
    const ttl = Number(results?.[1]?.[1] ?? -1);
    if (ttl < 0) await redis.expire(k, windowSeconds);
    return count > limit ? Math.max(ttl, 1) : 0;
}
