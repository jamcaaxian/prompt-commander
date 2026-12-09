import { memberships, orders, paymentEvents, tiers, users, type Db } from "@pc/db";
import { and, eq, gt, isNotNull, lte, or, sql } from "drizzle-orm";
import type { Deps } from "../deps";
import { reminderMail, smtpSend } from "../mail";
import { getSite } from "../site";
import { beijingTime, verifyNotify, yuanText } from "./alipay";
import { alipayConfig, paddleConfig, readPaddleCursor, savePaddleCursor, smtpConfig } from "./config";
import { applySubscription } from "./membership";
import { applyPaddleTransaction, markPaid } from "./orders";
import { getSubscription, listEvents, paddleSubscription, paddleTransaction, type PaddleEvent } from "./paddle";

// 付款渠道送来的消息：Paddle 事件（Webhook 推过来，或者后台任务按顺序拉）和支付宝异步通知。
// 同一条消息只处理一次（payment_events 的唯一键）；处理失败不记，下次再来。

async function seen(db: Db, channel: "alipay" | "paddle", eventId: string) {
    const [row] = await db
        .select({ id: paymentEvents.id })
        .from(paymentEvents)
        .where(and(eq(paymentEvents.channel, channel), eq(paymentEvents.eventId, eventId)));
    return row !== undefined;
}

async function record(
    db: Db,
    event: { channel: "alipay" | "paddle"; eventId: string; type: string; orderId: string | null; payload: unknown }
) {
    await db.insert(paymentEvents).values(event).onConflictDoNothing();
}

/** 处理一条 Paddle 事件。交易以事件里的为准；订阅不信事件里的旧快照，按事件去 Paddle 取现在的状态。 */
export async function handlePaddleEvent(deps: Deps, event: PaddleEvent) {
    if (await seen(deps.db, "paddle", event.event_id)) return;
    let orderId: string | null = null;
    if (event.event_type === "transaction.completed") {
        const txn = paddleTransaction.safeParse(event.data);
        if (!txn.success) return;
        orderId = txn.data.custom_data?.orderId ?? null;
        await applyPaddleTransaction(deps, txn.data, new Date(event.occurred_at));
    } else if (event.event_type.startsWith("subscription.")) {
        const sub = paddleSubscription.safeParse(event.data);
        const paddle = await paddleConfig(deps);
        if (!sub.success || !paddle) return;
        await applySubscription(deps.db, await getSubscription(paddle.config, sub.data.id, deps.http));
    } else {
        return;
    }
    await record(deps.db, {
        channel: "paddle",
        eventId: event.event_id,
        type: event.event_type,
        orderId,
        payload: event
    });
}

/**
 * 从上次处理到的地方往后拉 Paddle 事件，一次最多 5 页。某一条处理失败就停在它前面，下次从它开始重试。
 * 局域网里收不到 Webhook，靠它；收得到时也照跑，补上漏掉的。
 */
export async function pollPaddleEvents(deps: Deps) {
    const paddle = await paddleConfig(deps);
    if (!paddle) return;
    let cursor = await readPaddleCursor(deps.db);
    for (let page = 0; page < 5; page++) {
        const { events, hasMore } = await listEvents(paddle.config, cursor.after, deps.http);
        for (const event of events) {
            try {
                await handlePaddleEvent(deps, event);
            } catch (error) {
                console.error(
                    JSON.stringify({ msg: "paddle event failed", event: event.event_id, error: String(error) })
                );
                await savePaddleCursor(deps.db, cursor);
                return;
            }
            cursor = { after: event.event_id, lastEventAt: event.occurred_at };
        }
        await savePaddleCursor(deps.db, cursor);
        if (!hasMore || events.length === 0) return;
    }
}

/**
 * 支付宝异步通知（表单 POST）。验签、核对应用、收款账号、订单和金额都对上才算数；
 * 返回 true 时回复 success，false 时回复 fail（支付宝会按间隔重发，最多 25 小时）。
 */
export async function handleAlipayNotify(deps: Deps, params: Record<string, string>): Promise<boolean> {
    const alipay = await alipayConfig(deps);
    if (!alipay || !verifyNotify(params, alipay.config.alipayPublicKey)) return false;
    if (params.app_id !== alipay.config.appId) return false;
    const orderId = params.out_trade_no ?? "";
    const eventId = params.notify_id ?? `${orderId}:${params.trade_status ?? ""}:${params.gmt_payment ?? ""}`;
    const [order] = await deps.db
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.channel, "alipay")));
    // 验过签但不是我们的单（比如测试库重建过）：回 success 让它别再发
    if (!order) return true;
    if (order.appId !== params.app_id || order.sellerId !== params.seller_id) return false;
    if (params.total_amount !== yuanText(order.amount) || !params.trade_no) return false;
    const status = params.trade_status;
    if (status === "TRADE_SUCCESS" || status === "TRADE_FINISHED") {
        const paidAt = params.gmt_payment ? beijingDate(params.gmt_payment) : new Date();
        await markPaid(deps.db, order.id, { tradeNo: params.trade_no, paidAt: paidAt ?? new Date() });
    } else if (status === "TRADE_CLOSED") {
        await deps.db
            .update(orders)
            .set({ status: "closed", closedAt: new Date() })
            .where(and(eq(orders.id, order.id), eq(orders.status, "pending")));
    }
    await record(deps.db, {
        channel: "alipay",
        eventId,
        type: status ?? "unknown",
        orderId: order.id,
        payload: params
    });
    return true;
}

/** 支付宝通知里的时间是北京时间 yyyy-MM-dd HH:mm:ss。 */
function beijingDate(text: string): Date | null {
    const t = new Date(`${text.replace(" ", "T")}+08:00`);
    return Number.isNaN(t.getTime()) ? null : t;
}

/**
 * 到期提醒：不自动续费的会员期，到期前 7 天和 1 天各发一封。同一个到期时间每种只发一次，续费后到期时间变了再重新算。
 * 只发给验证过的邮箱。发信失败下次再试。
 */
export async function sendExpiryReminders(deps: Deps, now = new Date()) {
    const smtp = await smtpConfig(deps.db, deps.secrets);
    if (!smtp) return;
    const week = new Date(now.getTime() + 7 * 86_400_000);
    const day = new Date(now.getTime() + 86_400_000);
    const due = await deps.db
        .select({ membership: memberships, tierName: tiers.name, email: users.email, nickname: users.nickname })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .innerJoin(tiers, eq(tiers.id, memberships.tierId))
        .where(
            and(
                gt(memberships.endsAt, now),
                lte(memberships.endsAt, week),
                eq(memberships.autoRenew, false),
                eq(users.status, "active"),
                isNotNull(users.emailVerifiedAt),
                or(
                    sql`${memberships.remindedWeekFor} is distinct from ${memberships.endsAt}`,
                    and(
                        lte(memberships.endsAt, day),
                        sql`${memberships.remindedDayFor} is distinct from ${memberships.endsAt}`
                    )
                )
            )
        )
        .limit(100);
    if (due.length === 0) return;
    const site = (await getSite(deps.db)).name;
    const url = smtp.origin ? `${smtp.origin}/membership` : null;
    for (const { membership: m, tierName, email, nickname } of due) {
        const lastDay = m.endsAt <= day;
        // 买的时候就不到一天了，只发最后一封
        if (!lastDay && m.remindedWeekFor?.getTime() === m.endsAt.getTime()) continue;
        if (lastDay && m.remindedDayFor?.getTime() === m.endsAt.getTime()) continue;
        try {
            const endsAt = beijingTime(m.endsAt).slice(0, 16);
            await (deps.mail ?? smtpSend)(smtp, reminderMail(site, email, nickname, tierName, endsAt, url));
            await deps.db
                .update(memberships)
                .set(lastDay ? { remindedWeekFor: m.endsAt, remindedDayFor: m.endsAt } : { remindedWeekFor: m.endsAt })
                .where(and(eq(memberships.userId, m.userId), eq(memberships.endsAt, m.endsAt)));
        } catch (error) {
            console.error(JSON.stringify({ msg: "reminder mail failed", user: m.userId, error: String(error) }));
        }
    }
}
