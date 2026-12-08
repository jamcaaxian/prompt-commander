import type { Db } from "@pc/db";
import type { Redis } from "ioredis";
import type { Secrets } from "./secrets";

export type Deps = { db: Db; redis: Redis; secrets: Secrets };

/** 请求来源，写进会话和审计日志。 */
export type Meta = { ip: string | null; userAgent: string | null };
