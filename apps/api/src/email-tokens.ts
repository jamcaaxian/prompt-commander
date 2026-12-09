import { emailTokens, sessions, users, type Db } from "@pc/db";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { UserRow } from "./accounts";
import { smtpConfig } from "./billing/config";
import type { Deps } from "./deps";
import { AppError } from "./errors";
import { resetMail, smtpSend, verifyMail } from "./mail";
import { hashPassword } from "./password";
import { getSite } from "./site";
import { hashToken, newToken } from "./tokens";

// 邮件里的一次性链接：验证邮箱（24 小时）和重设密码（30 分钟）。库里只存令牌的哈希。

const verifyTtlMs = 24 * 3600_000;
const resetTtlMs = 30 * 60_000;

async function issue(db: Db, user: UserRow, kind: "verify" | "reset", ttlMs: number) {
    const token = newToken();
    // 同一种链接只留最新的一条能用
    await db
        .update(emailTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(emailTokens.userId, user.id), eq(emailTokens.kind, kind), isNull(emailTokens.usedAt)));
    await db
        .insert(emailTokens)
        .values({
            userId: user.id,
            kind,
            tokenHash: hashToken(token),
            email: user.email,
            expiresAt: new Date(Date.now() + ttlMs)
        });
    return token;
}

/** 给自己发验证邮件。已经验证过就什么都不做。 */
export async function sendVerification(deps: Deps, user: UserRow, origin: string) {
    const smtp = await smtpConfig(deps.db, deps.secrets);
    if (!smtp) throw new AppError("smtp_not_configured");
    if (user.emailVerifiedAt) return;
    const token = await issue(deps.db, user, "verify", verifyTtlMs);
    const site = (await getSite(deps.db)).name;
    const url = `${origin}/verify-email?token=${encodeURIComponent(token)}`;
    try {
        await (deps.mail ?? smtpSend)(smtp, verifyMail(site, user.email, user.nickname, url));
    } catch (error) {
        console.error(JSON.stringify({ msg: "verify mail failed", user: user.id, error: String(error) }));
        throw new AppError("smtp_failed");
    }
}

/** 取出一条有效的令牌并作废它：过期、用过、发信后又换了邮箱，都算无效。 */
async function consume(db: Pick<Db, "select" | "update">, token: string, kind: "verify" | "reset") {
    const now = new Date();
    const [row] = await db
        .select({ token: emailTokens, user: users })
        .from(emailTokens)
        .innerJoin(users, eq(users.id, emailTokens.userId))
        .where(
            and(
                eq(emailTokens.tokenHash, hashToken(token)),
                eq(emailTokens.kind, kind),
                isNull(emailTokens.usedAt),
                gt(emailTokens.expiresAt, now)
            )
        )
        .for("update");
    if (!row || row.user.email !== row.token.email) throw new AppError("token_invalid");
    await db.update(emailTokens).set({ usedAt: now }).where(eq(emailTokens.id, row.token.id));
    return row.user;
}

export async function verifyEmail(db: Db, token: string) {
    await db.transaction(async tx => {
        const user = await consume(tx, token, "verify");
        if (!user.emailVerifiedAt) {
            await tx.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, user.id));
        }
    });
}

/**
 * 找回密码：不论邮箱注册没注册都一样返回，发信放到后台，不让人从回应快慢判断谁注册过。
 * 没配发信时直接告诉前端（这时页面上本来就不该有入口）。
 */
export async function forgotPassword(deps: Deps, email: string, origin: string) {
    const smtp = await smtpConfig(deps.db, deps.secrets);
    if (!smtp) throw new AppError("smtp_not_configured");
    const [user] = await deps.db.select().from(users).where(eq(users.email, email));
    if (!user || user.status !== "active") return;
    void (async () => {
        const token = await issue(deps.db, user, "reset", resetTtlMs);
        const site = (await getSite(deps.db)).name;
        const url = `${origin}/reset-password?token=${encodeURIComponent(token)}`;
        await (deps.mail ?? smtpSend)(smtp, resetMail(site, user.email, user.nickname, url));
    })().catch(error =>
        console.error(JSON.stringify({ msg: "reset mail failed", user: user.id, error: String(error) }))
    );
}

/** 重设密码：改密码、退出所有登录；能收到这封信也就证明了邮箱是他的。 */
export async function resetPassword(db: Db, token: string, password: string) {
    const passwordHash = await hashPassword(password);
    await db.transaction(async tx => {
        const user = await consume(tx, token, "reset");
        await tx
            .update(users)
            .set({ passwordHash, emailVerifiedAt: user.emailVerifiedAt ?? new Date(), updatedAt: new Date() })
            .where(eq(users.id, user.id));
        await tx.delete(sessions).where(eq(sessions.userId, user.id));
    });
}
