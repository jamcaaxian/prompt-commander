import { sendJson, serverMessage, ticketView, type ClientMessage } from "@pc/protocol";
import { useEffect, useState } from "react";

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
            let ticket: string;
            try {
                ({ ticket } = await sendJson("POST", "/play/ticket", undefined, ticketView));
            } catch {
                if (!cancelled) setLink({ state: "offline", reason: "拿不到进入票据" });
                return;
            }
            if (cancelled) return;
            const scheme = location.protocol === "https:" ? "wss" : "ws";
            const socket = new WebSocket(`${scheme}://${location.host}/play?ticket=${encodeURIComponent(ticket)}`);
            ws = socket;
            const send = (m: ClientMessage) => socket.send(JSON.stringify(m));
            socket.addEventListener("message", event => {
                if (typeof event.data !== "string") return;
                const parsed = serverMessage.safeParse(JSON.parse(event.data));
                if (!parsed.success) return;
                const m = parsed.data;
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
