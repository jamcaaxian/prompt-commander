import { getConnInfo } from "@hono/node-server/conninfo";
import {
    adminUpdateUserInput,
    loginInput,
    modelSettingsInput,
    registerInput,
    setupInput,
    siteSettingsSchema,
    updateProfileInput,
    type ApiError
} from "@pc/protocol";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import {
    listSessions,
    login,
    logout,
    register,
    revokeOtherSessions,
    revokeSession,
    sessionTtlMs,
    sessionUser,
    toUserView,
    updateProfile,
    type UserRow
} from "../accounts";
import { listAuditLogs, listUsers, updateUser } from "../admin";
import type { Deps, Meta } from "../deps";
import { AppError, statusOf } from "../errors";
import { clearModelKey, getModel, modelUsage, saveModel } from "../model";
import { issueTicket } from "../play";
import { hit } from "../rate-limit";
import { completeSetup, setupNeeded } from "../setup";
import { getSite, saveSite } from "../site";

export const sessionCookie = "pc_session";

type Env = { Variables: { meta: Meta; user: UserRow | null; sessionId: string | null } };

export type AppOptions = { trustProxy: boolean; version: string; ipLimitScale?: number };

/** 读 JSON 请求体并按 schema 校验，不合格直接 400，detail 是第一个出错的字段。 */
async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
    const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) throw new AppError("bad_request", parsed.error.issues[0]?.path.join("."));
    return parsed.data;
}

export function createApp(deps: Deps, options: AppOptions) {
    const { db, redis } = deps;
    const ipScale = options.ipLimitScale ?? 1;
    const app = new Hono<Env>();

    // 前面有入口时，客户端地址、协议、主机名都以入口转来的头为准
    const forwarded = (c: Context, name: string) => (options.trustProxy ? c.req.header(name) : undefined);
    const clientIp = (c: Context) => {
        const viaProxy = forwarded(c, "x-forwarded-for")?.split(",")[0]?.trim();
        if (viaProxy) return viaProxy;
        try {
            return getConnInfo(c).remote.address ?? null;
        } catch {
            return null;
        }
    };
    const isHttps = (c: Context) => (forwarded(c, "x-forwarded-proto") ?? new URL(c.req.url).protocol) === "https:";

    app.use(async (c, next) => {
        const started = performance.now();
        await next();
        // 编排每隔几秒探一次活，记下来只是噪音
        if (c.req.path === "/api/healthz" && c.res.ok) return;
        console.log(
            JSON.stringify({
                msg: "request",
                method: c.req.method,
                path: c.req.routePath,
                status: c.res.status,
                ms: Math.round(performance.now() - started)
            })
        );
    });

    // 表单和不带正文的写请求必须同源；JSON 请求跨域时浏览器会先预检，我们不开放跨域，所以也过不来
    app.use(
        csrf({
            origin: (origin, c) => {
                const host = forwarded(c, "x-forwarded-host") ?? c.req.header("host");
                return URL.canParse(origin) && new URL(origin).host === host;
            }
        })
    );

    app.use(async (c, next) => {
        c.set("meta", { ip: clientIp(c), userAgent: c.req.header("user-agent") ?? null });
        const token = getCookie(c, sessionCookie);
        const found = token ? await sessionUser(db, token) : null;
        c.set("user", found?.user ?? null);
        c.set("sessionId", found?.sessionId ?? null);
        await next();
    });

    const startSession = (c: Context, token: string) =>
        setCookie(c, sessionCookie, token, {
            httpOnly: true,
            sameSite: "Lax",
            secure: isHttps(c),
            path: "/",
            maxAge: sessionTtlMs / 1000
        });

    const limit = async (key: string, max: number, windowSeconds: number) => {
        const wait = await hit(redis, key, max, windowSeconds);
        if (wait > 0) throw new AppError("rate_limited", undefined, wait);
    };

    const requireUser = createMiddleware<Env>(async (c, next) => {
        if (!c.get("user")) throw new AppError("unauthorized");
        await next();
    });
    const requireAdmin = createMiddleware<Env>(async (c, next) => {
        const user = c.get("user");
        if (!user) throw new AppError("unauthorized");
        if (user.role !== "admin") throw new AppError("forbidden");
        await next();
    });
    const me = (c: Context<Env>) => c.get("user")!;

    const pageQuery = z.object({
        page: z.coerce.number().int().min(1).default(1),
        size: z.coerce.number().int().min(1).max(100).default(20),
        q: z.string().trim().max(100).default("")
    });
    const query = (c: Context) => {
        const parsed = pageQuery.safeParse(c.req.query());
        if (!parsed.success) throw new AppError("bad_request");
        return parsed.data;
    };

    const api = new Hono<Env>()
        .get("/healthz", c => c.json({ ok: true, service: "api", version: options.version }))
        .get("/site", async c => c.json(await getSite(db)))

        .get("/setup", async c => c.json({ needed: await setupNeeded(db) }))
        .post("/setup", async c => {
            await limit(`setup:ip:${c.get("meta").ip}`, 10 * ipScale, 3600);
            const { user, token } = await completeSetup(deps, await body(c, setupInput), c.get("meta"));
            startSession(c, token);
            return c.json(toUserView(user), 201);
        })

        .post("/auth/register", async c => {
            await limit(`register:ip:${c.get("meta").ip}`, 10 * ipScale, 3600);
            const { user, token } = await register(deps, await body(c, registerInput), c.get("meta"));
            startSession(c, token);
            return c.json(toUserView(user), 201);
        })
        .post("/auth/login", async c => {
            const input = await body(c, loginInput);
            await limit(`login:ip:${c.get("meta").ip}`, 20 * ipScale, 600);
            await limit(`login:email:${input.email}`, 10, 600);
            const { user, token } = await login(deps, input, c.get("meta"));
            startSession(c, token);
            return c.json(toUserView(user));
        })
        .post("/auth/logout", async c => {
            const sessionId = c.get("sessionId");
            if (sessionId) await logout(db, sessionId);
            deleteCookie(c, sessionCookie, { path: "/" });
            return c.body(null, 204);
        })

        .get("/me", requireUser, c => c.json(toUserView(me(c))))
        .patch("/me", requireUser, async c =>
            c.json(toUserView(await updateProfile(db, me(c).id, await body(c, updateProfileInput))))
        )
        .get("/me/sessions", requireUser, async c => c.json(await listSessions(db, me(c).id, c.get("sessionId")!)))
        .delete("/me/sessions/:id", requireUser, async c => {
            const id = c.req.param("id");
            if (!z.uuid().safeParse(id).success) throw new AppError("not_found");
            await revokeSession(db, me(c).id, id);
            return c.body(null, 204);
        })
        .post("/me/sessions/revoke-others", requireUser, async c => {
            await revokeOtherSessions(db, me(c).id, c.get("sessionId")!);
            return c.body(null, 204);
        })

        .post("/play/ticket", requireUser, async c => c.json({ ticket: await issueTicket(redis, me(c)) }))

        .get("/admin/users", requireAdmin, async c => {
            const { q, page, size } = query(c);
            return c.json(await listUsers(db, q, page, size));
        })
        .patch("/admin/users/:id", requireAdmin, async c => {
            const id = c.req.param("id");
            if (!z.uuid().safeParse(id).success) throw new AppError("not_found");
            const input = await body(c, adminUpdateUserInput);
            return c.json(await updateUser(db, me(c).id, id, input, c.get("meta")));
        })
        .get("/admin/site", requireAdmin, async c => c.json(await getSite(db)))
        .put("/admin/site", requireAdmin, async c => {
            const input = await body(c, siteSettingsSchema);
            await saveSite(db, me(c).id, input, c.get("meta"));
            return c.json(input);
        })
        .get("/admin/audit-logs", requireAdmin, async c => {
            const { page, size } = query(c);
            return c.json(await listAuditLogs(db, page, size));
        })
        .get("/admin/model", requireAdmin, async c => c.json(await getModel(db)))
        .put("/admin/model", requireAdmin, async c => {
            const input = await body(c, modelSettingsInput);
            return c.json(await saveModel(db, deps.secrets, me(c).id, input, c.get("meta")));
        })
        .delete("/admin/model/key", requireAdmin, async c => c.json(await clearModelKey(db, me(c).id, c.get("meta"))))
        .get("/admin/model/usage", requireAdmin, async c => {
            const { page, size } = query(c);
            return c.json(await modelUsage(db, page, size));
        });

    app.route("/api", api);

    app.notFound(c => c.json({ error: { code: "not_found" } } satisfies ApiError, 404));
    app.onError((error, c) => {
        if (error instanceof HTTPException) {
            const code = error.status === 403 ? "forbidden" : "bad_request";
            return c.json({ error: { code } } satisfies ApiError, error.status === 403 ? 403 : 400);
        }
        if (error instanceof AppError) {
            if (error.retryAfter) c.header("Retry-After", String(error.retryAfter));
            const payload: ApiError = {
                error: { code: error.code, ...(error.detail ? { detail: error.detail } : {}) }
            };
            return c.json(payload, statusOf[error.code]);
        }
        console.error(JSON.stringify({ msg: "unhandled", error: String(error), stack: error.stack }));
        return c.json({ error: { code: "internal" } } satisfies ApiError, 500);
    });

    return app;
}
