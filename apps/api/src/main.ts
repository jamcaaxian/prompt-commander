import { serve } from "@hono/node-server";
import { createDb, Secrets } from "@pc/db";
import { Redis } from "ioredis";
import { pruneSessions } from "./accounts";
import { seedTiers } from "./billing/tiers";
import { startBillingWorkers } from "./billing/worker";
import { loadEnv } from "./env";
import { createApp } from "./http/app";
import { issueSetupToken } from "./setup";

const env = loadEnv();
const { db, pool } = createDb(env.DATABASE_URL);
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3 });
const deps = { db, redis, secrets: new Secrets(env.SECRETS_KEY) };
const app = createApp(deps, {
    trustProxy: env.TRUST_PROXY,
    version: env.APP_VERSION,
    ipLimitScale: env.IP_LIMIT_SCALE
});

// 空库第一次启动：建好默认的「会员」档和价格，之后在后台改
await seedTiers(db);
const stopWorkers = startBillingWorkers(deps);

const setupToken = await issueSetupToken(db);
if (setupToken) {
    // 故意打印到日志：只有能看日志的人（部署的人）拿得到，24 小时内有效，重启后换新
    console.log(
        `\n尚无管理员。在浏览器里打开「网站地址 + 下面这段」创建第一个管理员，24 小时内有效：\n/setup?token=${setupToken}\n`
    );
}

const server = serve({ fetch: app.fetch, port: env.PORT }, info =>
    console.log(JSON.stringify({ msg: "listening", service: "api", port: info.port, version: env.APP_VERSION }))
);

const prune = setInterval(() => void pruneSessions(db).catch(() => {}), 3600_000);

const shutdown = () => {
    clearInterval(prune);
    stopWorkers();
    server.close(() => void Promise.all([pool.end(), redis.quit()]).finally(() => process.exit(0)));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
