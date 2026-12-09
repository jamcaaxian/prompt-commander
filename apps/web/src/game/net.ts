// 跟对局服务的连接：模拟在服务器上跑，这里只收快照和事件、发指令（点地面、战术、打字、标点、路线）和购买。
// 画面在最近两张快照之间插值（快照每秒 20 张）。
import {
    snapshotRate,
    type MatchEvent,
    type MatchSnapshot,
    type OrderView,
    type PlanView,
    type PlayErrorCode,
    type RosterEntry,
    type TacticId,
    type TeamId
} from "@pc/protocol";
import { tickRate, type WeaponId } from "@pc/sim/rules";
import { openPlaySocket, readServerMessage, sendMessage } from "../lib/play";

export type Buy = { weapon?: WeaponId; armor?: boolean; kit?: boolean };

/** 进哪一局：开一局新的，或者凭房间号进好友的。 */
export type Entry = { kind: "create" } | { kind: "join"; room: string; team: TeamId };

export type NetCallbacks = {
    /** 服务端报的错（去不了的点、房间号不对……） */
    error: (code: PlayErrorCode) => void;
    /** 连接断了 */
    closed: (reason: string) => void;
};

const interval = 1 / snapshotRate;

export class NetMatch {
    readonly map: string;
    readonly room: string;
    /** 你指挥的队员和你的队伍 */
    readonly you: string;
    readonly team: TeamId;
    roster: RosterEntry[];
    prev: MatchSnapshot;
    curr: MatchSnapshot;
    /** 你的队员这一刻要去的点（服务端算好的路线） */
    order: OrderView | null = null;
    /** 你的队员正在执行的计划 */
    plan: PlanView | null = null;
    /** 打字指令发出去了，在等大模型回话 */
    thinking = false;
    /** 这回合在购买面板上点过没有；没点过的话购买结束时替你自动买 */
    touched = false;
    /** 这回合开始时你手里的枪：换回它不花钱，也不退钱 */
    carried: WeaponId | null = null;
    private readonly socket: WebSocket;
    private arrived = performance.now();
    private readonly listeners: ((events: MatchEvent[], snapshot: MatchSnapshot) => void)[] = [];
    private closing = false;

    private constructor(
        socket: WebSocket,
        start: { map: string; room: string; you: string; team: TeamId; roster: RosterEntry[] },
        first: MatchSnapshot,
        callbacks: NetCallbacks
    ) {
        this.socket = socket;
        this.map = start.map;
        this.room = start.room;
        this.you = start.you;
        this.team = start.team;
        this.roster = start.roster;
        this.prev = this.curr = first;
        socket.addEventListener("message", event => {
            const m = readServerMessage(event.data);
            if (!m) return;
            if (m.type === "snapshot") {
                this.prev = this.curr;
                this.curr = m.snapshot;
                this.arrived = performance.now();
                if (m.you) {
                    this.order = m.you.order;
                    this.plan = m.you.plan;
                    this.thinking = m.you.thinking;
                    this.touched = m.you.touched;
                    this.carried = m.you.carried;
                }
                if (m.events.length > 0) for (const l of this.listeners) l(m.events, m.snapshot);
            } else if (m.type === "roster") this.roster = m.roster;
            else if (m.type === "error") callbacks.error(m.code);
        });
        socket.addEventListener("close", event => {
            if (!this.closing) callbacks.closed(event.reason || `连接断开（${event.code}）`);
        });
    }

    /** 换票据、连上、进局，等到开局消息和第一张快照。进不去时抛出错误码或者原因。 */
    static async connect(entry: Entry, callbacks: NetCallbacks): Promise<NetMatch> {
        const socket = await openPlaySocket();
        return new Promise((resolve, reject) => {
            let start: { map: string; room: string; you: string; team: TeamId; roster: RosterEntry[] } | null = null;
            const onMessage = (event: MessageEvent) => {
                const m = readServerMessage(event.data);
                if (!m) return;
                if (m.type === "welcome") {
                    sendMessage(
                        socket,
                        entry.kind === "create" ?
                            { type: "create" }
                        :   { type: "join", room: entry.room, team: entry.team }
                    );
                } else if (m.type === "error") {
                    done();
                    socket.close();
                    reject(new PlayError(m.code));
                } else if (m.type === "match-start" && m.room !== null && m.you !== null && m.team !== null) {
                    start = { map: m.map, room: m.room, you: m.you, team: m.team, roster: m.roster };
                } else if (m.type === "snapshot" && start) {
                    done();
                    resolve(new NetMatch(socket, start, m.snapshot, callbacks));
                }
            };
            const onClose = (event: CloseEvent) => {
                done();
                reject(new Error(event.reason || `连接断开（${event.code}）`));
            };
            const done = () => {
                socket.removeEventListener("message", onMessage);
                socket.removeEventListener("close", onClose);
            };
            socket.addEventListener("message", onMessage);
            socket.addEventListener("close", onClose);
        });
    }

    /** 画面在两张快照之间的位置（0 到 1）。 */
    get alpha(): number {
        return Math.min(1, (performance.now() - this.arrived) / 1000 / interval);
    }

    /** 两张快照之间隔了多少秒（模拟时间）。 */
    get gap(): number {
        return Math.max(interval, (this.curr.tick - this.prev.tick) / tickRate);
    }

    onEvents(listener: (events: MatchEvent[], snapshot: MatchSnapshot) => void) {
        this.listeners.push(listener);
    }

    /** 让你的队员去这个点（y 是那一层的地面高度）；服务端吸附到导航网格上，去不了会报 unreachable。 */
    command(point: { x: number; y: number; z: number }) {
        this.send({ type: "order", x: point.x, y: point.y, z: point.z });
    }

    release() {
        this.order = null;
        this.plan = null;
        this.send({ type: "release" });
    }

    /** 打字下指令，交给大模型翻译成计划。 */
    say(text: string) {
        this.thinking = true;
        this.send({ type: "say", text });
    }

    tactic(id: TacticId) {
        this.send({ type: "tactic", id });
    }

    /** 标点：全队看得见。 */
    mark(point: { x: number; y: number; z: number }) {
        this.send({ type: "mark", x: point.x, y: point.y, z: point.z });
    }

    /** 画了一条路线（2 到 16 个点）。 */
    route(points: { x: number; y: number; z: number }[]) {
        this.send({ type: "route", points: points.map(p => ({ x: p.x, y: p.y, z: p.z })) });
    }

    buy(wish: Buy) {
        if (this.curr.phase !== "buy") return;
        this.touched = true;
        this.send({ type: "buy", ...wish });
    }

    close() {
        this.closing = true;
        if (this.socket.readyState === WebSocket.OPEN) this.send({ type: "stop" });
        this.socket.close();
    }

    private send(message: Parameters<typeof sendMessage>[1]) {
        if (this.socket.readyState === WebSocket.OPEN) sendMessage(this.socket, message);
    }
}

/** 对局服务拒绝进局时的错误码。 */
export class PlayError extends Error {
    readonly code: PlayErrorCode;
    constructor(code: PlayErrorCode) {
        super(code);
        this.code = code;
    }
}
