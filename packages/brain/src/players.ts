import { rectCenter, type SiteId } from "@pc/maps";
import { flatDistance, type Vec3 } from "@pc/nav";
import type { YouView } from "@pc/protocol";
import { rules, type Agent, type Intent, type Match, type WeaponId } from "@pc/sim";
import { goStep, holdStep, type Plan } from "./plans";

export type Buy = NonNullable<Intent["buy"]>;

/** 正在执行的计划：走到第几步、这一步从哪一帧开始、守的时候站在哪。 */
type Running = Plan & { index: number; stepStarted: number; anchor: Vec3 | null };

type Seat = {
    plan: Running | null;
    /** 标点：没在开火时看向这里，到这一帧为止 */
    watch: { at: Vec3; until: number } | null;
    /** 这回合在购买面板上点过没有；没点过的话购买结束时按机器人的打算替他买 */
    touched: boolean;
    wish: Buy | null;
    autoBuy: Buy | null;
    buyRound: number;
    /** 回合开始时手里的枪 */
    carried: WeaponId;
    /** 路线隔一会儿算一次：第几帧算的、算出来的拐点 */
    path: { tick: number; points: Vec3[] };
};

/** 一条计划自己走完了（不是被新指令换掉、也不是回合结束）。 */
export type Finished = { agent: string; plan: Plan };

/** 路线多久重算一次（帧）：0.4 秒 */
const pathEvery = 12;
/** 标点后盯多久（秒） */
const watchSeconds = 6;
/** 跟人时离多远开始追（米） */
const followGap = 3;
const round2 = (v: number) => Math.round(v * 100) / 100;
const near = (a: Vec3, b: Vec3, r: number) => flatDistance(a, b) < r && Math.abs(a.y - b.y) < 1.5;

/**
 * 有玩家指挥的队员。机器人照常替他打：开火、躲子弹；玩家的计划（去哪、守哪、跟谁、下包拆包）盖过机器人的打算。
 * 每帧在 Bots.think() 之后、Match.step() 之前调用 apply。
 */
export class Players {
    private readonly match: Match;
    private readonly seats = new Map<string, Seat>();
    private done: Finished[] = [];

    constructor(match: Match) {
        this.match = match;
    }

    has(id: string): boolean {
        return this.seats.has(id);
    }

    /** 玩家接管这名队员。 */
    add(id: string) {
        const a = this.match.agent(id);
        if (!a || this.seats.has(id)) return;
        this.seats.set(id, {
            plan: null,
            watch: null,
            touched: false,
            wish: null,
            autoBuy: null,
            buyRound: -1,
            carried: a.weapon,
            path: { tick: -Infinity, points: [] }
        });
    }

    /** 玩家走了，队员交还给机器人。 */
    remove(id: string) {
        this.seats.delete(id);
    }

    /** 换一条计划（空计划等于回到队伍计划）。 */
    follow(id: string, plan: Plan) {
        const seat = this.seats.get(id);
        if (!seat) return;
        seat.plan = plan.steps.length > 0 ? { ...plan, index: 0, stepStarted: this.match.tick, anchor: null } : null;
        seat.path.tick = -Infinity;
    }

    /** 点地面：去这个点（已经吸附到导航网格上），到了就守在那里。 */
    order(id: string, to: Vec3, place: string | null) {
        this.follow(id, {
            say: null,
            steps: [goStep(to, place), holdStep(to, place, null, null)],
            source: "click",
            text: null
        });
    }

    release(id: string) {
        const seat = this.seats.get(id);
        if (seat) seat.plan = null;
    }

    /** 标点：你的队员没在开火时盯着这里看一会儿；正在守的话改成盯着这里守。 */
    watch(id: string, at: Vec3) {
        const seat = this.seats.get(id);
        if (!seat) return;
        seat.watch = { at, until: this.match.tick + watchSeconds * 30 };
    }

    buy(id: string, wish: Buy) {
        const seat = this.seats.get(id);
        if (!seat || this.match.phase !== "buy") return;
        // 同一帧里点了好几下：后点的盖过先点的，没提到的保持不变
        const next: Buy = { ...seat.wish };
        if (wish.weapon !== undefined) next.weapon = wish.weapon;
        if (wish.armor !== undefined) next.armor = wish.armor;
        if (wish.kit !== undefined) next.kit = wish.kit;
        seat.wish = next;
        seat.touched = true;
    }

    /** 正在执行的计划，一句话说清楚（交给大模型看的）。 */
    describe(id: string): string | null {
        const p = this.seats.get(id)?.plan;
        if (!p) return null;
        return p.steps
            .slice(p.index)
            .map(s => s.label)
            .join("，然后");
    }

    /** 取走这一帧以来自己走完的计划。 */
    drainFinished(): Finished[] {
        const out = this.done;
        this.done = [];
        return out;
    }

    /** 发给玩家的那一份：要去的点和路线、计划、点没点过购买面板、回合开始时的枪。 */
    view(id: string, thinking = false): YouView | undefined {
        const seat = this.seats.get(id);
        const a = this.match.agent(id);
        if (!seat || !a) return undefined;
        const p = seat.plan;
        const target = p && a.alive ? this.destination(a, p) : null;
        let order: YouView["order"] = null;
        if (target) {
            const arrived = near(a.pos, target.to, 0.9);
            if (!arrived && this.match.tick - seat.path.tick >= pathEvery) {
                seat.path = { tick: this.match.tick, points: this.match.nav.path(a.pos, target.to) ?? [] };
            }
            order = {
                x: target.to.x,
                y: target.to.y,
                z: target.to.z,
                place: target.place,
                arrived,
                path: arrived ? [] : seat.path.points.map(q => ({ x: round2(q.x), y: round2(q.y), z: round2(q.z) }))
            };
        }
        const plan = p ? { say: p.say, steps: p.steps.map(s => s.label), index: p.index, source: p.source } : null;
        return { order, plan, thinking, touched: seat.touched, carried: seat.carried };
    }

    /** 把玩家的计划盖到机器人给这名队员的意图上。 */
    apply(intents: Map<string, Intent>) {
        for (const [id, seat] of this.seats) this.control(id, seat, intents);
    }

    /** 这一步要去哪（画路线用）；原地守、跟人时是 null 或队友的位置。 */
    private destination(me: Agent, p: Running): { to: Vec3; place: string | null } | null {
        const s = p.steps[p.index];
        if (!s) return null;
        switch (s.kind) {
            case "go":
                return { to: s.to, place: s.place };
            case "hold":
                return s.at ? { to: s.at, place: null } : null;
            case "follow": {
                const who = this.match.agent(s.who);
                return who?.alive ? { to: who.pos, place: who.name } : null;
            }
            case "plant": {
                const site = this.siteFor(me, s.site);
                return site ? { to: site, place: null } : null;
            }
            case "defuse": {
                const b = this.match.bomb;
                return b.state === "planted" ? { to: b.pos, place: null } : null;
            }
            case "auto":
                return null;
        }
        return null;
    }

    /** 下包去哪：指定的包点，或者离得近的那个（按直线距离）。 */
    private siteFor(me: Agent, site: SiteId | null): Vec3 | null {
        const m = this.match;
        let best: { at: Vec3; d: number } | null = null;
        for (const s of m.map.sites) {
            if (site && s.id !== site) continue;
            const at = m.nav.snap(m.nav.at(s.level, rectCenter(s.rect)));
            if (!at) continue;
            const d = flatDistance(me.pos, at) + Math.abs(me.pos.y - at.y) * 4;
            if (!best || d < best.d) best = { at, d };
        }
        return best?.at ?? null;
    }

    private next(p: Running, me: Agent) {
        p.index++;
        p.stepStarted = this.match.tick;
        p.anchor = me.pos;
    }

    private control(id: string, seat: Seat, intents: Map<string, Intent>) {
        const m = this.match;
        const me = m.agent(id);
        if (!me) return;
        const mine = intents.get(id);

        if (m.phase === "buy") {
            if (seat.buyRound !== m.round) {
                // 机器人在购买阶段第一帧替所有人下单；玩家的那份先扣下，等玩家在面板上选
                seat.buyRound = m.round;
                seat.carried = me.weapon;
                seat.autoBuy = mine?.buy ?? null;
                seat.touched = false;
                seat.wish = null;
                seat.plan = null;
                seat.watch = null;
            }
            intents.delete(id);
            if (seat.wish) {
                intents.set(id, { buy: seat.wish });
                seat.wish = null;
            } else if (!seat.touched && seat.autoBuy && m.clock <= 1.5 / 30) {
                intents.set(id, { buy: seat.autoBuy });
                seat.autoBuy = null;
            }
            return;
        }
        if (!me.alive || (m.phase !== "live" && m.phase !== "planted")) return;

        const intent: Intent = { ...mine };
        const engaged = mine?.shoot !== undefined && mine.shoot !== null;
        if (seat.watch && m.tick > seat.watch.until) seat.watch = null;
        if (seat.watch && !engaged) intent.look = seat.watch.at;

        const p = seat.plan;
        if (p) {
            // 一帧里最多跳过几步已经完成的（例如下包时炸弹已经不在身上）
            for (let guard = 0; guard < 6 && seat.plan === p; guard++) {
                if (this.run(p, me, intent, engaged, seat) === "next") {
                    this.next(p, me);
                    if (p.index >= p.steps.length) {
                        seat.plan = null;
                        this.done.push({ agent: id, plan: p });
                    }
                    continue;
                }
                break;
            }
        }
        if (seat.plan || seat.watch) intents.set(id, intent);
    }

    /** 执行当前这一步；这一步做完了（或者做不了）返回 "next"。 */
    private run(p: Running, me: Agent, intent: Intent, engaged: boolean, seat: Seat): "next" | "busy" {
        const m = this.match;
        const s = p.steps[p.index];
        if (!s) return "next";
        const stay = (at: Vec3) => {
            // 守着：交火时照样按机器人的身法横移躲子弹，打完再走回点上
            if (engaged && intent.move) return;
            intent.move = flatDistance(me.pos, at) > 1 ? at : null;
        };
        const walkTo = (to: Vec3, quiet = false) => {
            // 走过去的路上照样开枪，但不停下来
            intent.move = to;
            intent.walk = quiet;
            intent.plant = false;
            intent.defuse = false;
        };
        switch (s.kind) {
            case "go":
                if (near(me.pos, s.to, 0.9)) return "next";
                walkTo(s.to, s.quiet);
                return "busy";
            case "hold": {
                p.anchor ??= me.pos;
                const at = s.at ?? p.anchor;
                if (s.seconds !== null && m.tick - p.stepStarted >= s.seconds * 30) return "next";
                if (s.at && flatDistance(me.pos, s.at) > 1.5 && !engaged) walkTo(s.at);
                else stay(at);
                if (!engaged) {
                    const look = seat.watch?.at ?? s.watch;
                    if (look) intent.look = look;
                }
                this.keepObjective(me, intent);
                return "busy";
            }
            case "follow": {
                const who = m.agent(s.who);
                if (!who?.alive) return "next";
                if (flatDistance(me.pos, who.pos) > followGap || Math.abs(me.pos.y - who.pos.y) > 1.5) walkTo(who.pos);
                else stay(me.pos);
                return "busy";
            }
            case "plant": {
                if (!me.bomb || m.bomb.state === "planted") return "next";
                if (me.action) return "busy";
                const site = m.plantSite(me);
                if (site && (s.site === null || s.site === site)) {
                    intent.move = null;
                    intent.plant = true;
                    return "busy";
                }
                const at = this.siteFor(me, s.site);
                if (!at) return "next";
                walkTo(at);
                return "busy";
            }
            case "defuse": {
                const b = m.bomb;
                if (b.state !== "planted" || m.sideOf(me.team) !== "defend") return "next";
                if (me.action) return "busy";
                if (flatDistance(me.pos, b.pos) <= rules.defuseRange - 0.3 && Math.abs(me.pos.y - b.pos.y) < 1.5) {
                    intent.move = null;
                    intent.defuse = true;
                } else walkTo(b.pos);
                return "busy";
            }
            case "auto":
                seat.plan = null;
                return "busy";
        }
        return "next";
    }

    /** 守着的时候：带着炸弹站在包区里就下包，防守方站在炸弹旁边就拆。 */
    private keepObjective(me: Agent, intent: Intent) {
        const m = this.match;
        const bomb = m.bomb;
        if (me.action) return;
        if (me.bomb && m.plantSite(me)) intent.plant = true;
        else if (
            bomb.state === "planted"
            && m.sideOf(me.team) === "defend"
            && flatDistance(me.pos, bomb.pos) <= rules.defuseRange
            && Math.abs(me.pos.y - bomb.pos.y) < 1.5
        ) {
            intent.defuse = true;
        }
    }
}
