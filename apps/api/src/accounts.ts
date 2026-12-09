import { entitlementsOf, sessions, users, type Db } from "@pc/db";
import {
    avatarColors,
    avatarFaces,
    memberAvatarFaces,
    type AvatarInput,
    type SessionView,
    type UserView,
    type loginInput,
    type registerInput,
    type updateProfileInput
} from "@pc/protocol";
import { and, desc, eq, gt, lt, ne } from "drizzle-orm";
import type { z } from "zod";
import { userFlags, type UserFlags } from "./billing/membership";
import type { Deps, Meta } from "./deps";
import { AppError, uniqueViolation } from "./errors";
import { burnPasswordCheck, hashPassword, verifyPassword } from "./password";
import { getSite } from "./site";
import { hashToken, newToken } from "./tokens";

export type UserRow = typeof users.$inferSelect;

export const sessionTtlMs = 30 * 24 * 3600 * 1000;
// 会话的「最近活跃」最多每 5 分钟写一次，免得每个请求都写库
const touchEveryMs = 5 * 60 * 1000;

export function toUserView(u: UserRow, flags: Pick<UserFlags, "emailVerified" | "badge">): UserView {
    return {
        id: u.id,
        email: u.email,
        nickname: u.nickname,
        avatar: u.avatar,
        role: u.role,
        emailVerified: flags.emailVerified,
        badge: flags.badge,
        createdAt: u.createdAt.toISOString()
    };
}

/** 接口返回给本人的账号信息：带上邮箱验证和会员标识。 */
export async function userView(deps: Deps, u: UserRow): Promise<UserView> {
    return toUserView(u, (await userFlags(deps, [u])).get(u.id)!);
}

const pick = <T>(xs: readonly T[]) => xs[Math.floor(Math.random() * xs.length)]!;

/** 新账号随机给一个头像：不含会员专属的面罩。 */
export function randomAvatar(): AvatarInput {
    return { face: pick(avatarFaces.filter(f => !memberAvatarFaces.includes(f))), color: pick(avatarColors) };
}

/** 新建账号。管理员初始化（setup.ts）也走这里，只是角色不同、跳过注册开关。 */
export async function createUser(
    db: Pick<Db, "insert">,
    input: z.infer<typeof registerInput>,
    role: UserRow["role"]
): Promise<UserRow> {
    const passwordHash = await hashPassword(input.password);
    try {
        const [row] = await db
            .insert(users)
            .values({
                email: input.email,
                passwordHash,
                nickname: input.nickname,
                avatar: randomAvatar(),
                role,
                // 注册和初始化建完号直接是登录状态
                lastLoginAt: new Date()
            })
            .returning();
        return row!;
    } catch (error) {
        const constraint = uniqueViolation(error);
        if (constraint === "users_email_key") throw new AppError("email_taken");
        if (constraint === "users_nickname_key") throw new AppError("nickname_taken");
        throw error;
    }
}

export async function createSession(db: Pick<Db, "insert">, userId: string, meta: Meta): Promise<string> {
    const token = newToken();
    await db
        .insert(sessions)
        .values({
            userId,
            tokenHash: hashToken(token),
            ip: meta.ip,
            userAgent: meta.userAgent?.slice(0, 300) ?? null,
            expiresAt: new Date(Date.now() + sessionTtlMs)
        });
    return token;
}

export async function register(deps: Deps, input: z.infer<typeof registerInput>, meta: Meta) {
    if (!(await getSite(deps.db)).registrationOpen) throw new AppError("registration_closed");
    const user = await createUser(deps.db, input, "player");
    const token = await createSession(deps.db, user.id, meta);
    return { user, token };
}

export async function login(deps: Deps, input: z.infer<typeof loginInput>, meta: Meta) {
    const [user] = await deps.db.select().from(users).where(eq(users.email, input.email));
    if (!user) {
        await burnPasswordCheck(input.password);
        throw new AppError("invalid_credentials");
    }
    if (!(await verifyPassword(user.passwordHash, input.password))) throw new AppError("invalid_credentials");
    if (user.status === "banned") throw new AppError("account_banned");
    await deps.db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    const token = await createSession(deps.db, user.id, meta);
    return { user, token };
}

/** 按令牌找当前用户。过期、被封禁或不存在都返回 null。 */
export async function sessionUser(db: Db, token: string): Promise<{ user: UserRow; sessionId: string } | null> {
    const now = new Date();
    const [row] = await db
        .select({ user: users, sessionId: sessions.id, lastSeenAt: sessions.lastSeenAt })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, now)));
    if (!row || row.user.status !== "active") return null;
    if (now.getTime() - row.lastSeenAt.getTime() > touchEveryMs) {
        await db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, row.sessionId));
    }
    return { user: row.user, sessionId: row.sessionId };
}

export async function logout(db: Db, sessionId: string) {
    await db.delete(sessions).where(eq(sessions.id, sessionId));
}

export async function listSessions(db: Db, userId: string, currentId: string): Promise<SessionView[]> {
    const rows = await db
        .select()
        .from(sessions)
        .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, new Date())))
        .orderBy(desc(sessions.lastSeenAt));
    return rows.map(s => ({
        id: s.id,
        current: s.id === currentId,
        userAgent: s.userAgent,
        ip: s.ip,
        createdAt: s.createdAt.toISOString(),
        lastSeenAt: s.lastSeenAt.toISOString()
    }));
}

export async function revokeSession(db: Db, userId: string, id: string) {
    const gone = await db
        .delete(sessions)
        .where(and(eq(sessions.id, id), eq(sessions.userId, userId)))
        .returning({ id: sessions.id });
    if (gone.length === 0) throw new AppError("not_found");
}

export async function revokeOtherSessions(db: Db, userId: string, currentId: string) {
    await db.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, currentId)));
}

export async function updateProfile(db: Db, userId: string, input: z.infer<typeof updateProfileInput>) {
    // 会员专属头像：选新的时要有这项权益；会员到期后已经用着的不收回
    if (input.avatar && memberAvatarFaces.includes(input.avatar.face)) {
        const [current] = await db.select({ avatar: users.avatar }).from(users).where(eq(users.id, userId));
        const unchanged = current?.avatar.face === input.avatar.face;
        if (!unchanged && !(await entitlementsOf(db, userId)).entitlements.memberAvatars) {
            throw new AppError("member_only");
        }
    }
    try {
        const [row] = await db
            .update(users)
            .set({ ...input, updatedAt: new Date() })
            .where(eq(users.id, userId))
            .returning();
        return row!;
    } catch (error) {
        if (uniqueViolation(error) === "users_nickname_key") throw new AppError("nickname_taken");
        throw error;
    }
}

/** 清掉过期会话。由 api 进程定时调用。 */
export async function pruneSessions(db: Db) {
    await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}
