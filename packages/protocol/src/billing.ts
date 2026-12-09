import { z } from "zod";

// 会员、订单和付款渠道。商业的一切（档位、权益、价格、渠道、密钥）部署后在后台配，代码里只有规则（ADR-0011）。

/** 付款渠道：支付宝一次买 N 个月，Paddle 按月或按年自动续费。 */
export const paymentChannels = ["alipay", "paddle"] as const;
export type PaymentChannel = (typeof paymentChannels)[number];

/** 订单来源：两种付款渠道，加上管理员赠送。 */
export const orderChannels = [...paymentChannels, "gift"] as const;
export type OrderChannel = (typeof orderChannels)[number];

/** 支付宝只收人民币，Paddle 只收美元。 */
export const channelCurrency = { alipay: "CNY", paddle: "USD" } as const satisfies Record<PaymentChannel, string>;
export const currencies = ["CNY", "USD"] as const;
export type Currency = (typeof currencies)[number];

/** 待付款 → 已付款 / 已关闭；已付款 → 已退款。两个渠道和赠送共用这一套。 */
export const orderStatuses = ["pending", "paid", "closed", "refunded"] as const;
export type OrderStatus = (typeof orderStatuses)[number];

export const channelEnvironments = ["sandbox", "production"] as const;
export type ChannelEnvironment = (typeof channelEnvironments)[number];

/**
 * 权益：代码只认这几个键，数值在后台改。
 * 教练模式和语音指挥是 M2 的功能，先在档位里占好位置。
 */
export const entitlementsSchema = z.object({
    /** 每天能用打字指挥的对局数；一局里第一次打字时扣 1 次 */
    llmMatchesPerDay: z.number().int().min(0).max(10_000),
    /** 名字旁的会员标识 */
    memberBadge: z.boolean(),
    /** 会员专属头像 */
    memberAvatars: z.boolean(),
    coachMode: z.boolean(),
    voice: z.boolean()
});
export type Entitlements = z.infer<typeof entitlementsSchema>;
export const noEntitlements: Entitlements = {
    llmMatchesPerDay: 0,
    memberBadge: false,
    memberAvatars: false,
    coachMode: false,
    voice: false
};

/** 金额一律用最小货币单位（分、美分）的整数。 */
export const amountSchema = z.number().int().min(1).max(100_000_00);

/**
 * 档位的一个价格。支付宝：一次买 months 个月；Paddle：每 months 个月扣一次（只允许 1 或 12）。
 */
export const tierPriceView = z.object({
    id: z.string(),
    channel: z.enum(paymentChannels),
    currency: z.enum(currencies),
    amount: amountSchema,
    months: z.number().int().min(1).max(36),
    listed: z.boolean()
});
export type TierPriceView = z.infer<typeof tierPriceView>;

export const tierView = z.object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    entitlements: entitlementsSchema,
    prices: z.array(tierPriceView)
});
export type TierView = z.infer<typeof tierView>;

/** 会员页要的全部：上架的档位和价格、开着的渠道。 */
export const storeView = z.object({
    tiers: z.array(tierView),
    alipay: z.boolean(),
    /** Paddle.js 在浏览器里结账要用环境和客户端 Token；没开是 null */
    paddle: z.object({ environment: z.enum(channelEnvironments), clientToken: z.string() }).nullable()
});
export type StoreView = z.infer<typeof storeView>;

/**
 * 预付（支付宝买的、管理员送的）和自动续费（Paddle）。
 * 同一时间只有一种：预付期内只能再用支付宝顺延，自动续费期内不能用支付宝买，换渠道要等到期。
 */
export const membershipKinds = ["prepaid", "recurring"] as const;
export type MembershipKind = (typeof membershipKinds)[number];

export const membershipView = z.object({
    /** 没有有效会员时是 null */
    tier: z.object({ id: z.string(), name: z.string() }).nullable(),
    kind: z.enum(membershipKinds).nullable(),
    endsAt: z.string().nullable(),
    /** Paddle 自动续费是否开着；取消后用到 endsAt 为止 */
    autoRenew: z.boolean(),
    entitlements: entitlementsSchema,
    /** 今天的打字指挥对局次数；北京时间 0 点重置 */
    quota: z.object({ used: z.number().int(), limit: z.number().int(), resetsAt: z.string() }),
    /** 现在能用哪个渠道买（按「只能用当前渠道续」算） */
    canBuy: z.object({ alipay: z.boolean(), paddle: z.boolean() })
});
export type MembershipView = z.infer<typeof membershipView>;

export const purchaseView = z.object({
    id: z.string(),
    channel: z.enum(orderChannels),
    status: z.enum(orderStatuses),
    tier: z.object({ id: z.string(), name: z.string() }),
    /** 赠送按天，其余按月 */
    months: z.number().int().nullable(),
    days: z.number().int().nullable(),
    amount: z.number().int(),
    currency: z.enum(currencies),
    createdAt: z.string(),
    /** 待付款订单的付款截止时间 */
    expiresAt: z.string().nullable(),
    paidAt: z.string().nullable(),
    closedAt: z.string().nullable(),
    refundedAt: z.string().nullable()
});
export type PurchaseView = z.infer<typeof purchaseView>;
export const purchaseList = z.array(purchaseView);

export const checkoutInput = z.object({ priceId: z.string().min(1).max(64) });

/**
 * 下单后的结账信息。支付宝：qrUrl 放进弹窗的 iframe 显示二维码，pageUrl 打开完整收银台登录账号付；
 * Paddle：用 transactionId 打开 Paddle.js 的结账弹窗。
 */
export const checkoutView = z.discriminatedUnion("channel", [
    z.object({ channel: z.literal("alipay"), order: purchaseView, qrUrl: z.string(), pageUrl: z.string() }),
    z.object({ channel: z.literal("paddle"), order: purchaseView, transactionId: z.string() })
]);
export type CheckoutView = z.infer<typeof checkoutView>;

// ---- 后台 ----

export const tierPriceInput = z.object({
    /** 新价格不带 id */
    id: z.string().optional(),
    channel: z.enum(paymentChannels),
    amount: amountSchema,
    months: z.number().int().min(1).max(36),
    listed: z.boolean()
});

export const tierInput = z.object({
    name: z.string().trim().min(1).max(20),
    description: z.string().trim().max(200),
    listed: z.boolean(),
    entitlements: entitlementsSchema,
    prices: z.array(tierPriceInput).max(12)
});
export type TierInput = z.infer<typeof tierInput>;

export const adminTierView = tierView.extend({
    listed: z.boolean(),
    prices: z.array(
        tierPriceView.extend({
            /** Paddle 上同步出来的价格；同步失败时 error 有值 */
            paddle: z.object({ priceId: z.string().nullable(), error: z.string().nullable() }).nullable()
        })
    )
});
export type AdminTierView = z.infer<typeof adminTierView>;

export const adminTiersView = z.object({
    /** 没有会员时的权益 */
    free: entitlementsSchema,
    tiers: z.array(adminTierView)
});
export type AdminTiersView = z.infer<typeof adminTiersView>;

export const alipaySettingsView = z.object({
    enabled: z.boolean(),
    environment: z.enum(channelEnvironments),
    appId: z.string(),
    sellerId: z.string(),
    privateKeySet: z.boolean(),
    alipayPublicKeySet: z.boolean(),
    /** 异步通知地址，按站点地址推出来，填到支付宝开放平台；局域网里收不到，靠查单 */
    notifyUrl: z.string()
});
export type AlipaySettingsView = z.infer<typeof alipaySettingsView>;

export const alipaySettingsInput = z.object({
    enabled: z.boolean(),
    environment: z.enum(channelEnvironments),
    appId: z
        .string()
        .trim()
        .regex(/^\d{0,32}$/),
    sellerId: z
        .string()
        .trim()
        .regex(/^(\d{16})?$/),
    /** 不填表示不改 */
    privateKey: z.string().trim().max(8000).optional(),
    alipayPublicKey: z.string().trim().max(4000).optional()
});

export const paddleSettingsView = z.object({
    enabled: z.boolean(),
    environment: z.enum(channelEnvironments),
    apiKeySet: z.boolean(),
    clientToken: z.string(),
    webhookSecretSet: z.boolean(),
    webhookUrl: z.string(),
    /** 最近一次从 Paddle 拉到事件的时间 */
    lastEventAt: z.string().nullable()
});
export type PaddleSettingsView = z.infer<typeof paddleSettingsView>;

export const paddleSettingsInput = z.object({
    enabled: z.boolean(),
    environment: z.enum(channelEnvironments),
    apiKey: z.string().trim().max(200).optional(),
    clientToken: z.string().trim().max(200),
    webhookSecret: z.string().trim().max(200).optional()
});

export const smtpSettingsView = z.object({
    enabled: z.boolean(),
    host: z.string(),
    port: z.number().int(),
    /** true：465 端口直接 TLS；false：587 端口 STARTTLS */
    secure: z.boolean(),
    username: z.string(),
    passwordSet: z.boolean(),
    fromName: z.string(),
    fromAddress: z.string()
});
export type SmtpSettingsView = z.infer<typeof smtpSettingsView>;

export const smtpSettingsInput = z.object({
    enabled: z.boolean(),
    host: z.string().trim().max(253),
    port: z.number().int().min(1).max(65_535),
    secure: z.boolean(),
    username: z.string().trim().max(254),
    password: z.string().max(500).optional(),
    fromName: z.string().trim().max(60),
    fromAddress: z.union([z.literal(""), z.email().max(254)])
});
export const smtpTestInput = z.object({ to: z.email().max(254) });

export const adminPurchaseView = purchaseView.extend({
    user: z.object({ id: z.string(), nickname: z.string(), email: z.string() }),
    /** 支付宝交易号或 Paddle 交易号 */
    channelTradeNo: z.string().nullable(),
    note: z.string().nullable(),
    /** 赠送或记录退款的管理员 */
    actor: z.object({ id: z.string(), nickname: z.string() }).nullable()
});
export type AdminPurchaseView = z.infer<typeof adminPurchaseView>;

export const giftInput = z.object({
    tierId: z.string().min(1).max(64),
    days: z.number().int().min(1).max(3650),
    note: z.string().trim().max(200)
});
export const refundInput = z.object({ note: z.string().trim().min(1).max(200) });

/** 后台用户列表里的会员概况 */
export const adminMembershipView = z.object({
    tier: z.object({ id: z.string(), name: z.string() }),
    kind: z.enum(membershipKinds),
    endsAt: z.string(),
    autoRenew: z.boolean()
});
export type AdminMembershipView = z.infer<typeof adminMembershipView>;
