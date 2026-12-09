import { createHmac, createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { admitMatch, memberships, orders, tierPrices, tiers, users } from "@pc/db";
import {
    adminPurchaseView,
    adminTiersView,
    adminUserView,
    checkoutView,
    membershipView,
    page,
    purchaseView,
    storeView,
    userView,
    type CheckoutView
} from "@pc/protocol";
import { asc, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { rawObject, rsaSign, rsaVerify, signContent, verifyNotify, loadPublicKey } from "../src/billing/alipay";
import { pollPaddleEvents, sendExpiryReminders } from "../src/billing/events";
import { addMonths } from "../src/billing/orders";
import { verifyWebhook } from "../src/billing/paddle";
import { harness, type FakeHttp } from "./harness";

const h = harness();

// —— 假的支付宝：商户一对钥匙（我们签名），支付宝一对钥匙（它签响应和通知）——

const merchant = generateKeyPairSync("rsa", { modulusLength: 2048 });
const alipayKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const appId = "9021000100000001";
const sellerId = "2088000000000001";

type Trade = { status: "WAIT_BUYER_PAY" | "TRADE_CLOSED" | "TRADE_SUCCESS"; tradeNo: string; amount: string };

function alipayReply(method: string, node: Record<string, unknown>) {
    const raw = JSON.stringify(node);
    const sign = createSign("RSA-SHA256").update(raw).sign(alipayKeys.privateKey, "base64");
    return new Response(`{"${method.replaceAll(".", "_")}_response":${raw},"sign":"${sign}"}`);
}

/** 按 trades 里记的交易状态回应查单和关单；请求必须带着商户私钥的有效签名。 */
function alipayGateway(trades: Map<string, Trade>): FakeHttp {
    return (url, init) => {
        expect(url.origin).toBe("https://openapi-sandbox.dl.alipaydev.com");
        const params = Object.fromEntries(new URLSearchParams(typeof init.body === "string" ? init.body : ""));
        expect(rsaVerify(signContent(params, ["sign"]), params.sign ?? "", merchant.publicKey)).toBe(true);
        const method = params.method ?? "";
        const orderId = String(JSON.parse(params.biz_content ?? "{}").out_trade_no);
        const trade = trades.get(orderId);
        if (!trade) {
            return alipayReply(method, { code: "40004", msg: "Business Failed", sub_code: "ACQ.TRADE_NOT_EXIST" });
        }
        if (method === "alipay.trade.query") {
            return alipayReply(method, {
                code: "10000",
                msg: "Success",
                out_trade_no: orderId,
                trade_no: trade.tradeNo,
                trade_status: trade.status,
                total_amount: trade.amount
            });
        }
        if (method === "alipay.trade.close") {
            if (trade.status !== "WAIT_BUYER_PAY") {
                return alipayReply(method, {
                    code: "40004",
                    msg: "Business Failed",
                    sub_code: "ACQ.TRADE_STATUS_ERROR"
                });
            }
            trade.status = "TRADE_CLOSED";
            return alipayReply(method, { code: "10000", msg: "Success", out_trade_no: orderId });
        }
        throw new Error(`没准备 ${method}`);
    };
}

function notifyBody(orderId: string, amount: string, overrides: Record<string, string> = {}) {
    const params: Record<string, string> = {
        notify_time: "2026-12-09 12:00:01",
        notify_type: "trade_status_sync",
        notify_id: randomUUID(),
        app_id: appId,
        charset: "utf-8",
        version: "1.0",
        sign_type: "RSA2",
        trade_no: `2026120922001${Math.floor(Math.random() * 1e9)}`,
        out_trade_no: orderId,
        total_amount: amount,
        trade_status: "TRADE_SUCCESS",
        seller_id: sellerId,
        gmt_payment: "2026-12-09 12:00:00",
        ...overrides
    };
    const sign = rsaSign(signContent(params, ["sign", "sign_type"]), alipayKeys.privateKey);
    return new URLSearchParams({ ...params, sign }).toString();
}

/** 支付宝服务器发来的通知：表单 POST，没有 Origin 头。 */
async function postNotify(body: string) {
    const res = await h.app.request("/api/payments/alipay/notify", {
        method: "POST",
        headers: { "host": "game.test", "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
        body
    });
    return res.text();
}

async function enableAlipay(admin: Awaited<ReturnType<typeof h.admin>>) {
    const res = await admin.put("/api/admin/payments/alipay", {
        enabled: true,
        environment: "sandbox",
        appId,
        sellerId,
        // 开放平台工具给的是一整行 base64：私钥 PKCS1、支付宝公钥 SPKI
        privateKey: merchant.privateKey.export({ type: "pkcs1", format: "der" }).toString("base64"),
        alipayPublicKey: alipayKeys.publicKey.export({ type: "spki", format: "der" }).toString("base64")
    });
    expect(res.status).toBe(200);
    return res;
}

async function enableSmtp(admin: Awaited<ReturnType<typeof h.admin>>) {
    const res = await admin.put("/api/admin/smtp", {
        enabled: true,
        host: "smtp.example.com",
        port: 465,
        secure: true,
        username: "noreply@example.com",
        password: "smtp-secret-1",
        fromName: "Prompt Commander",
        fromAddress: "noreply@example.com"
    });
    expect(res.status).toBe(200);
}

const alipayPrice = async (months: number) => {
    const store = storeView.parse((await h.client().get("/api/store")).json);
    const price = store.tiers[0]?.prices.find(p => p.channel === "alipay" && p.months === months);
    if (!price) throw new Error(`没有 ${months} 个月的支付宝价格`);
    return price;
};

const membershipOf = async (userId: string) => {
    const [row] = await h.db.select().from(memberships).where(eq(memberships.userId, userId));
    return row;
};

const near = (a: Date | string | null | undefined, b: Date) =>
    expect(Math.abs(new Date(a ?? 0).getTime() - b.getTime())).toBeLessThan(60_000);

describe("支付宝签名", () => {
    it("待签名串按参数名排序、去掉空值；验签只认原文", () => {
        expect(signContent({ b: "2", a: "1", sign: "x", c: " " }, ["sign"])).toBe("a=1&b=2");
        expect(signContent({ sign_type: "RSA2", sign: "s", app_id: "1" }, ["sign"])).toBe("app_id=1&sign_type=RSA2");
        const signature = rsaSign("a=1&b=2", merchant.privateKey);
        expect(rsaVerify("a=1&b=2", signature, merchant.publicKey)).toBe(true);
        expect(rsaVerify("a=1&b=3", signature, merchant.publicKey)).toBe(false);
        expect(rsaVerify("a=1&b=2", "not-base64", merchant.publicKey)).toBe(false);
    });

    it("从响应原文里取出节点：字符串里的括号和转义引号不影响", () => {
        const body = '{"x_response":{"a":"}{\\"","b":{"c":1}},"sign":"abc"}';
        expect(rawObject(body, "x_response")).toBe('{"a":"}{\\"","b":{"c":1}}');
        expect(rawObject(body, "missing")).toBeNull();
    });

    it("通知验签：去掉 sign 和 sign_type；改了任何一个参数都不过", () => {
        const key = loadPublicKey(alipayKeys.publicKey.export({ type: "spki", format: "pem" }).toString());
        const params = Object.fromEntries(new URLSearchParams(notifyBody("PC20261209ABCDEF", "18.00")));
        expect(verifyNotify(params, key)).toBe(true);
        expect(verifyNotify({ ...params, total_amount: "0.01" }, key)).toBe(false);
        expect(verifyNotify({ ...params, sign_type: "RSA" }, key)).toBe(false);
    });
});

describe("Paddle Webhook 验签", () => {
    it("签的是「时间戳:原文」，过期或被改过都不过", () => {
        const now = Date.now();
        const ts = Math.floor(now / 1000);
        const body = '{"event_id":"evt_1"}';
        const h1 = createHmac("sha256", "whsec").update(`${ts}:${body}`).digest("hex");
        expect(verifyWebhook("whsec", `ts=${ts};h1=${h1}`, body, now)).toBe(true);
        expect(verifyWebhook("whsec", `ts=${ts};h1=${h1}`, `${body} `, now)).toBe(false);
        expect(verifyWebhook("other", `ts=${ts};h1=${h1}`, body, now)).toBe(false);
        expect(verifyWebhook("whsec", `ts=${ts};h1=${h1}`, body, now + 600_000)).toBe(false);
        expect(verifyWebhook("whsec", undefined, body, now)).toBe(false);
    });
});

describe("会员页和档位", () => {
    it("空库自带「会员」档和 5 个价格；渠道没开时会员页什么都买不了", async () => {
        const admin = await h.admin();
        const tiersView = adminTiersView.parse((await admin.get("/api/admin/tiers")).json);
        expect(tiersView.free.llmMatchesPerDay).toBe(0);
        expect(tiersView.tiers).toHaveLength(1);
        expect(tiersView.tiers[0]).toMatchObject({ id: "member", name: "会员", listed: true });
        expect(tiersView.tiers[0]?.entitlements.llmMatchesPerDay).toBe(50);
        expect(tiersView.tiers[0]?.prices.map(p => [p.channel, p.amount, p.months])).toEqual([
            ["alipay", 1800, 1],
            ["alipay", 4800, 3],
            ["alipay", 16800, 12],
            ["paddle", 299, 1],
            ["paddle", 2999, 12]
        ]);

        const store = storeView.parse((await h.client().get("/api/store")).json);
        expect(store).toEqual({ tiers: [], alipay: false, paddle: null });

        const p = await h.player(1);
        const view = membershipView.parse((await p.get("/api/membership")).json);
        expect(view).toMatchObject({ tier: null, kind: null, canBuy: { alipay: false, paddle: false } });
        expect(view.quota).toMatchObject({ used: 0, limit: 0 });
        expect((await p.post("/api/orders", { priceId: tiersView.tiers[0]?.prices[0]?.id })).json.error.code).toBe(
            "channel_disabled"
        );
    });

    it("密钥加密存库、接口只说录没录过；读不出来的密钥直接拒绝", async () => {
        const admin = await h.admin();
        const bad = await admin.put("/api/admin/payments/alipay", {
            enabled: true,
            environment: "sandbox",
            appId,
            sellerId,
            privateKey: "not-a-key"
        });
        expect(bad.status).toBe(400);
        const saved = await enableAlipay(admin);
        expect(saved.json).toMatchObject({
            enabled: true,
            privateKeySet: true,
            alipayPublicKeySet: true,
            notifyUrl: "http://game.test/api/payments/alipay/notify"
        });
        expect(JSON.stringify(saved.json)).not.toContain("MII");
        const logs = JSON.stringify((await admin.get("/api/admin/audit-logs")).json);
        expect(logs).toContain("payments.alipay.update");
        expect(logs).not.toContain("MII");
    });

    it("专属头像只有会员能选；会员到期后已经在用的不收回", async () => {
        const admin = await h.admin();
        const p = await h.player(1);
        const me = userView.parse((await p.get("/api/me")).json);
        expect(me).toMatchObject({ emailVerified: true, badge: false });
        const crown = { face: "crown", color: "#8fd3ff" };
        expect((await p.patch("/api/me", { avatar: crown })).json.error.code).toBe("member_only");

        expect(
            (await admin.post(`/api/admin/users/${me.id}/gift`, { tierId: "member", days: 3, note: "" })).status
        ).toBe(204);
        const after = userView.parse((await p.patch("/api/me", { avatar: crown })).json);
        expect(after).toMatchObject({ badge: true, avatar: crown });

        await h.db.update(memberships).set({ endsAt: new Date(Date.now() - 1000) });
        expect(userView.parse((await p.get("/api/me")).json).badge).toBe(false);
        expect((await p.patch("/api/me", { avatar: { ...crown, color: "#ffb547" } })).status).toBe(200);
        expect((await p.patch("/api/me", { avatar: { face: "halo", color: "#ffb547" } })).status).toBe(403);
    });
});

describe("支付宝下单和到账", () => {
    it("下单给出签好名的二维码和收银台链接；查单到账后开通会员，再买顺延", async () => {
        const admin = await h.admin();
        await enableAlipay(admin);
        const trades = new Map<string, Trade>();
        h.http(alipayGateway(trades));
        const p = await h.player(1);
        const me = userView.parse((await p.get("/api/me")).json);
        expect(membershipView.parse((await p.get("/api/membership")).json).canBuy).toEqual({
            alipay: true,
            paddle: false
        });

        const price = await alipayPrice(1);
        const res = await p.post("/api/orders", { priceId: price.id }, { "x-forwarded-for": "203.0.113.9" });
        expect(res.status).toBe(200);
        const co = checkoutView.parse(res.json);
        if (co.channel !== "alipay") throw new Error("应该是支付宝");
        expect(co.order).toMatchObject({ status: "pending", amount: 1800, currency: "CNY", months: 1 });
        expect(co.order.id).toMatch(/^PC\d{8}[A-Z0-9]{6}$/);

        const qr = new URL(co.qrUrl);
        expect(qr.origin + qr.pathname).toBe("https://openapi-sandbox.dl.alipaydev.com/gateway.do");
        const params = Object.fromEntries(qr.searchParams);
        expect(params).toMatchObject({ app_id: appId, method: "alipay.trade.page.pay", sign_type: "RSA2" });
        expect(params.notify_url).toBe("http://game.test/api/payments/alipay/notify");
        expect(rsaVerify(signContent(params, ["sign"]), params.sign ?? "", merchant.publicKey)).toBe(true);
        const biz = JSON.parse(params.biz_content ?? "{}");
        expect(biz).toMatchObject({
            out_trade_no: co.order.id,
            total_amount: "18.00",
            product_code: "FAST_INSTANT_TRADE_PAY",
            qr_pay_mode: "4",
            qrcode_width: "188"
        });
        expect(JSON.parse(biz.business_params)).toEqual({ mc_create_trade_ip: "203.0.113.9" });
        const cashier = JSON.parse(new URL(co.pageUrl).searchParams.get("biz_content") ?? "{}");
        expect(cashier.qr_pay_mode).toBeUndefined();
        expect(new URL(co.pageUrl).searchParams.get("return_url")).toBe("http://game.test/membership");

        // 同一个价格再点一次：接着付刚才那一单
        const again = checkoutView.parse((await p.post("/api/orders", { priceId: price.id })).json);
        expect(again.order.id).toBe(co.order.id);
        expect(checkoutView.parse((await p.get(`/api/orders/${co.order.id}/checkout`)).json).order.id).toBe(
            co.order.id
        );

        // 还没扫码：查无交易，单子还在待付款
        expect(purchaseView.parse((await p.get(`/api/orders/${co.order.id}`)).json).status).toBe("pending");
        // 付了：下一次查单就到账
        trades.set(co.order.id, { status: "TRADE_SUCCESS", tradeNo: "2026120922001400001", amount: "18.00" });
        await h.db.update(orders).set({ checkedAt: null });
        const paid = purchaseView.parse((await p.get(`/api/orders/${co.order.id}`)).json);
        expect(paid.status).toBe("paid");
        const first = await membershipOf(me.id);
        expect(first).toMatchObject({ tierId: "member", kind: "prepaid", autoRenew: false });
        near(first?.endsAt, addMonths(new Date(), 1));

        const view = membershipView.parse((await p.get("/api/membership")).json);
        expect(view).toMatchObject({
            tier: { id: "member" },
            kind: "prepaid",
            canBuy: { alipay: true, paddle: false }
        });
        expect(view.quota.limit).toBe(50);
        expect(userView.parse((await p.get("/api/me")).json).badge).toBe(true);

        // 预付期内再买 3 个月：从现在的到期时间往后加，通知到账
        const three = checkoutView.parse((await p.post("/api/orders", { priceId: (await alipayPrice(3)).id })).json);
        expect(await postNotify(notifyBody(three.order.id, "48.00"))).toBe("success");
        near((await membershipOf(me.id))?.endsAt, addMonths(first!.endsAt, 3));
        // 同一笔通知重发：不会再加
        const sameAgain = notifyBody(three.order.id, "48.00", { notify_id: "same" });
        expect(await postNotify(sameAgain)).toBe("success");
        expect(await postNotify(sameAgain)).toBe("success");
        near((await membershipOf(me.id))?.endsAt, addMonths(first!.endsAt, 3));

        const mine = (await p.get("/api/me/orders")).json;
        expect(mine.map((o: { status: string }) => o.status)).toEqual(["paid", "paid"]);
    });

    it("通知要验签、核对应用、收款账号和金额，对不上回 fail 不到账", async () => {
        const admin = await h.admin();
        await enableAlipay(admin);
        h.http(alipayGateway(new Map()));
        const p = await h.player(1);
        const co = checkoutView.parse((await p.post("/api/orders", { priceId: (await alipayPrice(1)).id })).json);
        const tampered = new URLSearchParams(notifyBody(co.order.id, "18.00"));
        tampered.set("trade_status", "TRADE_FINISHED");
        expect(await postNotify(tampered.toString())).toBe("fail");
        expect(await postNotify(notifyBody(co.order.id, "0.01"))).toBe("fail");
        expect(await postNotify(notifyBody(co.order.id, "18.00", { seller_id: "2088999999999999" }))).toBe("fail");
        expect(await postNotify(notifyBody(co.order.id, "18.00", { app_id: "9021000199999999" }))).toBe("fail");
        expect(purchaseView.parse((await p.get(`/api/orders/${co.order.id}`)).json).status).toBe("pending");
        // 验过签、但不是我们的单：回 success 让它别再发
        expect(await postNotify(notifyBody("PC20200101AAAAAA", "18.00"))).toBe("success");
    });

    it("取消时向支付宝关单；关掉以后才付的钱照样到账", async () => {
        const admin = await h.admin();
        await enableAlipay(admin);
        const trades = new Map<string, Trade>();
        h.http(alipayGateway(trades));
        const p = await h.player(1);
        const co = checkoutView.parse((await p.post("/api/orders", { priceId: (await alipayPrice(1)).id })).json);
        trades.set(co.order.id, { status: "WAIT_BUYER_PAY", tradeNo: "2026120922001400002", amount: "18.00" });
        expect((await p.post(`/api/orders/${co.order.id}/cancel`)).status).toBe(204);
        expect(trades.get(co.order.id)?.status).toBe("TRADE_CLOSED");
        const closed = purchaseView.parse((await p.get(`/api/orders/${co.order.id}`)).json);
        expect(closed.status).toBe("closed");
        expect((await p.post(`/api/orders/${co.order.id}/cancel`)).json.error.code).toBe("order_not_pending");

        expect(await postNotify(notifyBody(co.order.id, "18.00"))).toBe("success");
        expect(purchaseView.parse((await p.get(`/api/orders/${co.order.id}`)).json).status).toBe("paid");
    });

    it("过了付款截止时间还没付：后台查单时向支付宝关单", async () => {
        const admin = await h.admin();
        await enableAlipay(admin);
        const trades = new Map<string, Trade>();
        h.http(alipayGateway(trades));
        const p = await h.player(1);
        const co = checkoutView.parse((await p.post("/api/orders", { priceId: (await alipayPrice(1)).id })).json);
        trades.set(co.order.id, { status: "WAIT_BUYER_PAY", tradeNo: "2026120922001400003", amount: "18.00" });
        await h.db.update(orders).set({ expiresAt: new Date(Date.now() - 1000), checkedAt: null });
        const queried = adminPurchaseView.parse((await admin.post(`/api/admin/orders/${co.order.id}/query`, {})).json);
        expect(queried.status).toBe("closed");
        expect(trades.get(co.order.id)?.status).toBe("TRADE_CLOSED");
    });
});

describe("后台：赠送和退款", () => {
    it("赠送记一张赠送单；退款按这一笔的时长扣回会员期", async () => {
        const admin = await h.admin();
        await enableAlipay(admin);
        h.http(alipayGateway(new Map()));
        const p = await h.player(1);
        const me = userView.parse((await p.get("/api/me")).json);

        expect(
            (await admin.post(`/api/admin/users/${me.id}/gift`, { tierId: "member", days: 10, note: "内测" })).status
        ).toBe(204);
        const gifted = await membershipOf(me.id);
        near(gifted?.endsAt, new Date(Date.now() + 10 * 86_400_000));

        const co = checkoutView.parse((await p.post("/api/orders", { priceId: (await alipayPrice(1)).id })).json);
        expect(await postNotify(notifyBody(co.order.id, "18.00"))).toBe("success");
        near((await membershipOf(me.id))?.endsAt, addMonths(gifted!.endsAt, 1));

        const list = page(adminPurchaseView).parse((await admin.get("/api/admin/orders?channel=gift")).json);
        expect(list.total).toBe(1);
        expect(list.items[0]).toMatchObject({ channel: "gift", status: "paid", days: 10, note: "内测", amount: 0 });
        expect(list.items[0]?.actor?.nickname).toBe("指挥官");
        const byEmail = page(adminPurchaseView).parse((await admin.get("/api/admin/orders?q=p1%40example")).json);
        expect(byEmail.total).toBe(2);

        const listed = page(adminUserView).parse((await admin.get("/api/admin/users?q=p1")).json);
        expect(listed.items[0]?.membership).toMatchObject({
            tier: { name: "会员" },
            kind: "prepaid",
            autoRenew: false
        });

        expect((await admin.post(`/api/admin/orders/${co.order.id}/refund`, { note: "" })).status).toBe(400);
        const refunded = adminPurchaseView.parse(
            (await admin.post(`/api/admin/orders/${co.order.id}/refund`, { note: "玩家申请" })).json
        );
        expect(refunded).toMatchObject({ status: "refunded", note: "玩家申请" });
        near((await membershipOf(me.id))?.endsAt, gifted!.endsAt);
        expect((await admin.post(`/api/admin/orders/${co.order.id}/refund`, { note: "再退" })).json.error.code).toBe(
            "order_not_paid"
        );
        const actions = JSON.stringify((await admin.get("/api/admin/audit-logs")).json);
        expect(actions).toContain("membership.gift");
        expect(actions).toContain("order.refund");
        expect((await p.get("/api/admin/orders")).status).toBe(403);
    });
});

type Sub = { id: string; status: string; scheduled_change: { action: string; effective_at: string } | null };
type PaddleState = { events: { event_id: string }[]; sub: Sub; prices: number; txn?: unknown };
const paddleJson = (data: unknown) => Response.json({ data });

/** Paddle 的 transaction.completed 事件：带订单号的是首付，不带的是订阅自己扣的续费。 */
const completed = (id: string, txn: string, orderId: string, endsAt: string, origin = "web") => ({
    event_id: id,
    event_type: "transaction.completed",
    occurred_at: new Date().toISOString(),
    data: {
        id: txn,
        status: "completed",
        origin,
        subscription_id: "sub_1",
        // Paddle 把首付时的 custom_data 抄到每一期续费交易上
        custom_data: { orderId },
        billing_period: { starts_at: new Date().toISOString(), ends_at: endsAt },
        items: [{ price: { id: "pri_1", billing_cycle: { interval: "month", frequency: 1 } } }],
        details: { totals: { subtotal: "299", grand_total: "299" } }
    }
});

describe("Paddle 自动续费", () => {
    const apiKey = "pdl_sdbx_apikey_test_secret";
    const webhookSecret = "pdl_ntfset_test_secret";

    /** 假的 Paddle：建产品、建价格、建交易、取消和恢复订阅、事件列表。 */
    function paddleApi(state: PaddleState): FakeHttp {
        return async (url, init) => {
            expect(url.origin).toBe("https://sandbox-api.paddle.com");
            expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${apiKey}`);
            const method = init.method ?? "GET";
            const json = paddleJson;
            if (method === "POST" && url.pathname === "/products") return json({ id: "pro_1" });
            if (method === "POST" && url.pathname === "/prices") return json({ id: `pri_${++state.prices}` });
            if (method === "POST" && url.pathname === "/transactions") {
                const body = JSON.parse(typeof init.body === "string" ? init.body : "{}");
                if (!String(body.items?.[0]?.price_id).startsWith("pri_")) throw new Error("交易里没有 Paddle 价格");
                return json({ id: "txn_first", status: "ready" });
            }
            if (url.pathname === "/subscriptions/sub_1/cancel") {
                state.sub.scheduled_change = { action: "cancel", effective_at: "2027-01-09T00:00:00Z" };
                return json(state.sub);
            }
            if (method === "PATCH" && url.pathname === "/subscriptions/sub_1") {
                state.sub.scheduled_change = null;
                return json(state.sub);
            }
            if (method === "GET" && url.pathname === "/subscriptions/sub_1") return json(state.sub);
            if (method === "GET" && url.pathname === "/transactions/txn_first") {
                return json(state.txn ?? { id: "txn_first", status: "ready" });
            }
            if (method === "GET" && url.pathname === "/events") {
                const after = url.searchParams.get("after");
                const at = after ? state.events.findIndex(e => e.event_id === after) + 1 : 0;
                return Response.json({ data: state.events.slice(at), meta: { pagination: { has_more: false } } });
            }
            throw new Error(`没准备 ${method} ${url.pathname}`);
        };
    }

    async function webhook(event: unknown, secret = webhookSecret) {
        const body = JSON.stringify(event);
        const ts = Math.floor(Date.now() / 1000);
        const h1 = createHmac("sha256", secret).update(`${ts}:${body}`).digest("hex");
        return h.app.request("/api/payments/paddle/webhook", {
            method: "POST",
            headers: {
                "host": "game.test",
                "content-type": "application/json",
                "paddle-signature": `ts=${ts};h1=${h1}`
            },
            body
        });
    }

    it("收不到 Webhook 时：付款弹窗问订单状态，服务端向 Paddle 查交易，付完就到账", async () => {
        const state = {
            events: [] as { event_id: string }[],
            prices: 0,
            sub: { id: "sub_1", status: "active", scheduled_change: null } as Sub,
            txn: undefined as unknown
        };
        h.http(paddleApi(state));
        const admin = await h.admin();
        await admin.put("/api/admin/payments/paddle", {
            enabled: true,
            environment: "sandbox",
            apiKey,
            clientToken: "test_client_token"
        });
        const store = storeView.parse((await h.client().get("/api/store")).json);
        const yearly = store.tiers[0]?.prices.find(p => p.channel === "paddle" && p.months === 12);
        const p = await h.player(1);
        const co = checkoutView.parse((await p.post("/api/orders", { priceId: yearly?.id })).json);
        expect(purchaseView.parse((await p.get(`/api/orders/${co.order.id}`)).json).status).toBe("pending");
        const endsAt = "2027-12-09T08:00:00.000Z";
        state.txn = {
            id: "txn_first",
            status: "completed",
            subscription_id: "sub_1",
            custom_data: { orderId: co.order.id },
            billing_period: { starts_at: new Date().toISOString(), ends_at: endsAt }
        };
        await h.db.update(orders).set({ checkedAt: null });
        expect(purchaseView.parse((await p.get(`/api/orders/${co.order.id}`)).json).status).toBe("paid");
        const view = membershipView.parse((await p.get("/api/membership")).json);
        expect(view).toMatchObject({ kind: "recurring", autoRenew: true, endsAt });
    });

    it("录好密钥就把价格建到 Paddle；首付经 Webhook 开通，取消和恢复续费，续费靠拉事件顺延", async () => {
        const state = {
            events: [] as { event_id: string }[],
            prices: 0,
            sub: { id: "sub_1", status: "active", scheduled_change: null } as Sub
        };
        h.http(paddleApi(state));
        const admin = await h.admin();
        const saved = await admin.put("/api/admin/payments/paddle", {
            enabled: true,
            environment: "sandbox",
            apiKey,
            clientToken: "test_client_token",
            webhookSecret
        });
        expect(saved.status).toBe(200);
        expect(JSON.stringify(saved.json)).not.toContain("secret");
        const synced = adminTiersView.parse((await admin.get("/api/admin/tiers")).json);
        const paddlePrices = synced.tiers[0]?.prices.filter(p => p.channel === "paddle");
        expect(paddlePrices?.map(p => p.paddle?.priceId)).toEqual(["pri_1", "pri_2"]);

        const store = storeView.parse((await h.client().get("/api/store")).json);
        expect(store.paddle).toEqual({ environment: "sandbox", clientToken: "test_client_token" });
        const monthly = store.tiers[0]?.prices.find(p => p.channel === "paddle" && p.months === 1);

        const p = await h.player(1);
        const me = userView.parse((await p.get("/api/me")).json);
        const co: CheckoutView = checkoutView.parse((await p.post("/api/orders", { priceId: monthly?.id })).json);
        if (co.channel !== "paddle") throw new Error("应该是 Paddle");
        expect(co.transactionId).toBe("txn_first");

        const periodEnd = "2027-01-09T08:00:00.000Z";
        expect((await webhook(completed("evt_1", "txn_first", co.order.id, periodEnd), "wrong")).status).toBe(403);
        expect((await webhook(completed("evt_1", "txn_first", co.order.id, periodEnd))).status).toBe(204);
        expect(await membershipOf(me.id)).toMatchObject({
            kind: "recurring",
            autoRenew: true,
            paddleSubscriptionId: "sub_1",
            endsAt: new Date(periodEnd)
        });
        expect(purchaseView.parse((await p.get(`/api/orders/${co.order.id}`)).json).status).toBe("paid");

        // 自动续费期内两种渠道都不能再买
        const view = membershipView.parse((await p.get("/api/membership")).json);
        expect(view).toMatchObject({ kind: "recurring", autoRenew: true, canBuy: { alipay: false, paddle: false } });
        expect((await p.post("/api/orders", { priceId: monthly?.id })).json.error.code).toBe("channel_conflict");

        const canceled = membershipView.parse((await p.post("/api/membership/cancel-renewal", {})).json);
        expect(canceled.autoRenew).toBe(false);
        const resumed = membershipView.parse((await p.post("/api/membership/resume-renewal", {})).json);
        expect(resumed.autoRenew).toBe(true);

        // 下一期 Paddle 自己扣款：拉事件时看到，新记一笔、顺延会员期；同一事件再来一次不重复
        const nextEnd = "2027-02-09T08:00:00.000Z";
        state.events = [
            completed("evt_1", "txn_first", co.order.id, periodEnd),
            completed("evt_2", "txn_renew", co.order.id, nextEnd, "subscription_recurring")
        ];
        await pollPaddleEvents(h.deps);
        await pollPaddleEvents(h.deps);
        expect(
            (await webhook(completed("evt_2", "txn_renew", co.order.id, nextEnd, "subscription_recurring"))).status
        ).toBe(204);
        expect((await membershipOf(me.id))?.endsAt).toEqual(new Date(nextEnd));
        const mine = purchaseView.array().parse((await p.get("/api/me/orders")).json);
        expect(mine.map(o => [o.channel, o.status])).toEqual([
            ["paddle", "paid"],
            ["paddle", "paid"]
        ]);
    });
});

describe("邮箱验证和找回密码", () => {
    it("配了发信以后要先验证邮箱才能买；验证链接只能用一次", async () => {
        const admin = await h.admin();
        await enableAlipay(admin);
        await enableSmtp(admin);
        const p = await h.player(1);
        expect(userView.parse((await p.get("/api/me")).json).emailVerified).toBe(false);
        expect((await p.post("/api/orders", { priceId: (await alipayPrice(1)).id })).json.error.code).toBe(
            "email_unverified"
        );

        expect((await p.post("/api/me/verify-email")).status).toBe(204);
        expect(h.mails).toHaveLength(1);
        expect(h.mails[0]?.to).toBe("p1@example.com");
        const token = /token=([\w-]+)/.exec(h.mails[0]?.text ?? "")?.[1];
        expect(h.mails[0]?.text).toContain("http://game.test/verify-email?token=");
        expect((await h.client().post("/api/auth/verify-email", { token })).status).toBe(204);
        expect(userView.parse((await p.get("/api/me")).json).emailVerified).toBe(true);
        expect((await h.client().post("/api/auth/verify-email", { token })).json.error.code).toBe("token_invalid");
    });

    it("找回密码：没注册的邮箱也回一样的话；重设后退出所有登录", async () => {
        const admin = await h.admin();
        const anon = h.client();
        expect((await anon.post("/api/auth/forgot-password", { email: "p1@example.com" })).json.error.code).toBe(
            "smtp_not_configured"
        );
        await enableSmtp(admin);
        const p = await h.player(1);
        expect((await anon.post("/api/auth/forgot-password", { email: "nobody@example.com" })).status).toBe(204);
        expect((await anon.post("/api/auth/forgot-password", { email: "p1@example.com" })).status).toBe(204);
        await vi.waitFor(() => expect(h.mails).toHaveLength(1));
        const token = /token=([\w-]+)/.exec(h.mails[0]?.text ?? "")?.[1];
        expect((await anon.post("/api/auth/reset-password", { token, password: "short" })).status).toBe(400);
        expect((await anon.post("/api/auth/reset-password", { token, password: "new-password-1" })).status).toBe(204);
        expect((await p.get("/api/me")).status).toBe(401);
        const login = await h.client().post("/api/auth/login", { email: "p1@example.com", password: "new-password-1" });
        expect(userView.parse(login.json).emailVerified).toBe(true);
        expect((await anon.post("/api/auth/reset-password", { token, password: "again-password" })).status).toBe(400);
    });

    it("到期提醒：到期前 7 天和 1 天各一封，只发验证过的邮箱，同一个到期时间不重发", async () => {
        const admin = await h.admin();
        await enableSmtp(admin);
        await h.player(1);
        await h.player(2);
        const all = await h.db.select().from(users);
        const p1 = all.find(u => u.email === "p1@example.com")!;
        const p2 = all.find(u => u.email === "p2@example.com")!;
        await h.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, p1.id));
        const inSixDays = new Date(Date.now() + 6 * 86_400_000);
        for (const u of [p1, p2]) {
            await h.db
                .insert(memberships)
                .values({ userId: u.id, tierId: "member", kind: "prepaid", endsAt: inSixDays });
        }
        await sendExpiryReminders(h.deps);
        await sendExpiryReminders(h.deps);
        expect(h.mails.map(m => m.to)).toEqual(["p1@example.com"]);
        expect(h.mails[0]?.subject).toContain("会员将于");

        await h.db
            .update(memberships)
            .set({ endsAt: new Date(Date.now() + 12 * 3600_000) })
            .where(eq(memberships.userId, p1.id));
        await sendExpiryReminders(h.deps);
        await sendExpiryReminders(h.deps);
        expect(h.mails).toHaveLength(2);
    });
});

describe("打字指挥按局扣次数", () => {
    it("一局只扣一次；用完当天的次数后拒绝；没有会员直接拒绝", async () => {
        await h.player(1);
        await h.player(2);
        const all = await h.db.select().from(users);
        const member = all.find(u => u.email === "p1@example.com")!;
        const other = all.find(u => u.email === "p2@example.com")!;
        expect(await admitMatch(h.db, other.id, "m1")).toBe("membership_required");

        const [tier] = await h.db.select().from(tiers).where(eq(tiers.id, "member"));
        await h.db
            .update(tiers)
            .set({ entitlements: { ...tier!.entitlements, llmMatchesPerDay: 2 } })
            .where(eq(tiers.id, "member"));
        await h.db
            .insert(memberships)
            .values({
                userId: member.id,
                tierId: "member",
                kind: "prepaid",
                endsAt: new Date(Date.now() + 3 * 86_400_000)
            });
        const results = await Promise.all(["m1", "m1", "m2", "m2"].map(m => admitMatch(h.db, member.id, m)));
        expect(results).toEqual(["ok", "ok", "ok", "ok"]);
        expect(await admitMatch(h.db, member.id, "m3")).toBe("quota_exhausted");
        expect(await admitMatch(h.db, member.id, "m1")).toBe("ok");
        // 明天（北京时间）重新算
        expect(await admitMatch(h.db, member.id, "m3", new Date(Date.now() + 86_400_000))).toBe("ok");
    });
});

describe("档位编辑", () => {
    it("卖过的价格从列表里去掉时只下架；没卖过的直接删", async () => {
        const admin = await h.admin();
        await enableAlipay(admin);
        h.http(alipayGateway(new Map()));
        const p = await h.player(1);
        const one = await alipayPrice(1);
        await p.post("/api/orders", { priceId: one.id });

        const current = adminTiersView.parse((await admin.get("/api/admin/tiers")).json).tiers[0]!;
        const keep = current.prices.filter(x => x.months === 12 && x.channel === "alipay");
        const res = await admin.put("/api/admin/tiers/member", {
            name: current.name,
            description: current.description,
            listed: true,
            entitlements: current.entitlements,
            prices: keep.map(({ id, channel, amount, months, listed }) => ({ id, channel, amount, months, listed }))
        });
        expect(res.status).toBe(200);
        const rows = await h.db
            .select()
            .from(tierPrices)
            .where(eq(tierPrices.tierId, "member"))
            .orderBy(asc(tierPrices.months));
        expect(rows.map(r => [r.months, r.channel, r.listed])).toEqual([
            [1, "alipay", false],
            [12, "alipay", true]
        ]);
    });
});
