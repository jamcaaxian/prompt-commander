import { inRect, levelAt, type GameMap, type Side, type SiteId } from "@pc/maps";
import { createMover, flatDistance, type Mover, type Nav, type Vec3 } from "@pc/nav";
import type {
    AgentSnapshot,
    BombSnapshot,
    MatchEvent,
    MatchSnapshot,
    Phase,
    RoundEndReason,
    TeamId
} from "@pc/protocol";
import { Rng } from "./rng";
import {
    dt,
    headshotChance,
    headshotMultiplier,
    hitChance,
    rules,
    tickRate,
    tuning,
    weapons,
    type WeaponId
} from "./rules";

type Body = ReturnType<Mover["add"]>;

export type AgentSetup = { id: string; name: string; team: TeamId };

/** 一名队员在模拟里的全部状态。只有模拟能改，机器人和玩家通过 Intent 表达意图。 */
export type Agent = {
    readonly id: string;
    readonly name: string;
    readonly team: TeamId;
    alive: boolean;
    hp: number;
    armor: boolean;
    kit: boolean;
    weapon: WeaponId;
    money: number;
    pos: Vec3;
    level: number;
    /** 朝向：平面上的角度（弧度），0 朝东，π/2 朝南 */
    yaw: number;
    /** 当前水平速度（米/秒） */
    speed: number;
    /** 正在走向的点 */
    goal: Vec3 | null;
    walking: boolean;
    /** 想打的敌人 */
    target: string | null;
    look: Vec3 | null;
    cooldown: number;
    /** 这名队员的反应时间（秒），每回合重新抽 */
    reaction: number;
    action: { kind: "plant" | "defuse"; left: number } | null;
    bomb: boolean;
    kills: number;
    deaths: number;
};

/** 机器人或玩家在一帧里想做的事。不写的字段保持上一帧的意图。 */
export type Intent = {
    /** 走向这个点；null 表示停下 */
    move?: Vec3 | null;
    walk?: boolean;
    /** 没有开火目标时看向这里 */
    look?: Vec3 | null;
    /** 想打的敌人（必须自己看得见才会开火）；null 表示不打 */
    shoot?: string | null;
    /** true 开始或继续下包，false 取消 */
    plant?: boolean;
    defuse?: boolean;
    /** 只在购买阶段有效 */
    buy?: { weapon?: WeaponId; armor?: boolean; kit?: boolean };
};

export type Bomb =
    | { state: "carried"; carrier: string }
    | { state: "dropped"; pos: Vec3; level: number }
    | { state: "planted"; pos: Vec3; level: number; site: SiteId; left: number; defuser: string | null }
    | { state: "defused" | "exploded"; pos: Vec3; level: number; site: SiteId };

/** 一方对某个敌人的了解：现在看不看得见、最后一次在哪。 */
export type Sighting = { pos: Vec3; level: number; tick: number; visible: boolean };

export type RoundSummary = {
    round: number;
    attackTeam: TeamId;
    winner: TeamId;
    side: Side;
    reason: RoundEndReason;
    /** 从购买结束到分出胜负的秒数 */
    seconds: number;
    planted: SiteId | null;
};

export type MatchOptions = { map: GameMap; nav: Nav; seed: number; agents: readonly AgentSetup[] };

const otherTeam = (team: TeamId): TeamId => (team === 0 ? 1 : 0);
const angleDiff = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const bearing = (from: Vec3, to: Vec3) => Math.atan2(to.z - from.z, to.x - from.x);
const copy = (p: Vec3): Vec3 => ({ x: p.x, y: p.y, z: p.z });

/**
 * 一局爆破：每秒 30 帧的权威模拟。同样的种子加同样的意图序列，结果完全一样。
 * 位置由导航网格上的群体移动（Detour Crowd）决定，视线和报点用地图栅格。
 */
export class Match {
    readonly map: GameMap;
    readonly nav: Nav;
    readonly rng: Rng;
    readonly agents: Agent[];
    tick = 0;
    round = 0;
    phase: Phase = "buy";
    /** 当前阶段还剩的秒数 */
    clock = 0;
    score: [number, number] = [0, 0];
    attackTeam: TeamId = 0;
    bomb: Bomb = { state: "carried", carrier: "" };
    winner: TeamId | null = null;
    /** 这一帧发生的事，下一帧开始时清空 */
    events: MatchEvent[] = [];
    readonly rounds: RoundSummary[] = [];
    /** 卡住的次数和被挪回网格的次数（地图和寻路的报警线） */
    /** stuck：没人挡着却走不动（地图或寻路的问题）；teleports：因此被挪了位置；jams：被别人挡住、暂时走不动。 */
    readonly stats = { stuck: 0, teleports: 0, jams: 0 };

    private readonly mover: Mover;
    private readonly bodies = new Map<string, Body>();
    private readonly knowledge: [Map<string, Sighting>, Map<string, Sighting>] = [new Map(), new Map()];
    /** 观察者 → 一直看得见的目标 → 第几帧起能开第一枪（看见那一帧加上反应时间） */
    private readonly spotted = new Map<string, Map<string, number>>();
    /** 被谁打过、第几帧：挨打时视野外也能发现对方 */
    private readonly shotBy = new Map<string, { by: string; tick: number }>();
    private readonly lossStreak: [number, number] = [0, 0];
    /** 每个有目标的人最近 2 秒的起点；crowded 记这段时间里有没有人贴到 2 米以内。 */
    private readonly stuckWatch = new Map<string, { tick: number; from: Vec3; strikes: number; crowded: boolean }>();
    private roundStartedLive = 0;

    constructor({ map, nav, seed, agents }: MatchOptions) {
        this.map = map;
        this.nav = nav;
        this.rng = new Rng(seed);
        this.mover = createMover(nav, agents.length);
        this.agents = agents.map(a => ({
            id: a.id,
            name: a.name,
            team: a.team,
            alive: true,
            hp: 100,
            armor: false,
            kit: false,
            weapon: "pistol",
            money: rules.money.start,
            pos: { x: 0, y: 0, z: 0 },
            level: 0,
            yaw: 0,
            speed: 0,
            goal: null,
            walking: false,
            target: null,
            look: null,
            cooldown: 0,
            reaction: 0.25,
            action: null,
            bomb: false,
            kills: 0,
            deaths: 0
        }));
        this.startRound();
    }

    sideOf(team: TeamId): Side {
        return team === this.attackTeam ? "attack" : "defend";
    }

    agent(id: string): Agent | undefined {
        return this.agents.find(a => a.id === id);
    }

    /** 这一方对敌人的了解（机器人只能用这个，不能偷看敌人的真实位置）。 */
    known(team: TeamId): ReadonlyMap<string, Sighting> {
        return this.knowledge[team];
    }

    /** a 这一刻看得见 b 吗。 */
    sees(a: string, b: string): boolean {
        return this.spotted.get(a)?.has(b) ?? false;
    }

    /** 当前阶段的秒数换成帧数用：已经进行了多少秒。 */
    get liveSeconds(): number {
        return (this.tick - this.roundStartedLive) / tickRate;
    }

    destroy() {
        this.mover.destroy();
    }

    /** 推进一帧（1/30 秒）。 */
    step(intents: ReadonlyMap<string, Intent>) {
        this.events = [];
        this.tick++;
        if (this.phase === "done") return;
        if (this.phase === "over") {
            this.clock -= dt;
            if (this.clock <= 0) {
                if (this.winner === null) this.startRound();
                else {
                    this.phase = "done";
                    this.events.push({ type: "match-end", winner: this.winner });
                }
            }
            return;
        }
        if (this.phase === "buy") {
            for (const [id, intent] of intents) if (intent.buy) this.buy(id, intent.buy);
            this.clock -= dt;
            if (this.clock <= 0) {
                this.phase = "live";
                this.clock = rules.roundSeconds;
                this.roundStartedLive = this.tick;
                this.events.push({ type: "live", round: this.round });
            }
            return;
        }

        for (const agent of this.agents) {
            const intent = intents.get(agent.id);
            if (agent.alive && intent) this.apply(agent, intent);
        }
        this.mover.crowd.update(dt);
        for (const agent of this.agents) {
            const body = this.bodies.get(agent.id);
            if (!agent.alive || !body) continue;
            const p = body.position(),
                v = body.velocity();
            agent.pos = { x: p.x, y: p.y, z: p.z };
            agent.level = levelAt(this.map, p.y);
            agent.speed = Math.hypot(v.x, v.z);
            if (agent.target === null && agent.look === null && agent.speed > 0.5) {
                this.turn(agent, Math.atan2(v.z, v.x));
            }
        }
        this.perceive();
        this.shoot();
        this.actions();
        this.watchStuck();
        this.checkRoundEnd();
    }

    // —— 回合 ——

    private startRound() {
        this.round++;
        if (this.round === rules.halfAfter + 1) {
            this.attackTeam = otherTeam(this.attackTeam);
            this.lossStreak[0] = this.lossStreak[1] = 0;
            for (const a of this.agents) {
                Object.assign(a, { money: rules.money.start, weapon: "pistol", armor: false, kit: false });
            }
            this.events.push({ type: "half-time" });
        }
        this.phase = "buy";
        this.clock = rules.buySeconds;
        this.knowledge[0].clear();
        this.knowledge[1].clear();
        this.spotted.clear();
        this.shotBy.clear();
        this.stuckWatch.clear();
        for (const body of this.bodies.values()) this.mover.crowd.removeAgent(body);
        this.bodies.clear();

        for (const team of [0, 1] as const) {
            const side = this.sideOf(team);
            const spawn = this.map.spawns.find(s => s.side === side);
            if (!spawn) throw new Error(`地图 ${this.map.id} 缺少 ${side} 出生点`);
            const members = this.agents.filter(a => a.team === team);
            const [x0, y0, x1, y1] = spawn.rect;
            members.forEach((a, i) => {
                if (!a.alive) Object.assign(a, { weapon: "pistol", armor: false, kit: false });
                const fx = (i + 0.5) / members.length;
                const wanted = this.nav.at(spawn.level, [
                    x0 + 1 + (x1 - x0 - 2) * fx + this.rng.range(-0.5, 0.5),
                    (y0 + y1) / 2 + this.rng.range(-1.5, 1.5)
                ]);
                const pos = this.nav.snap(wanted) ?? wanted;
                Object.assign(a, {
                    alive: true,
                    hp: 100,
                    pos,
                    level: spawn.level,
                    yaw: bearing(pos, this.nav.at(spawn.level, [this.map.size[0] / 2, this.map.size[1] / 2])),
                    speed: 0,
                    goal: null,
                    walking: false,
                    target: null,
                    look: null,
                    cooldown: 0,
                    reaction: this.rng.range(tuning.reaction[0], tuning.reaction[1]),
                    action: null,
                    bomb: false
                });
                this.bodies.set(a.id, this.mover.add(pos, weapons[a.weapon].speed));
            });
        }
        const attackers = this.agents.filter(a => a.team === this.attackTeam);
        const carrier = this.rng.pick(attackers);
        carrier.bomb = true;
        this.bomb = { state: "carried", carrier: carrier.id };
        this.events.push({ type: "round-start", round: this.round, attackTeam: this.attackTeam });
    }

    private buy(id: string, wish: NonNullable<Intent["buy"]>) {
        const a = this.agent(id);
        if (!a) return;
        if (wish.weapon && wish.weapon !== a.weapon && weapons[wish.weapon].price <= a.money) {
            a.money -= weapons[wish.weapon].price;
            a.weapon = wish.weapon;
            this.bodies.get(a.id)?.updateParameters({ maxSpeed: weapons[a.weapon].speed });
        }
        if (wish.armor && !a.armor && rules.armorPrice <= a.money) {
            a.money -= rules.armorPrice;
            a.armor = true;
        }
        if (wish.kit && !a.kit && this.sideOf(a.team) === "defend" && rules.kitPrice <= a.money) {
            a.money -= rules.kitPrice;
            a.kit = true;
        }
    }

    private checkRoundEnd() {
        const alive = (side: Side) => this.agents.some(a => a.alive && this.sideOf(a.team) === side);
        const attack = this.attackTeam,
            defend = otherTeam(attack);
        if (!alive("defend")) return this.endRound(attack, "eliminated");
        if (this.phase === "live") {
            this.clock -= dt;
            if (!alive("attack")) return this.endRound(defend, "eliminated");
            if (this.clock <= 0) return this.endRound(defend, "time");
            return;
        }
        if (this.bomb.state === "planted") {
            this.bomb.left -= dt;
            this.clock = this.bomb.left;
            if (this.bomb.left <= 0) {
                const { pos, level, site } = this.bomb;
                this.bomb = { state: "exploded", pos, level, site };
                this.events.push({ type: "exploded", site });
                for (const a of this.agents) {
                    if (a.alive && a.level === level && flatDistance(a.pos, pos) <= rules.blastRadius) {
                        this.kill(a, null, "bomb", false);
                    }
                }
                this.endRound(attack, "exploded");
            }
        }
    }

    private endRound(winner: TeamId, reason: RoundEndReason) {
        const loser = otherTeam(winner);
        const planted =
            this.bomb.state === "planted" || this.bomb.state === "defused" || this.bomb.state === "exploded" ?
                this.bomb.site
            :   null;
        this.rounds.push({
            round: this.round,
            attackTeam: this.attackTeam,
            winner,
            side: this.sideOf(winner),
            reason,
            seconds: this.liveSeconds,
            planted
        });
        this.events.push({ type: "round-end", round: this.round, winner, side: this.sideOf(winner), reason });
        this.score[winner]++;
        this.lossStreak[winner] = 0;
        this.lossStreak[loser]++;
        const m = rules.money;
        const lossPay = Math.min(m.loss + m.lossStep * (this.lossStreak[loser] - 1), m.lossMax);
        for (const a of this.agents) {
            let pay = a.team === winner ? m.win : lossPay;
            if (a.team === loser && this.sideOf(loser) === "attack" && planted) pay += m.plantedLoss;
            a.money = Math.min(m.max, a.money + pay);
            a.action = null;
        }
        if (this.score[winner] >= rules.roundsToWin) this.winner = winner;
        this.phase = "over";
        this.clock = rules.postRoundSeconds;
        for (const body of this.bodies.values()) body.resetMoveTarget();
    }

    // —— 每帧 ——

    private apply(agent: Agent, intent: Intent) {
        const body = this.bodies.get(agent.id);
        if (!body) return;
        if (intent.walk !== undefined && intent.walk !== agent.walking) {
            agent.walking = intent.walk;
            body.updateParameters({ maxSpeed: intent.walk ? tuning.walkSpeed : weapons[agent.weapon].speed });
        }
        if (intent.move !== undefined) {
            if (intent.move === null) {
                if (agent.goal) body.resetMoveTarget();
                agent.goal = null;
            } else if (
                !agent.goal
                || Math.hypot(agent.goal.x - intent.move.x, agent.goal.z - intent.move.z, agent.goal.y - intent.move.y)
                    > 0.3
            ) {
                const goal = this.nav.snap(intent.move) ?? intent.move;
                body.requestMoveTarget(goal);
                agent.goal = goal;
                agent.action = null;
                this.stuckWatch.delete(agent.id);
            }
        }
        if (intent.look !== undefined) agent.look = intent.look;
        if (intent.shoot !== undefined) agent.target = intent.shoot;
        if (intent.plant === false && agent.action?.kind === "plant") agent.action = null;
        if (intent.defuse === false && agent.action?.kind === "defuse") agent.action = null;
        if (intent.plant && !agent.action && agent.bomb && agent.speed < 0.5 && this.plantSite(agent)) {
            agent.action = { kind: "plant", left: rules.plantSeconds };
        }
        if (intent.defuse && !agent.action && agent.speed < 0.5 && this.canDefuse(agent)) {
            agent.action = { kind: "defuse", left: agent.kit ? rules.defuseKitSeconds : rules.defuseSeconds };
            if (this.bomb.state === "planted") this.bomb.defuser = agent.id;
        }
        if (agent.action && agent.goal) {
            body.resetMoveTarget();
            agent.goal = null;
        }
    }

    /** 站在哪个包区里（只算自己这一层的包区）。 */
    plantSite(agent: Agent): SiteId | null {
        const site = this.map.sites.find(s => s.level === agent.level && inRect([agent.pos.x, agent.pos.z], s.rect));
        return site?.id ?? null;
    }

    private canDefuse(agent: Agent): boolean {
        const b = this.bomb;
        return (
            b.state === "planted"
            && (b.defuser === null || b.defuser === agent.id)
            && this.sideOf(agent.team) === "defend"
            && agent.level === b.level
            && flatDistance(agent.pos, b.pos) <= rules.defuseRange
        );
    }

    private turn(agent: Agent, toward: number) {
        const diff = Math.atan2(Math.sin(toward - agent.yaw), Math.cos(toward - agent.yaw));
        const max = tuning.turnRate * dt;
        agent.yaw += Math.max(-max, Math.min(max, diff));
    }

    /** 每帧重算谁看得见谁，更新双方对敌人的了解。 */
    private perceive() {
        const alive = this.agents.filter(a => a.alive);
        const visible = new Map<string, Set<string>>();
        for (let i = 0; i < alive.length; i++) {
            for (let j = i + 1; j < alive.length; j++) {
                const a = alive[i],
                    b = alive[j];
                if (!a || !b || a.team === b.team || a.level !== b.level) continue;
                const d = flatDistance(a.pos, b.pos);
                if (d > tuning.sightRange) continue;
                const aLooks = this.notices(a, b, d),
                    bLooks = this.notices(b, a, d);
                if (!aLooks && !bLooks) continue;
                if (!this.nav.grid.sight(a.level, [a.pos.x, a.pos.z], [b.pos.x, b.pos.z]).clear) continue;
                if (aLooks) (visible.get(a.id) ?? visible.set(a.id, new Set()).get(a.id))?.add(b.id);
                if (bLooks) (visible.get(b.id) ?? visible.set(b.id, new Set()).get(b.id))?.add(a.id);
            }
        }
        for (const a of this.agents) {
            const now = visible.get(a.id);
            const before = this.spotted.get(a.id);
            const next = new Map<string, number>();
            for (const id of now ?? []) next.set(id, before?.get(id) ?? this.tick + this.reactionTicks(a, id));
            this.spotted.set(a.id, next);
        }
        for (const team of [0, 1] as const) {
            const known = this.knowledge[team];
            for (const s of known.values()) s.visible = false;
            for (const a of alive) {
                if (a.team !== team) continue;
                for (const id of visible.get(a.id) ?? []) {
                    const enemy = this.agent(id);
                    if (enemy)
                        known.set(id, { pos: copy(enemy.pos), level: enemy.level, tick: this.tick, visible: true });
                }
            }
        }
    }

    /** 架枪等人的反应快，跑动中的反应慢。 */
    private reactionTicks(a: Agent, targetId: string): number {
        const t = this.agent(targetId);
        let factor = 1;
        if (a.speed > 1.5) factor = tuning.movingReaction;
        else if (a.speed < 0.5 && t && angleDiff(a.yaw, bearing(a.pos, t.pos)) <= tuning.preAim)
            factor = tuning.holdingReaction;
        return Math.round(a.reaction * factor * tickRate);
    }

    private notices(a: Agent, b: Agent, distance: number): boolean {
        if (distance <= tuning.nearSense) return true;
        if (angleDiff(a.yaw, bearing(a.pos, b.pos)) <= tuning.fovHalf) return true;
        const hit = this.shotBy.get(a.id);
        return hit !== undefined && hit.by === b.id && this.tick - hit.tick <= tickRate;
    }

    /** 开火：所有人按这一帧开始时的状态同时开枪，再一起结算伤害，先后顺序不占便宜。 */
    private shoot() {
        const shots: { from: Agent; to: Agent; damage: number; headshot: boolean }[] = [];
        for (const a of this.agents) {
            if (!a.alive) continue;
            a.cooldown = Math.max(0, a.cooldown - dt);
            const t = a.target ? this.agent(a.target) : undefined;
            if (!t?.alive || !this.sees(a.id, t.id)) {
                if (a.look) this.turn(a, bearing(a.pos, a.look));
                continue;
            }
            this.turn(a, bearing(a.pos, t.pos));
            const weapon = weapons[a.weapon];
            const distance = flatDistance(a.pos, t.pos);
            const ready = this.spotted.get(a.id)?.get(t.id) ?? this.tick;
            if (
                a.action
                || a.cooldown > 0
                || distance > weapon.range
                || this.tick < ready
                || angleDiff(a.yaw, bearing(a.pos, t.pos)) > tuning.aimTolerance
            ) {
                continue;
            }
            a.cooldown = weapon.interval;
            const cover = this.nav.grid.sight(a.level, [a.pos.x, a.pos.z], [t.pos.x, t.pos.z]).behindLowCover;
            const hit = this.rng.chance(hitChance(weapon, distance, a.speed > 1.5, cover));
            const headshot = hit && this.rng.chance(headshotChance(weapon));
            let damage = hit ? weapon.damage * (headshot ? headshotMultiplier : 1) : 0;
            if (t.armor) damage *= weapon.armorPenetration;
            shots.push({ from: a, to: t, damage, headshot });
            this.events.push({ type: "shot", from: a.id, to: t.id, hit });
        }
        for (const { from, to, damage, headshot } of shots) {
            this.shotBy.set(to.id, { by: from.id, tick: this.tick });
            this.hearShot(from);
            if (!to.alive || damage <= 0) continue;
            to.hp -= damage;
            if (to.hp <= 0) this.kill(to, from, from.weapon, headshot);
        }
    }

    /** 枪声：一定距离内的敌人知道开枪的人大概在哪（不知道是谁时只记位置）。 */
    private hearShot(shooter: Agent) {
        const team = otherTeam(shooter.team);
        const known = this.knowledge[team];
        const listening = this.agents.some(
            a => a.alive && a.team === team && flatDistance(a.pos, shooter.pos) <= tuning.hearRange
        );
        if (!listening) return;
        const prev = known.get(shooter.id);
        if (prev?.visible) return;
        known.set(shooter.id, { pos: copy(shooter.pos), level: shooter.level, tick: this.tick, visible: false });
    }

    private kill(victim: Agent, killer: Agent | null, weapon: WeaponId | "bomb", headshot: boolean) {
        victim.alive = false;
        victim.hp = 0;
        victim.deaths++;
        victim.action = null;
        victim.goal = null;
        victim.target = null;
        const body = this.bodies.get(victim.id);
        if (body) this.mover.crowd.removeAgent(body);
        this.bodies.delete(victim.id);
        if (killer && killer.team !== victim.team) {
            killer.kills++;
            killer.money = Math.min(rules.money.max, killer.money + rules.money.kill);
        }
        if (victim.bomb) {
            victim.bomb = false;
            this.bomb = { state: "dropped", pos: copy(victim.pos), level: victim.level };
            this.events.push({ type: "bomb-dropped", by: victim.id });
        }
        if (this.bomb.state === "planted" && this.bomb.defuser === victim.id) this.bomb.defuser = null;
        this.events.push({ type: "kill", killer: killer?.id ?? victim.id, victim: victim.id, weapon, headshot });
    }

    /** 下包、拆包、捡包。 */
    private actions() {
        for (const a of this.agents) {
            if (!a.alive) continue;
            if (this.bomb.state === "dropped" && this.sideOf(a.team) === "attack") {
                const b = this.bomb;
                if (a.level === b.level && flatDistance(a.pos, b.pos) <= rules.pickUpRange) {
                    a.bomb = true;
                    this.bomb = { state: "carried", carrier: a.id };
                    this.events.push({ type: "bomb-picked", by: a.id });
                }
            }
            if (!a.action) continue;
            // 被队友轻轻挤一下不算，自己走开才算放弃
            if (a.speed > 1.5) {
                this.cancelAction(a);
                continue;
            }
            a.action.left -= dt;
            if (a.action.left > 0) continue;
            if (a.action.kind === "plant") {
                const site = this.plantSite(a);
                if (!site || !a.bomb) {
                    a.action = null;
                    continue;
                }
                a.bomb = false;
                a.action = null;
                this.bomb = {
                    state: "planted",
                    pos: copy(a.pos),
                    level: a.level,
                    site,
                    left: rules.bombSeconds,
                    defuser: null
                };
                this.phase = "planted";
                this.clock = rules.bombSeconds;
                this.events.push({ type: "planted", by: a.id, site });
            } else if (this.bomb.state === "planted") {
                const { pos, level, site } = this.bomb;
                a.action = null;
                this.bomb = { state: "defused", pos, level, site };
                this.events.push({ type: "defused", by: a.id });
                this.endRound(a.team, "defused");
                return;
            }
        }
    }

    private cancelAction(a: Agent) {
        if (a.action?.kind === "defuse" && this.bomb.state === "planted" && this.bomb.defuser === a.id) {
            this.bomb.defuser = null;
        }
        a.action = null;
    }

    /**
     * 防卡住：有目标却 2 秒几乎没动，先重新寻路；再卡 2 秒就沿路径往前挪到导航网格上。
     * 两种情况都记一次，用来发现地图和寻路的问题。身边贴着别人时算被挡住（jams），只重新寻路，不挪位置。
     */
    private watchStuck() {
        for (const a of this.agents) {
            const body = this.bodies.get(a.id);
            if (!a.alive || !a.goal || !body || flatDistance(a.pos, a.goal) < 1.5) {
                this.stuckWatch.delete(a.id);
                continue;
            }
            const crowded = this.agents.some(b => b !== a && b.alive && flatDistance(a.pos, b.pos) < 2);
            const w = this.stuckWatch.get(a.id);
            if (!w) {
                this.stuckWatch.set(a.id, { tick: this.tick, from: copy(a.pos), strikes: 0, crowded });
                continue;
            }
            w.crowded ||= crowded;
            if (this.tick - w.tick < 2 * tickRate) continue;
            if (flatDistance(a.pos, w.from) >= 0.6) {
                this.stuckWatch.set(a.id, { tick: this.tick, from: copy(a.pos), strikes: 0, crowded: false });
                continue;
            }
            // 这段时间里被别人挡过、挤过：只是暂时走不动，不算卡住
            if (w.crowded) {
                this.stats.jams++;
                body.resetMoveTarget();
                body.requestMoveTarget(a.goal);
                this.stuckWatch.set(a.id, { tick: this.tick, from: copy(a.pos), strikes: 0, crowded: false });
                continue;
            }
            w.strikes++;
            w.tick = this.tick;
            w.crowded = false;
            this.stats.stuck++;
            const place = this.nav.grid.callout(a.level, [a.pos.x, a.pos.z]);
            if (w.strikes === 1) {
                body.resetMoveTarget();
                body.requestMoveTarget(a.goal);
                this.events.push({ type: "stuck", agent: a.id, teleported: false, place });
                continue;
            }
            const path = this.nav.path(a.pos, a.goal);
            const ahead = path?.[1] ?? a.goal;
            const step = Math.min(2, flatDistance(a.pos, ahead));
            const f = step / Math.max(0.001, flatDistance(a.pos, ahead));
            const wanted = {
                x: a.pos.x + (ahead.x - a.pos.x) * f,
                y: a.pos.y + (ahead.y - a.pos.y) * f,
                z: a.pos.z + (ahead.z - a.pos.z) * f
            };
            const to = this.nav.snap(wanted) ?? ahead;
            body.teleport(to);
            body.requestMoveTarget(a.goal);
            a.pos = copy(to);
            w.from = copy(to);
            w.strikes = 0;
            this.stats.teleports++;
            this.events.push({ type: "stuck", agent: a.id, teleported: true, place });
        }
    }

    // —— 给客户端的快照 ——

    /** 某一方能看到的局面；不传 team 是全知视角（观战、调试、回放）。 */
    snapshot(team?: TeamId): MatchSnapshot {
        const known = team === undefined ? null : this.knowledge[team];
        const agents: AgentSnapshot[] = [];
        for (const a of this.agents) {
            const own = team === undefined || a.team === team;
            const seen = own || (known?.get(a.id)?.visible ?? false);
            if (!own && a.alive && !seen) continue;
            agents.push({
                id: a.id,
                name: a.name,
                team: a.team,
                alive: a.alive,
                hp: own || seen ? Math.max(0, Math.round(a.hp)) : 0,
                armor: a.armor,
                weapon: a.weapon,
                x: round2(a.pos.x),
                y: round2(a.pos.y),
                z: round2(a.pos.z),
                yaw: round2(a.yaw),
                seen,
                ...(own ? { money: a.money, kit: a.kit, bomb: a.bomb, action: a.action?.kind ?? null } : {})
            });
        }
        return {
            tick: this.tick,
            round: this.round,
            phase: this.phase,
            clock: Math.max(0, round2(this.clock)),
            score: [this.score[0], this.score[1]],
            attackTeam: this.attackTeam,
            agents,
            bomb: this.bombFor(team)
        };
    }

    private bombFor(team?: TeamId): BombSnapshot {
        const b = this.bomb;
        const attackers = team === undefined || this.sideOf(team) === "attack";
        switch (b.state) {
            case "carried":
                return attackers ? { state: "carried", carrier: b.carrier } : { state: "unknown" };
            case "dropped":
                return attackers ? { state: "dropped", ...roundPos(b.pos) } : { state: "unknown" };
            case "planted":
                return {
                    state: "planted",
                    ...roundPos(b.pos),
                    site: b.site,
                    left: round2(b.left),
                    defusing: b.defuser !== null
                };
            default:
                return { state: b.state, ...roundPos(b.pos), site: b.site };
        }
    }
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const roundPos = (pos: Vec3) => ({ x: round2(pos.x), y: round2(pos.y), z: round2(pos.z) });
