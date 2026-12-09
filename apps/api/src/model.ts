import { modelCalls, modelSettingsKey, readModelSettings, settings, users, type Db, type Secrets } from "@pc/db";
import { modelPresets, type ModelSettingsView, type ModelUsageView, type modelSettingsInput } from "@pc/protocol";
import { count, desc, eq, gte, sql, sum } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "./audit";
import type { Meta } from "./deps";

const defaults: Omit<ModelSettingsView, "hasKey" | "configured"> = {
    provider: "ark",
    ...modelPresets.ark,
    disableThinking: true,
    inputPrice: 0,
    outputPrice: 0
};

/** 后台看的模型设置：key 只说录没录过，永远不返回。 */
export async function getModel(db: Db): Promise<ModelSettingsView> {
    const saved = await readModelSettings(db);
    if (!saved) return { ...defaults, hasKey: false, configured: false };
    const { apiKey, ...rest } = saved;
    return { ...rest, hasKey: apiKey !== null, configured: apiKey !== null };
}

/** 保存模型设置；apiKey 留空就沿用原来的（加密后存库），审计日志里不记 key。 */
export async function saveModel(
    db: Db,
    secrets: Secrets,
    actorId: string,
    input: z.infer<typeof modelSettingsInput>,
    meta: Meta
): Promise<ModelSettingsView> {
    const { apiKey, ...rest } = input;
    return db.transaction(async tx => {
        const old = await readModelSettings(tx);
        const sealed = apiKey ? secrets.encrypt(apiKey) : (old?.apiKey ?? null);
        const value = { ...rest, apiKey: sealed };
        await tx
            .insert(settings)
            .values({ key: modelSettingsKey, value, updatedBy: actorId })
            .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: actorId, updatedAt: new Date() } });
        await audit(tx, { actorId, action: "model.update", detail: { ...rest, keyChanged: Boolean(apiKey) } }, meta);
        return { ...rest, hasKey: sealed !== null, configured: sealed !== null };
    });
}

/** 清掉录入的 key（模型设置保留）。 */
export async function clearModelKey(db: Db, actorId: string, meta: Meta): Promise<ModelSettingsView> {
    return db.transaction(async tx => {
        const old = await readModelSettings(tx);
        if (old) {
            await tx
                .update(settings)
                .set({ value: { ...old, apiKey: null }, updatedBy: actorId, updatedAt: new Date() })
                .where(eq(settings.key, modelSettingsKey));
        }
        await audit(tx, { actorId, action: "model.clear-key" }, meta);
        const { apiKey: _, ...rest } = old ?? { ...defaults, apiKey: null };
        return { ...rest, hasKey: false, configured: false };
    });
}

const yuan = (micros: number) => micros / 1_000_000;

export async function modelUsage(db: Db, page: number, size: number): Promise<ModelUsageView> {
    const since = new Date(Date.now() - 24 * 3600_000);
    const [rows, [all], [last]] = await Promise.all([
        db
            .select({ call: modelCalls, nickname: users.nickname })
            .from(modelCalls)
            .leftJoin(users, eq(users.id, modelCalls.userId))
            .orderBy(desc(modelCalls.id))
            .limit(size)
            .offset((page - 1) * size),
        db.select({ n: count() }).from(modelCalls),
        db
            .select({
                calls: count(),
                failed: sql<number>`count(*) filter (where ${modelCalls.status} <> 'ok')`.mapWith(Number),
                inputTokens: sum(modelCalls.inputTokens).mapWith(Number),
                outputTokens: sum(modelCalls.outputTokens).mapWith(Number),
                cost: sum(modelCalls.costMicros).mapWith(Number),
                avgLatencyMs: sql<
                    number | null
                >`avg(${modelCalls.latencyMs}) filter (where ${modelCalls.status} = 'ok')`.mapWith(v =>
                    v === null ? null : Math.round(Number(v))
                )
            })
            .from(modelCalls)
            .where(gte(modelCalls.createdAt, since))
    ]);
    return {
        last24h: {
            calls: last?.calls ?? 0,
            failed: last?.failed ?? 0,
            inputTokens: last?.inputTokens ?? 0,
            outputTokens: last?.outputTokens ?? 0,
            cost: yuan(last?.cost ?? 0),
            avgLatencyMs: last?.avgLatencyMs ?? null
        },
        items: rows.map(({ call, nickname }) => ({
            id: call.id,
            createdAt: call.createdAt.toISOString(),
            nickname,
            room: call.room,
            model: call.model,
            inputTokens: call.inputTokens,
            outputTokens: call.outputTokens,
            cost: yuan(call.costMicros),
            latencyMs: call.latencyMs,
            status: call.status,
            text: call.text
        })),
        total: all?.n ?? 0
    };
}
