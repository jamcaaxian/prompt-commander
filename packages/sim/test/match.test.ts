import { researchFacility as map } from "@pc/maps";
import { loadNav, type Vec3 } from "@pc/nav";
import { describe, expect, it } from "vitest";
import { aimChance, Match, Rng, rules, tickRate, weapons, type Intent } from "../src";

const nav = await loadNav(map);
const at = (level: number, x: number, y: number): Vec3 => nav.at(level, [x, y]);
const standing = (p: Vec3, q: Vec3) => Math.hypot(p.x - q.x, p.z - q.z) < 0.6;

/** 一边一个人：0 队先进攻（第 1 回合），所以炸弹一定在 attacker 身上。 */
function duel(seed = 1) {
    return new Match({
        map,
        nav,
        seed,
        agents: [
            { id: "attacker", name: "进攻", team: 0 },
            { id: "defender", name: "防守", team: 1 }
        ]
    });
}

/** 一直推进到 until 成立或者超过 seconds 秒，每帧用 intents 给出意图。 */
function runUntil(
    match: Match,
    until: () => boolean,
    seconds: number,
    intents: () => Map<string, Intent> = () => new Map()
) {
    const last = match.tick + seconds * tickRate;
    while (!until() && match.tick < last) match.step(intents());
}

describe("随机数", () => {
    it("同一个种子序列一样，fork 出来的和原来的不一样", () => {
        const a = new Rng(42),
            b = new Rng(42);
        const first = Array.from({ length: 5 }, () => a.next());
        expect(Array.from({ length: 5 }, () => b.next())).toEqual(first);
        expect(new Rng(42).fork(1).next()).not.toBe(first[0]);
    });
});

describe("瞄准", () => {
    it("越远越不准，跑动和躲在矮掩体后面更不准，始终在合理范围里", () => {
        const rifle = weapons.rifle;
        expect(aimChance(rifle, 5, false, false)).toBeGreaterThan(aimChance(rifle, 25, false, false));
        expect(aimChance(rifle, 10, true, false)).toBeLessThan(aimChance(rifle, 10, false, false));
        expect(aimChance(rifle, 10, false, true)).toBeLessThan(aimChance(rifle, 10, false, false));
        for (const weapon of Object.values(weapons)) {
            for (const d of [0, 20, 200]) {
                const p = aimChance(weapon, d, true, true);
                expect(p).toBeGreaterThanOrEqual(0.03);
                expect(p).toBeLessThanOrEqual(0.95);
            }
        }
    });
});

describe("一回合", () => {
    it("购买阶段结束才开打，开局每人 800 块钱、拿手枪", () => {
        const match = duel();
        expect(match.phase).toBe("buy");
        expect(match.agents.every(a => a.money === rules.money.start && a.weapon === "pistol")).toBe(true);
        runUntil(match, () => match.phase === "live", rules.buySeconds + 1);
        expect(match.phase).toBe("live");
        expect(match.agent("attacker")?.bomb).toBe(true);
        match.destroy();
    });

    it("购买阶段：本回合买的能退，上回合留下来的不退", () => {
        const match = duel();
        const me = match.agent("attacker");
        if (!me) throw new Error("没有 attacker");
        me.money = 5000;
        const buy = (wish: NonNullable<Intent["buy"]>) => match.step(new Map([["attacker", { buy: wish }]]));
        buy({ weapon: "rifle", armor: true });
        expect([me.weapon, me.armor, me.money]).toEqual(["rifle", true, 5000 - 2900 - 1000]);
        // 换成冲锋枪：步枪退钱再买；再点一次护甲退掉
        buy({ weapon: "smg", armor: false });
        expect([me.weapon, me.armor, me.money]).toEqual(["smg", false, 5000 - 1250]);
        // 换回手枪：全退
        buy({ weapon: "pistol" });
        expect(me.money).toBe(5000);

        // 买把步枪活过这一回合（谁也没动，时间到），下回合它是留下来的
        buy({ weapon: "rifle" });
        runUntil(match, () => match.round === 2, rules.buySeconds + rules.roundSeconds + rules.postRoundSeconds + 1);
        expect(me.weapon).toBe("rifle");
        const money = me.money;
        buy({ weapon: "pistol", armor: false });
        expect([me.weapon, me.money]).toEqual(["pistol", money]);
        // 换回来不花钱
        buy({ weapon: "rifle" });
        expect([me.weapon, me.money]).toEqual(["rifle", money]);
        match.destroy();
    });

    it("进攻方在 B 点下包，40 秒后爆炸，进攻方赢这一回合", () => {
        const match = duel();
        runUntil(match, () => match.phase === "live", rules.buySeconds + 1);
        const plant = at(-1, 78, 30);
        // 走到下包点，站定后下包；防守方一直待在地面出生点，看不到地下
        runUntil(
            match,
            () => match.rounds.length > 0,
            rules.roundSeconds + rules.bombSeconds,
            () => {
                const attacker = match.agent("attacker");
                const near = attacker && Math.hypot(attacker.pos.x - plant.x, attacker.pos.z - plant.z) < 1;
                return new Map<string, Intent>([["attacker", near ? { move: null, plant: true } : { move: plant }]]);
            }
        );
        expect(match.rounds[0]).toMatchObject({ round: 1, side: "attack", reason: "exploded", planted: "B" });
        expect(match.events.some(e => e.type === "round-end")).toBe(true);
        match.destroy();
    });

    it("防守方的快照里看不到藏起来的进攻方，也不知道炸弹在谁身上", () => {
        const match = duel();
        runUntil(match, () => match.phase === "live", rules.buySeconds + 1);
        const forDefender = match.snapshot(1);
        expect(forDefender.agents.map(a => a.id)).toEqual(["defender"]);
        expect(forDefender.bomb).toEqual({ state: "unknown" });
        const forAttacker = match.snapshot(0);
        expect(forAttacker.bomb).toEqual({ state: "carried", carrier: "attacker" });
        expect(forAttacker.agents.find(a => a.id === "attacker")?.money).toBeTypeOf("number");
        match.destroy();
    });
});

describe("武器", () => {
    it("狙击枪看得最远、视野最窄、子弹最慢；射程不超过视野", () => {
        const all = Object.values(weapons);
        expect(Math.max(...all.map(w => w.sight))).toBe(weapons.sniper.sight);
        expect(Math.min(...all.map(w => w.fovHalf))).toBe(weapons.sniper.fovHalf);
        expect(Math.min(...all.map(w => w.bulletSpeed))).toBe(weapons.sniper.bulletSpeed);
        for (const w of all) expect(w.range).toBeLessThanOrEqual(w.sight);
    });
});

describe("子弹", () => {
    // 货场里东西相隔 20 米，中间没有遮挡：进攻方拿手枪一直打，防守方不还手
    const shooterAt = at(0, 40, 93);
    const targetAt = at(0, 60, 93);

    /** 两人就位后开打 seconds 秒（或者防守方被打死）；target 给出防守方每帧往哪走。返回开枪和打中的记录。 */
    function standoff(seed: number, target: (tick: number) => Vec3 | null, seconds = 4) {
        const match = duel(seed);
        runUntil(match, () => match.phase === "live", rules.buySeconds + 1);
        const attacker = () => match.agent("attacker"),
            defender = () => match.agent("defender");
        runUntil(
            match,
            () => {
                const a = attacker(),
                    d = defender();
                return a !== undefined && d !== undefined && standing(a.pos, shooterAt) && standing(d.pos, targetAt);
            },
            60,
            () =>
                new Map<string, Intent>([
                    ["attacker", { move: shooterAt, look: targetAt }],
                    ["defender", { move: targetAt }]
                ])
        );
        const shots = new Map<number, number>();
        const hits: { bullet: number; flight: number }[] = [];
        const start = match.tick;
        runUntil(
            match,
            () => {
                for (const e of match.events) {
                    if (e.type === "shot") shots.set(e.bullet, match.tick);
                    if (e.type === "impact" && e.victim === "defender") {
                        hits.push({ bullet: e.bullet, flight: match.tick - (shots.get(e.bullet) ?? match.tick) });
                    }
                }
                return !defender()?.alive;
            },
            seconds,
            () =>
                new Map<string, Intent>([
                    ["attacker", { move: null, shoot: "defender" }],
                    ["defender", { move: target(match.tick - start) }]
                ])
        );
        match.destroy();
        return { shots: shots.size, hits };
    }

    it("子弹要飞一会儿才到：20 米外的手枪子弹大约 0.3 秒后打中站着不动的人", () => {
        const { shots, hits } = standoff(1, () => null);
        expect(shots).toBeGreaterThan(0);
        expect(hits.length).toBeGreaterThan(0);
        for (const h of hits)
            expect(h.flight).toBeGreaterThanOrEqual(Math.floor((19 / weapons.pistol.bulletSpeed) * tickRate));
    });

    it("来回横移能躲开一部分子弹，站着不动的人更容易被打中", () => {
        const north = at(0, 60, 91.5),
            south = at(0, 60, 94.5);
        // 每 0.3 秒换一次方向
        const jiggle = (tick: number) => (Math.floor(tick / 9) % 2 === 0 ? north : south);
        let still = { shots: 0, hits: 0 },
            moving = { shots: 0, hits: 0 };
        for (let seed = 1; seed <= 12; seed++) {
            const a = standoff(seed, () => null, 3),
                b = standoff(seed, jiggle, 3);
            still = { shots: still.shots + a.shots, hits: still.hits + a.hits.length };
            moving = { shots: moving.shots + b.shots, hits: moving.hits + b.hits.length };
        }
        expect(moving.hits / moving.shots).toBeLessThan((still.hits / still.shots) * 0.8);
    });
});
