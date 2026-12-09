import { createDb, Secrets } from "@pc/db";
import { Redis } from "ioredis";
import { sql } from "drizzle-orm";
import { afterAll, beforeEach, inject } from "vitest";
import { seedTiers } from "../src/billing/tiers";
import type { Deps } from "../src/deps";
import { createApp } from "../src/http/app";
import type { Mail } from "../src/mail";
import { issueSetupToken } from "../src/setup";

export type FakeHttp = (url: URL, init: RequestInit) => Response | Promise<Response>;

const noHttp: FakeHttp = url => {
    throw new Error(`测试里没有准备 ${url.toString()} 的回应`);
};

/** 每个测试前清空数据，返回一个可以直接发请求的 app。外部接口（支付宝、Paddle）和发信都是假的。 */
export function harness() {
    const { db, pool } = createDb(inject("databaseUrl"), 4);
    const redis = new Redis(inject("redisUrl"));
    const mails: Mail[] = [];
    let fake = noHttp;
    const deps: Deps = {
        db,
        redis,
        secrets: new Secrets(Buffer.alloc(32, 7).toString("base64")),
        http: async (input, init) => fake(new URL(input instanceof Request ? input.url : input), init ?? {}),
        mail: async (_smtp, mail) => {
            mails.push(mail);
        }
    };
    const app = createApp(deps, { trustProxy: true, version: "test" });

    beforeEach(async () => {
        await db.execute(
            sql`truncate users, sessions, settings, audit_logs, model_calls, tiers, tier_prices, memberships, orders, payment_events, llm_match_uses, email_tokens restart identity cascade`
        );
        await redis.flushdb();
        await seedTiers(db);
        mails.length = 0;
    });
    afterAll(async () => {
        await pool.end();
        redis.disconnect();
    });

    let ipCounter = 0;
    /** 发一个请求。每个客户端默认用不同的 IP，避免按 IP 的限流互相影响。 */
    const client = (ip = `10.0.0.${++ipCounter}`) => {
        let cookie = "";
        const call = async (method: string, path: string, json?: unknown, headers: Record<string, string> = {}) => {
            const res = await app.request(path, {
                method,
                headers: {
                    "host": "game.test",
                    "origin": "http://game.test",
                    "x-forwarded-for": ip,
                    ...(json === undefined ? {} : { "content-type": "application/json" }),
                    ...(cookie ? { cookie } : {}),
                    ...headers
                },
                body: json === undefined ? undefined : JSON.stringify(json)
            });
            const set = res.headers.get("set-cookie");
            if (set) cookie = set.split(";")[0]!.endsWith("=") ? "" : set.split(";")[0]!;
            const text = await res.text();
            return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
        };
        return {
            get: (path: string) => call("GET", path),
            post: (path: string, json?: unknown, headers?: Record<string, string>) => call("POST", path, json, headers),
            patch: (path: string, json: unknown) => call("PATCH", path, json),
            put: (path: string, json: unknown) => call("PUT", path, json),
            delete: (path: string) => call("DELETE", path),
            get cookie() {
                return cookie;
            }
        };
    };

    /** 走完管理员初始化，返回已登录的管理员客户端。 */
    const admin = async () => {
        const token = await issueSetupToken(db);
        const c = client();
        const res = await c.post("/api/setup", {
            token,
            email: "boss@example.com",
            password: "password-1",
            nickname: "指挥官"
        });
        if (res.status !== 201) throw new Error(`setup failed ${res.status}`);
        return c;
    };

    const player = async (n: number) => {
        const c = client();
        const res = await c.post("/api/auth/register", {
            email: `p${n}@example.com`,
            password: "password-1",
            nickname: `玩家${n}`
        });
        if (res.status !== 201) throw new Error(`register failed ${res.status}`);
        return c;
    };

    return {
        db,
        redis,
        app,
        deps,
        client,
        admin,
        player,
        mails,
        /** 换掉外部接口的回应 */
        http: (handler: FakeHttp) => {
            fake = handler;
        }
    };
}
