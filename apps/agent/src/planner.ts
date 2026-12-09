import { modelPlan, type ModelCallStatus, type ModelPlan, type PlanRequest, type PlanResponse } from "@pc/protocol";
import { z } from "zod";
import { chat, type ModelConfig } from "./model";
import { planMessages } from "./prompt";

/** 等大模型多久（毫秒）。指令要在 3 秒内见效，再久就算了。 */
export const modelTimeoutMs = 6000;

/** 一次调用记一笔账。 */
export type CallRecord = {
    userId: string | null;
    room: string;
    model: string;
    text: string;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
    status: ModelCallStatus;
    config: ModelConfig;
};

/** 打字指挥放不放行：这一局扣过次数，或者今天还有次数（扣 1 次）就放行。 */
export type Admission = "ok" | "membership_required" | "quota_exhausted";

/** 模型设置从哪来、次数在哪扣、账记到哪去：线上是数据库，测试里是内存。 */
export type Store = {
    model(): Promise<ModelConfig | null>;
    admit(userId: string, match: string): Promise<Admission>;
    record(call: CallRecord): Promise<void>;
};

/** 回话太长就截断、步数太多只取前 4 步，比整条作废好。 */
const lenientPlan = z
    .object({
        say: z.string().transform(s => s.trim().slice(0, 40)),
        steps: z.array(z.unknown()).transform(steps => steps.slice(0, 4))
    })
    .pipe(modelPlan);

function tryParse(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/** 从模型的回复里取出计划：先按 JSON 读，读不出来再找第一个 { 到最后一个 }（有的模型会包一层 Markdown）。 */
export function readPlan(content: string): ModelPlan | null {
    let json = tryParse(content);
    if (json === undefined) {
        const start = content.indexOf("{");
        const end = content.lastIndexOf("}");
        if (start >= 0 && end > start) json = tryParse(content.slice(start, end + 1));
    }
    const parsed = lenientPlan.safeParse(json);
    return parsed.success ? parsed.data : null;
}

/** 把一句话交给大模型翻译成计划，每次调用都记账（失败也记）。 */
export async function plan(
    store: Store,
    request: PlanRequest,
    now: () => number = () => performance.now()
): Promise<PlanResponse> {
    const config = await store.model();
    if (!config) return { error: "model_not_configured" };
    // 模型没配好时不扣次数；先扣再问模型，模型失败也算用过这一局（一局只扣一次）
    const admission = await store.admit(request.userId, request.match);
    if (admission !== "ok") return { error: admission };
    const started = now();
    const result = await chat(config, planMessages(request), modelTimeoutMs);
    const latencyMs = Math.round(now() - started);
    let answer: ModelPlan | null = null;
    let status: ModelCallStatus = result.kind === "ok" ? "invalid" : result.kind;
    if (result.kind === "ok") {
        answer = readPlan(result.content);
        if (answer) status = "ok";
    } else {
        console.warn(JSON.stringify({ msg: "model call failed", status, detail: result.detail, latencyMs }));
    }
    await store
        .record({
            userId: request.userId,
            room: request.room,
            model: config.model,
            text: request.text,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            latencyMs,
            status,
            config
        })
        .catch((error: unknown) =>
            console.error(JSON.stringify({ msg: "record model call failed", error: String(error) }))
        );
    return answer ? { plan: answer } : { error: "model_failed" };
}
