import { serve } from "@hono/node-server";
import { createDb, Secrets } from "@pc/db";
import { createApp } from "./app";
import { loadEnv } from "./env";
import { dbStore } from "./store";

// 智能体服务：把玩家打的字交给大模型翻译成计划，每次调用记账。以后语音识别也放在这里。
const env = loadEnv();
const { db, pool } = createDb(env.DATABASE_URL, 4);
const app = createApp(dbStore(db, new Secrets(env.SECRETS_KEY)), env.APP_VERSION);

const server = serve({ fetch: app.fetch, port: env.PORT }, info =>
    console.log(JSON.stringify({ msg: "listening", service: "agent", port: info.port, version: env.APP_VERSION }))
);
const shutdown = () => server.close(() => void pool.end().finally(() => process.exit(0)));
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
