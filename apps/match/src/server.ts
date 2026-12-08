import { createHash, randomInt } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { hostname } from "node:os";
import { clientMessage, playTicket, type PlayTicket, type ServerMessage } from "@pc/protocol";
import type { Redis } from "ioredis";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { BotRoom } from "./room";

// 关闭码：4000 段留给应用自己用
export const closeCodes = { badTicket: 4401, badMessage: 4400 } as const;

export type MatchOptions = {
    redis: Redis;
    version: string;
    /** 同时最多跑几局（每个观战的人一局） */
    maxRooms?: number;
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

export function createMatchServer({ redis, version, maxRooms = 16 }: MatchOptions) {
    const id = hostname();
    const rooms = new Map<WebSocket, BotRoom>();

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
                    rooms: rooms.size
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

    const leave = (ws: WebSocket) => {
        rooms.get(ws)?.stop();
        rooms.delete(ws);
    };

    // 第 2 步：每个观战的人开一局自己的机器人对打。上一局还在跑就先停掉
    async function watch(ws: WebSocket, speed: number) {
        leave(ws);
        if (rooms.size >= maxRooms) return send(ws, { type: "error", code: "rooms_full" });
        const room = await BotRoom.create({
            seed: randomInt(2 ** 31),
            speed,
            send: message => {
                if (ws.readyState === ws.OPEN) send(ws, message);
            },
            onDone: () => {
                if (rooms.get(ws) === room) rooms.delete(ws);
            }
        });
        // 等烘焙导航网格的时候人可能已经走了，或者又点了一次
        if (ws.readyState !== ws.OPEN || rooms.has(ws)) return room.stop();
        rooms.set(ws, room);
        room.start();
    }

    function onPlayer(ws: WebSocket, player: PlayTicket) {
        send(ws, { type: "welcome", nickname: player.nickname, server: id, version });
        ws.on("message", (data, isBinary) => {
            const parsed = isBinary ? null : clientMessage.safeParse(readJson(data));
            if (!parsed?.success) return ws.close(closeCodes.badMessage, "bad message");
            const message = parsed.data;
            if (message.type === "ping") send(ws, { type: "pong", t: message.t });
            else if (message.type === "watch") void watch(ws, message.speed ?? 1);
            else leave(ws);
        });
        ws.on("close", () => leave(ws));
    }

    return {
        http,
        close: () =>
            new Promise<void>(resolve => {
                for (const room of rooms.values()) room.stop();
                rooms.clear();
                for (const ws of wss.clients) ws.close(1001, "server shutting down");
                wss.close();
                http.close(() => resolve());
            })
    };
}
