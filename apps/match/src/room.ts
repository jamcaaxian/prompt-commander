import { randomUUID } from "node:crypto";
import {
    Bots,
    botRoster,
    commandContext,
    goStep,
    holdStep,
    Pings,
    Places,
    Players,
    resolvePlan,
    tacticPlan,
    type Buy,
    type Plan
} from "@pc/brain";
import { researchFacility, type GameMap } from "@pc/maps";
import { flatDistance, loadNav, type Vec3 } from "@pc/nav";
import {
    snapshotRate,
    type MatchEvent,
    type MatchSnapshot,
    type PlanRequest,
    type PlanResponse,
    type PlayErrorCode,
    type RosterEntry,
    type ServerMessage,
    type TacticId,
    type TeamId
} from "@pc/protocol";
import { Match, tickRate } from "@pc/sim";
import { visibleTo } from "./events";

export type RoomOptions = {
    seed: number;
    /** 房间号：玩的对局有，观战用的机器人对打没有 */
    code?: string | null;
    /** 快进倍数：模拟每秒走 30 × speed 帧，快照仍是每秒 20 次 */
    speed?: number;
    map?: GameMap;
    /** 整局打完、或者玩的对局里没人了一阵子，房间停下以后调用一次 */
    onDone?: () => void;
    /** 把玩家打的字交给智能体服务翻译成计划；没有时打字指令回 model_not_configured */
    planner?: Planner;
};

export type Planner = (request: PlanRequest) => Promise<PlanResponse>;

/** 打字指令最快多久一条（毫秒）。 */
const sayEvery = 1500;

/** 在看这一局的一个连接：team 是 null 时看全部（观战机器人对打），否则只看这一队知道的；agent 是他指挥的队员。 */
export type Viewer = { team: TeamId | null; agent: string | null; send: (message: ServerMessage) => void };

/** 一次最多补这么多帧：进程卡顿过后不一口气追，直接丢掉落下的时间。 */
const maxCatchUp = 30;
/** 一局最长的模拟时间（分钟），超过算异常，停下。 */
const maxMinutes = 45;
/** 玩的对局里一个人都不在了，等这么久（秒）没人回来就停下。 */
export const idleSeconds = 60;

/**
 * 一个房间：一局对局。玩家接管某几名队员（发指令、买东西），其余由机器人控制；也可以只是给一个人观战的机器人对打。
 * 模拟按真实时间推进（advance 由定时器驱动，测试里可以直接喂时间），每秒发 20 次快照，
 * 两次快照之间的事件攒起来跟着下一次快照一起发；玩家看到的快照和事件按他的队伍过滤。
 */
export class Room {
    readonly seed: number;
    readonly code: string | null;
    /** 这一局的编号：房间号会被以后的房间重用，打字指挥按它扣次数 */
    readonly id = randomUUID();
    private readonly match: Match;
    private readonly bots: Bots;
    private readonly players: Players;
    private readonly speed: number;
    private readonly onDone: (() => void) | undefined;
    private readonly viewers = new Set<Viewer>();
    /** 玩家 id → 他接管的队员；断线回来接着指挥这一名 */
    private readonly seats = new Map<string, string>();
    private pending: { all: MatchEvent[]; teams: [MatchEvent[], MatchEvent[]] } = { all: [], teams: [[], []] };
    private started = 0;
    /** started 以来已经补上的帧数和发过的快照数 */
    private ticks = 0;
    private snapshots = 0;
    private timer: ReturnType<typeof setInterval> | undefined;
    private finished = false;
    private emptySince: number | null = null;
    private readonly places: Places;
    private readonly pings: Pings;
    private readonly planner: Planner | undefined;
    /** 每名队员：在等大模型回话吗、上一条打字指令的时间和编号、这条指令已经接着要过几次下一段 */
    private readonly talk = new Map<string, { thinking: boolean; at: number; serial: number; continued: number }>();

    private constructor(match: Match, options: RoomOptions) {
        this.match = match;
        this.seed = options.seed;
        this.code = options.code ?? null;
        this.bots = new Bots(match, options.seed ^ 0x5eed);
        this.players = new Players(match);
        this.speed = options.speed ?? 1;
        this.onDone = options.onDone;
        this.places = new Places(match.nav);
        this.pings = new Pings(match);
        this.planner = options.planner;
    }

    static async create(options: RoomOptions): Promise<Room> {
        const map = options.map ?? researchFacility;
        const nav = await loadNav(map);
        return new Room(new Match({ map, nav, seed: options.seed, agents: botRoster() }), options);
    }

    get done(): boolean {
        return this.finished;
    }

    /** 这名队员在哪一队。 */
    teamOf(agent: string): TeamId {
        const a = this.match.agent(agent);
        if (!a) throw new Error(`这一局没有队员 ${agent}`);
        return a.team;
    }

    /** 开始计时；auto 为 false 时不开定时器（测试用）。 */
    start(now = performance.now(), auto = true) {
        this.started = now;
        if (auto) this.timer = setInterval(() => this.advance(performance.now()), 1000 / 60);
    }

    /** 开始给这个连接发：先发开局（名单、房间号、你是谁），再马上发一张快照。 */
    attach(viewer: Viewer) {
        this.viewers.add(viewer);
        this.emptySince = null;
        if (viewer.agent) this.players.add(viewer.agent);
        const m = this.match;
        viewer.send({
            type: "match-start",
            map: m.map.id,
            seed: this.seed,
            tickRate,
            roster: this.roster(),
            room: this.code,
            you: viewer.agent,
            team: viewer.team
        });
        this.sendSnapshot(viewer, new Map(), []);
    }

    /** 这个连接走了：他指挥的队员交还给机器人（位子给他留着）。 */
    detach(viewer: Viewer, now = performance.now()) {
        if (!this.viewers.delete(viewer)) return;
        if (viewer.agent && ![...this.viewers].some(v => v.agent === viewer.agent)) this.players.remove(viewer.agent);
        if (this.viewers.size === 0) this.emptySince = now;
    }

    /**
     * 玩家接管 team 队的一名队员：他在这一局里接管过的那名优先（不管 team），否则找这一队还没人接管的机器人。
     * 返回队员 id；这一队满了返回 null。
     */
    seat(userId: string, nickname: string, team: TeamId): string | null {
        const m = this.match;
        let id = this.seats.get(userId);
        if (!id) {
            const taken = new Set(this.seats.values());
            id = m.agents.find(a => a.team === team && !taken.has(a.id))?.id;
            if (!id) return null;
            this.seats.set(userId, id);
            const agent = m.agent(id);
            if (agent) agent.name = nickname;
            const roster = this.roster();
            for (const v of this.viewers) v.send({ type: "roster", roster });
        }
        return id;
    }

    /** 吸附到导航网格上；离点的那一层太远（点在墙里、悬空）就是去不了。 */
    private reach(point: Vec3): Vec3 | null {
        const to = this.match.nav.snap(point);
        return to && Math.abs(to.y - point.y) <= 3.5 ? to : null;
    }

    /** 让队员去这个点，到了守在那里。 */
    order(agent: string, point: Vec3): PlayErrorCode | null {
        const to = this.reach(point);
        if (!to) return "unreachable";
        this.players.order(agent, to, this.places.callout(to));
        return null;
    }

    /** 画了一条路线：沿这些点走，最后一个点守住。去不了的点跳过。 */
    route(agent: string, points: Vec3[]): PlayErrorCode | null {
        const steps: Plan["steps"] = [];
        let last: Vec3 | null = null;
        for (const p of points) {
            const to = this.reach(p);
            if (!to || (last && flatDistance(last, to) < 1.5 && Math.abs(last.y - to.y) < 1.5)) continue;
            const place = this.places.callout(to);
            steps.push({ ...goStep(to, place), label: `经过 ${place ?? "路线上的点"}` });
            last = to;
        }
        const end = steps.at(-1);
        if (!last || !end) return "unreachable";
        // 最后一个点是终点，前面的是途经
        if (end.kind === "go") end.label = `前往 ${end.place ?? "终点"}`;
        steps.push(holdStep(last, this.places.callout(last), null, null));
        this.players.follow(agent, { say: null, steps, source: "route", text: null });
        return null;
    }

    /** 标点：全队看得见；你的队员和附近的机器人队友盯住那里。 */
    mark(agent: string, point: Vec3) {
        const team = this.teamOf(agent);
        this.players.watch(agent, point);
        this.pings.add(team, point);
        this.emit(team, {
            type: "mark",
            by: agent,
            x: point.x,
            y: point.y,
            z: point.z,
            place: this.places.callout(point)
        });
    }

    /** 战术按钮。 */
    tactic(agent: string, id: TacticId) {
        const result = tacticPlan(this.match, this.places, agent, id);
        if ("plan" in result) this.players.follow(agent, result.plan);
        const say = "plan" in result ? result.plan.say : result.say;
        if (say) this.emit(this.teamOf(agent), { type: "said", agent, text: say });
    }

    /**
     * 打字下指令：交给智能体服务翻译成计划。同一名队员 1.5 秒内只接一条；等回话期间又说了新的，旧的回话作废。
     * 返回的错误码直接发给这名玩家。
     */
    async say(agent: string, userId: string, text: string, now = performance.now()): Promise<PlayErrorCode | null> {
        const t = this.talk.get(agent) ?? { thinking: false, at: -Infinity, serial: 0, continued: 0 };
        if (now - t.at < sayEvery) return "too_fast";
        t.at = now;
        t.continued = 0;
        this.talk.set(agent, t);
        return this.ask(agent, userId, text, null);
    }

    private async ask(
        agent: string,
        userId: string,
        text: string,
        previous: string | null
    ): Promise<PlayErrorCode | null> {
        if (!this.planner || this.code === null) return "model_not_configured";
        const context = commandContext(this.match, this.places, agent, this.players.describe(agent));
        const t = this.talk.get(agent);
        if (!context || !t) return null;
        const serial = ++t.serial;
        const round = this.match.round;
        t.thinking = true;
        let answer: PlanResponse;
        try {
            answer = await this.planner({ userId, room: this.code, match: this.id, text, context, previous });
        } catch {
            answer = { error: "model_failed" };
        } finally {
            if (t.serial === serial) t.thinking = false;
        }
        // 等回话的时候又下了新指令、换了回合、房间停了：这条作废
        if (t.serial !== serial || this.match.round !== round || this.finished) return null;
        if ("error" in answer) return answer.error;
        const steps = resolvePlan(this.match, this.places, agent, answer.plan);
        // 大模型给了步骤，却一步也对不上地图（地名不认识、队友名字不对）：别让队员嘴上答应、人却不动
        if (steps.length === 0 && answer.plan.steps.length > 0) return "unknown_place";
        if (steps.length > 0) this.players.follow(agent, { say: answer.plan.say, steps, source: "text", text });
        this.emit(this.teamOf(agent), { type: "said", agent, text: answer.plan.say });
        return null;
    }

    /** 打字下的计划自己走完了：接着问一次下一段（每条指令最多一次）。 */
    private continueFinished() {
        for (const f of this.players.drainFinished()) {
            const t = this.talk.get(f.agent);
            const userId = [...this.seats].find(([, a]) => a === f.agent)?.[0];
            if (f.plan.source !== "text" || !f.plan.text || !t || t.continued >= 1 || !userId) continue;
            const last = f.plan.steps.at(-1);
            if (!last || last.kind === "auto") continue;
            t.continued++;
            const previous = f.plan.steps.map(s => s.label).join("，然后");
            void this.followUp(f.agent, userId, f.plan.text, previous);
        }
    }

    private async followUp(agent: string, userId: string, text: string, previous: string) {
        const code = await this.ask(agent, userId, text, previous);
        if (code) this.sendTo(agent, { type: "error", code });
    }

    /** 发给指挥这名队员的玩家。 */
    sendTo(agent: string, message: ServerMessage) {
        for (const v of this.viewers) if (v.agent === agent) v.send(message);
    }

    /** 对局服务自己的事件（回话、标点）：只给这一队，跟着下一张快照发。 */
    private emit(team: TeamId, e: MatchEvent) {
        this.pending.all.push(e);
        this.pending.teams[team].push(e);
    }

    release(agent: string) {
        this.players.release(agent);
    }

    buy(agent: string, wish: Buy) {
        this.players.buy(agent, wish);
    }

    /** 把模拟推进到 now 该到的那一帧，到点了就发快照。 */
    advance(now: number) {
        if (this.finished) return;
        const elapsed = (now - this.started) / 1000;
        let due = Math.floor(elapsed * tickRate * this.speed);
        if (due - this.ticks > maxCatchUp) {
            this.ticks = due - maxCatchUp;
        }
        const m = this.match;
        while (this.ticks < due && m.phase !== "done") {
            const intents = this.bots.think();
            this.players.apply(intents);
            this.pings.apply(intents, id => this.players.has(id));
            m.step(intents);
            for (const e of m.events) {
                this.pending.all.push(e);
                for (const team of [0, 1] as const) if (visibleTo(m, team, e)) this.pending.teams[team].push(e);
            }
            this.ticks++;
        }
        this.continueFinished();
        due = Math.floor(elapsed * snapshotRate);
        const idle = this.code !== null && this.emptySince !== null && now - this.emptySince > idleSeconds * 1000;
        if (m.phase === "done" || m.tick >= maxMinutes * 60 * tickRate || idle) {
            this.flush();
            this.stop();
            this.onDone?.();
            return;
        }
        if (due > this.snapshots) {
            this.snapshots = due;
            this.flush();
        }
    }

    stop() {
        if (this.finished) return;
        this.finished = true;
        clearInterval(this.timer);
        this.match.destroy();
    }

    private roster(): RosterEntry[] {
        const humans = new Set(this.seats.values());
        return this.match.agents.map(a => ({ id: a.id, name: a.name, team: a.team, human: humans.has(a.id) }));
    }

    private flush() {
        const shots = new Map<TeamId | null, MatchSnapshot>();
        for (const v of this.viewers) {
            this.sendSnapshot(v, shots, v.team === null ? this.pending.all : this.pending.teams[v.team]);
        }
        this.pending = { all: [], teams: [[], []] };
    }

    /** 同一队的人用同一张快照（shots 按队伍缓存）。 */
    private sendSnapshot(v: Viewer, shots: Map<TeamId | null, MatchSnapshot>, events: MatchEvent[]) {
        let snapshot = shots.get(v.team);
        if (!snapshot) {
            snapshot = v.team === null ? this.match.snapshot() : this.match.snapshot(v.team);
            shots.set(v.team, snapshot);
        }
        const you = v.agent ? this.players.view(v.agent, this.talk.get(v.agent)?.thinking ?? false) : undefined;
        v.send({ type: "snapshot", snapshot, events, ...(you ? { you } : {}) });
    }
}
