import {
    entitlementsOf,
    matchesUsed,
    memberships,
    nextBeijingMidnight,
    readFreeEntitlements,
    tiers,
    type Db
} from "@pc/db";
import { entitlementsSchema, type AdminMembershipView, type MembershipView } from "@pc/protocol";
import { and, eq, gt, inArray } from "drizzle-orm";
import type { UserRow } from "../accounts";
import { audit } from "../audit";
import type { Deps, Meta } from "../deps";
import { AppError } from "../errors";
import { alipayConfig, paddleConfig, smtpConfig } from "./config";
import { cancelSubscription, removeScheduledChange, type PaddleSubscription } from "./paddle";

/**
 * 会员页和顶栏要的全部：当前会员期、权益、今天的打字次数，以及现在能用哪个渠道买。
 * 只能用当前渠道续：预付期内只能再用支付宝顺延；自动续费期内两种都不能买；到期以后随便选。
 */
export async function membershipView(deps: Deps, userId: string, now = new Date()): Promise<MembershipView> {
    const [{ entitlements, active }, used, alipay, paddle] = await Promise.all([
        entitlementsOf(deps.db, userId, now),
        matchesUsed(deps.db, userId, now),
        alipayConfig(deps),
        paddleConfig(deps)
    ]);
    const kind = active?.membership.kind ?? null;
    return {
        tier: active ? { id: active.tier.id, name: active.tier.name } : null,
        kind,
        endsAt: active?.membership.endsAt.toISOString() ?? null,
        autoRenew: active?.membership.autoRenew ?? false,
        entitlements,
        quota: {
            used: Math.min(used, entitlements.llmMatchesPerDay),
            limit: entitlements.llmMatchesPerDay,
            resetsAt: nextBeijingMidnight(now).toISOString()
        },
        canBuy: {
            alipay: (alipay?.enabled ?? false) && kind !== "recurring",
            paddle: (paddle?.enabled ?? false) && kind === null
        }
    };
}

/** Paddle 订阅现在的状态写回会员期：取消了就不再自动续费，立即取消的会员期截到取消时间。 */
export async function applySubscription(db: Db, sub: PaddleSubscription, now = new Date()) {
    const [member] = await db.select().from(memberships).where(eq(memberships.paddleSubscriptionId, sub.id));
    if (!member) return;
    const renewing =
        (sub.status === "active" || sub.status === "trialing" || sub.status === "past_due")
        && sub.scheduled_change?.action !== "cancel"
        && sub.scheduled_change?.action !== "pause";
    let endsAt = member.endsAt;
    if (sub.status === "canceled") {
        const canceledAt = new Date(sub.canceled_at ?? now);
        if (canceledAt < endsAt) endsAt = canceledAt;
    }
    if (renewing === member.autoRenew && endsAt.getTime() === member.endsAt.getTime()) return;
    await db
        .update(memberships)
        .set({ autoRenew: renewing, endsAt, updatedAt: new Date() })
        .where(eq(memberships.userId, member.userId));
}

/** 在我们的会员页上取消或恢复 Paddle 自动续费：先改 Paddle，再按它返回的订阅状态写回。 */
export async function setAutoRenew(deps: Deps, userId: string, on: boolean, meta: Meta): Promise<MembershipView> {
    const [member] = await deps.db.select().from(memberships).where(eq(memberships.userId, userId));
    if (!member || member.endsAt <= new Date() || member.kind !== "recurring" || !member.paddleSubscriptionId) {
        throw new AppError("plan_unavailable");
    }
    const paddle = await paddleConfig(deps);
    if (!paddle) throw new AppError("channel_disabled");
    try {
        const sub =
            on ?
                await removeScheduledChange(paddle.config, member.paddleSubscriptionId, deps.http)
            :   await cancelSubscription(paddle.config, member.paddleSubscriptionId, deps.http);
        await applySubscription(deps.db, sub);
    } catch (error) {
        console.error(JSON.stringify({ msg: "paddle renewal change failed", user: userId, error: String(error) }));
        throw new AppError("payment_failed");
    }
    await audit(
        deps.db,
        {
            actorId: userId,
            action: on ? "membership.resume" : "membership.cancel",
            target: member.paddleSubscriptionId
        },
        meta
    );
    return membershipView(deps, userId);
}

export type UserFlags = { emailVerified: boolean; badge: boolean; membership: AdminMembershipView | null };

/**
 * 一批用户的邮箱验证、会员标识和会员概况（用户接口和后台用户列表用）。
 * 没配发信时不要求验证邮箱，都算已验证。
 */
export async function userFlags(deps: Deps, list: UserRow[], now = new Date()): Promise<Map<string, UserFlags>> {
    if (list.length === 0) return new Map();
    const [smtp, free, rows] = await Promise.all([
        smtpConfig(deps.db, deps.secrets),
        readFreeEntitlements(deps.db),
        deps.db
            .select({ membership: memberships, tier: tiers })
            .from(memberships)
            .innerJoin(tiers, eq(tiers.id, memberships.tierId))
            .where(
                and(
                    inArray(
                        memberships.userId,
                        list.map(u => u.id)
                    ),
                    gt(memberships.endsAt, now)
                )
            )
    ]);
    const active = new Map(rows.map(r => [r.membership.userId, r]));
    return new Map(
        list.map(u => {
            const row = active.get(u.id);
            const tierEntitlements = row ? entitlementsSchema.safeParse(row.tier.entitlements) : null;
            const entitlements = tierEntitlements?.success ? tierEntitlements.data : free;
            return [
                u.id,
                {
                    emailVerified: !smtp || u.emailVerifiedAt !== null,
                    badge: entitlements.memberBadge,
                    membership:
                        row ?
                            {
                                tier: { id: row.tier.id, name: row.tier.name },
                                kind: row.membership.kind,
                                endsAt: row.membership.endsAt.toISOString(),
                                autoRenew: row.membership.autoRenew
                            }
                        :   null
                }
            ];
        })
    );
}
