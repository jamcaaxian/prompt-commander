import { z } from "zod";

const schema = z.object({
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    // 32 字节，base64。后台录入的支付、模型等密钥都用它加密
    SECRETS_KEY: z.string().refine(v => Buffer.from(v, "base64").length === 32, "SECRETS_KEY 必须是 32 字节的 base64"),
    PORT: z.coerce.number().int().default(8787),
    // 前面有入口（Caddy、poppin-edge）时为 true，从 X-Forwarded-For 取客户端地址
    TRUST_PROXY: z
        .enum(["true", "false"])
        .default("true")
        .transform(v => v === "true"),
    // 按 IP 限流的倍数。Docker 转发端口（docker-proxy、Docker Desktop）时看不到真实客户端地址，局域网里所有人
    // 都是同一个 IP，单机部署把它调大；按邮箱的限流不受影响，账号照样防爆破
    IP_LIMIT_SCALE: z.coerce.number().int().min(1).max(1000).default(1),
    APP_VERSION: z.string().default("dev")
});

export type Env = z.infer<typeof schema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
    const parsed = schema.safeParse(source);
    if (!parsed.success) {
        const fields = parsed.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ");
        throw new Error(`环境变量不完整：${fields}`);
    }
    return parsed.data;
}
