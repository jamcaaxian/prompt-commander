import {
    channelEnvironments,
    currencies,
    membershipKinds,
    orderChannels,
    orderStatuses,
    paymentChannels,
    type AvatarInput,
    type Entitlements
} from "@pc/protocol";
import { sql } from "drizzle-orm";
import {
    bigint,
    boolean,
    date,
    index,
    integer,
    jsonb,
    pgEnum,
    pgTable,
    primaryKey,
    text,
    timestamp,
    uniqueIndex,
    uuid
} from "drizzle-orm/pg-core";

export const userRole = pgEnum("user_role", ["player", "operator", "admin"]);
export const userStatus = pgEnum("user_status", ["active", "banned"]);

const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

export const users = pgTable(
    "users",
    {
        id: uuid().primaryKey().defaultRandom(),
        // 一律存小写，登录时也先转小写再比
        email: text().notNull(),
        passwordHash: text().notNull(),
        nickname: text().notNull(),
        avatar: jsonb().$type<AvatarInput>().notNull(),
        role: userRole().notNull().default("player"),
        status: userStatus().notNull().default("active"),
        createdAt: createdAt(),
        updatedAt: createdAt(),
        lastLoginAt: timestamp({ withTimezone: true }),
        /** 点过验证邮件里的链接；换邮箱以后要重新验证 */
        emailVerifiedAt: timestamp({ withTimezone: true })
    },
    t => [uniqueIndex("users_email_key").on(t.email), uniqueIndex("users_nickname_key").on(sql`lower(${t.nickname})`)]
);

export const sessions = pgTable(
    "sessions",
    {
        id: uuid().primaryKey().defaultRandom(),
        userId: uuid()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        // 库里只存令牌的 SHA-256：数据库泄露也拿不到能用的登录态
        tokenHash: text().notNull(),
        userAgent: text(),
        ip: text(),
        createdAt: createdAt(),
        lastSeenAt: createdAt(),
        expiresAt: timestamp({ withTimezone: true }).notNull()
    },
    t => [uniqueIndex("sessions_token_hash_key").on(t.tokenHash), index("sessions_user_id_idx").on(t.userId)]
);

// 站点设置和各类配置。含密钥的字段在写入前加密（本包的 secrets.ts），这里只是 JSON。
export const settings = pgTable("settings", {
    key: text().primaryKey(),
    value: jsonb().notNull(),
    updatedAt: createdAt(),
    updatedBy: uuid().references(() => users.id, { onDelete: "set null" })
});

export const auditLogs = pgTable(
    "audit_logs",
    {
        id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
        actorId: uuid().references(() => users.id, { onDelete: "set null" }),
        action: text().notNull(),
        target: text(),
        detail: jsonb(),
        ip: text(),
        createdAt: createdAt()
    },
    t => [index("audit_logs_created_at_idx").on(t.createdAt)]
);

// 每次调大模型记一笔：谁、在哪一局、用了多少 token、花了多少钱、多快、成没成。按订阅算额度（第 5 步）也看这张表。
export const modelCallStatus = pgEnum("model_call_status", ["ok", "failed", "timeout", "invalid"]);

export const modelCalls = pgTable(
    "model_calls",
    {
        id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
        userId: uuid().references(() => users.id, { onDelete: "set null" }),
        room: text().notNull(),
        model: text().notNull(),
        /** 玩家打的那句话 */
        text: text().notNull(),
        inputTokens: integer().notNull(),
        outputTokens: integer().notNull(),
        /** 花费，单位是百万分之一元（按调用时的价格算好存下，以后改价格不影响旧账） */
        costMicros: bigint({ mode: "number" }).notNull(),
        latencyMs: integer().notNull(),
        status: modelCallStatus().notNull(),
        createdAt: createdAt()
    },
    t => [
        index("model_calls_created_at_idx").on(t.createdAt),
        index("model_calls_user_id_idx").on(t.userId, t.createdAt)
    ]
);

// —— 会员和订单（ADR-0011）——

export const paymentChannel = pgEnum("payment_channel", paymentChannels);
export const orderChannel = pgEnum("order_channel", orderChannels);
export const currency = pgEnum("currency", currencies);
export const orderStatus = pgEnum("order_status", orderStatuses);
export const membershipKind = pgEnum("membership_kind", membershipKinds);
export const channelEnvironment = pgEnum("channel_environment", channelEnvironments);
export const emailTokenKind = pgEnum("email_token_kind", ["verify", "reset"]);

/** 档位：名字、介绍和权益在后台改。没有会员的人按 settings 里的 free 权益算。 */
export const tiers = pgTable("tiers", {
    id: text().primaryKey(),
    name: text().notNull(),
    description: text().notNull().default(""),
    listed: boolean().notNull().default(true),
    entitlements: jsonb().$type<Entitlements>().notNull(),
    sort: integer().notNull().default(0),
    /** 第一次同步价格到 Paddle 时建的产品 */
    paddleProductId: text(),
    createdAt: createdAt(),
    updatedAt: createdAt()
});

/**
 * 档位的价格。卖出去过的价格不删、不改时长，只能下架；改金额只影响以后的订单。
 * Paddle 的价格在保存档位时同步：金额变了就在 Paddle 上新建一个价格、把旧的归档。
 */
export const tierPrices = pgTable(
    "tier_prices",
    {
        id: text().primaryKey(),
        tierId: text()
            .notNull()
            .references(() => tiers.id, { onDelete: "cascade" }),
        channel: paymentChannel().notNull(),
        currency: currency().notNull(),
        /** 最小货币单位：分、美分 */
        amount: integer().notNull(),
        months: integer().notNull(),
        listed: boolean().notNull().default(true),
        sort: integer().notNull().default(0),
        paddlePriceId: text(),
        /** Paddle 上对应价格的金额：和 amount 不一样就要重新同步 */
        paddleAmount: integer(),
        paddleError: text(),
        createdAt: createdAt(),
        updatedAt: createdAt()
    },
    t => [index("tier_prices_tier_id_idx").on(t.tierId)]
);

/**
 * 每人一行的会员期。预付（支付宝买的、管理员送的）到 endsAt 为止；自动续费（Paddle）每扣一期顺延一期。
 * endsAt 过了就是没有会员，这一行留着，下次买时覆盖。
 */
export const memberships = pgTable(
    "memberships",
    {
        userId: uuid()
            .primaryKey()
            .references(() => users.id, { onDelete: "cascade" }),
        tierId: text()
            .notNull()
            .references(() => tiers.id),
        kind: membershipKind().notNull(),
        endsAt: timestamp({ withTimezone: true }).notNull(),
        /** Paddle 自动续费开着；取消后用到 endsAt */
        autoRenew: boolean().notNull().default(false),
        paddleSubscriptionId: text(),
        /** 到期提醒发给哪一个 endsAt 的：续费后 endsAt 变了，提醒重新发 */
        remindedWeekFor: timestamp({ withTimezone: true }),
        remindedDayFor: timestamp({ withTimezone: true }),
        updatedAt: createdAt()
    },
    t => [
        uniqueIndex("memberships_paddle_subscription_key").on(t.paddleSubscriptionId),
        index("memberships_ends_at_idx").on(t.endsAt)
    ]
);

/**
 * 订单：两种付款渠道和管理员赠送共用。待付款 → 已付款 / 已关闭；已付款 → 已退款。
 * id 同时是支付宝的商户订单号。Paddle 自动续费每扣一期也记一笔（channelTradeNo 是那一期的交易号）。
 */
export const orders = pgTable(
    "orders",
    {
        id: text().primaryKey(),
        userId: uuid()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        tierId: text()
            .notNull()
            .references(() => tiers.id),
        priceId: text().references(() => tierPrices.id, { onDelete: "set null" }),
        channel: orderChannel().notNull(),
        status: orderStatus().notNull(),
        months: integer(),
        days: integer(),
        amount: integer().notNull(),
        currency: currency().notNull(),
        /** 下单时的渠道环境和收款身份：后台中途改了设置，老订单照样按原来的查单、核对通知 */
        environment: channelEnvironment(),
        appId: text(),
        sellerId: text(),
        /** 支付宝的二维码页和收银台链接：签一次存下来，弹窗每次打开都是同一个 */
        qrUrl: text(),
        payUrl: text(),
        /** 支付宝交易号或 Paddle 交易号 */
        channelTradeNo: text(),
        paddleSubscriptionId: text(),
        /** 这一笔给会员加的时间段：退款时按它扣回去 */
        periodStart: timestamp({ withTimezone: true }),
        periodEnd: timestamp({ withTimezone: true }),
        note: text(),
        /** 赠送或记录退款的管理员 */
        actorId: uuid().references(() => users.id, { onDelete: "set null" }),
        createdAt: createdAt(),
        /** 待付款订单的付款截止时间 */
        expiresAt: timestamp({ withTimezone: true }),
        paidAt: timestamp({ withTimezone: true }),
        closedAt: timestamp({ withTimezone: true }),
        refundedAt: timestamp({ withTimezone: true }),
        /** 后台查单的节奏：最近一次查单时间 */
        checkedAt: timestamp({ withTimezone: true })
    },
    t => [
        index("orders_user_id_idx").on(t.userId, t.createdAt),
        index("orders_created_at_idx").on(t.createdAt),
        index("orders_pending_idx")
            .on(t.channel)
            .where(sql`${t.status} = 'pending'`),
        uniqueIndex("orders_channel_trade_no_key").on(t.channel, t.channelTradeNo)
    ]
);

/** 收到的支付通知和拉到的事件。同一条只处理一次（重复通知、轮询和 Webhook 都送来同一条时）。 */
export const paymentEvents = pgTable(
    "payment_events",
    {
        id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
        channel: paymentChannel().notNull(),
        eventId: text().notNull(),
        type: text().notNull(),
        orderId: text(),
        payload: jsonb().notNull(),
        receivedAt: createdAt(),
        error: text()
    },
    t => [uniqueIndex("payment_events_channel_event_key").on(t.channel, t.eventId)]
);

/** 打字指挥用掉的对局：一局里第一次打字时记一行，按北京时间的日期数每天用了几局。 */
export const llmMatchUses = pgTable(
    "llm_match_uses",
    {
        userId: uuid()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        matchId: text().notNull(),
        day: date({ mode: "string" }).notNull(),
        createdAt: createdAt()
    },
    t => [primaryKey({ columns: [t.userId, t.matchId] }), index("llm_match_uses_day_idx").on(t.userId, t.day)]
);

/** 邮件里的一次性链接：验证邮箱、重设密码。库里只存哈希。 */
export const emailTokens = pgTable(
    "email_tokens",
    {
        id: uuid().primaryKey().defaultRandom(),
        userId: uuid()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        kind: emailTokenKind().notNull(),
        tokenHash: text().notNull(),
        /** 发到的地址：换了邮箱，旧的验证链接就作废 */
        email: text().notNull(),
        expiresAt: timestamp({ withTimezone: true }).notNull(),
        usedAt: timestamp({ withTimezone: true }),
        createdAt: createdAt()
    },
    t => [uniqueIndex("email_tokens_token_hash_key").on(t.tokenHash), index("email_tokens_user_id_idx").on(t.userId)]
);
