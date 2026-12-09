import { planResponse, type PlanRequest, type PlanResponse } from "@pc/protocol";
import type { Planner } from "./room";

/** 等智能体服务多久（毫秒）：它自己等大模型 6 秒，这里多留一点。 */
const timeoutMs = 8000;

/** 通过内网 HTTP 找智能体服务（apps/agent）把一句话翻译成计划。回的东西对不上 schema 就当失败。 */
export function httpPlanner(baseUrl: string): Planner {
    const url = new URL("/plan", baseUrl).toString();
    return async (request: PlanRequest): Promise<PlanResponse> => {
        const res = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(request),
            signal: AbortSignal.timeout(timeoutMs)
        });
        const parsed = planResponse.safeParse(await res.json().catch(() => null));
        return parsed.success ? parsed.data : { error: "model_failed" };
    };
}
