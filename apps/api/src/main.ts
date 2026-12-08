import { serve } from "@hono/node-server";
import { createDb } from "@pc/db";
import { Redis } from "ioredis";
import { pruneSessions } from "./accounts";
import { loadEnv } from "./env";
import { createApp } from "./http/app";
import { Secrets } from "./secrets";
import { issueSetupToken } from "./setup";

const env = loadEnv();
const { db, pool } = createDb(env.DATABASE_URL);
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const app = createApp(
    { db, redis, secrets: new Secrets(env.SECRETS_KEY) },
    { trustProxy: env.TRUST_PROXY, version: env.APP_VERSION, ipLimitScale: env.IP_LIMIT_SCALE }
);

const setupToken = await issueSetupToken(db);
if (setupToken) {
    // 故意打印到日志：只有能看日志的人（部署的人）拿得到，24 小时内有效，重启后换新
    console.log(
        `\n还没有管理员。在浏览器里打开「网站地址 + 下面这段」创建第一个管理员，24 小时内有效：\n/setup?token=${setupToken}\n`
    );
}

const server = serve({ fetch: app.fetch, port: env.PORT }, info =>
    console.log(JSON.stringify({ msg: "listening", service: "api", port: info.port, version: env.APP_VERSION }))
);

const prune = setInterval(() => void pruneSessions(db).catch(() => {}), 3600_000);

const shutdown = () => {
    clearInterval(prune);
    server.close(() => void Promise.all([pool.end(), redis.quit()]).finally(() => process.exit(0)));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
