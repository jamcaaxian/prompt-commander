import { createHash } from "node:crypto";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serverMessage } from "@pc/protocol";
import { WebSocket } from "ws";
import { closeCodes, createMatchServer, readJson } from "../src/server";

const typeOf = (m: unknown) => serverMessage.safeParse(m).data?.type;

let container: StartedRedisContainer;
let redis: Redis;
let server: ReturnType<typeof createMatchServer>;
let base: string;

beforeAll(async () => {
    container = await new RedisContainer("public.ecr.aws/docker/library/redis:8-alpine").start();
    redis = new Redis(container.getConnectionUrl());
    server = createMatchServer({ redis, version: "test" });
    await new Promise<void>(resolve => server.http.listen(0, resolve));
    const address = server.http.address();
    if (typeof address !== "object" || !address) throw new Error("对局服务没有监听端口");
    base = `127.0.0.1:${address.port}`;
});

afterAll(async () => {
    await server.close();
    redis.disconnect();
    await container.stop();
});

async function putTicket(ticket: string, userId = "u1", nickname = "Rook") {
    const hash = createHash("sha256").update(ticket).digest("hex");
    await redis.set(
        `ticket:${hash}`,
        JSON.stringify({ userId, nickname, avatar: { face: "visor", color: "#ffb547" } }),
        "EX",
        30
    );
}

/** 连上去，收集服务端发来的消息，直到连接关闭或收到 n 条。 */
function connect(ticket: string) {
    const ws = new WebSocket(`ws://${base}/play?ticket=${ticket}`);
    const messages: unknown[] = [];
    const closed = new Promise<number>(resolve => ws.on("close", code => resolve(code)));
    const next = () => new Promise<unknown>(resolve => ws.once("message", data => resolve(readJson(data))));
    ws.on("message", data => messages.push(readJson(data)));
    return { ws, messages, closed, next };
}

describe("对局服务握手", () => {
    it("健康检查报出版本和在线人数", async () => {
        const res = await fetch(`http://${base}/healthz`);
        expect(await res.json()).toMatchObject({ ok: true, service: "match", version: "test", players: 0 });
    });

    it("凭票据进入，收到欢迎；ping 有 pong", async () => {
        await putTicket("good");
        const c = connect("good");
        expect(await c.next()).toMatchObject({ type: "welcome", nickname: "Rook", version: "test" });
        c.ws.send(JSON.stringify({ type: "ping", t: 42 }));
        expect(await c.next()).toEqual({ type: "pong", t: 42 });
        c.ws.close();
    });

    it("票据只能用一次，假票据直接断开", async () => {
        await putTicket("once");
        const first = connect("once");
        await first.next();
        first.ws.close();
        expect(await connect("once").closed).toBe(closeCodes.badTicket);
        expect(await connect("forged").closed).toBe(closeCodes.badTicket);
    });

    it("要看机器人对打：先收到开局，再收到快照；断开以后房间就停了", async () => {
        await putTicket("watcher");
        const c = connect("watcher");
        await c.next();
        c.ws.send(JSON.stringify({ type: "watch" }));
        expect(await c.next()).toMatchObject({ type: "match-start", map: "research-facility", tickRate: 30 });
        expect(await c.next()).toMatchObject({ type: "snapshot", snapshot: { phase: "buy" } });
        const health = await (await fetch(`http://${base}/healthz`)).json();
        expect(health).toMatchObject({ players: 1, rooms: 1 });
        c.ws.close();
        await c.closed;
        await expect
            .poll(async () => JSON.stringify(await (await fetch(`http://${base}/healthz`)).json()))
            .toContain('"rooms":0');
    });

    it("开一局拿到房间号；好友凭房间号进另一队，两边都看到新名单；房间号不对就报错", async () => {
        await putTicket("host", "u1", "Rook");
        const host = connect("host");
        await host.next();
        host.ws.send(JSON.stringify({ type: "create" }));
        const start = serverMessage.parse(await host.next());
        if (start.type !== "match-start" || start.room === null) throw new Error("没有收到带房间号的开局消息");
        expect(start.team).toBe(0);
        expect(start.room).toMatch(/^[A-HJ-NP-Z2-9]{4}$/);

        await putTicket("friend", "u2", "Kite");
        const friend = connect("friend");
        await friend.next();
        friend.ws.send(JSON.stringify({ type: "join", room: "ZZZZ", team: 1 }));
        expect(await friend.next()).toEqual({ type: "error", code: "room_not_found" });
        friend.ws.send(JSON.stringify({ type: "join", room: start.room, team: 1 }));
        await expect
            .poll(() => friend.messages.find(m => typeOf(m) === "match-start"))
            .toMatchObject({ room: start.room, team: 1 });
        await expect
            .poll(() => host.messages.find(m => typeOf(m) === "roster"))
            .toMatchObject({
                roster: expect.arrayContaining([expect.objectContaining({ name: "Kite", team: 1, human: true })])
            });
        host.ws.close();
        friend.ws.close();
        await Promise.all([host.closed, friend.closed]);
    });

    it("发来看不懂的消息就断开", async () => {
        await putTicket("noisy");
        const c = connect("noisy");
        await c.next();
        c.ws.send("not json");
        expect(await c.closed).toBe(closeCodes.badMessage);
    });
});
