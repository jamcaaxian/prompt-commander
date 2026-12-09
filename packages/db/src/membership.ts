import { entitlementsSchema, noEntitlements, type Entitlements } from "@pc/protocol";
import { and, count, eq, gt, sql } from "drizzle-orm";
import type { Db } from "./index";
import { llmMatchUses, memberships, settings, tiers } from "./schema";

type Reader = Pick<Db, "select">;

/** 没有会员时的权益存在 settings 表 key 为 free 的一行；没设置过就什么都没有（只有付费档）。 */
export const freeEntitlementsKey = "free";

export async function readFreeEntitlements(db: Reader): Promise<Entitlements> {
    const [row] = await db.select().from(settings).where(eq(settings.key, freeEntitlementsKey));
    const parsed = entitlementsSchema.safeParse(row?.value);
    return parsed.success ? parsed.data : noEntitlements;
}

export type ActiveMembership = { membership: typeof memberships.$inferSelect; tier: typeof tiers.$inferSelect };

/** 现在有效的会员期；到期了或者从没买过是 null。 */
export async function activeMembership(db: Reader, userId: string, now = new Date()): Promise<ActiveMembership | null> {
    const [row] = await db
        .select({ membership: memberships, tier: tiers })
        .from(memberships)
        .innerJoin(tiers, eq(tiers.id, memberships.tierId))
        .where(and(eq(memberships.userId, userId), gt(memberships.endsAt, now)));
    return row ?? null;
}

/** 这个人现在的权益：有会员按档位，没有按 free。档位里存的东西坏了也按 free 算，不让人白用。 */
export async function entitlementsOf(
    db: Reader,
    userId: string,
    now = new Date()
): Promise<{ entitlements: Entitlements; active: ActiveMembership | null }> {
    const active = await activeMembership(db, userId, now);
    const parsed = entitlementsSchema.safeParse(active?.tier.entitlements);
    if (active && parsed.success) return { entitlements: parsed.data, active };
    return { entitlements: await readFreeEntitlements(db), active: null };
}

const beijingOffsetMs = 8 * 3600_000;

/** 北京时间的日期（YYYY-MM-DD）：打字指挥的次数按它算，0 点重置。 */
export const beijingDay = (t: Date) => new Date(t.getTime() + beijingOffsetMs).toISOString().slice(0, 10);

/** 下一个北京时间 0 点。 */
export function nextBeijingMidnight(t: Date): Date {
    const shifted = new Date(t.getTime() + beijingOffsetMs);
    shifted.setUTCHours(24, 0, 0, 0);
    return new Date(shifted.getTime() - beijingOffsetMs);
}

/** 今天（北京时间）已经用了几局打字指挥。 */
export async function matchesUsed(db: Reader, userId: string, now = new Date()): Promise<number> {
    const [row] = await db
        .select({ n: count() })
        .from(llmMatchUses)
        .where(and(eq(llmMatchUses.userId, userId), eq(llmMatchUses.day, beijingDay(now))));
    return row?.n ?? 0;
}

export type Admission = "ok" | "membership_required" | "quota_exhausted";

/**
 * 一局里打字指挥之前调用：这一局已经扣过就放行；没扣过就看今天还剩几局，够的话扣 1 次。
 * 同一个人同时在两局里第一次打字时，用事务级的咨询锁排队，不会多扣也不会超额。
 */
export async function admitMatch(db: Db, userId: string, matchId: string, now = new Date()): Promise<Admission> {
    return db.transaction(async tx => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`llm:${userId}`}, 0))`);
        const [used] = await tx
            .select({ day: llmMatchUses.day })
            .from(llmMatchUses)
            .where(and(eq(llmMatchUses.userId, userId), eq(llmMatchUses.matchId, matchId)));
        if (used) return "ok";
        const { entitlements, active } = await entitlementsOf(tx, userId, now);
        const limit = entitlements.llmMatchesPerDay;
        if (limit === 0) return active ? "quota_exhausted" : "membership_required";
        if ((await matchesUsed(tx, userId, now)) >= limit) return "quota_exhausted";
        await tx.insert(llmMatchUses).values({ userId, matchId, day: beijingDay(now), createdAt: now });
        return "ok";
    });
}
