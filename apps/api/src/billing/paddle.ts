import { createHmac, timingSafeEqual } from "node:crypto";
import type { ChannelEnvironment } from "@pc/protocol";
import { z } from "zod";

// Paddle Billing 的 REST 接口，只在服务端调用（浏览器被它的 CORS 挡着）。只用到下面这几个。

const bases: Record<ChannelEnvironment, string> = {
    production: "https://api.paddle.com",
    sandbox: "https://sandbox-api.paddle.com"
};

export type PaddleConfig = { environment: ChannelEnvironment; apiKey: string };

export class PaddleError extends Error {
    readonly status: number;
    readonly code: string;
    constructor(status: number, code: string, detail: string) {
        super(`paddle ${status} ${code}: ${detail}`);
        this.status = status;
        this.code = code;
    }
}

const errorBody = z.object({ error: z.object({ code: z.string(), detail: z.string().optional() }) });

type Fetch = typeof fetch;

async function request<T extends z.ZodType>(
    config: PaddleConfig,
    method: "GET" | "POST" | "PATCH",
    path: string,
    body: unknown,
    schema: T,
    fetchImpl: Fetch
): Promise<z.infer<T>> {
    const url = path.startsWith("https://") ? path : `${bases[config.environment]}${path}`;
    // 存下来的分页链接也只能指回 Paddle 自己
    if (!url.startsWith(bases[config.environment])) throw new PaddleError(0, "bad_url", url);
    const res = await fetchImpl(url, {
        method,
        headers: {
            "authorization": `Bearer ${config.apiKey}`,
            "paddle-version": "1",
            ...(body === undefined ? {} : { "content-type": "application/json" })
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000)
    });
    const json: unknown = await res.json().catch(() => null);
    if (!res.ok) {
        const parsed = errorBody.safeParse(json);
        throw new PaddleError(res.status, parsed.data?.error.code ?? "unknown", parsed.data?.error.detail ?? "");
    }
    return schema.parse(json);
}

const idData = z.object({ data: z.object({ id: z.string() }) });

/** 档位第一次同步时建的产品。游戏在浏览器里在线玩，按 SaaS 报税。 */
export async function createProduct(
    config: PaddleConfig,
    name: string,
    description: string,
    fetchImpl: Fetch = fetch
): Promise<string> {
    const body = { name, tax_category: "saas", ...(description ? { description } : {}) };
    return (await request(config, "POST", "/products", body, idData, fetchImpl)).data.id;
}

/** 新建一个自动续费的价格：每月或每年扣一次。金额是美分。 */
export async function createPrice(
    config: PaddleConfig,
    input: { productId: string; name: string; amount: number; months: 1 | 12 },
    fetchImpl: Fetch = fetch
): Promise<string> {
    const body = {
        product_id: input.productId,
        description: input.name,
        name: input.name,
        unit_price: { amount: String(input.amount), currency_code: "USD" },
        billing_cycle: input.months === 12 ? { interval: "year", frequency: 1 } : { interval: "month", frequency: 1 }
    };
    return (await request(config, "POST", "/prices", body, idData, fetchImpl)).data.id;
}

/** 下架 Paddle 上的旧价格（Paddle 不能删，只能归档）。已经在用它的订阅不受影响。 */
export async function archivePrice(config: PaddleConfig, priceId: string, fetchImpl: Fetch = fetch): Promise<void> {
    await request(config, "PATCH", `/prices/${encodeURIComponent(priceId)}`, { status: "archived" }, idData, fetchImpl);
}

/** 下单：建一笔交易，浏览器里用 Paddle.js 按交易号打开结账弹窗。custom_data 带上我们的订单号。 */
export async function createTransaction(
    config: PaddleConfig,
    input: { priceId: string; orderId: string; userId: string },
    fetchImpl: Fetch = fetch
): Promise<string> {
    const body = {
        items: [{ price_id: input.priceId, quantity: 1 }],
        custom_data: { orderId: input.orderId, userId: input.userId }
    };
    return (await request(config, "POST", "/transactions", body, idData, fetchImpl)).data.id;
}

export const paddleTransaction = z.looseObject({
    id: z.string(),
    status: z.string(),
    origin: z.string().nullish(),
    subscription_id: z.string().nullish(),
    custom_data: z.looseObject({ orderId: z.string().optional() }).nullish(),
    currency_code: z.string().nullish(),
    billing_period: z.object({ starts_at: z.string(), ends_at: z.string() }).nullish(),
    items: z
        .array(
            z.looseObject({
                price: z
                    .looseObject({
                        id: z.string(),
                        billing_cycle: z.object({ interval: z.string(), frequency: z.number() }).nullish()
                    })
                    .nullish()
            })
        )
        .nullish(),
    details: z
        .looseObject({ totals: z.looseObject({ subtotal: z.string(), grand_total: z.string() }).nullish() })
        .nullish()
});
export type PaddleTransaction = z.infer<typeof paddleTransaction>;

export async function getTransaction(config: PaddleConfig, id: string, fetchImpl: Fetch = fetch) {
    const schema = z.object({ data: paddleTransaction });
    return (await request(config, "GET", `/transactions/${encodeURIComponent(id)}`, undefined, schema, fetchImpl)).data;
}

export const paddleSubscription = z.looseObject({
    id: z.string(),
    status: z.string(),
    canceled_at: z.string().nullish(),
    current_billing_period: z.object({ starts_at: z.string(), ends_at: z.string() }).nullish(),
    scheduled_change: z.object({ action: z.string(), effective_at: z.string() }).nullish()
});
export type PaddleSubscription = z.infer<typeof paddleSubscription>;
const subscriptionData = z.object({ data: paddleSubscription });

export async function getSubscription(config: PaddleConfig, id: string, fetchImpl: Fetch = fetch) {
    const path = `/subscriptions/${encodeURIComponent(id)}`;
    return (await request(config, "GET", path, undefined, subscriptionData, fetchImpl)).data;
}

/** 取消自动续费：到这一期结束时取消（Paddle 记一个 scheduled_change），这一期照常用完。 */
export async function cancelSubscription(config: PaddleConfig, id: string, fetchImpl: Fetch = fetch) {
    const path = `/subscriptions/${encodeURIComponent(id)}/cancel`;
    return (await request(config, "POST", path, { effective_from: "next_billing_period" }, subscriptionData, fetchImpl))
        .data;
}

/** 恢复自动续费：去掉还没生效的取消。 */
export async function removeScheduledChange(config: PaddleConfig, id: string, fetchImpl: Fetch = fetch) {
    const path = `/subscriptions/${encodeURIComponent(id)}`;
    return (await request(config, "PATCH", path, { scheduled_change: null }, subscriptionData, fetchImpl)).data;
}

export const paddleEvent = z.object({
    event_id: z.string(),
    event_type: z.string(),
    occurred_at: z.string(),
    data: z.unknown()
});
export type PaddleEvent = z.infer<typeof paddleEvent>;

/** 我们关心的事件：首付和每期续费成功，订阅状态变化（取消、恢复、欠费）。 */
export const handledEventTypes = [
    "transaction.completed",
    "subscription.updated",
    "subscription.canceled",
    "subscription.past_due",
    "subscription.paused",
    "subscription.resumed"
] as const;

/**
 * 从 Paddle 拉事件（保留 90 天），按事件 id 从旧到新，after 是上次处理到的事件。
 * 局域网部署收不到 Webhook，靠它补；有 Webhook 时两边送来的同一条只处理一次。
 */
export async function listEvents(config: PaddleConfig, after: string | null, fetchImpl: Fetch = fetch) {
    const query = new URLSearchParams({
        order_by: "id[ASC]",
        per_page: "100",
        event_type: handledEventTypes.join(",")
    });
    if (after) query.set("after", after);
    const schema = z.object({
        data: z.array(paddleEvent),
        meta: z.object({ pagination: z.object({ has_more: z.boolean() }) })
    });
    const page = await request(config, "GET", `/events?${query.toString()}`, undefined, schema, fetchImpl);
    return { events: page.data, hasMore: page.meta.pagination.has_more };
}

/**
 * Webhook 验签：Paddle-Signature: ts=<秒>;h1=<hex>，签的是「ts:原始请求体」，HMAC-SHA256。
 * 重放无害（同一事件只处理一次），时间差放宽到 5 分钟，防止服务器时钟差一点就拒收。
 */
export function verifyWebhook(secret: string, header: string | undefined, body: string, now = Date.now()): boolean {
    if (!header) return false;
    const parts = new Map<string, string>();
    for (const part of header.split(";")) {
        const eq = part.indexOf("=");
        if (eq > 0) parts.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
    }
    const ts = Number(parts.get("ts"));
    const h1 = parts.get("h1");
    if (!Number.isFinite(ts) || !h1 || Math.abs(now / 1000 - ts) > 300) return false;
    const expected = createHmac("sha256", secret).update(`${ts}:${body}`).digest();
    const given = Buffer.from(h1, "hex");
    return given.length === expected.length && timingSafeEqual(given, expected);
}
