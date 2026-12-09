import { cellKind, levelAt, type GameMap, type Hold, type Route, type Site, type SiteId, type Vec2 } from "@pc/maps";
import { flatDistance, type Vec3 } from "@pc/nav";
import type { TeamId } from "@pc/protocol";
import { rules, weapons, type Agent, type Intent, type Match, Rng } from "@pc/sim";

// 机器人：行为层每帧跑（走路、转身、开火、下包拆包），战术层每 0.5 秒跑一次（定计划、集合、进点、回防）。
// 机器人只看自己这一方知道的东西（Match.known / Match.sees），不偷看敌人的真实位置。
// 交火时靠身法：走几步、停一下开枪、再换方向走；看见对面开枪、子弹朝自己飞来时按各自的身法水平闪开。

type Mode =
    /** 沿路线走向集合点 */
    | "route"
    /** 在集合点等队友 */
    | "staged"
    /** 进点：走向下包位置或包区里的站位 */
    | "execute"
    /** 去捡掉在地上的炸弹 */
    | "fetch"
    /** 下包以后守包 */
    | "post-plant"
    /** 防守方站位 */
    | "hold"
    /** 回防到另一个包点 */
    | "rotate"
    /** 炸弹安放后去拆 */
    | "retake"
    /** 炸弹快炸了（或者来不及拆），躲到爆炸范围外面 */
    | "retreat";

type Mind = {
    mode: Mode;
    /** 依次要走到的点 */
    path: Vec3[];
    index: number;
    /** 到了以后盯着的方向 */
    watch: Vec3 | null;
    route?: Route;
};

/** 交火中的走位：moving 时往 dir 那一侧横移到 to，停下时站定开枪；until 是这一段到第几帧。 */
type Strafe = { moving: boolean; dir: 1 | -1; until: number; to: Vec3 | null };

type AttackPlan = { site: SiteId; executing: boolean; firstStaged: number | null };
type DefendPlan = { rotatedTo: SiteId | null };

const thinkEvery = 15;
/** 到某个点算“到了”的距离（米） */
const arrive = 1.5;
/** 交火时每次横移多远（米） */
const strafeStep = 2.4;
const seconds = (s: number) => Math.round(s * 30);

const defendSetups: readonly (readonly string[])[] = [
    ["a-long", "a-short", "mid", "b-short", "b-tunnel"],
    ["a-long", "a-short", "a-site", "mid", "b-site"],
    ["a-long", "mid", "b-short", "b-tunnel", "b-site"]
];

/**
 * 一局里所有机器人的大脑。没有玩家的队员和（第 4 步以前）有玩家的队员都由它控制。
 * 随机数用自己的种子，和模拟的随机数分开，重放时一样可复现。
 */
export class Bots {
    private readonly match: Match;
    private readonly map: GameMap;
    private readonly rng: Rng;
    private readonly minds = new Map<string, Mind>();
    private readonly strafes = new Map<string, Strafe>();
    /** 每名机器人这一回合的身法：看到子弹飞来时闪开的概率 */
    private readonly agility = new Map<string, number>();
    /** 已经决定过躲不躲的子弹（每人每颗只判一次） */
    private readonly judged = new Set<string>();
    private attack: AttackPlan = { site: "A", executing: false, firstStaged: null };
    private defend: DefendPlan = { rotatedTo: null };
    private plannedRound = 0;
    private boughtRound = 0;

    constructor(match: Match, seed: number) {
        this.match = match;
        this.map = match.map;
        this.rng = new Rng(seed);
    }

    /** 这一帧所有机器人的意图。 */
    think(): Map<string, Intent> {
        const m = this.match;
        const intents = new Map<string, Intent>();
        if (m.phase === "buy") {
            if (this.boughtRound !== m.round) {
                this.boughtRound = m.round;
                for (const team of [0, 1] as const) this.buy(team, intents);
            }
            return intents;
        }
        if (m.phase !== "live" && m.phase !== "planted") return intents;
        if (this.plannedRound !== m.round) {
            this.plannedRound = m.round;
            this.plan();
        }
        if (m.tick % thinkEvery === 0) this.tactics();
        for (const a of m.agents) if (a.alive) intents.set(a.id, this.behave(a));
        return intents;
    }

    // —— 购买 ——

    private buy(team: TeamId, intents: Map<string, Intent>) {
        const m = this.match;
        const members = m.agents.filter(a => a.team === team);
        const average = members.reduce((sum, a) => sum + a.money, 0) / members.length;
        const defending = m.sideOf(team) === "defend";
        const armorPrice = rules.armorPrice[m.sideOf(team)];
        // 买枪时留出护甲的钱，防守方再留出拆弹器的钱
        const reserve = armorPrice + (defending ? rules.kitPrice : 0);
        let snipers = members.filter(a => a.weapon === "sniper").length;
        for (const a of members) {
            let money = a.money;
            const wish: NonNullable<Intent["buy"]> = {};
            const strong = a.weapon === "rifle" || a.weapon === "sniper";
            if (!strong) {
                if (money >= weapons.sniper.price + reserve + 500 && snipers === 0 && this.rng.chance(0.3)) {
                    wish.weapon = "sniper";
                    snipers++;
                } else if (money >= weapons.rifle.price + reserve) wish.weapon = "rifle";
                else if (money >= weapons.smg.price + reserve && average >= 2500) wish.weapon = "smg";
                if (wish.weapon) money -= weapons[wish.weapon].price;
            }
            // 全队都穷的时候省钱（经济局），只有手枪
            const saving =
                !strong && !wish.weapon && average < 2500 && m.round !== 1 && m.round !== rules.halfAfter + 1;
            // 防守方护甲半价，省钱局也买
            if (!a.armor && (!saving || defending) && money >= armorPrice) {
                wish.armor = true;
                money -= armorPrice;
            }
            if (defending && !a.kit && money >= rules.kitPrice && (wish.weapon || strong)) wish.kit = true;
            intents.set(a.id, { buy: wish });
        }
    }

    // —— 战术层 ——

    /** 购买结束、回合开打时定计划：进攻方选包点和路线，防守方选站位。 */
    private plan() {
        const m = this.match;
        this.minds.clear();
        this.strafes.clear();
        this.judged.clear();
        for (const a of m.agents) this.agility.set(a.id, this.rng.range(0.5, 1));
        const site: SiteId = this.rng.chance(0.5) ? "A" : "B";
        this.attack = { site, executing: false, firstStaged: null };
        this.defend = { rotatedTo: null };

        const attackers = this.rng.shuffle(m.agents.filter(a => a.alive && m.sideOf(a.team) === "attack"));
        const routes = this.map.routes.filter(r => r.site === site);
        // 全走一路、或者分两路（多的一路带包）
        const split = this.rng.pick([0, 1, 2, 3, 5]);
        attackers.forEach((a, i) => {
            const first = routes[0],
                second = routes[1] ?? routes[0];
            if (!first || !second) return;
            const route = i < split ? second : first;
            this.minds.set(a.id, this.routeMind(route, i));
        });
        const carrier = attackers.find(a => a.bomb);
        const majority = routes[split > attackers.length / 2 ? 1 : 0];
        if (carrier && majority && this.minds.get(carrier.id)?.route !== majority) {
            this.minds.set(carrier.id, this.routeMind(majority, 0));
        }

        const defenders = this.rng.shuffle(m.agents.filter(a => a.alive && m.sideOf(a.team) === "defend"));
        const setup = this.rng.chance(0.6) ? defendSetups[0] : this.rng.pick(defendSetups);
        defenders.forEach((a, i) => {
            const hold = this.map.holds.find(h => h.id === setup?.[i % setup.length]);
            if (hold) this.minds.set(a.id, this.holdMind(hold));
        });
    }

    private routeMind(route: Route, slot: number): Mind {
        const spots = route.via.map(id => this.spot(id));
        // 除了最后一个点，其余的点左右错开一点，五个人不会排成一条线
        const path = spots.map((p, i) => (i < spots.length - 1 ? this.jitter(p, slot) : p));
        return { mode: "route", path: path.slice(0, -1), index: 0, watch: path.at(-1) ?? null, route };
    }

    private holdMind(hold: Hold): Mind {
        return {
            mode: "hold",
            path: [this.match.nav.at(hold.level, hold.at)],
            index: 0,
            watch: this.match.nav.at(hold.level, hold.watch)
        };
    }

    private tactics() {
        const m = this.match;
        const attackers = m.agents.filter(a => a.alive && m.sideOf(a.team) === "attack");
        const defenders = m.agents.filter(a => a.alive && m.sideOf(a.team) === "defend");
        const site = this.site(this.attack.site);
        const bomb = m.bomb;

        if (bomb.state === "planted") {
            const at = bomb.pos;
            const planted = this.site(bomb.site);
            const retreat = (a: Agent) => {
                if (this.minds.get(a.id)?.mode === "retreat") return;
                this.minds.set(a.id, { mode: "retreat", path: [this.safeSpot(a.pos, at)], index: 0, watch: at });
            };
            for (const a of attackers) if (bomb.left < 7) retreat(a);
            for (const d of defenders) {
                // 跑过去加上拆的时间已经来不及，就保枪
                const eta = flatDistance(d.pos, at) / 4.5 + (d.kit ? rules.defuseKitSeconds : rules.defuseSeconds);
                if (!d.action && bomb.left + 0.5 < eta) retreat(d);
            }
            const taken: Vec3[] = [];
            for (const a of attackers) {
                const mind = this.minds.get(a.id);
                if (mind?.mode === "post-plant" || mind?.mode === "retreat") {
                    if (mind.path[0]) taken.push(mind.path[0]);
                    continue;
                }
                const stand = this.postPlantSpot(at, a.pos, taken);
                taken.push(stand);
                const watch = this.nearestSpot(planted.entries.defend, stand);
                this.minds.set(a.id, { mode: "post-plant", path: [stand], index: 0, watch });
            }
            for (const d of defenders) {
                const mode = this.minds.get(d.id)?.mode;
                if (mode !== "retake" && mode !== "retreat") {
                    this.minds.set(d.id, { mode: "retake", path: [at], index: 0, watch: at });
                }
            }
            return;
        }

        // 进攻方：炸弹掉了，离得最近的人去捡
        if (bomb.state === "dropped" && attackers.length > 0) {
            const fetching = attackers.some(a => this.minds.get(a.id)?.mode === "fetch");
            if (!fetching) {
                const nearest = attackers.reduce((best, a) =>
                    flatDistance(a.pos, bomb.pos) < flatDistance(best.pos, bomb.pos) ? a : best
                );
                this.minds.set(nearest.id, { mode: "fetch", path: [bomb.pos], index: 0, watch: null });
            }
        }
        const carrier = attackers.find(a => a.bomb);
        if (carrier && this.minds.get(carrier.id)?.mode === "fetch") this.execute(carrier, site);

        // 进攻方：人到齐、等太久或者时间不多了就进点
        if (!this.attack.executing) {
            const onRoute = attackers.filter(a => {
                const mode = this.minds.get(a.id)?.mode;
                return mode === "route" || mode === "staged";
            });
            const staged = onRoute.filter(a => this.minds.get(a.id)?.mode === "staged");
            if (staged.length > 0 && this.attack.firstStaged === null) this.attack.firstStaged = m.tick;
            const waited = this.attack.firstStaged === null ? 0 : (m.tick - this.attack.firstStaged) / 30;
            if ((onRoute.length > 0 && staged.length === onRoute.length) || waited > 8 || m.clock < 40) {
                this.attack.executing = true;
                for (const a of attackers) {
                    const mode = this.minds.get(a.id)?.mode;
                    if (mode === "route" || mode === "staged") this.execute(a, site);
                }
            }
        }

        // 防守方：看到两个以上的敌人在打某个包点，就从别处回防
        if (this.defend.rotatedTo === null) {
            for (const s of this.map.sites) {
                if (this.threat(defenders[0]?.team, s) < 2) continue;
                this.defend.rotatedTo = s.id;
                const holds = this.map.holds.filter(h => h.site === s.id);
                const away = defenders.filter(d => {
                    const mind = this.minds.get(d.id);
                    const hold = mind?.mode === "hold" ? this.map.holds.find(h => this.sameSpot(h, mind)) : undefined;
                    return hold?.site !== s.id;
                });
                // 另一个包点至少留一个人
                const leaving = away.filter((_, i) => i < away.length - 1 || away.length === 1);
                leaving.forEach((d, i) => {
                    const hold = holds[i % Math.max(1, holds.length)];
                    if (hold) this.minds.set(d.id, { ...this.holdMind(hold), mode: "rotate" });
                });
                break;
            }
        }
    }

    /** 一方最近 3 秒看到或听到、出现在这个包点范围里的敌人数。 */
    private threat(team: TeamId | undefined, site: Site): number {
        if (team === undefined) return 0;
        const m = this.match;
        let count = 0;
        for (const s of m.known(team).values()) {
            if (m.tick - s.tick > 90) continue;
            const place = m.nav.grid.callout(s.level, [s.pos.x, s.pos.z]);
            if (place && site.zone.includes(place)) count++;
        }
        return count;
    }

    private execute(a: Agent, site: Site) {
        const plant = this.nearestPlant(site, a.pos);
        const target = a.bomb ? plant : this.snapNear(this.jitter(plant, this.rng.int(5), 4), plant);
        const watch = this.nearestSpot(site.entries.defend, target);
        this.minds.set(a.id, { mode: "execute", path: [target], index: 0, watch });
    }

    // —— 行为层 ——

    private behave(a: Agent): Intent {
        const m = this.match;
        const mind = this.minds.get(a.id);
        // 只和射程内看得见的敌人交火；更远的只盯着，不停下来干站着
        const range = weapons[a.weapon].range;
        const enemies = m.agents.filter(
            e => e.alive && e.team !== a.team && m.sees(a.id, e.id) && flatDistance(a.pos, e.pos) <= range
        );
        const closest = enemies.reduce<Agent | null>(
            (best, e) => (!best || flatDistance(a.pos, e.pos) < flatDistance(a.pos, best.pos) ? e : best),
            null
        );

        // 下包、拆包中：快好了或者没人打扰就继续，否则先打
        if (a.action) {
            const left = a.action.left;
            const mustFinish = a.action.kind === "defuse" && m.bomb.state === "planted" && m.bomb.left < left + 1;
            if (!closest || left < 1 || mustFinish) {
                return a.action.kind === "plant" ?
                        { plant: true, move: null, shoot: null }
                    :   { defuse: true, move: null, shoot: null };
            }
            return { plant: false, defuse: false, move: null, shoot: closest.id };
        }

        if (closest) return { shoot: closest.id, move: this.fight(a, closest), look: null };
        this.strafes.delete(a.id);

        const intent: Intent = { shoot: null, walk: false };
        if (!mind) return { ...intent, move: null };
        const next = mind.path[mind.index];
        // 拆包要贴到炸弹 1.5 米以内，走得更近一点再停；别的点被队友挡住、已经很近了也算到了
        const reach = mind.mode === "retake" ? 0.8 : arrive;
        if (next && Math.abs(a.pos.y - next.y) < 2) {
            const d = flatDistance(a.pos, next);
            const blocked = mind.mode !== "retake" && d < 4 && a.speed < 0.3 && this.crowded(a);
            if (d < reach || blocked) mind.index++;
        }
        const goal = mind.path[mind.index];

        if (goal) {
            intent.move = goal;
            intent.look = this.threatNear(a) ?? null;
            return intent;
        }

        // 站着不动时挡住了正在过路的队友：往旁边让一让
        if (mind.mode !== "retake") {
            const aside = this.makeWay(a);
            if (aside) {
                mind.path.push(aside);
                intent.move = aside;
                intent.look = this.threatNear(a) ?? mind.watch;
                return intent;
            }
        }

        // 走完了这一段
        intent.move = null;
        intent.look = this.threatNear(a) ?? mind.watch;
        switch (mind.mode) {
            case "route":
                mind.mode = "staged";
                break;
            case "execute":
            case "fetch":
                if (a.bomb && m.plantSite(a)) intent.plant = true;
                else if (a.bomb) this.execute(a, this.site(this.attack.site));
                break;
            case "retake":
                intent.defuse = true;
                break;
            default:
                break;
        }
        return intent;
    }

    /**
     * 交火中的走位，返回这一帧要走向的点（null 是站定）。
     * 先站定开第一枪，然后横移一小段、停下开几枪、再横移（多半换方向），对面不好预判；
     * 狙击枪移动打不准，停得久、走得短。看见对面开枪、子弹会擦着自己飞过时，按身法水平立刻闪开。
     */
    private fight(a: Agent, enemy: Agent): Vec3 | null {
        const m = this.match;
        const sniper = a.weapon === "sniper";
        let s = this.strafes.get(a.id);
        if (!s) {
            // 跑动中撞见敌人：先横着闪出去，别在对方枪口下急停；本来就站着的先站定开枪
            const moving = a.speed > 1.5;
            const length = moving ? this.rng.range(0.25, 0.4) : this.rng.range(0.2, 0.4);
            s = { moving, dir: this.rng.chance(0.5) ? 1 : -1, until: m.tick + seconds(length), to: null };
            this.strafes.set(a.id, s);
        }
        const dodge = this.incoming(a);
        if (dodge !== null) {
            s.moving = true;
            s.dir = dodge;
            s.until = m.tick + seconds(this.rng.range(0.3, 0.45));
            s.to = null;
        } else if (m.tick >= s.until) {
            s.moving = !s.moving;
            const length =
                s.moving ?
                    this.rng.range(0.3, 0.6) * (sniper ? 0.7 : 1)
                :   this.rng.range(0.2, 0.45) * (sniper ? 2.5 : 1);
            s.until = m.tick + seconds(length);
            if (s.moving && this.rng.chance(0.65)) s.dir = s.dir === 1 ? -1 : 1;
            s.to = null;
        }
        if (!s.moving) return null;
        if (!s.to) {
            s.to = this.strafeSpot(a, enemy.pos, s.dir);
            if (!s.to) {
                s.dir = s.dir === 1 ? -1 : 1;
                s.to = this.strafeSpot(a, enemy.pos, s.dir);
            }
        }
        return s.to;
    }

    /**
     * 有没有看得见的敌人刚打出、会擦着自己飞过的子弹（0.12 到 1.2 秒后到）。
     * 每颗子弹只判一次要不要躲（概率是自己的身法）；要躲就返回往哪一侧闪（垂直于子弹的方向）。
     */
    private incoming(a: Agent): 1 | -1 | null {
        const m = this.match;
        for (const b of m.bullets) {
            if (b.team === a.team || b.level !== a.level || !m.sees(a.id, b.owner)) continue;
            const key = `${a.id}:${b.id}`;
            if (this.judged.has(key)) continue;
            const rx = a.pos.x - b.pos.x,
                rz = a.pos.z - b.pos.z;
            const along = rx * b.dx + rz * b.dz;
            const time = along / b.speed;
            if (time < 0.12 || time > 1.2) continue;
            const side = b.dx * rz - b.dz * rx;
            if (Math.abs(side) > 1.2) continue;
            this.judged.add(key);
            if (!this.rng.chance(this.agility.get(a.id) ?? 0.5)) continue;
            // 往离子弹线更远的那一侧闪
            return side >= 0 ? -1 : 1;
        }
        return null;
    }

    /** 垂直于“自己到敌人”这条线、往 dir 一侧横移一步的点；走不过去（墙、掉到别的层）就是 null。 */
    private strafeSpot(a: Agent, toward: Vec3, dir: 1 | -1): Vec3 | null {
        const dx = toward.x - a.pos.x,
            dz = toward.z - a.pos.z;
        const length = Math.max(0.01, Math.hypot(dx, dz));
        const want = {
            x: a.pos.x + (-dz / length) * dir * strafeStep,
            y: a.pos.y,
            z: a.pos.z + (dx / length) * dir * strafeStep
        };
        const to = this.snapNear(want, a.pos);
        return flatDistance(to, a.pos) > 1 ? to : null;
    }

    /**
     * 守包的站位：炸弹周围 5 到 10 米、看得见炸弹（能阻止拆包）、贴着掩体（墙、柱子、箱子）的点，
     * 队友之间隔开 3 米以上，离自己近的优先。找不到就站在炸弹旁边 6 米的空地上。
     */
    private postPlantSpot(bomb: Vec3, from: Vec3, taken: readonly Vec3[]): Vec3 {
        const grid = this.match.nav.grid;
        const level = levelAt(this.map, bomb.y);
        let best: Vec3 | null = null,
            bestScore = -Infinity;
        for (let k = 0; k < 24; k++) {
            const angle = (k / 24) * Math.PI * 2;
            for (const r of [5, 7, 9]) {
                const p = this.snapNear(
                    { x: bomb.x + Math.cos(angle) * r, y: bomb.y, z: bomb.z + Math.sin(angle) * r },
                    bomb
                );
                if (flatDistance(p, bomb) < 4 || taken.some(t => flatDistance(t, p) < 3)) continue;
                if (!grid.sight(level, [p.x, p.z], [bomb.x, bomb.z]).clear) continue;
                let cover = 0;
                for (let j = 0; j < 8; j++) {
                    const c = grid.kind(
                        level,
                        p.x + Math.cos((j / 8) * Math.PI * 2) * 1.2,
                        p.z + Math.sin((j / 8) * Math.PI * 2) * 1.2
                    );
                    if (c === cellKind.solid || c === cellKind.tall) cover = Math.max(cover, 2);
                    else if (c === cellKind.low) cover = Math.max(cover, 1);
                }
                const score = cover * 6 - flatDistance(p, from) * 0.3 + this.rng.range(0, 1);
                if (score > bestScore) {
                    bestScore = score;
                    best = p;
                }
            }
        }
        return best ?? this.snapNear({ x: bomb.x + 6, y: bomb.y, z: bomb.z }, bomb);
    }

    /** 最近 2 秒己方知道的、同一层 30 米内的敌人位置：边走边预瞄。 */
    private threatNear(a: Agent): Vec3 | undefined {
        const m = this.match;
        let best: Vec3 | undefined;
        let bestD = 30;
        for (const s of m.known(a.team).values()) {
            if (m.tick - s.tick > 60 || s.level !== a.level) continue;
            const d = flatDistance(a.pos, s.pos);
            if (d < bestD) {
                bestD = d;
                best = s.pos;
            }
        }
        return best;
    }

    // —— 工具 ——

    private site(id: SiteId): Site {
        const site = this.map.sites.find(s => s.id === id);
        if (!site) throw new Error(`地图 ${this.map.id} 没有 ${id} 包点`);
        return site;
    }

    private spot(id: string): Vec3 {
        const spot = this.map.spots.find(s => s.id === id);
        if (!spot) throw new Error(`地图 ${this.map.id} 没有导航点 ${id}`);
        return this.match.nav.at(spot.level, spot.at);
    }

    private nearestSpot(ids: readonly string[], from: Vec3): Vec3 | null {
        let best: Vec3 | null = null;
        for (const id of ids) {
            const p = this.spot(id);
            if (!best || flatDistance(p, from) < flatDistance(best, from)) best = p;
        }
        return best;
    }

    /** 离炸弹足够远（或者不在同一层）的导航点里，离自己最近的一个。 */
    private safeSpot(from: Vec3, bomb: Vec3): Vec3 {
        let best: Vec3 | null = null;
        for (const spot of this.map.spots) {
            const p = this.match.nav.at(spot.level, spot.at);
            const safe = Math.abs(p.y - bomb.y) > 3 || flatDistance(p, bomb) > rules.blastRadius + 4;
            if (safe && (!best || flatDistance(p, from) < flatDistance(best, from))) best = p;
        }
        return best ?? from;
    }

    private nearestPlant(site: Site, from: Vec3): Vec3 {
        const at = (p: Vec2) => this.match.nav.at(site.level, p);
        const [first, ...rest] = site.plants;
        if (!first) throw new Error(`${site.id} 包点没有下包位置`);
        return rest.reduce(
            (best, p) => (flatDistance(at(p), from) < flatDistance(best, from) ? at(p) : best),
            at(first)
        );
    }

    private sameSpot(hold: Hold, mind: Mind): boolean {
        const p = mind.path[0];
        return p !== undefined && Math.abs(p.x - hold.at[0]) < 0.01 && Math.abs(p.z - hold.at[1]) < 0.01;
    }

    /**
     * 有队友要从身边过、被自己挡住了（离得很近、走不快、离他的目标还远），
     * 就往他前进方向的侧面让开 1.6 米；两侧都走不了就顺着他过来的方向往后退。
     */
    private makeWay(a: Agent): Vec3 | null {
        const ahead = (b: Agent, goal: Vec3) => {
            const length = Math.max(flatDistance(b.pos, goal), 0.01);
            return ((goal.x - b.pos.x) * (a.pos.x - b.pos.x) + (goal.z - b.pos.z) * (a.pos.z - b.pos.z)) / length;
        };
        const passer = this.match.agents.find(
            b =>
                b !== a
                && b.alive
                && b.team === a.team
                && b.goal !== null
                && b.speed < 1.5
                && Math.abs(b.pos.y - a.pos.y) < 1
                && flatDistance(a.pos, b.pos) < 2.5
                && flatDistance(b.pos, b.goal) > 1.5
                // 只给前面的人让路，身后的不算挡
                && ahead(b, b.goal) > 0
        );
        if (!passer?.goal) return null;
        const dx = passer.goal.x - passer.pos.x,
            dz = passer.goal.z - passer.pos.z;
        const length = Math.hypot(dx, dz);
        const [ux, uz] = [dx / length, dz / length];
        // 自己在他前进方向的哪一侧就往哪一侧让
        const side = ux * (a.pos.z - passer.pos.z) - uz * (a.pos.x - passer.pos.x) >= 0 ? 1 : -1;
        const away = flatDistance(a.pos, passer.pos);
        const candidates: [number, number][] = [
            [-uz * side, ux * side],
            [uz * side, -ux * side],
            [(a.pos.x - passer.pos.x) / Math.max(away, 0.01), (a.pos.z - passer.pos.z) / Math.max(away, 0.01)]
        ];
        for (const [cx, cz] of candidates) {
            const to = this.snapNear({ x: a.pos.x + cx * 1.6, y: a.pos.y, z: a.pos.z + cz * 1.6 }, a.pos);
            if (flatDistance(to, a.pos) > 0.8) return to;
        }
        return null;
    }

    /** 身边 1.6 米内有队友。 */
    private crowded(a: Agent): boolean {
        return this.match.agents.some(b => b !== a && b.alive && b.team === a.team && flatDistance(a.pos, b.pos) < 1.6);
    }

    /** 在 p 附近左右错开（按序号），落回导航网格上同一层的点。 */
    private jitter(p: Vec3, slot: number, spread = 3): Vec3 {
        const offset = (slot - 2) * (spread / 2) + this.rng.range(-0.4, 0.4);
        const angle = this.rng.range(0, Math.PI * 2);
        return this.snapNear({ x: p.x + Math.cos(angle) * offset, y: p.y, z: p.z + Math.sin(angle) * offset }, p);
    }

    /** 吸附到导航网格；吸到别的层或者离得太远时退回 fallback。 */
    private snapNear(p: Vec3, fallback: Vec3): Vec3 {
        const s = this.match.nav.snap(p);
        if (!s || Math.abs(s.y - fallback.y) > 1 || !this.walkable(s)) return fallback;
        return s;
    }

    private walkable(p: Vec3): boolean {
        return this.match.nav.grid.walkable(levelAt(this.map, p.y), p.x, p.z);
    }
}
