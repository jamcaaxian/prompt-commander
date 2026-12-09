import { createHash, randomInt } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { hostname } from "node:os";
import {
    clientMessage,
    playTicket,
    roomCodeAlphabet,
    type ClientMessage,
    type PlayErrorCode,
    type PlayTicket,
    type ServerMessage,
    type TeamId
} from "@pc/protocol";
import type { Redis } from "ioredis";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { Room, type Planner, type Viewer } from "./room";

// 关闭码：4000 段留给应用自己用
export const closeCodes = { badTicket: 4401, badMessage: 4400 } as const;

export type MatchOptions = {
    redis: Redis;
    version: string;
    /** 同时最多跑几局（玩的对局加上每个观战的人一局） */
    maxRooms?: number;
    /** 打字指令交给智能体服务翻译成计划；没有时打字指令回 model_not_configured */
    planner?: Planner;
};

const send = (ws: WebSocket, message: ServerMessage) => ws.send(JSON.stringify(message));

/** 文本帧转字符串后按 JSON 读；读不出来返回 undefined。 */
export function readJson(data: RawData): unknown {
    const buffer =
        Array.isArray(data) ? Buffer.concat(data)
        : data instanceof ArrayBuffer ? Buffer.from(data)
        : data;
    try {
        return JSON.parse(buffer.toString("utf8"));
    } catch {
        return undefined;
    }
}

/** 随机一个房间号；跟正在用的撞了就再来。 */
function newCode(used: ReadonlyMap<string, Room>): string {
    for (;;) {
        const code = Array.from({ length: 4 }, () => roomCodeAlphabet[randomInt(roomCodeAlphabet.length)]).join("");
        if (!used.has(code)) return code;
    }
}

/** 一个连接现在在哪一局：房间和他在房间里的身份。 */
type Seat = { room: Room; viewer: Viewer };

const viewerOf = (ws: WebSocket, team: TeamId | null, agent: string | null): Viewer => ({
    team,
    agent,
    send: message => {
        if (ws.readyState === ws.OPEN) send(ws, message);
    }
});

export function createMatchServer({ redis, version, maxRooms = 16, planner }: MatchOptions) {
    const id = hostname();
    /** 玩的对局，按房间号找 */
    const games = new Map<string, Room>();
    /** 观战用的机器人对打，一个连接一局 */
    const shows = new Set<Room>();
    const seats = new Map<WebSocket, Seat>();
    const roomCount = () => games.size + shows.size;

    const http = createServer((req, res) => {
        if (req.url === "/healthz") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
                JSON.stringify({
                    ok: true,
                    service: "match",
                    version,
                    server: id,
                    players: wss.clients.size,
                    rooms: roomCount()
                })
            );
            return;
        }
        res.writeHead(404).end();
    });

    const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });

    // 票据只能用一次：GETDEL 取出即删
    const redeem = async (req: IncomingMessage): Promise<PlayTicket | null> => {
        const url = new URL(req.url ?? "/", "http://match");
        const ticket = url.searchParams.get("ticket");
        if (url.pathname !== "/play" || !ticket) return null;
        const raw = await redis.getdel(`ticket:${createHash("sha256").update(ticket).digest("hex")}`);
        if (!raw) return null;
        try {
            const parsed = playTicket.safeParse(JSON.parse(raw));
            return parsed.success ? parsed.data : null;
        } catch {
            return null;
        }
    };

    http.on("upgrade", (req, socket, head) => {
        redeem(req).then(
            player =>
                wss.handleUpgrade(req, socket, head, ws => {
                    if (!player) return ws.close(closeCodes.badTicket, "bad ticket");
                    onPlayer(ws, player);
                }),
            () => socket.destroy()
        );
    });

    /** 离开现在这一局：观战的对局直接停；玩的对局里队员交还给机器人，没人了等一阵子自己停。 */
    const leave = (ws: WebSocket) => {
        const seat = seats.get(ws);
        if (!seat) return;
        seats.delete(ws);
        seat.room.detach(seat.viewer);
        if (shows.delete(seat.room)) seat.room.stop();
    };

    // 观战：每个观战的人开一局自己的机器人对打。上一局还在跑就先停掉
    async function watch(ws: WebSocket, speed: number) {
        leave(ws);
        if (roomCount() >= maxRooms) return send(ws, { type: "error", code: "rooms_full" });
        const room = await Room.create({ seed: randomInt(2 ** 31), speed, onDone: () => shows.delete(room) });
        // 等烘焙导航网格的时候人可能已经走了，或者又点了一次
        if (ws.readyState !== ws.OPEN || seats.has(ws)) return room.stop();
        shows.add(room);
        const viewer = viewerOf(ws, null, null);
        seats.set(ws, { room, viewer });
        room.start();
        room.attach(viewer);
    }

    // 开一局来玩：你在 0 队，其余是机器人
    async function create(ws: WebSocket, player: PlayTicket) {
        leave(ws);
        if (roomCount() >= maxRooms) return send(ws, { type: "error", code: "rooms_full" });
        const code = newCode(games);
        const room = await Room.create({ seed: randomInt(2 ** 31), code, planner, onDone: () => games.delete(code) });
        if (ws.readyState !== ws.OPEN || seats.has(ws) || games.has(code)) return room.stop();
        games.set(code, room);
        room.start();
        join(ws, player, room, 0);
    }

    function join(ws: WebSocket, player: PlayTicket, room: Room | undefined, team: TeamId) {
        if (!room || room.done) return send(ws, { type: "error", code: "room_not_found" });
        const agent = room.seat(player.userId, player.nickname, team);
        if (!agent) return send(ws, { type: "error", code: "team_full" });
        leave(ws);
        const viewer = viewerOf(ws, room.teamOf(agent), agent);
        seats.set(ws, { room, viewer });
        room.attach(viewer);
    }

    /** 对局里的操作：只对自己指挥的队员有效。 */
    type Act = Extract<ClientMessage, { type: "order" | "release" | "buy" | "say" | "tactic" | "mark" | "route" }>;

    function act(ws: WebSocket, player: PlayTicket, message: Act) {
        const seat = seats.get(ws);
        const agent = seat?.viewer.agent;
        if (!seat || !agent) return;
        const fail = (code: PlayErrorCode | null) => {
            if (code) send(ws, { type: "error", code });
        };
        const room = seat.room;
        switch (message.type) {
            case "order":
                return fail(room.order(agent, { x: message.x, y: message.y, z: message.z }));
            case "release":
                return room.release(agent);
            case "buy":
                return room.buy(agent, { weapon: message.weapon, armor: message.armor, kit: message.kit });
            case "say":
                return void room.say(agent, player.userId, message.text).then(fail);
            case "tactic":
                return room.tactic(agent, message.id);
            case "mark":
                return room.mark(agent, { x: message.x, y: message.y, z: message.z });
            case "route":
                return fail(room.route(agent, message.points));
        }
    }

    function onPlayer(ws: WebSocket, player: PlayTicket) {
        send(ws, { type: "welcome", nickname: player.nickname, server: id, version });
        ws.on("message", (data, isBinary) => {
            const parsed = isBinary ? null : clientMessage.safeParse(readJson(data));
            if (!parsed?.success) return ws.close(closeCodes.badMessage, "bad message");
            const message = parsed.data;
            switch (message.type) {
                case "ping":
                    return send(ws, { type: "pong", t: message.t });
                case "watch":
                    return void watch(ws, message.speed ?? 1);
                case "create":
                    return void create(ws, player);
                case "join":
                    return join(ws, player, games.get(message.room), message.team);
                case "order":
                case "release":
                case "buy":
                case "say":
                case "tactic":
                case "mark":
                case "route":
                    return act(ws, player, message);
                case "stop":
                    return leave(ws);
            }
        });
        ws.on("close", () => leave(ws));
    }

    return {
        http,
        close: () =>
            new Promise<void>(resolve => {
                for (const room of [...games.values(), ...shows]) room.stop();
                games.clear();
                shows.clear();
                seats.clear();
                for (const ws of wss.clients) ws.close(1001, "server shutting down");
                wss.close();
                http.close(() => resolve());
            })
    };
}
