import { Redis } from "ioredis";
import { createMatchServer } from "./server";

const redisUrl = process.env.REDIS_URL;
if (!redisUrl) throw new Error("缺少 REDIS_URL");
const port = Number(process.env.PORT ?? 8788);
const version = process.env.APP_VERSION ?? "dev";

const redis = new Redis(redisUrl, { maxRetriesPerRequest: 3 });
const server = createMatchServer({ redis, version });
server.http.listen(port, () => console.log(JSON.stringify({ msg: "listening", service: "match", port, version })));

const shutdown = () => void server.close().finally(() => void redis.quit().finally(() => process.exit(0)));
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
