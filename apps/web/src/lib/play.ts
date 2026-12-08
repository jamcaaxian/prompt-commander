import { sendJson, serverMessage, ticketView, type ClientMessage, type ServerMessage } from "@pc/protocol";
import { useEffect, useState } from "react";

/** 用登录态换一张进入票据，连上对局服务。拿不到票据时抛错。 */
export async function openPlaySocket(): Promise<WebSocket> {
    const { ticket } = await sendJson("POST", "/play/ticket", undefined, ticketView);
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    return new WebSocket(`${scheme}://${location.host}/play?ticket=${encodeURIComponent(ticket)}`);
}

/** 读一条服务端消息：不是文本、不是 JSON 或者对不上 schema 都当没收到。 */
export function readServerMessage(data: unknown): ServerMessage | null {
    if (typeof data !== "string") return null;
    try {
        const parsed = serverMessage.safeParse(JSON.parse(data));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

export const sendMessage = (socket: WebSocket, message: ClientMessage) => socket.send(JSON.stringify(message));

export type Link =
    | { state: "connecting" }
    | { state: "online"; server: string; version: string; latency: number | null }
    | { state: "offline"; reason: string };

/**
 * 连上对局服务并每 2 秒测一次延迟。第 1 步只用来确认整条链路通；对局逻辑在第 2 步接进来。
 * 重连靠调用方换 key 重新挂载，所以这里只连一次。
 */
export function useMatchLink(): Link {
    const [link, setLink] = useState<Link>({ state: "connecting" });

    useEffect(() => {
        let ws: WebSocket | null = null;
        let timer: ReturnType<typeof setInterval> | undefined;
        let cancelled = false;

        const connect = async () => {
            let socket: WebSocket;
            try {
                socket = await openPlaySocket();
            } catch {
                if (!cancelled) setLink({ state: "offline", reason: "拿不到进入票据" });
                return;
            }
            if (cancelled) return socket.close();
            ws = socket;
            const send = (m: ClientMessage) => sendMessage(socket, m);
            socket.addEventListener("message", event => {
                const m = readServerMessage(event.data);
                if (!m) return;
                if (m.type === "welcome") {
                    setLink({ state: "online", server: m.server, version: m.version, latency: null });
                    send({ type: "ping", t: performance.now() });
                    timer = setInterval(() => send({ type: "ping", t: performance.now() }), 2000);
                } else if (m.type === "pong") {
                    const latency = Math.round(performance.now() - m.t);
                    setLink(prev => (prev.state === "online" ? { ...prev, latency } : prev));
                }
            });
            socket.addEventListener("close", event => {
                clearInterval(timer);
                if (!cancelled) setLink({ state: "offline", reason: event.reason || `连接断开（${event.code}）` });
            });
        };
        void connect();

        return () => {
            cancelled = true;
            clearInterval(timer);
            ws?.close();
        };
    }, []);

    return link;
}
