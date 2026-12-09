import { createPrivateKey, createPublicKey, createSign, createVerify, type KeyObject } from "node:crypto";
import type { ChannelEnvironment } from "@pc/protocol";
import { z } from "zod";

// 支付宝开放平台，电脑网站支付，公钥模式（RSA2）。不用 SDK：签名、验签和三个接口都很小，自己写看得清楚。
// 规则对照 waao-studio 的 ADR-0099 / ADR-0100 和 smartwalle/alipay 的实现（官方文档页是前端渲染的）。

const gateways: Record<ChannelEnvironment, string> = {
    production: "https://openapi.alipay.com/gateway.do",
    sandbox: "https://openapi-sandbox.dl.alipaydev.com/gateway.do"
};

export type AlipayConfig = {
    environment: ChannelEnvironment;
    appId: string;
    /** 收款支付宝账号的 UID（2088 开头 16 位）：通知里的 seller_id 要对得上 */
    sellerId: string;
    privateKey: KeyObject;
    alipayPublicKey: KeyObject;
};

/** 后台粘贴的密钥：支持 PEM，也支持开放平台工具给的一整行 base64（PKCS8 或 PKCS1）。 */
export function loadPrivateKey(text: string): KeyObject {
    const trimmed = text.trim();
    if (trimmed.startsWith("-----")) return createPrivateKey(trimmed);
    const der = Buffer.from(trimmed.replaceAll(/\s+/g, ""), "base64");
    try {
        return createPrivateKey({ key: der, format: "der", type: "pkcs8" });
    } catch {
        return createPrivateKey({ key: der, format: "der", type: "pkcs1" });
    }
}

export function loadPublicKey(text: string): KeyObject {
    const trimmed = text.trim();
    if (trimmed.startsWith("-----")) return createPublicKey(trimmed);
    return createPublicKey({ key: Buffer.from(trimmed.replaceAll(/\s+/g, ""), "base64"), format: "der", type: "spki" });
}

/** 待签名串：参数名升序，去掉空值和要忽略的键，按 k=v 用 & 连起来；值不做 URL 编码。 */
export function signContent(params: Record<string, string>, ignore: readonly string[] = []): string {
    return Object.entries(params)
        .filter(([k, v]) => !ignore.includes(k) && v.trim() !== "")
        .toSorted(([a], [b]) =>
            a < b ? -1
            : a > b ? 1
            : 0
        )
        .map(([k, v]) => `${k}=${v.trim()}`)
        .join("&");
}

export function rsaSign(content: string, key: KeyObject): string {
    return createSign("RSA-SHA256").update(content, "utf8").sign(key, "base64");
}

export function rsaVerify(content: string, signature: string, key: KeyObject): boolean {
    try {
        return createVerify("RSA-SHA256").update(content, "utf8").verify(key, signature, "base64");
    } catch {
        return false;
    }
}

/** 北京时间 yyyy-MM-dd HH:mm:ss：请求时间戳和订单绝对截止时间都用它。 */
export function beijingTime(t: Date): string {
    return new Date(t.getTime() + 8 * 3600_000).toISOString().slice(0, 19).replace("T", " ");
}

/** 分 → "48.00" */
export const yuanText = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

function signedParams(
    config: AlipayConfig,
    method: string,
    biz: Record<string, unknown>,
    extra: Record<string, string>,
    now: Date
): Record<string, string> {
    const params: Record<string, string> = {
        app_id: config.appId,
        method,
        format: "JSON",
        charset: "utf-8",
        sign_type: "RSA2",
        timestamp: beijingTime(now),
        version: "1.0",
        biz_content: JSON.stringify(biz),
        ...extra
    };
    return { ...params, sign: rsaSign(signContent(params), config.privateKey) };
}

export type PagePayInput = {
    orderId: string;
    amount: number;
    subject: string;
    expiresAt: Date;
    notifyUrl: string;
    /** 付完以后收银台跳回哪里（只在完整收银台用） */
    returnUrl: string;
    clientIp: string | null;
};

/**
 * 电脑网站支付的签名链接（GET）。qr 为 true 时是 qr_pay_mode=4 的前置二维码页（188px，放进弹窗的 iframe）；
 * false 时是完整收银台（新窗口打开，可以登录账号付）。两个链接同一个商户订单号、同一个截止时间。
 */
export function pagePayUrl(config: AlipayConfig, input: PagePayInput, qr: boolean, now = new Date()): string {
    const biz: Record<string, unknown> = {
        out_trade_no: input.orderId,
        total_amount: yuanText(input.amount),
        subject: input.subject,
        product_code: "FAST_INSTANT_TRADE_PAY",
        time_expire: beijingTime(input.expiresAt),
        integration_type: "PCWEB",
        ...(qr ? { qr_pay_mode: "4", qrcode_width: "188" } : {})
    };
    // 下单 IP 签进 business_params（支付宝风控要的）；值本身是一段 JSON 字符串
    if (input.clientIp) biz.business_params = JSON.stringify({ mc_create_trade_ip: input.clientIp });
    const params = signedParams(
        config,
        "alipay.trade.page.pay",
        biz,
        { notify_url: input.notifyUrl, ...(qr ? {} : { return_url: input.returnUrl }) },
        now
    );
    return `${gateways[config.environment]}?${new URLSearchParams(params).toString()}`;
}

/**
 * 从响应原文里取出某个键对应的 JSON 对象原文。验签用的是原文，不能先解析再序列化。
 * 响应形如 {"alipay_trade_query_response":{...},"sign":"..."}，第一个出现的这个键就是顶层的。
 */
export function rawObject(body: string, key: string): string | null {
    const at = body.indexOf(`"${key}"`);
    if (at < 0) return null;
    const start = body.indexOf("{", at);
    if (start < 0) return null;
    let depth = 0;
    let inString = false;
    for (let i = start; i < body.length; i++) {
        const ch = body[i];
        if (inString) {
            if (ch === "\\") i++;
            else if (ch === '"') inString = false;
        } else if (ch === '"') inString = true;
        else if (ch === "{") depth++;
        else if (ch === "}" && --depth === 0) return body.slice(start, i + 1);
    }
    return null;
}

const responseNode = z.looseObject({
    code: z.string(),
    msg: z.string().optional(),
    sub_code: z.string().optional(),
    sub_msg: z.string().optional()
});

export class AlipayError extends Error {
    readonly code: string;
    readonly subCode: string | null;
    constructor(method: string, code: string, subCode: string | null, message: string) {
        super(`${method}: ${code} ${subCode ?? ""} ${message}`.trim());
        this.code = code;
        this.subCode = subCode;
    }
}

type Fetch = typeof fetch;

/** 调一个开放平台接口，验签后返回响应节点。验签不过、网络失败都抛错，绝不当成「查无交易」。 */
async function call(
    config: AlipayConfig,
    method: string,
    biz: Record<string, unknown>,
    fetchImpl: Fetch
): Promise<{ node: z.infer<typeof responseNode>; signed: boolean }> {
    const params = signedParams(config, method, biz, {}, new Date());
    const res = await fetchImpl(gateways[config.environment], {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded;charset=utf-8" },
        body: new URLSearchParams(params).toString(),
        signal: AbortSignal.timeout(10_000)
    });
    const body = await res.text();
    if (!res.ok) throw new AlipayError(method, `http_${res.status}`, null, body.slice(0, 200));
    const key = `${method.replaceAll(".", "_")}_response`;
    const raw = rawObject(body, key) ?? rawObject(body, "error_response");
    if (!raw) throw new AlipayError(method, "bad_response", null, body.slice(0, 200));
    const sign = z.object({ sign: z.string() }).safeParse(JSON.parse(body));
    const signed = sign.success && rsaVerify(raw, sign.data.sign, config.alipayPublicKey);
    if (sign.success && !signed) throw new AlipayError(method, "bad_signature", null, "响应验签失败");
    return { node: responseNode.parse(JSON.parse(raw)), signed };
}

export type QueriedTrade =
    | { kind: "not_found" }
    | {
          kind: "trade";
          status: "WAIT_BUYER_PAY" | "TRADE_CLOSED" | "TRADE_SUCCESS" | "TRADE_FINISHED";
          tradeNo: string;
          totalAmount: string;
      };

const tradeNode = z.looseObject({
    out_trade_no: z.string(),
    trade_no: z.string(),
    trade_status: z.enum(["WAIT_BUYER_PAY", "TRADE_CLOSED", "TRADE_SUCCESS", "TRADE_FINISHED"]),
    total_amount: z.string()
});

/** alipay.trade.query。交易状态只认验过签的响应；查无交易（买家还没扫码）单独返回。 */
export async function queryTrade(
    config: AlipayConfig,
    orderId: string,
    fetchImpl: Fetch = fetch
): Promise<QueriedTrade> {
    const method = "alipay.trade.query";
    const { node, signed } = await call(config, method, { out_trade_no: orderId }, fetchImpl);
    if (node.code === "40004" && node.sub_code === "ACQ.TRADE_NOT_EXIST") return { kind: "not_found" };
    if (node.code !== "10000") throw new AlipayError(method, node.code, node.sub_code ?? null, node.sub_msg ?? "");
    if (!signed) throw new AlipayError(method, "unsigned", null, "成功响应没有签名");
    const trade = tradeNode.parse(node);
    if (trade.out_trade_no !== orderId) throw new AlipayError(method, "mismatch", null, "返回了别的订单");
    return { kind: "trade", status: trade.trade_status, tradeNo: trade.trade_no, totalAmount: trade.total_amount };
}

/** 交易已经不是待付款的这些情况，关单接口不会关，要再查一次看实际状态。 */
const closeStateChanged = new Set([
    "ACQ.TRADE_NOT_EXIST",
    "ACQ.TRADE_STATUS_ERROR",
    "ACQ.TRADE_HAS_SUCCESS",
    "ACQ.TRADE_HAS_CLOSE",
    "ACQ.REASON_ILLEGAL_STATUS",
    "ACQ.REASON_TRADE_STATUS_INVALID"
]);

/** alipay.trade.close：只在等待付款时调用。返回 false 表示交易状态已经变了，调用方再查一次。 */
export async function closeTrade(config: AlipayConfig, orderId: string, fetchImpl: Fetch = fetch): Promise<boolean> {
    const method = "alipay.trade.close";
    const { node } = await call(config, method, { out_trade_no: orderId }, fetchImpl);
    if (node.code === "10000") return true;
    if (node.code === "40004" && node.sub_code && closeStateChanged.has(node.sub_code)) return false;
    throw new AlipayError(method, node.code, node.sub_code ?? null, node.sub_msg ?? "");
}

/** 异步通知验签：去掉 sign 和 sign_type，其余参数按同样规则排好，用支付宝公钥验。 */
export function verifyNotify(params: Record<string, string>, alipayPublicKey: KeyObject): boolean {
    if (params.sign_type !== "RSA2" || !params.sign || params.alipay_cert_sn) return false;
    return rsaVerify(signContent(params, ["sign", "sign_type"]), params.sign, alipayPublicKey);
}
