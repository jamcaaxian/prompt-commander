import { levelHeight, researchFacility } from "@pc/maps";
import { serverMessage, type ServerMessage, type TeamId } from "@pc/protocol";
import { describe, expect, it } from "vitest";
import { idleSeconds, Room, type Viewer } from "../src/room";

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
