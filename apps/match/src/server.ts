import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { hostname } from "node:os";
import { clientMessage, playTicket, type PlayTicket, type ServerMessage } from "@pc/protocol";
import type { Redis } from "ioredis";
import { WebSocketServer, type RawData, type WebSocket } from "ws";

// 关闭码：4000 段留给应用自己用
export const closeCodes = { badTicket: 4401, badMessage: 4400 } as const;

export type MatchOptions = { redis: Redis; version: string };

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

export function createMatchServer({ redis, version }: MatchOptions) {
    const id = hostname();

    const http = createServer((req, res) => {
        if (req.url === "/healthz") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: true, service: "match", version, server: id, players: wss.clients.size }));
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

    function onPlayer(ws: WebSocket, player: PlayTicket) {
        send(ws, { type: "welcome", nickname: player.nickname, server: id, version });
        ws.on("message", (data, isBinary) => {
            const parsed = isBinary ? null : clientMessage.safeParse(readJson(data));
            if (!parsed?.success) return ws.close(closeCodes.badMessage, "bad message");
            if (parsed.data.type === "ping") send(ws, { type: "pong", t: parsed.data.t });
        });
    }

    return {
        http,
        close: () =>
            new Promise<void>(resolve => {
                for (const ws of wss.clients) ws.close(1001, "server shutting down");
                wss.close();
                http.close(() => resolve());
            })
    };
}
