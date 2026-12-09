import { researchFacility } from "@pc/maps";
import { flatDistance, loadNav } from "@pc/nav";
import { Match, type Intent } from "@pc/sim";
import { describe, expect, it } from "vitest";
import { botRoster, Bots, Pings, Places, Players, resolvePlan, tacticPlan } from "../src";

async function setup(seed: number) {
    const nav = await loadNav(researchFacility);
    const match = new Match({ map: researchFacility, nav, seed, agents: botRoster() });
    const bots = new Bots(match, seed ^ 0x5eed);
    const players = new Players(match);
    const pings = new Pings(match);
    const places = new Places(nav);
    let last = new Map<string, Intent>();
    const step = () => {
        const intents = bots.think();
        players.apply(intents);
        pings.apply(intents, id => players.has(id));
        last = intents;
        match.step(intents);
    };
    const until = (done: () => boolean, seconds: number) => {
        for (let i = 0; i < seconds * 30 && !done(); i++) step();
        return done();
    };
    return { match, players, pings, places, step, until, intents: () => last };
}

describe("地名", () => {
    it("按报点名找地点：不管空格大小写，包点能只说字母，说一部分也行", async () => {
        const { places } = await setup(1);
        expect(places.names()).toEqual(expect.arrayContaining(["A点", "B点", "管廊", "中庭"]));
        expect(places.find("b 点")?.name).toBe("B点");
        expect(places.find("A")?.name).toBe("A点");
        expect(places.find("去管廊那边")?.name).toBe("管廊");
        expect(places.find("火星")).toBeNull();
        // 别名：玩家常说的叫法指向已有的地点，但不列进给大模型的地名表
        expect(places.find("中路")?.name).toBe("中庭");
        expect(places.find("去中路看看有没有人")?.name).toBe("中庭");
        expect(places.names()).not.toContain("中路");
        expect(places.aliases()).toMatchObject({ 中路: "中庭", A包点: "A点" });
        const a = places.find("管廊");
        expect(a && places.callout(a.pos)).toBe("管廊");
    });
});

describe("计划", () => {
    it("大模型给的计划换成能执行的步骤，找不到的地名和队友跳过", async () => {
        const { match, places } = await setup(1);
        const me = match.agents[0];
        const mate = match.agents.find(a => a.team === me?.team && a.id !== me?.id);
        if (!me || !mate) throw new Error("没有队员");
        const steps = resolvePlan(match, places, me.id, {
            say: "收到",
            steps: [
                { do: "go", to: "火星" },
                { do: "go", to: "A小道", quiet: true },
                { do: "follow", who: "不存在的人" },
                { do: "follow", who: mate.name },
                { do: "hold", watch: "A点", seconds: 5 }
            ]
        });
        expect(steps.map(s => s.label)).toEqual(["静步前往 A小道", `跟着 ${mate.name}`, "原地守住，盯着 A点（5 秒）"]);
    });

    // 下包要 3 秒，这期间被打死是交火的事；这里只看计划把人带到包点、开始下包
    it("带着炸弹的进攻方按「下包」走到最近的包点开始下包", { timeout: 30_000 }, async () => {
        const { match, players, places, until } = await setup(4);
        until(() => match.phase === "live", 20);
        const carrier = match.agents.find(a => a.bomb);
        if (!carrier) throw new Error("没人带包");
        players.add(carrier.id);
        const result = tacticPlan(match, places, carrier.id, "plant");
        if (!("plan" in result)) throw new Error(result.say);
        players.follow(carrier.id, result.plan);
        until(() => carrier.action?.kind === "plant" || !carrier.alive, 90);
        expect(carrier.action?.kind).toBe("plant");
        expect(match.plantSite(carrier)).toBe("A");
    });

    it("跟队友：一直跟在 3 米左右", { timeout: 30_000 }, async () => {
        const { match, players, places, until } = await setup(5);
        until(() => match.phase === "live", 20);
        const me = match.agents.find(a => match.sideOf(a.team) === "defend");
        if (!me) throw new Error("没有防守方");
        players.add(me.id);
        const result = tacticPlan(match, places, me.id, "follow");
        if (!("plan" in result)) throw new Error(result.say);
        const step = result.plan.steps[0];
        const who = step?.kind === "follow" ? match.agent(step.who) : undefined;
        players.follow(me.id, result.plan);
        until(() => false, 8);
        if (!who?.alive || !me.alive) return;
        expect(flatDistance(me.pos, who.pos)).toBeLessThan(5);
    });
});

describe("标点", () => {
    it("附近同一层、没在开火的机器人队友看向标点，远处的和对方不管", async () => {
        const { match, pings, until, step, intents } = await setup(1);
        until(() => match.phase === "live", 20);
        const team = match.agents[0]?.team ?? 0;
        const near = match.agents.find(a => a.team === team);
        if (!near) throw new Error("没有队员");
        const at = { x: near.pos.x + 6, y: near.pos.y, z: near.pos.z };
        pings.add(team, at);
        step();
        expect(intents().get(near.id)?.look).toEqual(at);
        const enemyLooks = match.agents.filter(a => a.team !== team).map(a => intents().get(a.id)?.look);
        expect(enemyLooks).not.toContainEqual(at);
        // 4 秒以后不管了
        until(() => false, 4.2);
        expect(intents().get(near.id)?.look).not.toEqual(at);
    });
});
