import { modelSettingsSchema, type ModelSettings } from "@pc/protocol";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./index";
import { settings } from "./schema";

/** settings 表里 key 为 "model" 的那一行：模型设置加上加密后的 key（没录过 key 是 null）。 */
export const storedModelSettings = modelSettingsSchema.extend({ apiKey: z.string().nullable() });
export type StoredModelSettings = z.infer<typeof storedModelSettings>;

export const modelSettingsKey = "model";

/** 读模型设置；没设置过或者存的东西坏了返回 null。后台（apps/api）和智能体服务（apps/agent）都用它。 */
export async function readModelSettings(db: Pick<Db, "select">): Promise<StoredModelSettings | null> {
    const [row] = await db.select().from(settings).where(eq(settings.key, modelSettingsKey));
    const parsed = storedModelSettings.safeParse(row?.value);
    return parsed.success ? parsed.data : null;
}

/** 按每百万 token 的价格算一次调用的花费，单位百万分之一元。 */
export const costMicros = (price: Pick<ModelSettings, "inputPrice" | "outputPrice">, input: number, output: number) =>
    Math.round(input * price.inputPrice + output * price.outputPrice);
