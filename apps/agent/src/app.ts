import { planRequest } from "@pc/protocol";
import { Hono } from "hono";
import { plan, type Store } from "./planner";

/**
 * 智能体服务的接口，只在内网给对局服务用（不经过 Caddy 和 poppin-edge 暴露出去）：
 * POST /plan 把玩家的一句话翻译成计划。
 */
export function createApp(store: Store, version: string) {
    return new Hono()
        .get("/healthz", c => c.json({ ok: true, service: "agent", version }))
        .post("/plan", async c => {
            const parsed = planRequest.safeParse(await c.req.json().catch(() => undefined));
            if (!parsed.success) return c.json({ error: { code: "bad_request" } }, 400);
            return c.json(await plan(store, parsed.data));
        });
}
