import { researchFacility as map } from "@pc/maps";
import { loadNav, type Vec3 } from "@pc/nav";
import { describe, expect, it } from "vitest";
import { hitChance, Match, Rng, rules, tickRate, weapons, type Intent } from "../src";

const nav = await loadNav(map);
const at = (level: number, x: number, y: number): Vec3 => nav.at(level, [x, y]);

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

describe("命中率", () => {
    it("越远越低，跑动和躲在矮掩体后面更低，始终在合理范围里", () => {
        const rifle = weapons.rifle;
        expect(hitChance(rifle, 5, false, false)).toBeGreaterThan(hitChance(rifle, 40, false, false));
        expect(hitChance(rifle, 10, true, false)).toBeLessThan(hitChance(rifle, 10, false, false));
        expect(hitChance(rifle, 10, false, true)).toBeLessThan(hitChance(rifle, 10, false, false));
        for (const weapon of Object.values(weapons)) {
            for (const d of [0, 20, 200]) {
                const p = hitChance(weapon, d, true, true);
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
