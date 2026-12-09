import { auditLogs, sessions, users, type Db } from "@pc/db";
import type { AdminUserView, AuditLogView, Page, adminUpdateUserInput } from "@pc/protocol";
import { and, count, desc, eq, ilike, ne, or } from "drizzle-orm";
import type { z } from "zod";
import { toUserView, type UserRow } from "./accounts";
import { audit } from "./audit";
import { userFlags, type UserFlags } from "./billing/membership";
import type { Deps, Meta } from "./deps";
import { AppError } from "./errors";

const toAdminView = (u: UserRow, flags: UserFlags): AdminUserView => ({
    ...toUserView(u, flags),
    status: u.status,
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
    membership: flags.membership
});

async function adminViews(deps: Deps, rows: UserRow[]) {
    const flags = await userFlags(deps, rows);
    return rows.map(u => toAdminView(u, flags.get(u.id)!));
}

export async function listUsers(deps: Deps, q: string, page: number, size: number): Promise<Page<AdminUserView>> {
    const { db } = deps;
    const pattern = `%${q.replaceAll(/[\\%_]/g, m => `\\${m}`)}%`;
    const where = q ? or(ilike(users.email, pattern), ilike(users.nickname, pattern)) : undefined;
    const [rows, [total]] = await Promise.all([
        db
            .select()
            .from(users)
            .where(where)
            .orderBy(desc(users.createdAt))
            .limit(size)
            .offset((page - 1) * size),
        db.select({ n: count() }).from(users).where(where)
    ]);
    return { items: await adminViews(deps, rows), total: total?.n ?? 0 };
}

export async function updateUser(
    deps: Deps,
    actorId: string,
    id: string,
    input: z.infer<typeof adminUpdateUserInput>,
    meta: Meta
): Promise<AdminUserView> {
    const updated = await deps.db.transaction(async tx => {
        const [target] = await tx.select().from(users).where(eq(users.id, id)).for("update");
        if (!target) throw new AppError("not_found");
        const losesAdmin =
            target.role === "admin"
            && ((input.role !== undefined && input.role !== "admin") || input.status === "banned");
        if (losesAdmin) {
            // 至少留一个能进后台的管理员
            const [others] = await tx
                .select({ n: count() })
                .from(users)
                .where(and(eq(users.role, "admin"), eq(users.status, "active"), ne(users.id, id)));
            if ((others?.n ?? 0) === 0) throw new AppError("last_admin");
        }
        const [row] = await tx
            .update(users)
            .set({ ...input, updatedAt: new Date() })
            .where(eq(users.id, id))
            .returning();
        // 封禁立即生效：踢掉所有登录
        if (input.status === "banned") await tx.delete(sessions).where(eq(sessions.userId, id));
        await audit(tx, { actorId, action: "user.update", target: id, detail: input }, meta);
        return row!;
    });
    return (await adminViews(deps, [updated]))[0]!;
}

export async function listAuditLogs(db: Db, page: number, size: number): Promise<Page<AuditLogView>> {
    const [rows, [total]] = await Promise.all([
        db
            .select({ log: auditLogs, actor: { id: users.id, nickname: users.nickname } })
            .from(auditLogs)
            .leftJoin(users, eq(users.id, auditLogs.actorId))
            .orderBy(desc(auditLogs.id))
            .limit(size)
            .offset((page - 1) * size),
        db.select({ n: count() }).from(auditLogs)
    ]);
    return {
        items: rows.map(({ log, actor }) => ({
            id: log.id,
            actor,
            action: log.action,
            target: log.target,
            detail: log.detail,
            ip: log.ip,
            createdAt: log.createdAt.toISOString()
        })),
        total: total?.n ?? 0
    };
}
