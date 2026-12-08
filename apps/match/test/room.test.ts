import { serverMessage, type ServerMessage } from "@pc/protocol";
import { describe, expect, it } from "vitest";
import { BotRoom } from "../src/room";

async function room(seed: number, speed = 1) {
    const messages: ServerMessage[] = [];
    let done = 0;
    const r = await BotRoom.create({ seed, speed, send: m => messages.push(m), onDone: () => done++ });
    return { room: r, messages, doneCount: () => done };
}

const snapshots = (messages: ServerMessage[]) => messages.flatMap(m => (m.type === "snapshot" ? [m] : []));

describe("机器人对打房间", () => {
    it("先发开局，然后每秒 20 张快照，模拟每秒 30 帧", async () => {
        const { room: r, messages } = await room(3);
        r.start(0, false);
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
        r.start(0, false);
        for (let t = 0; t <= 1000; t += 10) r.advance(t);
        const shots = snapshots(messages);
        expect(shots).toHaveLength(21);
        expect(shots.at(-1)?.snapshot.tick).toBe(120);
        r.stop();
    });

    it("一直推进到整局结束：最后一张快照是 done，带着整局结束的事件，房间自己停下", async () => {
        const { room: r, messages, doneCount } = await room(5, 4);
        r.start(0, false);
        for (let t = 0; !r.done && t < 3_600_000; t += 250) r.advance(t);
        expect(r.done).toBe(true);
        expect(doneCount()).toBe(1);
        const last = snapshots(messages).at(-1);
        expect(last?.snapshot.phase).toBe("done");
        expect(snapshots(messages).some(s => s.events.some(e => e.type === "match-end"))).toBe(true);
        expect(Math.max(...(last?.snapshot.score ?? [0]))).toBe(7);
    });
});
