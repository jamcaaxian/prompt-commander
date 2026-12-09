import type { AvatarInput } from "@pc/protocol";
import { sql } from "drizzle-orm";
import {
    bigint,
    index,
    integer,
    jsonb,
    pgEnum,
    pgTable,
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
        lastLoginAt: timestamp({ withTimezone: true })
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
