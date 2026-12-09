import { randomBytes } from "node:crypto";
import { freeEntitlementsKey, orders, readFreeEntitlements, settings, tierPrices, tiers, type Db } from "@pc/db";
import {
    channelCurrency,
    entitlementsSchema,
    type AdminTiersView,
    type AdminTierView,
    type Entitlements,
    type StoreView,
    type TierInput
} from "@pc/protocol";
import { and, asc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { audit } from "../audit";
import type { Deps, Meta } from "../deps";
import { AppError } from "../errors";
import { alipayConfig, paddleConfig } from "./config";
import { archivePrice, createPrice, createProduct } from "./paddle";

type TierRow = typeof tiers.$inferSelect;
type PriceRow = typeof tierPrices.$inferSelect;

const randomId = (prefix: string) => `${prefix}_${randomBytes(6).toString("hex")}`;

/** 默认的「会员」档：空库第一次启动时建好，价格和权益之后在后台改。 */
export async function seedTiers(db: Db) {
    await db.transaction(async tx => {
        const [any] = await tx.select({ id: tiers.id }).from(tiers).limit(1);
        if (any) return;
        await tx
            .insert(tiers)
            .values({
                id: "member",
                name: "会员",
                entitlements: {
                    llmMatchesPerDay: 50,
                    memberBadge: true,
                    memberAvatars: true,
                    coachMode: false,
                    voice: false
                }
            });
        const prices = [
            ["alipay", 1800, 1],
            ["alipay", 4800, 3],
            ["alipay", 16800, 12],
            ["paddle", 299, 1],
            ["paddle", 2999, 12]
        ] as const;
        await tx
            .insert(tierPrices)
            .values(
                prices.map(([channel, amount, months], sort) => ({
                    id: randomId("price"),
                    tierId: "member",
                    channel,
                    currency: channelCurrency[channel],
                    amount,
                    months,
                    sort
                }))
            );
    });
}

/** Paddle 上的价格和我们的对得上：建过，而且金额一样。 */
const paddleSynced = (p: PriceRow) => p.paddlePriceId !== null && p.paddleAmount === p.amount;

const parseEntitlements = (t: TierRow): Entitlements => {
    const parsed = entitlementsSchema.safeParse(t.entitlements);
    return parsed.success ? parsed.data : readFreeFallback;
};
const readFreeFallback: Entitlements = {
    llmMatchesPerDay: 0,
    memberBadge: false,
    memberAvatars: false,
    coachMode: false,
    voice: false
};

async function loadTiers(db: Pick<Db, "select">, where?: ReturnType<typeof eq>) {
    const [tierRows, priceRows] = await Promise.all([
        db.select().from(tiers).where(where).orderBy(asc(tiers.sort), asc(tiers.createdAt)),
        db.select().from(tierPrices).orderBy(asc(tierPrices.sort), asc(tierPrices.createdAt))
    ]);
    return tierRows.map(tier => ({ tier, prices: priceRows.filter(p => p.tierId === tier.id) }));
}

/** 会员页：上架的档位里上架的价格；渠道没开的价格不给，Paddle 价格要同步好了才给。 */
export async function storeView(deps: Deps): Promise<StoreView> {
    const [alipay, paddle, all] = await Promise.all([
        alipayConfig(deps),
        paddleConfig(deps),
        loadTiers(deps.db, eq(tiers.listed, true))
    ]);
    const alipayOpen = alipay?.enabled ?? false;
    const paddleOpen = paddle?.enabled ?? false;
    return {
        tiers: all
            .map(({ tier, prices }) => ({
                id: tier.id,
                name: tier.name,
                description: tier.description,
                entitlements: parseEntitlements(tier),
                prices: prices
                    .filter(p => p.listed)
                    .filter(p => (p.channel === "alipay" ? alipayOpen : paddleOpen && paddleSynced(p)))
                    .map(p => ({
                        id: p.id,
                        channel: p.channel,
                        currency: p.currency,
                        amount: p.amount,
                        months: p.months,
                        listed: p.listed
                    }))
            }))
            .filter(t => t.prices.length > 0),
        alipay: alipayOpen,
        paddle:
            paddle && paddleOpen ? { environment: paddle.config.environment, clientToken: paddle.clientToken } : null
    };
}

const adminTierView = ({ tier, prices }: { tier: TierRow; prices: PriceRow[] }): AdminTierView => ({
    id: tier.id,
    name: tier.name,
    description: tier.description,
    listed: tier.listed,
    entitlements: parseEntitlements(tier),
    prices: prices.map(p => ({
        id: p.id,
        channel: p.channel,
        currency: p.currency,
        amount: p.amount,
        months: p.months,
        listed: p.listed,
        paddle:
            p.channel === "paddle" ? { priceId: paddleSynced(p) ? p.paddlePriceId : null, error: p.paddleError } : null
    }))
});

export async function adminTiers(db: Db): Promise<AdminTiersView> {
    const [free, all] = await Promise.all([readFreeEntitlements(db), loadTiers(db)]);
    return { free, tiers: all.map(adminTierView) };
}

export async function saveFreeEntitlements(db: Db, actorId: string, value: Entitlements, meta: Meta) {
    await db.transaction(async tx => {
        await tx
            .insert(settings)
            .values({ key: freeEntitlementsKey, value, updatedBy: actorId })
            .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: actorId, updatedAt: new Date() } });
        await audit(tx, { actorId, action: "tiers.free.update", detail: value }, meta);
    });
    return adminTiers(db);
}

/**
 * 新建或修改档位和它的价格。卖过的价格（有订单引用）不能改渠道和时长，从列表里去掉时只是下架；
 * 没卖过的直接删。Paddle 只能按月或按年。存完以后把 Paddle 价格同步上去（失败不影响保存，记在价格上）。
 */
export async function saveTier(
    deps: Deps,
    actorId: string,
    id: string | null,
    input: TierInput,
    meta: Meta
): Promise<AdminTierView> {
    for (const p of input.prices) {
        if (p.channel === "paddle" && p.months !== 1 && p.months !== 12) throw new AppError("bad_request", "months");
    }
    const tierId = await deps.db.transaction(async tx => {
        const now = new Date();
        let tier: TierRow | undefined;
        if (id === null) {
            [tier] = await tx
                .insert(tiers)
                .values({
                    id: randomId("tier"),
                    name: input.name,
                    description: input.description,
                    listed: input.listed,
                    entitlements: input.entitlements,
                    sort: 100
                })
                .returning();
        } else {
            const [found] = await tx.select().from(tiers).where(eq(tiers.id, id)).for("update");
            if (!found) throw new AppError("not_found");
            [tier] = await tx
                .update(tiers)
                .set({
                    name: input.name,
                    description: input.description,
                    listed: input.listed,
                    entitlements: input.entitlements,
                    updatedAt: now
                })
                .where(eq(tiers.id, id))
                .returning();
        }
        const saved = tier!;
        const existing = await tx.select().from(tierPrices).where(eq(tierPrices.tierId, saved.id));
        const sold = new Set(
            existing.length === 0 ?
                []
            :   (
                    await tx
                        .selectDistinct({ id: orders.priceId })
                        .from(orders)
                        .where(
                            inArray(
                                orders.priceId,
                                existing.map(p => p.id)
                            )
                        )
                ).map(r => r.id)
        );
        const kept = new Set<string>();
        for (const [sort, p] of input.prices.entries()) {
            const old = p.id ? existing.find(e => e.id === p.id) : undefined;
            if (p.id && !old) throw new AppError("bad_request", "prices");
            if (old) {
                if (sold.has(old.id) && (old.channel !== p.channel || old.months !== p.months)) {
                    throw new AppError("bad_request", "months");
                }
                kept.add(old.id);
                await tx
                    .update(tierPrices)
                    .set({
                        channel: p.channel,
                        currency: channelCurrency[p.channel],
                        amount: p.amount,
                        months: p.months,
                        listed: p.listed,
                        sort,
                        // 时长变了，Paddle 上的旧价格（扣款周期）不能再用
                        ...(old.months === p.months ? {} : { paddleAmount: null }),
                        updatedAt: now
                    })
                    .where(eq(tierPrices.id, old.id));
            } else {
                await tx
                    .insert(tierPrices)
                    .values({
                        id: randomId("price"),
                        tierId: saved.id,
                        channel: p.channel,
                        currency: channelCurrency[p.channel],
                        amount: p.amount,
                        months: p.months,
                        listed: p.listed,
                        sort
                    });
            }
        }
        for (const old of existing) {
            if (kept.has(old.id)) continue;
            if (sold.has(old.id)) {
                await tx.update(tierPrices).set({ listed: false, updatedAt: now }).where(eq(tierPrices.id, old.id));
            } else {
                await tx.delete(tierPrices).where(eq(tierPrices.id, old.id));
            }
        }
        await audit(
            tx,
            { actorId, action: id === null ? "tiers.create" : "tiers.update", target: saved.id, detail: input },
            meta
        );
        return saved.id;
    });
    await syncPaddlePrices(deps, tierId);
    const [result] = await loadTiers(deps.db, eq(tiers.id, tierId));
    return adminTierView(result!);
}

/**
 * 把还没同步的 Paddle 价格建到 Paddle 上：档位第一次同步时先建产品；金额或时长变了就新建一个价格、把旧的归档。
 * 没录 Paddle 密钥时什么都不做（价格先存着，录好以后由后台任务补上）。
 */
export async function syncPaddlePrices(deps: Deps, tierId?: string) {
    const paddle = await paddleConfig(deps);
    if (!paddle) return;
    const pending = await deps.db
        .select({ price: tierPrices, tier: tiers })
        .from(tierPrices)
        .innerJoin(tiers, eq(tiers.id, tierPrices.tierId))
        .where(
            and(
                eq(tierPrices.channel, "paddle"),
                tierId ? eq(tierPrices.tierId, tierId) : undefined,
                or(isNull(tierPrices.paddleAmount), ne(tierPrices.paddleAmount, tierPrices.amount))
            )
        )
        .orderBy(asc(tierPrices.tierId), asc(tierPrices.sort));
    for (const { price, tier } of pending) {
        try {
            let productId = tier.paddleProductId;
            if (!productId) {
                productId = await createProduct(paddle.config, tier.name, tier.description, deps.http);
                await deps.db.update(tiers).set({ paddleProductId: productId }).where(eq(tiers.id, tier.id));
                tier.paddleProductId = productId;
            }
            const months = price.months === 12 ? 12 : 1;
            const name = `${tier.name}（${months === 12 ? "按年" : "按月"}）`;
            const newId = await createPrice(
                paddle.config,
                { productId, name, amount: price.amount, months },
                deps.http
            );
            if (price.paddlePriceId) {
                await archivePrice(paddle.config, price.paddlePriceId, deps.http).catch(() => {});
            }
            await deps.db
                .update(tierPrices)
                .set({ paddlePriceId: newId, paddleAmount: price.amount, paddleError: null })
                .where(eq(tierPrices.id, price.id));
        } catch (error) {
            const message = error instanceof Error ? error.message.slice(0, 200) : "同步失败";
            await deps.db.update(tierPrices).set({ paddleError: message }).where(eq(tierPrices.id, price.id));
        }
    }
}
