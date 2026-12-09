import { admitMatch, costMicros, modelCalls, readModelSettings, type Db, type Secrets } from "@pc/db";
import { z } from "zod";
import type { ModelConfig } from "./model";
import type { Store } from "./planner";

/** 模型设置缓存多久（毫秒）：后台改了设置，最多这么久以后生效。 */
const cacheMs = 5000;

/**
 * 线上用的存储：模型设置读 settings 表（key 解密后只留在内存里），次数按会员权益扣（llm_match_uses），
 * 每次调用写一行 model_calls。
 */
export function dbStore(db: Db, secrets: Secrets): Store {
    let cached: { at: number; config: ModelConfig | null } | null = null;
    return {
        async model() {
            const now = Date.now();
            if (cached && now - cached.at < cacheMs) return cached.config;
            const saved = await readModelSettings(db);
            let config: ModelConfig | null = null;
            if (saved?.apiKey) {
                try {
                    config = { ...saved, apiKey: secrets.decrypt(saved.apiKey) };
                } catch {
                    // 主密钥换过，旧 key 解不开：当作没配置，等管理员重新录入
                    config = null;
                }
            }
            cached = { at: now, config };
            return config;
        },
        async admit(userId, match) {
            // 不是账号 id 的（不该出现）一律不放行，免得绕过次数
            if (!z.uuid().safeParse(userId).success) return "membership_required";
            return admitMatch(db, userId, match);
        },
        async record(call) {
            await db
                .insert(modelCalls)
                .values({
                    userId: z.uuid().safeParse(call.userId).success ? call.userId : null,
                    room: call.room,
                    model: call.model,
                    text: call.text,
                    inputTokens: call.inputTokens,
                    outputTokens: call.outputTokens,
                    costMicros: costMicros(call.config, call.inputTokens, call.outputTokens),
                    latencyMs: call.latencyMs,
                    status: call.status
                });
        }
    };
}
