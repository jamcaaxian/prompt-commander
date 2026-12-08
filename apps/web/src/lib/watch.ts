import type { MatchEvent, MatchSnapshot, RosterEntry } from "@pc/protocol";
import { playErrorText } from "@pc/ui/lib/error-text";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { openPlaySocket, readServerMessage, sendMessage } from "./play";

export type Speed = 1 | 2 | 4;
export type Frame = { at: number; snapshot: MatchSnapshot };
export type Shot = { at: number; from: string; to: string; hit: boolean };
export type Kill = Extract<MatchEvent, { type: "kill" }> & { key: number };
export type RoundResult = Extract<MatchEvent, { type: "round-end" }>;

export type Watch =
    | { status: "connecting" }
    | { status: "offline"; reason: string }
    | {
          status: "watching";
          map: string;
          seed: number;
          speed: Speed;
          roster: RosterEntry[];
          snapshot: MatchSnapshot | null;
          kills: Kill[];
          rounds: RoundResult[];
      };

/** 画面每一帧读的数据，不走 React 状态：最近几张快照（用来插值）和最近的枪线。 */
export type Live = { frames: Frame[]; shots: Shot[] };

const keepKills = 8;
const keepShots = 300;

/**
 * 观战一局机器人对打（第 2 步的调试视图）。连上就开一局；restart 换个倍速从头再开。
 * 重连靠调用方换 key 重新挂载。
 */
export function useWatch(): { watch: Watch; live: RefObject<Live>; restart: (speed: Speed) => void } {
    const [watch, setWatch] = useState<Watch>({ status: "connecting" });
    const live = useRef<Live>({ frames: [], shots: [] });
    const socket = useRef<WebSocket | null>(null);
    const speed = useRef<Speed>(1);
    const killKey = useRef(0);

    useEffect(() => {
        let cancelled = false;
        const connect = async () => {
            let ws: WebSocket;
            try {
                ws = await openPlaySocket();
            } catch {
                if (!cancelled) setWatch({ status: "offline", reason: "拿不到进入票据" });
                return;
            }
            if (cancelled) return ws.close();
            socket.current = ws;
            ws.addEventListener("message", event => {
                const m = readServerMessage(event.data);
                if (!m) return;
                const now = performance.now();
                switch (m.type) {
                    case "welcome":
                        sendMessage(ws, { type: "watch", speed: speed.current });
                        break;
                    case "match-start":
                        live.current = { frames: [], shots: [] };
                        setWatch({
                            status: "watching",
                            map: m.map,
                            seed: m.seed,
                            speed: speed.current,
                            roster: m.roster,
                            snapshot: null,
                            kills: [],
                            rounds: []
                        });
                        break;
                    case "snapshot": {
                        const l = live.current;
                        l.frames = [...l.frames.slice(-2), { at: now, snapshot: m.snapshot }];
                        const shots = m.events.flatMap(e => (e.type === "shot" ? [{ ...e, at: now }] : []));
                        if (shots.length > 0) l.shots = [...l.shots, ...shots].slice(-keepShots);
                        const kills = m.events.flatMap(e =>
                            e.type === "kill" ? [{ ...e, key: killKey.current++ }] : []
                        );
                        const rounds = m.events.flatMap(e => (e.type === "round-end" ? [e] : []));
                        setWatch(prev =>
                            prev.status === "watching" ?
                                {
                                    ...prev,
                                    snapshot: m.snapshot,
                                    kills:
                                        kills.length > 0 ?
                                            [...kills.toReversed(), ...prev.kills].slice(0, keepKills)
                                        :   prev.kills,
                                    rounds: rounds.length > 0 ? [...prev.rounds, ...rounds] : prev.rounds
                                }
                            :   prev
                        );
                        break;
                    }
                    case "error":
                        setWatch({ status: "offline", reason: playErrorText(m.code) });
                        break;
                    default:
                        break;
                }
            });
            ws.addEventListener("close", event => {
                if (!cancelled) setWatch({ status: "offline", reason: event.reason || `连接断开（${event.code}）` });
            });
        };
        void connect();
        return () => {
            cancelled = true;
            socket.current?.close();
        };
    }, []);

    const restart = useCallback((next: Speed) => {
        speed.current = next;
        const ws = socket.current;
        if (ws?.readyState === WebSocket.OPEN) sendMessage(ws, { type: "watch", speed: next });
    }, []);

    return { watch, live, restart };
}
