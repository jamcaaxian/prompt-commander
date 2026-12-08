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
    z.object({ type: z.literal("stuck"), agent: z.string(), teleported: z.boolean(), place: z.string().nullable() })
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

export const rosterEntry = z.object({ id: z.string(), name: z.string(), team: teamId });
export type RosterEntry = z.infer<typeof rosterEntry>;

/** 对局里的错误码，文案在前端。 */
export const playErrorCodes = ["rooms_full"] as const;
export type PlayErrorCode = (typeof playErrorCodes)[number];

export const serverMessage = z.discriminatedUnion("type", [
    z.object({ type: z.literal("welcome"), nickname: z.string(), server: z.string(), version: z.string() }),
    z.object({ type: z.literal("pong"), t: z.number() }),
    /** 一局开始：地图、种子和双方名单。第 2 步只有观战机器人对打。 */
    z.object({
        type: z.literal("match-start"),
        map: z.string(),
        seed: z.int(),
        tickRate: z.int(),
        roster: z.array(rosterEntry)
    }),
    /** 这一刻的局面，加上从上一次快照到现在发生的事件。 */
    z.object({ type: z.literal("snapshot"), snapshot: matchSnapshot, events: z.array(matchEvent) }),
    z.object({ type: z.literal("error"), code: z.enum(playErrorCodes) })
]);
export type ServerMessage = z.infer<typeof serverMessage>;

export const clientMessage = z.discriminatedUnion("type", [
    z.object({ type: z.literal("ping"), t: z.number() }),
    /** 开一局机器人对打来看；已经在看的话从头再开一局。speed 是快进倍数。 */
    z.object({ type: z.literal("watch"), speed: z.union([z.literal(1), z.literal(2), z.literal(4)]).optional() }),
    /** 不看了，对局停下。 */
    z.object({ type: z.literal("stop") })
]);
export type ClientMessage = z.infer<typeof clientMessage>;
