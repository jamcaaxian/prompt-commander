import { serve } from "@hono/node-server";
import { Hono } from "hono";

// 智能体服务：大模型指挥层、语音识别和用量记账都会放在这里（第 4 步）。现在只有健康检查，
// 先把它接进部署编排，后面加功能时不用再动部署。
const version = process.env.APP_VERSION ?? "dev";
const port = Number(process.env.PORT ?? 8789);

const app = new Hono().get("/healthz", c => c.json({ ok: true, service: "agent", version }));

const server = serve({ fetch: app.fetch, port }, info =>
    console.log(JSON.stringify({ msg: "listening", service: "agent", port: info.port, version }))
);
const shutdown = () => server.close(() => process.exit(0));
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
