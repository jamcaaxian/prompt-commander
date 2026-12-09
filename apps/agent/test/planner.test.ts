import { createServer, type Server } from "node:http";
import type { CommandContext, PlanRequest } from "@pc/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createApp } from "../src/app";
import type { ModelConfig } from "../src/model";
import { plan, readPlan, type Admission, type CallRecord, type Store } from "../src/planner";

const context: CommandContext = {
    side: "attack",
    phase: "live",
    clock: 80,
    round: 0,
    score: [0, 0],
    me: { name: "阿杰", place: "货场", alive: true, hp: 100, armor: false, weapon: "pistol", bomb: true, kit: false },
    teammates: [{ name: "小周", place: "货场", alive: true, hp: 100 }],
    enemies: [],
    bomb: { state: "carried", place: "货场", site: null },
    places: ["A点", "B点", "A小道", "中庭"],
    aliases: { 中路: "中庭" },
    current: null
};
const request: PlanRequest = {
    userId: "u1",
    room: "ABCD",
    match: "m1",
    text: "从 A小道摸过去下包",
    context,
    previous: null
};

/** 假的大模型：按请求里的指令回不同的东西。 */
let reply: () => { status: number; body: unknown; delay?: number };
const sentBody = z.looseObject({ model: z.string(), messages: z.array(z.object({ content: z.string() })) });
let seen: z.infer<typeof sentBody>[] = [];
let server: Server;
let baseUrl = "";

beforeAll(async () => {
    server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
        req.on("end", () => {
            const parsed = sentBody.safeParse(JSON.parse(raw));
            if (parsed.success) seen.push(parsed.data);
            const r = reply();
            setTimeout(() => {
                if (res.destroyed) return;
                res.writeHead(r.status, { "content-type": "application/json" }).end(JSON.stringify(r.body));
            }, r.delay ?? 0);
        });
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("假模型没起来");
    baseUrl = `http://127.0.0.1:${address.port}/v1`;
});
afterAll(() => {
    server.closeAllConnections();
    server.close();
});

const completion = (content: string) => ({
    status: 200,
    body: { choices: [{ message: { content } }], usage: { prompt_tokens: 900, completion_tokens: 40 } }
});

function memoryStore(config: ModelConfig | null, admission: Admission = "ok") {
    const calls: CallRecord[] = [];
    const admitted: string[] = [];
    const store: Store = {
        model: async () => config,
        admit: async (userId, match) => {
            admitted.push(`${userId}/${match}`);
            return admission;
        },
        record: async call => void calls.push(call)
    };
    return { store, calls, admitted };
}

const config = (): ModelConfig => ({
    provider: "ark",
    baseUrl,
    model: "test-model",
    disableThinking: true,
    inputPrice: 1,
    outputPrice: 4,
    apiKey: "sk-test"
});

describe("readPlan", () => {
    it("读 JSON，也读包在 Markdown 里的 JSON", () => {
        const expected = { say: "收到", steps: [{ do: "go", to: "A小道" }] };
        expect(readPlan(JSON.stringify(expected))).toEqual(expected);
        expect(readPlan("```json\n" + JSON.stringify(expected) + "\n```")).toEqual(expected);
    });

    it("回话太长截断、步数太多只取前 4 步；格式不对返回 null", () => {
        const steps = Array.from({ length: 6 }, () => ({ do: "auto" }));
        const read = readPlan(JSON.stringify({ say: "好".repeat(60), steps }));
        expect(read?.say).toHaveLength(40);
        expect(read?.steps).toHaveLength(4);
        expect(readPlan("我不知道")).toBeNull();
        expect(readPlan(JSON.stringify({ say: "收到", steps: [{ do: "fly" }] }))).toBeNull();
    });
});

describe("plan", () => {
    it("没配置模型：回 model_not_configured，不记账", async () => {
        const { store, calls } = memoryStore(null);
        expect(await plan(store, request)).toEqual({ error: "model_not_configured" });
        expect(calls).toHaveLength(0);
    });

    it("没有会员或今天次数用完：回对应的错误码，不问模型、不记账", async () => {
        seen = [];
        for (const admission of ["membership_required", "quota_exhausted"] as const) {
            const { store, calls, admitted } = memoryStore(config(), admission);
            expect(await plan(store, request)).toEqual({ error: admission });
            expect(admitted).toEqual(["u1/m1"]);
            expect(calls).toHaveLength(0);
        }
        expect(seen).toHaveLength(0);
    });

    it("模型没配置时不扣次数", async () => {
        const { store, admitted } = memoryStore(null);
        await plan(store, request);
        expect(admitted).toHaveLength(0);
    });

    it("翻译成计划，带上地名和局面，关掉深度思考，记下 token", async () => {
        seen = [];
        reply = () =>
            completion(
                JSON.stringify({
                    say: "收到，静步摸 A",
                    steps: [
                        { do: "go", to: "A小道", quiet: true },
                        { do: "plant", site: "A" }
                    ]
                })
            );
        const { store, calls } = memoryStore(config());
        const answer = await plan(store, request);
        expect(answer).toEqual({
            plan: {
                say: "收到，静步摸 A",
                steps: [
                    { do: "go", to: "A小道", quiet: true },
                    { do: "plant", site: "A" }
                ]
            }
        });
        const sent = seen[0];
        expect(sent?.model).toBe("test-model");
        expect(sent?.thinking).toEqual({ type: "disabled" });
        expect(sent?.response_format).toEqual({ type: "json_object" });
        expect(JSON.stringify(sent?.messages)).toContain("可用地点：A点、B点、A小道、中庭");
        expect(JSON.stringify(sent?.messages)).toContain("地名别名：中路=中庭");
        expect(calls).toEqual([
            expect.objectContaining({
                status: "ok",
                inputTokens: 900,
                outputTokens: 40,
                room: "ABCD",
                text: request.text
            })
        ]);
    });

    it("回的不是计划：model_failed，记为 invalid（token 照样记）", async () => {
        reply = () => completion("好的，我这就去");
        const { store, calls } = memoryStore(config());
        expect(await plan(store, request)).toEqual({ error: "model_failed" });
        expect(calls[0]).toMatchObject({ status: "invalid", inputTokens: 900 });
    });

    it("服务报错：model_failed，记为 failed", async () => {
        reply = () => ({ status: 401, body: { error: { message: "bad key" } } });
        const { store, calls } = memoryStore(config());
        expect(await plan(store, request)).toEqual({ error: "model_failed" });
        expect(calls[0]).toMatchObject({ status: "failed", inputTokens: 0 });
    });

    it("太慢：超时，记为 timeout", async () => {
        reply = () => ({ ...completion("{}"), delay: 7000 });
        const { store, calls } = memoryStore(config());
        expect(await plan(store, request)).toEqual({ error: "model_failed" });
        expect(calls[0]?.status).toBe("timeout");
    }, 15_000);

    it("接着要下一段时带上走完的那段", async () => {
        seen = [];
        reply = () => completion(JSON.stringify({ say: "包已经下了", steps: [] }));
        const { store } = memoryStore(config());
        await plan(store, { ...request, previous: "前往 A小道，然后去 A 点下包" });
        expect(JSON.stringify(seen[0]?.messages)).toContain("上一段计划（前往 A小道，然后去 A 点下包）已经走完");
    });
});

describe("POST /plan", () => {
    it("请求不对回 400，对了回计划", async () => {
        reply = () => completion(JSON.stringify({ say: "收到", steps: [{ do: "hold" }] }));
        const app = createApp(memoryStore(config()).store, "test");
        const bad = await app.request("/plan", { method: "POST", body: JSON.stringify({ text: "" }) });
        expect(bad.status).toBe(400);
        const ok = await app.request("/plan", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(request)
        });
        expect(await ok.json()).toEqual({ plan: { say: "收到", steps: [{ do: "hold" }] } });
    });
});
