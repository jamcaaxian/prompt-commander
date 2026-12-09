import { levelHeight, researchFacility } from "@pc/maps";
import { serverMessage, type PlanRequest, type PlanResponse, type ServerMessage, type TeamId } from "@pc/protocol";
import { describe, expect, it } from "vitest";
import { idleSeconds, Room, type Planner, type Viewer } from "../src/room";

/** 观战用的机器人对打：开始计时（不开定时器），接上一个看全部的连接。 */
async function room(seed: number, speed = 1) {
    const messages: ServerMessage[] = [];
    let done = 0;
    const r = await Room.create({ seed, speed, onDone: () => done++ });
    r.start(0, false);
    r.attach({ team: null, agent: null, send: m => messages.push(m) });
    return { room: r, messages, doneCount: () => done };
}

const viewer = (team: TeamId | null, agent: string | null) => {
    const messages: ServerMessage[] = [];
    const v: Viewer = { team, agent, send: m => messages.push(m) };
    return { v, messages };
};

const snapshots = (messages: ServerMessage[]) => messages.flatMap(m => (m.type === "snapshot" ? [m] : []));

describe("机器人对打房间", () => {
    it("先发开局，然后每秒 20 张快照，模拟每秒 30 帧", async () => {
        const { room: r, messages } = await room(3);
        expect(messages[0]).toMatchObject({ type: "match-start", map: "research-facility", seed: 3, tickRate: 30 });
        for (let t = 0; t <= 2000; t += 10) r.advance(t);
        const shots = snapshots(messages);
        // 开局那一张加上 2 秒 40 张
        expect(shots).toHaveLength(41);
        expect(shots.at(-1)?.snapshot.tick).toBe(60);
        for (const m of messages) expect(serverMessage.safeParse(m).success).toBe(true);
        r.stop();
    });

    it("快进 4 倍时模拟快 4 倍，快照还是每秒 20 张", async () => {
        const { room: r, messages } = await room(3, 4);
        for (let t = 0; t <= 1000; t += 10) r.advance(t);
        const shots = snapshots(messages);
        expect(shots).toHaveLength(21);
        expect(shots.at(-1)?.snapshot.tick).toBe(120);
        r.stop();
    });

    it("一直推进到整局结束：最后一张快照是 done，带着整局结束的事件，房间自己停下", async () => {
        const { room: r, messages, doneCount } = await room(5, 4);
        for (let t = 0; !r.done && t < 3_600_000; t += 250) r.advance(t);
        expect(r.done).toBe(true);
        expect(doneCount()).toBe(1);
        const last = snapshots(messages).at(-1);
        expect(last?.snapshot.phase).toBe("done");
        expect(snapshots(messages).some(s => s.events.some(e => e.type === "match-end"))).toBe(true);
        expect(Math.max(...(last?.snapshot.score ?? [0]))).toBe(7);
    });
});

describe("玩的对局", () => {
    it("玩家接管一名队员：开局带房间号和你是谁，快照只有本队知道的，指令让队员走过去", async () => {
        const r = await Room.create({ seed: 9, code: "ABCD" });
        r.start(0, false);
        const agent = r.seat("u1", "Rook", 0);
        expect(agent).not.toBeNull();
        if (!agent) return;
        const { v, messages } = viewer(0, agent);
        r.attach(v);
        expect(messages[0]).toMatchObject({ type: "match-start", room: "ABCD", you: agent, team: 0 });
        const start = messages[0];
        if (start?.type !== "match-start") return;
        expect(start.roster.find(a => a.id === agent)).toMatchObject({ name: "Rook", human: true });

        // 购买阶段过完，让队员去管廊
        let t = 0;
        for (; t <= 16_000; t += 50) r.advance(t);
        const to = { x: 58, y: levelHeight(researchFacility, 0), z: 80 };
        expect(r.order(agent, to)).toBeNull();
        r.advance((t += 50));
        const last = () => messages.flatMap(m => (m.type === "snapshot" ? [m] : [])).at(-1);
        expect(last()?.you?.order).toMatchObject({ place: "管廊", arrived: false });
        expect(last()?.you?.order?.path.length).toBeGreaterThanOrEqual(2);
        for (const end = t + 8000; t <= end; t += 50) r.advance(t);
        expect(last()?.you?.order?.arrived).toBe(true);
        const me = last()?.snapshot.agents.find(a => a.id === agent);
        expect(Math.hypot((me?.x ?? 0) - to.x, (me?.z ?? 0) - to.z)).toBeLessThan(1.5);
        // 看不见的敌人不发
        for (const m of messages) {
            if (m.type !== "snapshot") continue;
            expect(m.snapshot.agents.every(a => a.team === 0 || a.seen || !a.alive)).toBe(true);
            expect(serverMessage.safeParse(m).success).toBe(true);
        }
        r.stop();
    });

    it("去不了的点不接；一队 5 个位子，同一个玩家回来还是原来那名", async () => {
        const r = await Room.create({ seed: 9, code: "ABCD" });
        const first = r.seat("u1", "Rook", 1);
        if (!first) throw new Error("没有位子");
        expect(r.order(first, { x: -40, y: 0, z: -40 })).toBe("unreachable");
        for (let i = 2; i <= 5; i++) expect(r.seat(`u${i}`, `P${i}`, 1)).not.toBeNull();
        expect(r.seat("u6", "P6", 1)).toBeNull();
        expect(r.seat("u1", "Rook", 0)).toBe(first);
        expect(r.teamOf(first)).toBe(1);
        r.stop();
    });

    it("人都走了，等一阵子没人回来就停下", async () => {
        let done = 0;
        const r = await Room.create({ seed: 9, code: "ABCD", onDone: () => done++ });
        r.start(0, false);
        const agent = r.seat("u1", "Rook", 0);
        const { v } = viewer(0, agent);
        r.attach(v);
        r.advance(1000);
        r.detach(v, 1000);
        r.advance(1000 + (idleSeconds - 1) * 1000);
        expect(r.done).toBe(false);
        r.advance(1000 + (idleSeconds + 1) * 1000);
        expect(r.done).toBe(true);
        expect(done).toBe(1);
    });
});

/** 开一局、接管 team 0 的一名队员、本队和对方各接一个连接，把购买阶段过完。 */
async function playing(planner?: Planner) {
    const r = await Room.create({ seed: 9, code: "ABCD", planner });
    r.start(0, false);
    const agent = r.seat("u1", "Rook", 0);
    if (!agent) throw new Error("没有位子");
    const mine = viewer(0, agent);
    const theirs = viewer(1, null);
    r.attach(mine.v);
    r.attach(theirs.v);
    let t = 0;
    for (; t <= 16_000; t += 50) r.advance(t);
    const run = (ms: number) => {
        for (const end = t + ms; t < end;) r.advance((t += 50));
    };
    const last = () => snapshots(mine.messages).at(-1);
    return { r, agent, mine, theirs, run, last, now: () => t };
}

const eventsOf = (messages: ServerMessage[]) => snapshots(messages).flatMap(s => s.events);
const unanswered: (r: PlanResponse) => void = () => {};

describe("指挥", () => {
    it("打字指令交给智能体：等回话时显示在想，回来以后照计划走，回话只有本队看得见", async () => {
        const requests: PlanRequest[] = [];
        let answer: (r: PlanResponse) => void = unanswered;
        const planner: Planner = req => {
            requests.push(req);
            return new Promise(resolve => (answer = resolve));
        };
        const { r, agent, mine, theirs, run, last, now } = await playing(planner);
        const pending = r.say(agent, "u1", "去 B 点守着", now());
        run(100);
        expect(last()?.you?.thinking).toBe(true);
        expect(requests[0]).toMatchObject({ userId: "u1", room: "ABCD", text: "去 B 点守着", previous: null });
        expect(requests[0]?.match).toMatch(/^[0-9a-f-]{36}$/);
        expect(requests[0]?.context.places).toContain("B点");
        expect(requests[0]?.context.me.name).toBe("Rook");
        answer({ plan: { say: "收到，去 B 点", steps: [{ do: "go", to: "B点" }, { do: "hold" }] } });
        expect(await pending).toBeNull();
        run(100);
        expect(last()?.you?.thinking).toBe(false);
        expect(last()?.you?.plan).toMatchObject({
            say: "收到，去 B 点",
            source: "text",
            index: 0,
            steps: ["前往 B点", "原地守住"]
        });
        expect(last()?.you?.order?.place).toBe("B点");
        expect(eventsOf(mine.messages)).toContainEqual({ type: "said", agent, text: "收到，去 B 点" });
        expect(eventsOf(theirs.messages).some(e => e.type === "said")).toBe(false);
        r.stop();
    });

    it("1.5 秒内只接一条；没有智能体时回 model_not_configured；智能体出错原样回", async () => {
        const { r, agent, now } = await playing(async () => ({ error: "model_failed" }));
        expect(await r.say(agent, "u1", "去 A", now())).toBe("model_failed");
        expect(await r.say(agent, "u1", "去 A", now() + 500)).toBe("too_fast");
        r.stop();
        const bare = await playing();
        expect(await bare.r.say(bare.agent, "u1", "去 A", bare.now())).toBe("model_not_configured");
        bare.r.stop();
    });

    it("步骤一步也对不上地图时回 unknown_place，队员不回话也不换计划；别名（中路）能对上", async () => {
        let to = "火星";
        const { r, agent, mine, run, last, now } = await playing(async () => ({
            plan: { say: "好，这就去", steps: [{ do: "go", to }] }
        }));
        const before = last()?.you?.plan ?? null;
        expect(await r.say(agent, "u1", "去火星看看", now())).toBe("unknown_place");
        run(100);
        expect(last()?.you?.plan ?? null).toEqual(before);
        expect(eventsOf(mine.messages).some(e => e.type === "said")).toBe(false);
        to = "中路";
        expect(await r.say(agent, "u1", "去中路看看", now() + 2000)).toBeNull();
        run(100);
        expect(last()?.you?.plan?.steps).toEqual(["前往 中庭"]);
        r.stop();
    });

    it("战术按钮不经过大模型；标点全队看得见、对方看不见；画的路线一段一段走", async () => {
        const { r, agent, mine, theirs, run, last } = await playing();
        r.tactic(agent, "go-a");
        run(100);
        expect(last()?.you?.plan).toMatchObject({ say: "去 A 点", source: "tactic" });
        expect(eventsOf(mine.messages)).toContainEqual({ type: "said", agent, text: "去 A 点" });

        const floor = levelHeight(researchFacility, 0);
        r.mark(agent, { x: 58, y: floor, z: 80 });
        run(100);
        expect(eventsOf(mine.messages).find(e => e.type === "mark")).toMatchObject({ by: agent, place: "管廊" });
        expect(eventsOf(theirs.messages).some(e => e.type === "mark")).toBe(false);

        expect(
            r.route(agent, [
                { x: 58, y: floor, z: 80 },
                { x: -40, y: 0, z: -40 }
            ])
        ).toBeNull();
        run(100);
        expect(last()?.you?.plan).toMatchObject({ source: "route", steps: ["前往 管廊", "守在 管廊"] });
        expect(
            r.route(agent, [
                { x: -40, y: 0, z: -40 },
                { x: -41, y: 0, z: -41 }
            ])
        ).toBe("unreachable");
        r.stop();
    });
});
