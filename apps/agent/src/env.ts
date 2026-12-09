import { z } from "zod";

const schema = z.object({
    DATABASE_URL: z.string().min(1),
    // 32 字节，base64；和 api 用同一个，用来解开后台录入的模型 key
    SECRETS_KEY: z.string().refine(v => Buffer.from(v, "base64").length === 32, "SECRETS_KEY 必须是 32 字节的 base64"),
    PORT: z.coerce.number().int().default(8789),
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
