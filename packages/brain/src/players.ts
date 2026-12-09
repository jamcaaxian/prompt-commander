import { flatDistance, type Vec3 } from "@pc/nav";
import type { YouView } from "@pc/protocol";
import { rules, type Intent, type Match, type WeaponId } from "@pc/sim";

export type Buy = NonNullable<Intent["buy"]>;

/** 玩家给队员下的指令：去这个点，到了就守在那里。 */
export type Order = { to: Vec3; place: string | null; arrived: boolean };

type Seat = {
    order: Order | null;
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

/** 路线多久重算一次（帧）：0.4 秒 */
const pathEvery = 12;
const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * 有玩家指挥的队员。机器人照常替他打：开火、躲子弹、下包、拆包；玩家的指令（去哪、买什么）盖过机器人的打算。
 * 每帧在 Bots.think() 之后、Match.step() 之前调用 apply。
 */
export class Players {
    private readonly match: Match;
    private readonly seats = new Map<string, Seat>();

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
            order: null,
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

    /** 让队员去这个点（已经吸附到导航网格上）。 */
    order(id: string, to: Vec3, place: string | null) {
        const seat = this.seats.get(id);
        if (!seat) return;
        seat.order = { to, place, arrived: false };
        seat.path.tick = -Infinity;
    }

    release(id: string) {
        const seat = this.seats.get(id);
        if (seat) seat.order = null;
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

    /** 发给玩家的那一份：指令（带路线）、点没点过购买面板、回合开始时的枪。 */
    view(id: string): YouView | undefined {
        const seat = this.seats.get(id);
        const a = this.match.agent(id);
        if (!seat || !a) return undefined;
        const o = seat.order;
        let order: YouView["order"] = null;
        if (o) {
            if (!o.arrived && a.alive && this.match.tick - seat.path.tick >= pathEvery) {
                seat.path = { tick: this.match.tick, points: this.match.nav.path(a.pos, o.to) ?? [] };
            }
            order = {
                x: o.to.x,
                y: o.to.y,
                z: o.to.z,
                place: o.place,
                arrived: o.arrived,
                path: o.arrived ? [] : seat.path.points.map(p => ({ x: round2(p.x), y: round2(p.y), z: round2(p.z) }))
            };
        }
        return { order, touched: seat.touched, carried: seat.carried };
    }

    /** 把玩家的指令盖到机器人给这名队员的意图上。 */
    apply(intents: Map<string, Intent>) {
        for (const [id, seat] of this.seats) this.control(id, seat, intents);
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
                seat.order = null;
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

        const o = seat.order;
        if (!o || !me.alive || (m.phase !== "live" && m.phase !== "planted")) return;
        const intent: Intent = { ...mine };
        if (!o.arrived && flatDistance(me.pos, o.to) < 0.9 && Math.abs(me.pos.y - o.to.y) < 1.5) o.arrived = true;
        if (!o.arrived) {
            // 走过去的路上照样开枪，但不停下来
            intent.move = o.to;
            intent.walk = false;
            intent.plant = false;
            intent.defuse = false;
        } else {
            // 到了就守在这个点；交火时照样按机器人的身法横移躲子弹，打完再走回点上
            const engaged = mine?.shoot !== undefined && mine.shoot !== null;
            if (engaged && mine.move) intent.move = mine.move;
            else intent.move = flatDistance(me.pos, o.to) > 1 ? o.to : null;
            const bomb = m.bomb;
            if (me.action) {
                // 正在下包或拆包：让机器人那一半决定继续还是先开枪
            } else if (me.bomb && m.plantSite(me)) intent.plant = true;
            else if (
                bomb.state === "planted"
                && m.sideOf(me.team) === "defend"
                && flatDistance(me.pos, bomb.pos) <= rules.defuseRange
                && Math.abs(me.pos.y - bomb.pos.y) < 1.5
            ) {
                intent.defuse = true;
            }
        }
        intents.set(id, intent);
    }
}
