import type { Db, Secrets } from "@pc/db";
import type { Redis } from "ioredis";
import type { SendMail } from "./mail";

export type Deps = {
    db: Db;
    redis: Redis;
    secrets: Secrets;
    /** 调支付宝和 Paddle 用的 fetch；测试里换成假的 */
    http?: typeof fetch;
    /** 发信；测试里换成记下来不发 */
    mail?: SendMail;
};

/** 请求来源，写进会话和审计日志。 */
export type Meta = { ip: string | null; userAgent: string | null };
