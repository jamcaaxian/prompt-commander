import { z } from "zod";
import { avatarSchema } from "./account";

// 进入对局服务的一次性票据：api 签发，match 用一次就作废。
export const ticketTtlSeconds = 30;

export const playTicket = z.object({ userId: z.string(), nickname: z.string(), avatar: avatarSchema });
export type PlayTicket = z.infer<typeof playTicket>;

// —— 对局里的数据：模拟（packages/sim）按这些类型产出，对局服务按队伍过滤后发给浏览器 ——

export const teamId = z.union([z.literal(0), z.literal(1)]);
export type TeamId = z.infer<typeof teamId>;
export const sides = ["attack", "defend"] as const;
export const sideSchema = z.enum(sides);
export type Side = z.infer<typeof sideSchema>;
export const siteIdSchema = z.enum(["A", "B"]);
export const weaponIds = ["pistol", "smg", "rifle", "sniper"] as const;
export const weaponIdSchema = z.enum(weaponIds);
/** 回合阶段：购买、进行中、炸弹已安放、回合结束（结算几秒）、整局结束。 */
export const phases = ["buy", "live", "planted", "over", "done"] as const;
export const phaseSchema = z.enum(phases);
export type Phase = z.infer<typeof phaseSchema>;
export const roundEndReasons = ["eliminated", "time", "exploded", "defused"] as const;
export const roundEndReasonSchema = z.enum(roundEndReasons);
export type RoundEndReason = z.infer<typeof roundEndReasonSchema>;

const point = { x: z.number(), y: z.number(), z: z.number() };

export const agentSnapshot = z.object({
    id: z.string(),
    name: z.string(),
    team: teamId,
    alive: z.boolean(),
    hp: z.number(),
    armor: z.boolean(),
    weapon: weaponIdSchema,
    ...point,
    yaw: z.number(),
    /** 敌人：这一刻有没有被我方看到（看不到的活着的敌人根本不发） */
    seen: z.boolean(),
    /** 以下只发给自己队伍 */
    money: z.number().optional(),
    kit: z.boolean().optional(),
    bomb: z.boolean().optional(),
    action: z.enum(["plant", "defuse"]).nullable().optional()
});
export type AgentSnapshot = z.infer<typeof agentSnapshot>;

export const bombSnapshot = z.discriminatedUnion("state", [
    z.object({ state: z.literal("unknown") }),
    z.object({ state: z.literal("carried"), carrier: z.string() }),
    z.object({ state: z.literal("dropped"), ...point }),
    z.object({ state: z.literal("planted"), ...point, site: siteIdSchema, left: z.number(), defusing: z.boolean() }),
    z.object({ state: z.enum(["defused", "exploded"]), ...point, site: siteIdSchema })
]);
export type BombSnapshot = z.infer<typeof bombSnapshot>;

/** 飞行中的子弹。dx、dz 是水平方向的单位向量，dy 是每水平飞 1 米升降多少米；speed 是米/秒。 */
export const bulletSnapshot = z.object({
    id: z.int(),
    team: teamId,
    weapon: weaponIdSchema,
    ...point,
    dx: z.number(),
    dy: z.number(),
    dz: z.number(),
    speed: z.number()
});
export type BulletSnapshot = z.infer<typeof bulletSnapshot>;

export const matchEvent = z.discriminatedUnion("type", [
    z.object({ type: z.literal("round-start"), round: z.int(), attackTeam: teamId }),
    z.object({ type: z.literal("live"), round: z.int() }),
    /** 开了一枪，子弹出膛（子弹本身在快照的 bullets 里） */
    z.object({ type: z.literal("shot"), from: z.string(), weapon: weaponIdSchema, bullet: z.int() }),
    /** 子弹打中了人（victim）或者墙（victim 为 null） */
    z.object({
        type: z.literal("impact"),
        bullet: z.int(),
        by: z.string(),
        victim: z.string().nullable(),
        ...point,
        headshot: z.boolean()
    }),
    z.object({
        type: z.literal("kill"),
        killer: z.string(),
        victim: z.string(),
        weapon: z.union([weaponIdSchema, z.literal("bomb")]),
        headshot: z.boolean()
    }),
    z.object({ type: z.literal("bomb-dropped"), by: z.string() }),
    z.object({ type: z.literal("bomb-picked"), by: z.string() }),
    z.object({ type: z.literal("planted"), by: z.string(), site: siteIdSchema }),
    z.object({ type: z.literal("defused"), by: z.string() }),
    z.object({ type: z.literal("exploded"), site: siteIdSchema }),
    z.object({
        type: z.literal("round-end"),
        round: z.int(),
        winner: teamId,
        side: sideSchema,
        reason: roundEndReasonSchema
    }),
    z.object({ type: z.literal("half-time") }),
    z.object({ type: z.literal("match-end"), winner: teamId }),
    z.object({ type: z.literal("stuck"), agent: z.string(), teleported: z.boolean(), place: z.string().nullable() }),
    /** 队员回了一句话（头顶冒出来）；只发给本队 */
    z.object({ type: z.literal("said"), agent: z.string(), text: z.string() }),
    /** 玩家在地图上标了一个点；只发给本队 */
    z.object({ type: z.literal("mark"), by: z.string(), ...point, place: z.string().nullable() })
]);
export type MatchEvent = z.infer<typeof matchEvent>;

export const matchSnapshot = z.object({
    tick: z.int(),
    round: z.int(),
    phase: phaseSchema,
    /** 当前阶段还剩几秒（炸弹安放后是炸弹的倒计时） */
    clock: z.number(),
    score: z.tuple([z.int(), z.int()]),
    attackTeam: teamId,
    agents: z.array(agentSnapshot),
    /** 本方看得见的子弹（本方打出去的都在） */
    bullets: z.array(bulletSnapshot),
    bomb: bombSnapshot
});
export type MatchSnapshot = z.infer<typeof matchSnapshot>;

// —— 对局 WebSocket 的消息 ——

/** 对局服务每秒发几次快照（模拟每秒 30 帧，快照抽 20 帧，中间的事件攒到下一次快照里一起发）。 */
export const snapshotRate = 20;

/** 名单里的一名队员；human 为 true 的由玩家指挥（名字是玩家的代号）。 */
export const rosterEntry = z.object({ id: z.string(), name: z.string(), team: teamId, human: z.boolean() });
export type RosterEntry = z.infer<typeof rosterEntry>;

/** 房间号：4 位大写字母和数字，去掉了容易看错的 0、1、I、O。好友凭它进同一局。 */
export const roomCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const roomCodeSchema = z.string().regex(/^[A-HJ-NP-Z2-9]{4}$/);

/** 你的队员这一刻的指令：要去的点、报点、到了没有，没到时附上沿导航网格的路线（拐点，含起点和终点）。 */
export const orderView = z.object({
    ...point,
    place: z.string().nullable(),
    arrived: z.boolean(),
    path: z.array(z.object(point))
});
export type OrderView = z.infer<typeof orderView>;

/** 你的队员正在执行的计划：回话、每一步的说明、走到第几步了、计划从哪来。 */
export const planView = z.object({
    say: z.string().nullable(),
    steps: z.array(z.string()),
    index: z.int(),
    source: z.enum(["click", "route", "tactic", "text"])
});
export type PlanView = z.infer<typeof planView>;

/** 战术按钮：按攻守和阶段显示不同的几个。 */
export const tacticIds = [
    "go-a",
    "go-b",
    "follow",
    "hold",
    "plant",
    "guard",
    "hold-a",
    "hold-b",
    "retake",
    "defuse"
] as const;
export const tacticIdSchema = z.enum(tacticIds);
export type TacticId = z.infer<typeof tacticIdSchema>;

/**
 * 只发给指挥这名队员的玩家：要去的点和路线、正在执行的计划、这回合在购买面板上点过没有（没点过到时自动买）、
 * 回合开始时手里的枪（换回不花钱、不退钱）、是不是正在等大模型回话。
 */
export const youView = z.object({
    order: orderView.nullable(),
    plan: planView.nullable(),
    thinking: z.boolean(),
    touched: z.boolean(),
    carried: weaponIdSchema
});
export type YouView = z.infer<typeof youView>;

/** 对局里的错误码，文案在前端。 */
export const playErrorCodes = [
    "rooms_full",
    "room_not_found",
    "team_full",
    "unreachable",
    "model_not_configured",
    "model_failed",
    "too_fast",
    "unknown_place",
    "membership_required",
    "quota_exhausted"
] as const;
export type PlayErrorCode = (typeof playErrorCodes)[number];

export const serverMessage = z.discriminatedUnion("type", [
    z.object({ type: z.literal("welcome"), nickname: z.string(), server: z.string(), version: z.string() }),
    z.object({ type: z.literal("pong"), t: z.number() }),
    /**
     * 进了一局：地图、种子、双方名单。玩的时候带上房间号、你指挥的队员和你的队伍；观战机器人对打时这三项是 null，
     * 快照和事件不按队伍过滤。
     */
    z.object({
        type: z.literal("match-start"),
        map: z.string(),
        seed: z.int(),
        tickRate: z.int(),
        roster: z.array(rosterEntry),
        room: roomCodeSchema.nullable(),
        you: z.string().nullable(),
        team: teamId.nullable()
    }),
    /** 名单变了（好友进来接管了一名机器人队员）。 */
    z.object({ type: z.literal("roster"), roster: z.array(rosterEntry) }),
    /**
     * 这一刻的局面，加上从上一次快照到现在发生的事件。玩的时候快照和事件都按你的队伍过滤：
     * 看不见的敌人不发，敌人开的枪只发看得见开枪的人的，子弹打中谁只发跟本方有关或者看得见的。
     */
    z.object({
        type: z.literal("snapshot"),
        snapshot: matchSnapshot,
        events: z.array(matchEvent),
        you: youView.optional()
    }),
    z.object({ type: z.literal("error"), code: z.enum(playErrorCodes) })
]);
export type ServerMessage = z.infer<typeof serverMessage>;

export const clientMessage = z.discriminatedUnion("type", [
    z.object({ type: z.literal("ping"), t: z.number() }),
    /** 开一局机器人对打来看；已经在看的话从头再开一局。speed 是快进倍数。 */
    z.object({ type: z.literal("watch"), speed: z.union([z.literal(1), z.literal(2), z.literal(4)]).optional() }),
    /** 开一局来玩：你在 0 队指挥一名队员，其余 9 名是机器人；好友凭房间号进来接管机器人。 */
    z.object({ type: z.literal("create") }),
    /** 凭房间号进好友的对局，接管 team 队的一名机器人队员；断线回来接着指挥原来那名。 */
    z.object({ type: z.literal("join"), room: roomCodeSchema, team: teamId }),
    /** 让你的队员去这个点（y 是点的那一层的地面高度）；到了就守在那里，交火时照样躲子弹。 */
    z.object({ type: z.literal("order"), ...point }),
    /** 撤销指令，队员回到队伍计划。 */
    z.object({ type: z.literal("release") }),
    /** 打字下指令，由大模型翻译成计划。 */
    z.object({ type: z.literal("say"), text: z.string().trim().min(1).max(80) }),
    /** 按了战术按钮。 */
    z.object({ type: z.literal("tactic"), id: tacticIdSchema }),
    /** 在地图上标点：全队看得见，你的队员和附近的机器人队友会盯住那里。 */
    z.object({ type: z.literal("mark"), ...point }),
    /** 画了一条路线：队员沿这些点走，走到最后一个点守住。 */
    z.object({ type: z.literal("route"), points: z.array(z.object(point)).min(2).max(16) }),
    /** 购买阶段买东西，规则见模拟的 Intent.buy（本回合买的能退）。 */
    z.object({
        type: z.literal("buy"),
        weapon: weaponIdSchema.optional(),
        armor: z.boolean().optional(),
        kit: z.boolean().optional()
    }),
    /** 不看了、不玩了：观战的对局停下；玩的对局里你的队员交还给机器人。 */
    z.object({ type: z.literal("stop") })
]);
export type ClientMessage = z.infer<typeof clientMessage>;
