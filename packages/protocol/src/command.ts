import { z } from "zod";
import { siteIdSchema, sideSchema, phaseSchema, weaponIdSchema } from "./play";

// 指挥：玩家打字的指令由智能体服务（apps/agent）交给大模型，翻译成几步计划，对局服务照着执行。
// 战术按钮、点地面、画路线也变成同样的计划，只是不经过大模型。

/** 计划里的一步。地点用地图上的报点名（例如「A小道」「中庭」），队友用名字。 */
export const planStep = z.discriminatedUnion("do", [
    /** 去某个地点；quiet 为 true 时静步走（慢，不出脚步声） */
    z.object({ do: z.literal("go"), to: z.string().max(20), quiet: z.boolean().optional() }),
    /** 守着：at 是守在哪（不写就是原地），watch 是盯着哪个方向的地点，seconds 不写就一直守到下一条指令 */
    z.object({
        do: z.literal("hold"),
        at: z.string().max(20).optional(),
        watch: z.string().max(20).optional(),
        seconds: z.number().min(1).max(120).optional()
    }),
    /** 跟着某个队友走 */
    z.object({ do: z.literal("follow"), who: z.string().max(20) }),
    /** 去包点下包（只有带着炸弹的进攻方能下）；site 不写就去最近的 */
    z.object({ do: z.literal("plant"), site: siteIdSchema.optional() }),
    /** 去拆包（只有防守方、炸弹已安放时） */
    z.object({ do: z.literal("defuse") }),
    /** 不再听指令，回到队伍计划，自己判断 */
    z.object({ do: z.literal("auto") })
]);
export type PlanStep = z.infer<typeof planStep>;

/** 大模型给出的计划：一句回话（头顶冒出来，本队看得见）和 1–4 步。 */
export const modelPlan = z.object({ say: z.string().trim().min(1).max(40), steps: z.array(planStep).max(4) });
export type ModelPlan = z.infer<typeof modelPlan>;

/** 对局服务交给智能体服务的局面：都是本队知道的东西，位置换成报点名。 */
export const commandContext = z.object({
    side: sideSchema,
    phase: phaseSchema,
    /** 当前阶段还剩几秒 */
    clock: z.number(),
    round: z.int(),
    /** [本队, 对方] */
    score: z.tuple([z.int(), z.int()]),
    me: z.object({
        name: z.string(),
        place: z.string().nullable(),
        alive: z.boolean(),
        hp: z.number(),
        armor: z.boolean(),
        weapon: weaponIdSchema,
        bomb: z.boolean(),
        kit: z.boolean()
    }),
    teammates: z.array(
        z.object({ name: z.string(), place: z.string().nullable(), alive: z.boolean(), hp: z.number() })
    ),
    /** 敌人：最近看到的位置、多少秒前看到的 */
    enemies: z.array(z.object({ place: z.string().nullable(), secondsAgo: z.number(), alive: z.boolean() })),
    bomb: z.object({
        state: z.enum(["unknown", "carried", "dropped", "planted", "defused", "exploded"]),
        place: z.string().nullable(),
        site: siteIdSchema.nullable()
    }),
    /** 能用的地点名 */
    places: z.array(z.string()),
    /** 玩家常说的叫法 → 正式地名（「中路」→「中庭」）。 */
    aliases: z.record(z.string(), z.string()),
    /** 你的队员正在执行的计划（没有就是 null） */
    current: z.string().nullable()
});
export type CommandContext = z.infer<typeof commandContext>;

/** 对局服务 → 智能体服务：把一句话翻译成计划。previous 是接着上一条计划走完以后再要下一段时带上的。 */
export const planRequest = z.object({
    userId: z.string(),
    room: z.string(),
    /** 这一局的编号：打字指挥按局扣次数，一局里第一次打字时扣 */
    match: z.string().min(1).max(64),
    text: z.string().trim().min(1).max(80),
    context: commandContext,
    previous: z.string().max(200).nullable()
});
export type PlanRequest = z.infer<typeof planRequest>;

export const planResponse = z.union([
    z.object({ plan: modelPlan }),
    z.object({ error: z.enum(["model_not_configured", "model_failed", "membership_required", "quota_exhausted"]) })
]);
export type PlanResponse = z.infer<typeof planResponse>;

// —— 后台的模型设置和用量 ——

export const modelProviders = ["ark", "deepseek", "custom"] as const;

/** 模型设置。key 加密后存在同一份设置里（apiKey 字段存的是密文），接口永远不返回 key。 */
export const modelSettingsSchema = z.object({
    provider: z.enum(modelProviders),
    baseUrl: z.url().max(200),
    model: z.string().trim().min(1).max(100),
    /** 关掉深度思考：DeepSeek 一类的模型默认会先思考，慢好几秒 */
    disableThinking: z.boolean(),
    /** 每百万 token 的价格（元），用来算每次调用花了多少钱 */
    inputPrice: z.number().min(0).max(1000),
    outputPrice: z.number().min(0).max(1000)
});
export type ModelSettings = z.infer<typeof modelSettingsSchema>;

export const modelPresets: Record<(typeof modelProviders)[number], Pick<ModelSettings, "baseUrl" | "model">> = {
    ark: { baseUrl: "https://ark.cn-beijing.volces.com/api/v3", model: "deepseek-v4-1-flash-261017" },
    deepseek: { baseUrl: "https://api.deepseek.com", model: "deepseek-v4-flash" },
    custom: { baseUrl: "https://example.com/v1", model: "" }
};

export const modelSettingsView = modelSettingsSchema.extend({ hasKey: z.boolean(), configured: z.boolean() });
export type ModelSettingsView = z.infer<typeof modelSettingsView>;

/** 保存模型设置；apiKey 留空表示不改原来的 key。 */
export const modelSettingsInput = modelSettingsSchema.extend({ apiKey: z.string().trim().max(400).optional() });

/** 调用结果：成功、服务报错、超时、回的东西不是能用的计划。 */
export const modelCallStatuses = ["ok", "failed", "timeout", "invalid"] as const;
export type ModelCallStatus = (typeof modelCallStatuses)[number];

export const modelCallView = z.object({
    id: z.number(),
    createdAt: z.string(),
    nickname: z.string().nullable(),
    room: z.string(),
    model: z.string(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    /** 花费（元） */
    cost: z.number(),
    latencyMs: z.number(),
    status: z.enum(modelCallStatuses),
    text: z.string()
});
export type ModelCallView = z.infer<typeof modelCallView>;

/** 后台的模型用量：近 24 小时合计，加上按时间倒序分页的调用记录。 */
export const modelUsageView = z.object({
    last24h: z.object({
        calls: z.number(),
        failed: z.number(),
        inputTokens: z.number(),
        outputTokens: z.number(),
        cost: z.number(),
        /** 成功调用的平均耗时（毫秒），没有成功的调用时是 null */
        avgLatencyMs: z.number().nullable()
    }),
    items: z.array(modelCallView),
    total: z.number()
});
export type ModelUsageView = z.infer<typeof modelUsageView>;
