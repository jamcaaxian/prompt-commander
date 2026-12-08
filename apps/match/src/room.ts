import { Bots, botRoster } from "@pc/brain";
import { researchFacility, type GameMap } from "@pc/maps";
import { loadNav } from "@pc/nav";
import { snapshotRate, type MatchEvent, type ServerMessage } from "@pc/protocol";
import { Match, tickRate } from "@pc/sim";

export type RoomOptions = {
    seed: number;
    /** 快进倍数：模拟每秒走 30 × speed 帧，快照仍是每秒 20 次 */
    speed?: number;
    map?: GameMap;
    send: (message: ServerMessage) => void;
    /** 整局打完以后调用一次 */
    onDone?: () => void;
};

/** 一次最多补这么多帧：进程卡顿过后不一口气追，直接丢掉落下的时间。 */
const maxCatchUp = 30;
/** 一局最长的模拟时间（分钟），超过算异常，停下。 */
const maxMinutes = 45;

/**
 * 一个房间：一局机器人对打，给一个观战的人看。第 4 步起房间里会有玩家。
 * 模拟按真实时间推进（advance 由定时器驱动，测试里可以直接喂时间），每秒发 20 次快照，
 * 两次快照之间的事件攒起来跟着下一次快照一起发。
 */
export class BotRoom {
    readonly seed: number;
    private readonly match: Match;
    private readonly bots: Bots;
    private readonly speed: number;
    private readonly send: (message: ServerMessage) => void;
    private readonly onDone: (() => void) | undefined;
    private pending: MatchEvent[] = [];
    private started = 0;
    /** started 以来已经补上的帧数和发过的快照数 */
    private ticks = 0;
    private snapshots = 0;
    private timer: ReturnType<typeof setInterval> | undefined;
    private finished = false;

    private constructor(match: Match, options: RoomOptions) {
        this.match = match;
        this.seed = options.seed;
        this.bots = new Bots(match, options.seed ^ 0x5eed);
        this.speed = options.speed ?? 1;
        this.send = options.send;
        this.onDone = options.onDone;
    }

    static async create(options: RoomOptions): Promise<BotRoom> {
        const map = options.map ?? researchFacility;
        const nav = await loadNav(map);
        return new BotRoom(new Match({ map, nav, seed: options.seed, agents: botRoster() }), options);
    }

    get done(): boolean {
        return this.finished;
    }

    /** 发开局消息和第一张快照，开始计时；auto 为 false 时不开定时器（测试用）。 */
    start(now = performance.now(), auto = true) {
        this.started = now;
        const m = this.match;
        this.send({
            type: "match-start",
            map: m.map.id,
            seed: this.seed,
            tickRate,
            roster: m.agents.map(a => ({ id: a.id, name: a.name, team: a.team }))
        });
        this.flush();
        if (auto) this.timer = setInterval(() => this.advance(performance.now()), 1000 / 60);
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
            m.step(this.bots.think());
            this.pending.push(...m.events);
            this.ticks++;
        }
        due = Math.floor(elapsed * snapshotRate);
        if (m.phase === "done" || m.tick >= maxMinutes * 60 * tickRate) {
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

    private flush() {
        this.send({ type: "snapshot", snapshot: this.match.snapshot(), events: this.pending });
        this.pending = [];
    }
}
