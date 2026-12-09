import { randomInt } from "node:crypto";
import { isIP } from "node:net";
import { activeMembership, beijingDay, memberships, orders, tierPrices, tiers, users, type Db } from "@pc/db";
import type {
    AdminPurchaseView,
    CheckoutView,
    OrderChannel,
    OrderStatus,
    Page,
    PurchaseView,
    giftInput
} from "@pc/protocol";
import { and, count, desc, eq, gt, ilike, isNull, lt, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { z } from "zod";
import type { UserRow } from "../accounts";
import { audit } from "../audit";
import type { Deps, Meta } from "../deps";
import { AppError } from "../errors";
import { closeTrade, pagePayUrl, queryTrade, yuanText, type QueriedTrade } from "./alipay";
import { alipayConfig, alipayNotifyPath, paddleConfig, smtpConfig } from "./config";
import { createTransaction, getTransaction, type PaddleTransaction } from "./paddle";

// 订单状态机：待付款 → 已付款 / 已关闭；已关闭的单后来查到真的付了钱，照样记为已付款（钱的事实优先）；
// 已付款 → 已退款（管理员在渠道后台退完钱以后在这里记录，按这一笔加的时间扣回会员期）。

export type OrderRow = typeof orders.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** 支付宝二维码的付款期限：签进订单的绝对截止时间。 */
export const alipayPayMinutes = 30;
/** 截止以后再查这么久，防止截止前一刻付的钱被漏掉。 */
const lateGraceMs = 2 * 60_000;
/** Paddle 待付款的单放这么久没付就关掉（只是本地关，Paddle 那边的交易不会被扣款）。 */
const paddlePendingMs = 24 * 3600_000;

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** PC + 北京日期 + 6 位随机：同时是支付宝的商户订单号。 */
export const newOrderId = (now = new Date()) =>
    `PC${beijingDay(now).replaceAll("-", "")}${Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("")}`;

/** 按日历加月：1 月 31 日加一个月是 2 月最后一天。 */
export function addMonths(t: Date, months: number): Date {
    const d = new Date(t);
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + months);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
    return d;
}

const iso = (t: Date | null) => t?.toISOString() ?? null;

export const toPurchaseView = (o: OrderRow, tierName: string): PurchaseView => ({
    id: o.id,
    channel: o.channel,
    status: o.status,
    tier: { id: o.tierId, name: tierName },
    months: o.months,
    days: o.days,
    amount: o.amount,
    currency: o.currency,
    createdAt: o.createdAt.toISOString(),
    expiresAt: iso(o.expiresAt),
    paidAt: iso(o.paidAt),
    closedAt: iso(o.closedAt),
    refundedAt: iso(o.refundedAt)
});

async function purchase(db: Pick<Db, "select">, id: string, userId?: string): Promise<PurchaseView | null> {
    const [row] = await db
        .select({ order: orders, tierName: tiers.name })
        .from(orders)
        .innerJoin(tiers, eq(tiers.id, orders.tierId))
        .where(and(eq(orders.id, id), userId ? eq(orders.userId, userId) : undefined));
    return row ? toPurchaseView(row.order, row.tierName) : null;
}

export async function myOrders(db: Db, userId: string): Promise<PurchaseView[]> {
    const rows = await db
        .select({ order: orders, tierName: tiers.name })
        .from(orders)
        .innerJoin(tiers, eq(tiers.id, orders.tierId))
        .where(eq(orders.userId, userId))
        .orderBy(desc(orders.createdAt))
        .limit(50);
    return rows.map(r => toPurchaseView(r.order, r.tierName));
}

/** 下单 IP：去掉 IPv4 映射前缀，不是合法地址就不传。 */
function tradeIp(ip: string | null): string | null {
    const plain = ip?.replace(/^::ffff:/, "") ?? null;
    return plain && isIP(plain) ? plain : null;
}

export type CheckoutContext = { origin: string; ip: string | null; siteName: string };

/**
 * 下单。规则：后台配了发信就要先验证邮箱；会员期内只能用原来的方式续——支付宝买的只能再用支付宝顺延、
 * 自动续费期间两种都不能买，换渠道等到期以后。
 */
export async function checkout(
    deps: Deps,
    user: UserRow,
    priceId: string,
    ctx: CheckoutContext
): Promise<CheckoutView> {
    const { db } = deps;
    if ((await smtpConfig(db, deps.secrets)) && !user.emailVerifiedAt) throw new AppError("email_unverified");
    const [row] = await db
        .select({ price: tierPrices, tier: tiers })
        .from(tierPrices)
        .innerJoin(tiers, eq(tiers.id, tierPrices.tierId))
        .where(eq(tierPrices.id, priceId));
    if (!row || !row.price.listed || !row.tier.listed) throw new AppError("plan_unavailable");
    const { price, tier } = row;
    const now = new Date();
    const active = await activeMembership(db, user.id, now);
    if (active) {
        if (active.membership.kind === "recurring" || price.channel === "paddle")
            throw new AppError("channel_conflict");
        if (active.tier.id !== tier.id) throw new AppError("plan_unavailable");
    }

    if (price.channel === "alipay") {
        const alipay = await alipayConfig(deps);
        if (!alipay?.enabled) throw new AppError("channel_disabled");
        // 同一个价格还有没过期的待付款单：直接接着付这一单，不重复下单
        const [open] = await db
            .select()
            .from(orders)
            .where(
                and(
                    eq(orders.userId, user.id),
                    eq(orders.priceId, price.id),
                    eq(orders.status, "pending"),
                    gt(orders.expiresAt, new Date(now.getTime() + 5 * 60_000))
                )
            )
            .orderBy(desc(orders.createdAt))
            .limit(1);
        if (open?.qrUrl && open.payUrl && open.appId === alipay.config.appId) {
            return {
                channel: "alipay",
                order: toPurchaseView(open, tier.name),
                qrUrl: open.qrUrl,
                pageUrl: open.payUrl
            };
        }
        const id = newOrderId(now);
        const expiresAt = new Date(now.getTime() + alipayPayMinutes * 60_000);
        const input = {
            orderId: id,
            amount: price.amount,
            subject: `${ctx.siteName} ${tier.name} ${price.months} 个月`,
            expiresAt,
            notifyUrl: ctx.origin + alipayNotifyPath,
            returnUrl: `${ctx.origin}/membership`,
            clientIp: tradeIp(ctx.ip)
        };
        const qrUrl = pagePayUrl(alipay.config, input, true, now);
        const payUrl = pagePayUrl(alipay.config, input, false, now);
        const [order] = await db
            .insert(orders)
            .values({
                id,
                userId: user.id,
                tierId: tier.id,
                priceId: price.id,
                channel: "alipay",
                status: "pending",
                months: price.months,
                amount: price.amount,
                currency: price.currency,
                environment: alipay.config.environment,
                appId: alipay.config.appId,
                sellerId: alipay.config.sellerId,
                qrUrl,
                payUrl,
                createdAt: now,
                expiresAt
            })
            .returning();
        return { channel: "alipay", order: toPurchaseView(order!, tier.name), qrUrl, pageUrl: payUrl };
    }

    const paddle = await paddleConfig(deps);
    if (!paddle?.enabled) throw new AppError("channel_disabled");
    if (!price.paddlePriceId || price.paddleAmount !== price.amount) throw new AppError("plan_unavailable");
    const id = newOrderId(now);
    const [order] = await db
        .insert(orders)
        .values({
            id,
            userId: user.id,
            tierId: tier.id,
            priceId: price.id,
            channel: "paddle",
            status: "pending",
            months: price.months,
            amount: price.amount,
            currency: price.currency,
            environment: paddle.config.environment,
            createdAt: now,
            expiresAt: new Date(now.getTime() + paddlePendingMs)
        })
        .returning();
    let transactionId: string;
    try {
        transactionId = await createTransaction(
            paddle.config,
            { priceId: price.paddlePriceId, orderId: id, userId: user.id },
            deps.http
        );
    } catch (error) {
        console.error(JSON.stringify({ msg: "paddle create transaction failed", order: id, error: String(error) }));
        await db.update(orders).set({ status: "closed", closedAt: new Date() }).where(eq(orders.id, id));
        throw new AppError("payment_failed");
    }
    await db.update(orders).set({ channelTradeNo: transactionId }).where(eq(orders.id, id));
    return { channel: "paddle", order: toPurchaseView(order!, tier.name), transactionId };
}

/** 继续付一张支付宝待付款单：弹窗重新打开时用同一个二维码。 */
export async function resumeCheckout(db: Db, userId: string, id: string): Promise<CheckoutView> {
    const [row] = await db
        .select({ order: orders, tierName: tiers.name })
        .from(orders)
        .innerJoin(tiers, eq(tiers.id, orders.tierId))
        .where(and(eq(orders.id, id), eq(orders.userId, userId)));
    if (!row) throw new AppError("not_found");
    const { order } = row;
    const live = order.status === "pending" && order.expiresAt !== null && order.expiresAt > new Date();
    if (order.channel !== "alipay" || !live || !order.qrUrl || !order.payUrl) throw new AppError("order_not_pending");
    return { channel: "alipay", order: toPurchaseView(order, row.tierName), qrUrl: order.qrUrl, pageUrl: order.payUrl };
}

/**
 * 玩家看自己的一张单（付款弹窗每隔几秒问一次）。待付款时顺便向渠道查一下（同一张单最多 3 秒一次）：
 * 局域网里收不到通知，靠这个及时到账。
 */
export async function getMyOrder(deps: Deps, userId: string, id: string): Promise<PurchaseView> {
    const [order] = await deps.db
        .select()
        .from(orders)
        .where(and(eq(orders.id, id), eq(orders.userId, userId)));
    if (!order) throw new AppError("not_found");
    const due = !order.checkedAt || Date.now() - order.checkedAt.getTime() > 3000;
    if (order.status === "pending" && due) {
        await syncPendingOrder(deps, order).catch(error =>
            console.warn(JSON.stringify({ msg: "order query failed", order: id, error: String(error) }))
        );
    }
    return (await purchase(deps.db, id, userId))!;
}

// —— 到账 ——

type PaidFact = {
    tradeNo: string;
    paidAt: Date;
    /** Paddle：这一期的订阅和结束时间 */
    subscriptionId?: string | null;
    periodEnd?: Date | null;
};

/**
 * 记为已付款并开通或顺延会员。同一张单重复到账（重复通知、轮询和查单同时到）只算一次。
 * 返回这次是不是真的改了状态。
 */
export async function markPaid(db: Db, orderId: string, fact: PaidFact): Promise<boolean> {
    return db.transaction(async tx => {
        const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
        if (!order || order.status === "paid" || order.status === "refunded") {
            if (order?.status === "paid" && order.channelTradeNo && order.channelTradeNo !== fact.tradeNo) {
                console.error(JSON.stringify({ msg: "order paid twice", order: orderId, tradeNo: fact.tradeNo }));
            }
            return false;
        }
        const now = fact.paidAt;
        const [current] = await tx.select().from(memberships).where(eq(memberships.userId, order.userId)).for("update");
        const live = current && current.endsAt > now ? current : null;
        let periodStart: Date;
        let periodEnd: Date;
        let values: typeof memberships.$inferInsert;
        if (order.channel === "paddle") {
            periodStart = now;
            periodEnd = fact.periodEnd ?? addMonths(now, order.months ?? 1);
            const endsAt = live && live.endsAt > periodEnd ? live.endsAt : periodEnd;
            values = {
                userId: order.userId,
                tierId: order.tierId,
                kind: "recurring",
                endsAt,
                autoRenew: true,
                paddleSubscriptionId: fact.subscriptionId ?? live?.paddleSubscriptionId ?? null
            };
        } else {
            // 支付宝：接着现在的会员期往后加 N 个月（正常情况下这时只会是预付或没有会员）
            periodStart = live ? live.endsAt : now;
            periodEnd = addMonths(periodStart, order.months ?? 1);
            values =
                live?.kind === "recurring" ?
                    { ...live, endsAt: periodEnd, updatedAt: new Date() }
                :   {
                        userId: order.userId,
                        tierId: order.tierId,
                        kind: "prepaid",
                        endsAt: periodEnd,
                        autoRenew: false
                    };
        }
        await tx
            .insert(memberships)
            .values(values)
            .onConflictDoUpdate({
                target: memberships.userId,
                set: {
                    tierId: values.tierId,
                    kind: values.kind,
                    endsAt: values.endsAt,
                    autoRenew: values.autoRenew ?? false,
                    paddleSubscriptionId: values.paddleSubscriptionId ?? null,
                    updatedAt: new Date()
                }
            });
        await tx
            .update(orders)
            .set({
                status: "paid",
                paidAt: now,
                closedAt: null,
                channelTradeNo: fact.tradeNo,
                paddleSubscriptionId: fact.subscriptionId ?? null,
                periodStart,
                periodEnd
            })
            .where(eq(orders.id, orderId));
        return true;
    });
}

async function closeLocally(db: Db, orderId: string) {
    await db
        .update(orders)
        .set({ status: "closed", closedAt: new Date() })
        .where(and(eq(orders.id, orderId), eq(orders.status, "pending")));
}

/** 支付宝的单只能用下单时的那个应用查：后台中途换了应用或环境，就先不动它。 */
async function alipayFor(deps: Deps, order: OrderRow) {
    const alipay = await alipayConfig(deps);
    if (!alipay || alipay.config.appId !== order.appId || alipay.config.environment !== order.environment) return null;
    return alipay.config;
}

/** 按支付宝查到的交易状态处理一张单：付了就到账，超时没付就关单。 */
async function applyTrade(deps: Deps, order: OrderRow, trade: QueriedTrade, now: Date) {
    const expired = order.expiresAt !== null && order.expiresAt.getTime() < now.getTime();
    if (trade.kind === "not_found") {
        // 买家从没扫过码：过了截止时间（再多等一会儿）就可以关
        if (order.status === "pending" && order.expiresAt && order.expiresAt.getTime() + lateGraceMs < now.getTime()) {
            await closeLocally(deps.db, order.id);
        }
        return;
    }
    if (trade.status === "TRADE_SUCCESS" || trade.status === "TRADE_FINISHED") {
        if (trade.totalAmount !== yuanText(order.amount)) {
            console.error(JSON.stringify({ msg: "alipay amount mismatch", order: order.id, got: trade.totalAmount }));
            return;
        }
        await markPaid(deps.db, order.id, { tradeNo: trade.tradeNo, paidAt: now });
        return;
    }
    if (trade.status === "TRADE_CLOSED") return closeLocally(deps.db, order.id);
    if (trade.status === "WAIT_BUYER_PAY" && expired && order.status === "pending") {
        const config = await alipayFor(deps, order);
        if (!config) return;
        if (await closeTrade(config, order.id, deps.http)) return closeLocally(deps.db, order.id);
        // 关单时状态已经变了（可能刚付了）：再查一次按实际状态处理
        const again = await queryTrade(config, order.id, deps.http);
        if (again.kind === "trade" && again.status !== "WAIT_BUYER_PAY") await applyTrade(deps, order, again, now);
    }
}

async function syncPendingOrder(deps: Deps, order: OrderRow) {
    if (order.channel === "alipay") return syncAlipayOrder(deps, order);
    if (order.channel !== "paddle" || !order.channelTradeNo) return;
    const paddle = await paddleConfig(deps);
    if (!paddle || paddle.config.environment !== order.environment) return;
    await deps.db.update(orders).set({ checkedAt: new Date() }).where(eq(orders.id, order.id));
    await applyPaddleTransaction(deps, await getTransaction(paddle.config, order.channelTradeNo, deps.http));
}

/** 向支付宝查一张单并按结果处理。网络或验签失败往外抛，不当成「查无交易」。 */
export async function syncAlipayOrder(deps: Deps, order: OrderRow, now = new Date()) {
    const config = await alipayFor(deps, order);
    if (!config) return;
    await deps.db.update(orders).set({ checkedAt: now }).where(eq(orders.id, order.id));
    await applyTrade(deps, order, await queryTrade(config, order.id, deps.http), now);
}

/**
 * 关掉一张待付款单（玩家取消或管理员关单）。支付宝：先查，没付就向支付宝关单再本地关；
 * 查单或关单失败也先在本地关掉，后台任务在付款截止前后继续查，真付了照样到账。
 */
async function closeOrder(deps: Deps, order: OrderRow) {
    if (order.status !== "pending") throw new AppError("order_not_pending");
    if (order.channel === "alipay") {
        const config = await alipayFor(deps, order);
        if (config) {
            try {
                const trade = await queryTrade(config, order.id, deps.http);
                if (trade.kind === "trade" && trade.status === "WAIT_BUYER_PAY") {
                    await closeTrade(config, order.id, deps.http);
                } else if (trade.kind === "trade") {
                    await applyTrade(deps, order, trade, new Date());
                }
            } catch (error) {
                console.warn(JSON.stringify({ msg: "alipay close failed", order: order.id, error: String(error) }));
            }
        }
    }
    await closeLocally(deps.db, order.id);
}

export async function cancelMyOrder(deps: Deps, userId: string, id: string) {
    const [order] = await deps.db
        .select()
        .from(orders)
        .where(and(eq(orders.id, id), eq(orders.userId, userId)));
    if (!order) throw new AppError("not_found");
    await closeOrder(deps, order);
}

/**
 * Paddle 交易付完了：首付对上我们的订单就到账；续费（订阅自己扣的）就新记一笔、顺延会员期。
 * 首付的单按交易号认。Paddle 会把首付时的 custom_data 抄到之后每一期的续费交易上，
 * 所以订单号只在那一单还没记交易号、而且不是续费交易时才拿来认。
 */
export async function applyPaddleTransaction(deps: Deps, txn: PaddleTransaction, now = new Date()) {
    if (txn.status !== "completed") return;
    const periodEnd = txn.billing_period ? new Date(txn.billing_period.ends_at) : null;
    const orderId = txn.custom_data?.orderId;
    let [order] = await deps.db
        .select()
        .from(orders)
        .where(and(eq(orders.channel, "paddle"), eq(orders.channelTradeNo, txn.id)));
    if (!order && orderId && txn.origin !== "subscription_recurring") {
        [order] = await deps.db
            .select()
            .from(orders)
            .where(and(eq(orders.id, orderId), eq(orders.channel, "paddle"), isNull(orders.channelTradeNo)));
    }
    if (order) {
        await markPaid(deps.db, order.id, {
            tradeNo: txn.id,
            paidAt: now,
            subscriptionId: txn.subscription_id ?? null,
            periodEnd
        });
        return;
    }
    if (!txn.subscription_id) return;
    await deps.db.transaction(async tx => {
        const [member] = await tx
            .select()
            .from(memberships)
            .where(eq(memberships.paddleSubscriptionId, txn.subscription_id!))
            .for("update");
        if (!member) {
            // 钱收了却对不上会员期（比如会员期被改成了别的）：记下来，管理员去 Paddle 后台处理
            const detail = { msg: "paddle renewal without membership", txn: txn.id, subscription: txn.subscription_id };
            console.warn(JSON.stringify(detail));
            return;
        }
        const paddlePriceId = txn.items?.[0]?.price?.id;
        const [price] =
            paddlePriceId ? await tx.select().from(tierPrices).where(eq(tierPrices.paddlePriceId, paddlePriceId)) : [];
        const cycle = txn.items?.[0]?.price?.billing_cycle;
        const months = price?.months ?? (cycle?.interval === "year" ? 12 * cycle.frequency : (cycle?.frequency ?? 1));
        const amount = price?.amount ?? Number(txn.details?.totals?.subtotal ?? 0);
        const [inserted] = await tx
            .insert(orders)
            .values({
                id: newOrderId(now),
                userId: member.userId,
                tierId: member.tierId,
                priceId: price?.id ?? null,
                channel: "paddle",
                status: "paid",
                months,
                amount: Number.isSafeInteger(amount) ? amount : 0,
                currency: "USD",
                channelTradeNo: txn.id,
                paddleSubscriptionId: txn.subscription_id,
                periodStart: txn.billing_period ? new Date(txn.billing_period.starts_at) : now,
                periodEnd,
                createdAt: now,
                paidAt: now
            })
            .onConflictDoNothing()
            .returning({ id: orders.id });
        if (inserted && periodEnd && periodEnd > member.endsAt) {
            await tx
                .update(memberships)
                .set({ endsAt: periodEnd, updatedAt: now })
                .where(eq(memberships.userId, member.userId));
        }
    });
}

// —— 后台 ——

const actors = alias(users, "actor");

const adminView = (r: {
    order: OrderRow;
    tierName: string;
    user: { id: string; nickname: string; email: string };
    actor: { id: string; nickname: string } | null;
}): AdminPurchaseView => ({
    ...toPurchaseView(r.order, r.tierName),
    user: r.user,
    channelTradeNo: r.order.channelTradeNo,
    note: r.order.note,
    actor: r.actor
});

function adminSelect(db: Pick<Db, "select">) {
    return db
        .select({
            order: orders,
            tierName: tiers.name,
            user: { id: users.id, nickname: users.nickname, email: users.email },
            actor: { id: actors.id, nickname: actors.nickname }
        })
        .from(orders)
        .innerJoin(tiers, eq(tiers.id, orders.tierId))
        .innerJoin(users, eq(users.id, orders.userId))
        .leftJoin(actors, eq(actors.id, orders.actorId));
}

export async function adminOrder(db: Db, id: string): Promise<AdminPurchaseView> {
    const [row] = await adminSelect(db).where(eq(orders.id, id));
    if (!row) throw new AppError("not_found");
    return adminView(row);
}

export async function listOrders(
    db: Db,
    filter: { q: string; status: OrderStatus | "all"; channel: OrderChannel | "all" },
    page: number,
    size: number
): Promise<Page<AdminPurchaseView>> {
    const pattern = `%${filter.q.replaceAll(/[\\%_]/g, m => `\\${m}`)}%`;
    const where = and(
        filter.q ?
            or(ilike(orders.id, pattern), ilike(users.email, pattern), ilike(users.nickname, pattern))
        :   undefined,
        filter.status === "all" ? undefined : eq(orders.status, filter.status),
        filter.channel === "all" ? undefined : eq(orders.channel, filter.channel)
    );
    const [rows, [total]] = await Promise.all([
        adminSelect(db)
            .where(where)
            .orderBy(desc(orders.createdAt))
            .limit(size)
            .offset((page - 1) * size),
        db.select({ n: count() }).from(orders).innerJoin(users, eq(users.id, orders.userId)).where(where)
    ]);
    return { items: rows.map(adminView), total: total?.n ?? 0 };
}

async function loadOrder(db: Db, id: string) {
    const [order] = await db.select().from(orders).where(eq(orders.id, id));
    if (!order) throw new AppError("not_found");
    return order;
}

/** 后台「向渠道查单」：支付宝查交易，Paddle 查交易，按结果到账或关单。 */
export async function adminQueryOrder(deps: Deps, actorId: string, id: string, meta: Meta) {
    const order = await loadOrder(deps.db, id);
    try {
        if (order.channel === "alipay") {
            const config = await alipayFor(deps, order);
            if (!config) throw new AppError("channel_disabled");
            await syncAlipayOrder(deps, order);
        } else if (order.channel === "paddle" && order.channelTradeNo) {
            const paddle = await paddleConfig(deps);
            if (!paddle || paddle.config.environment !== order.environment) throw new AppError("channel_disabled");
            await applyPaddleTransaction(deps, await getTransaction(paddle.config, order.channelTradeNo, deps.http));
        }
    } catch (error) {
        if (error instanceof AppError) throw error;
        console.error(JSON.stringify({ msg: "order query failed", order: id, error: String(error) }));
        throw new AppError("payment_failed");
    }
    await audit(deps.db, { actorId, action: "order.query", target: id }, meta);
    return adminOrder(deps.db, id);
}

export async function adminCloseOrder(deps: Deps, actorId: string, id: string, meta: Meta) {
    await closeOrder(deps, await loadOrder(deps.db, id));
    await audit(deps.db, { actorId, action: "order.close", target: id }, meta);
    return adminOrder(deps.db, id);
}

/**
 * 记录退款：钱已经在支付宝或 Paddle 后台退了，这里把单记为已退款，并按这一笔加的时长把会员期扣回去
 * （扣到现在以前就是马上到期）。
 */
export async function refundOrder(deps: Deps, actorId: string, id: string, note: string, meta: Meta) {
    await deps.db.transaction(async tx => {
        const [order] = await tx.select().from(orders).where(eq(orders.id, id)).for("update");
        if (!order) throw new AppError("not_found");
        if (order.status !== "paid") throw new AppError("order_not_paid");
        const now = new Date();
        await tx.update(orders).set({ status: "refunded", refundedAt: now, note, actorId }).where(eq(orders.id, id));
        if (order.periodStart && order.periodEnd) {
            const span = order.periodEnd.getTime() - order.periodStart.getTime();
            const [member] = await tx
                .select()
                .from(memberships)
                .where(eq(memberships.userId, order.userId))
                .for("update");
            if (member) {
                const endsAt = new Date(Math.max(now.getTime(), member.endsAt.getTime() - span));
                await tx
                    .update(memberships)
                    .set({ endsAt, updatedAt: now })
                    .where(eq(memberships.userId, order.userId));
            }
        }
        await audit(tx, { actorId, action: "order.refund", target: id, detail: { note } }, meta);
    });
    return adminOrder(deps.db, id);
}

/** 管理员赠送 N 天会员：记一张「赠送」单。自动续费中的人不能送（两种会员期不叠加）。 */
export async function giftMembership(
    deps: Deps,
    actorId: string,
    userId: string,
    input: z.infer<typeof giftInput>,
    meta: Meta
) {
    await deps.db.transaction(async tx => {
        const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId));
        const [tier] = await tx.select().from(tiers).where(eq(tiers.id, input.tierId));
        if (!user || !tier) throw new AppError("not_found");
        const now = new Date();
        const [current] = await tx.select().from(memberships).where(eq(memberships.userId, userId)).for("update");
        const live = current && current.endsAt > now ? current : null;
        if (live?.kind === "recurring") throw new AppError("channel_conflict");
        if (live && live.tierId !== tier.id) throw new AppError("plan_unavailable");
        const periodStart = live ? live.endsAt : now;
        const periodEnd = new Date(periodStart.getTime() + input.days * 86_400_000);
        await upsertPrepaid(tx, userId, tier.id, periodEnd);
        const id = newOrderId(now);
        await tx
            .insert(orders)
            .values({
                id,
                userId,
                tierId: tier.id,
                channel: "gift",
                status: "paid",
                days: input.days,
                amount: 0,
                currency: "CNY",
                periodStart,
                periodEnd,
                note: input.note || null,
                actorId,
                createdAt: now,
                paidAt: now
            });
        await audit(tx, { actorId, action: "membership.gift", target: userId, detail: { ...input, order: id } }, meta);
    });
}

async function upsertPrepaid(tx: Tx, userId: string, tierId: string, endsAt: Date) {
    await tx
        .insert(memberships)
        .values({ userId, tierId, kind: "prepaid", endsAt })
        .onConflictDoUpdate({
            target: memberships.userId,
            set: {
                tierId,
                kind: "prepaid",
                endsAt,
                autoRenew: false,
                paddleSubscriptionId: null,
                updatedAt: new Date()
            }
        });
}

// —— 后台任务用 ——

/** 要向支付宝查的单：待付款的，和截止前后刚关掉的（防漏掉最后一刻付的钱）。查过的 20 秒内不再查。 */
export async function alipayOrdersToCheck(db: Db, now = new Date()) {
    return db
        .select()
        .from(orders)
        .where(
            and(
                eq(orders.channel, "alipay"),
                or(
                    eq(orders.status, "pending"),
                    and(eq(orders.status, "closed"), gt(orders.expiresAt, new Date(now.getTime() - lateGraceMs)))
                ),
                or(isNull(orders.checkedAt), lt(orders.checkedAt, new Date(now.getTime() - 20_000)))
            )
        )
        .orderBy(orders.createdAt)
        .limit(20);
}

/** Paddle 待付款太久的单在本地关掉。之后真付了（事件里看到），照样到账。 */
export async function closeStalePaddleOrders(db: Db, now = new Date()) {
    await db
        .update(orders)
        .set({ status: "closed", closedAt: now })
        .where(and(eq(orders.channel, "paddle"), eq(orders.status, "pending"), lt(orders.expiresAt, now)));
}
