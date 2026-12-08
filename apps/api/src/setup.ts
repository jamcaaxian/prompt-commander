import { timingSafeEqual } from "node:crypto";
import { settings, users, type Db } from "@pc/db";
import type { setupInput } from "@pc/protocol";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { createSession, createUser } from "./accounts";
import { audit } from "./audit";
import type { Deps, Meta } from "./deps";
import { AppError } from "./errors";
import { hashToken, newToken } from "./tokens";

// 空库里的第一个管理员：api 启动时生成一次性设置链接并打印到日志，能看日志的人（部署的人）打开它建管理员。
// 不用「第一个注册的人当管理员」：公网部署时谁先注册谁就拿到后台。
const key = "admin_setup";
const ttlMs = 24 * 3600 * 1000;

const stored = z.object({ hash: z.string(), expiresAt: z.iso.datetime() });
type Stored = z.infer<typeof stored>;

export async function setupNeeded(db: Db): Promise<boolean> {
    const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin")).limit(1);
    return !admin;
}

/** 需要初始化时签发新链接并返回令牌；每次启动重新签发，旧链接作废。 */
export async function issueSetupToken(db: Db): Promise<string | null> {
    if (!(await setupNeeded(db))) {
        await db.delete(settings).where(eq(settings.key, key));
        return null;
    }
    const token = newToken();
    const value: Stored = { hash: hashToken(token), expiresAt: new Date(Date.now() + ttlMs).toISOString() };
    await db
        .insert(settings)
        .values({ key, value })
        .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
    return token;
}

export async function completeSetup(deps: Deps, input: z.infer<typeof setupInput>, meta: Meta) {
    return deps.db.transaction(async tx => {
        // 锁住这一行：两个请求同时拿同一个链接时，只有一个能建成管理员
        const [row] = await tx.select().from(settings).where(eq(settings.key, key)).for("update");
        if (!row) throw new AppError((await setupNeeded(deps.db)) ? "setup_token_invalid" : "setup_not_needed");
        const saved = stored.safeParse(row.value);
        if (!saved.success) throw new AppError("setup_token_invalid");
        const given = Buffer.from(hashToken(input.token));
        const expected = Buffer.from(saved.data.hash);
        const ok = given.length === expected.length && timingSafeEqual(given, expected);
        if (!ok || Date.parse(saved.data.expiresAt) < Date.now()) throw new AppError("setup_token_invalid");

        const user = await createUser(tx, input, "admin");
        await tx.delete(settings).where(eq(settings.key, key));
        await audit(tx, { actorId: user.id, action: "admin.setup", target: user.id }, meta);
        const token = await createSession(tx, user.id, meta);
        return { user, token };
    });
}
