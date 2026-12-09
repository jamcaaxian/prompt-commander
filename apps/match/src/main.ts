import { Redis } from "ioredis";
import { httpPlanner } from "./planner";
import { createMatchServer } from "./server";

const redisUrl = process.env.REDIS_URL;
if (!redisUrl) throw new Error("缺少 REDIS_URL");
const port = Number(process.env.PORT ?? 8788);
const version = process.env.APP_VERSION ?? "dev";
// 智能体服务的内网地址；不配时打字指令回 model_not_configured
const agentUrl = process.env.AGENT_URL;

const redis = new Redis(redisUrl, { maxRetriesPerRequest: 3 });
const server = createMatchServer({ redis, version, planner: agentUrl ? httpPlanner(agentUrl) : undefined });
server.http.listen(port, () => console.log(JSON.stringify({ msg: "listening", service: "match", port, version })));

const shutdown = () => void server.close().finally(() => void redis.quit().finally(() => process.exit(0)));
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
