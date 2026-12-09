import { getConnInfo } from "@hono/node-server/conninfo";
import {
    adminUpdateUserInput,
    alipaySettingsInput,
    checkoutInput,
    entitlementsSchema,
    forgotPasswordInput,
    giftInput,
    loginInput,
    modelSettingsInput,
    orderChannels,
    orderStatuses,
    paddleSettingsInput,
    refundInput,
    registerInput,
    resetPasswordInput,
    setupInput,
    siteSettingsSchema,
    smtpSettingsInput,
    smtpTestInput,
    tierInput,
    updateProfileInput,
    verifyEmailInput,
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
    updateProfile,
    userView,
    type UserRow
} from "../accounts";
import { listAuditLogs, listUsers, updateUser } from "../admin";
import {
    getAlipaySettings,
    getPaddleSettings,
    getSmtpSettings,
    paddleConfig,
    saveAlipaySettings,
    savePaddleSettings,
    saveSmtpSettings,
    smtpConfig
} from "../billing/config";
import { handleAlipayNotify, handlePaddleEvent } from "../billing/events";
import { membershipView, setAutoRenew } from "../billing/membership";
import {
    adminCloseOrder,
    adminOrder,
    adminQueryOrder,
    cancelMyOrder,
    checkout,
    getMyOrder,
    giftMembership,
    listOrders,
    myOrders,
    refundOrder,
    resumeCheckout
} from "../billing/orders";
import { paddleEvent, verifyWebhook } from "../billing/paddle";
import { adminTiers, saveFreeEntitlements, saveTier, storeView, syncPaddlePrices } from "../billing/tiers";
import type { Deps, Meta } from "../deps";
import { forgotPassword, resetPassword, sendVerification, verifyEmail } from "../email-tokens";
import { AppError, statusOf } from "../errors";
import { clearModelKey, getModel, modelUsage, saveModel } from "../model";
import { issueTicket } from "../play";
import { smtpSend, testMail } from "../mail";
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

/** 订单号：PC + 日期 + 6 位，格式不对直接当不存在 */
function orderId(c: Context) {
    const id = c.req.param("id") ?? "";
    if (!/^PC\d{8}[A-Z0-9]{6}$/.test(id)) throw new AppError("not_found");
    return id;
}

function userId(c: Context) {
    const id = c.req.param("id") ?? "";
    if (!z.uuid().safeParse(id).success) throw new AppError("not_found");
    return id;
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
    // X-Forwarded-Proto 是 "https"，URL.protocol 是 "https:"，两种都认
    const protocol = (c: Context) =>
        (forwarded(c, "x-forwarded-proto") ?? new URL(c.req.url).protocol).replace(/:$/, "");
    const isHttps = (c: Context) => protocol(c) === "https";
    /** 浏览器看到的网站地址：拼邮件链接、支付回跳和通知地址用。 */
    const origin = (c: Context) =>
        `${protocol(c)}://${forwarded(c, "x-forwarded-host") ?? c.req.header("host") ?? "localhost"}`;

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

    // 表单和不带正文的写请求必须同源；JSON 请求跨域时浏览器会先预检，我们不开放跨域，所以也过不来。
    // 付款渠道的通知（支付宝是表单 POST）不是浏览器发的，不查来源，靠验签。
    const sameOrigin = csrf({
        origin: (from, c) => {
            const host = forwarded(c, "x-forwarded-host") ?? c.req.header("host");
            return URL.canParse(from) && new URL(from).host === host;
        }
    });
    app.use((c, next) => (c.req.path.startsWith("/api/payments/") ? next() : sameOrigin(c, next)));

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
    const orderQuery = pageQuery.extend({
        status: z.enum([...orderStatuses, "all"]).default("all"),
        channel: z.enum([...orderChannels, "all"]).default("all")
    });

    const api = new Hono<Env>()
        .get("/healthz", c => c.json({ ok: true, service: "api", version: options.version }))
        .get("/site", async c => c.json(await getSite(db)))

        .get("/setup", async c => c.json({ needed: await setupNeeded(db) }))
        .post("/setup", async c => {
            await limit(`setup:ip:${c.get("meta").ip}`, 10 * ipScale, 3600);
            const { user, token } = await completeSetup(deps, await body(c, setupInput), c.get("meta"));
            startSession(c, token);
            return c.json(await userView(deps, user), 201);
        })

        .post("/auth/register", async c => {
            await limit(`register:ip:${c.get("meta").ip}`, 10 * ipScale, 3600);
            const { user, token } = await register(deps, await body(c, registerInput), c.get("meta"));
            startSession(c, token);
            return c.json(await userView(deps, user), 201);
        })
        .post("/auth/login", async c => {
            const input = await body(c, loginInput);
            await limit(`login:ip:${c.get("meta").ip}`, 20 * ipScale, 600);
            await limit(`login:email:${input.email}`, 10, 600);
            const { user, token } = await login(deps, input, c.get("meta"));
            startSession(c, token);
            return c.json(await userView(deps, user));
        })
        .post("/auth/logout", async c => {
            const sessionId = c.get("sessionId");
            if (sessionId) await logout(db, sessionId);
            deleteCookie(c, sessionCookie, { path: "/" });
            return c.body(null, 204);
        })

        .post("/auth/verify-email", async c => {
            await limit(`verify:ip:${c.get("meta").ip}`, 30 * ipScale, 600);
            await verifyEmail(db, (await body(c, verifyEmailInput)).token);
            return c.body(null, 204);
        })
        .post("/auth/forgot-password", async c => {
            const { email } = await body(c, forgotPasswordInput);
            await limit(`forgot:ip:${c.get("meta").ip}`, 10 * ipScale, 3600);
            await limit(`forgot:email:${email}`, 3, 3600);
            await forgotPassword(deps, email, origin(c));
            return c.body(null, 204);
        })
        .post("/auth/reset-password", async c => {
            await limit(`reset:ip:${c.get("meta").ip}`, 20 * ipScale, 600);
            const input = await body(c, resetPasswordInput);
            await resetPassword(db, input.token, input.password);
            return c.body(null, 204);
        })

        .get("/me", requireUser, async c => c.json(await userView(deps, me(c))))
        .patch("/me", requireUser, async c =>
            c.json(await userView(deps, await updateProfile(db, me(c).id, await body(c, updateProfileInput))))
        )
        .post("/me/verify-email", requireUser, async c => {
            await limit(`verify-send:user:${me(c).id}`, 3, 600);
            await sendVerification(deps, me(c), origin(c));
            return c.body(null, 204);
        })
        .get("/me/orders", requireUser, async c => c.json(await myOrders(db, me(c).id)))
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

        .get("/store", async c => c.json(await storeView(deps)))
        .get("/membership", requireUser, async c => c.json(await membershipView(deps, me(c).id)))
        .post("/membership/cancel-renewal", requireUser, async c =>
            c.json(await setAutoRenew(deps, me(c).id, false, c.get("meta")))
        )
        .post("/membership/resume-renewal", requireUser, async c =>
            c.json(await setAutoRenew(deps, me(c).id, true, c.get("meta")))
        )
        .post("/orders", requireUser, async c => {
            const { priceId } = await body(c, checkoutInput);
            await limit(`checkout:user:${me(c).id}`, 20, 3600);
            const siteName = (await getSite(db)).name;
            return c.json(await checkout(deps, me(c), priceId, { origin: origin(c), ip: c.get("meta").ip, siteName }));
        })
        .get("/orders/:id", requireUser, async c => c.json(await getMyOrder(deps, me(c).id, orderId(c))))
        .get("/orders/:id/checkout", requireUser, async c => c.json(await resumeCheckout(db, me(c).id, orderId(c))))
        .post("/orders/:id/cancel", requireUser, async c => {
            await cancelMyOrder(deps, me(c).id, orderId(c));
            return c.body(null, 204);
        })

        // 付款渠道的通知：支付宝回纯文本 success / fail；Paddle 回 2xx 表示收到，非 2xx 它会重发
        .post("/payments/alipay/notify", async c => {
            const params = Object.fromEntries(new URLSearchParams(await c.req.text()));
            const ok = await handleAlipayNotify(deps, params).catch((error: unknown) => {
                console.error(JSON.stringify({ msg: "alipay notify failed", error: String(error) }));
                return false;
            });
            return c.text(ok ? "success" : "fail");
        })
        .post("/payments/paddle/webhook", async c => {
            const raw = await c.req.text();
            const paddle = await paddleConfig(deps);
            if (!paddle?.webhookSecret || !verifyWebhook(paddle.webhookSecret, c.req.header("paddle-signature"), raw)) {
                throw new AppError("forbidden");
            }
            const event = paddleEvent.safeParse(JSON.parse(raw));
            if (!event.success) throw new AppError("bad_request");
            await handlePaddleEvent(deps, event.data);
            return c.body(null, 204);
        })

        .get("/admin/users", requireAdmin, async c => {
            const { q, page, size } = query(c);
            return c.json(await listUsers(deps, q, page, size));
        })
        .patch("/admin/users/:id", requireAdmin, async c => {
            const id = userId(c);
            const input = await body(c, adminUpdateUserInput);
            return c.json(await updateUser(deps, me(c).id, id, input, c.get("meta")));
        })
        .post("/admin/users/:id/gift", requireAdmin, async c => {
            const id = userId(c);
            await giftMembership(deps, me(c).id, id, await body(c, giftInput), c.get("meta"));
            return c.body(null, 204);
        })

        .get("/admin/tiers", requireAdmin, async c => c.json(await adminTiers(db)))
        .put("/admin/tiers/free", requireAdmin, async c =>
            c.json(await saveFreeEntitlements(db, me(c).id, await body(c, entitlementsSchema), c.get("meta")))
        )
        .post("/admin/tiers", requireAdmin, async c =>
            c.json(await saveTier(deps, me(c).id, null, await body(c, tierInput), c.get("meta")), 201)
        )
        .put("/admin/tiers/:id", requireAdmin, async c =>
            c.json(await saveTier(deps, me(c).id, c.req.param("id"), await body(c, tierInput), c.get("meta")))
        )

        .get("/admin/orders", requireAdmin, async c => {
            const parsed = orderQuery.safeParse(c.req.query());
            if (!parsed.success) throw new AppError("bad_request");
            const { page, size, ...filter } = parsed.data;
            return c.json(await listOrders(db, filter, page, size));
        })
        .get("/admin/orders/:id", requireAdmin, async c => c.json(await adminOrder(db, orderId(c))))
        .post("/admin/orders/:id/query", requireAdmin, async c =>
            c.json(await adminQueryOrder(deps, me(c).id, orderId(c), c.get("meta")))
        )
        .post("/admin/orders/:id/close", requireAdmin, async c =>
            c.json(await adminCloseOrder(deps, me(c).id, orderId(c), c.get("meta")))
        )
        .post("/admin/orders/:id/refund", requireAdmin, async c => {
            const { note } = await body(c, refundInput);
            return c.json(await refundOrder(deps, me(c).id, orderId(c), note, c.get("meta")));
        })

        .get("/admin/payments/alipay", requireAdmin, async c => c.json(await getAlipaySettings(db, origin(c))))
        .put("/admin/payments/alipay", requireAdmin, async c => {
            const input = await body(c, alipaySettingsInput);
            return c.json(await saveAlipaySettings(deps, me(c).id, input, c.get("meta"), origin(c)));
        })
        .get("/admin/payments/paddle", requireAdmin, async c => c.json(await getPaddleSettings(db, origin(c))))
        .put("/admin/payments/paddle", requireAdmin, async c => {
            const input = await body(c, paddleSettingsInput);
            const saved = await savePaddleSettings(deps, me(c).id, input, c.get("meta"), origin(c));
            // 录好密钥马上把价格建到 Paddle 上（失败记在各个价格上，后台任务稍后重试）
            await syncPaddlePrices(deps);
            return c.json(saved);
        })
        .get("/admin/smtp", requireAdmin, async c => c.json(await getSmtpSettings(db)))
        .put("/admin/smtp", requireAdmin, async c => {
            const input = await body(c, smtpSettingsInput);
            return c.json(await saveSmtpSettings(deps, me(c).id, input, c.get("meta"), origin(c)));
        })
        .post("/admin/smtp/test", requireAdmin, async c => {
            const { to } = await body(c, smtpTestInput);
            await limit(`smtp-test:user:${me(c).id}`, 10, 600);
            const smtp = await smtpConfig(db, deps.secrets);
            if (!smtp) throw new AppError("smtp_not_configured");
            try {
                await (deps.mail ?? smtpSend)(smtp, testMail((await getSite(db)).name, to));
            } catch (error) {
                console.error(JSON.stringify({ msg: "smtp test failed", error: String(error) }));
                throw new AppError("smtp_failed", error instanceof Error ? error.message.slice(0, 200) : undefined);
            }
            return c.body(null, 204);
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
