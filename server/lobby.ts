// 大厅：WebSocket 连接（先用登录令牌验明身份）、房间列表、建房、进房。

import type { WebSocket } from "ws";
import type { GameMode } from "../shared/constants.ts";
import type { ClientMsg, ServerMsg } from "../shared/protocol.ts";
import { SESSION_MAX_AGE } from "./auth.ts";
import type { Db, UserRow } from "./db.ts";
import type { LlmLink } from "./agent/agent.ts";
import { Room } from "./room.ts";

export interface Conn {
  ws: WebSocket;
  user: UserRow;
  room: Room | null;
  send(msg: ServerMsg): void;
}

export class Lobby {
  db: Db;
  conns = new Map<number, Conn>();
  rooms = new Map<string, Room>();
  private roomSeq = 0;
  private llmCache: { at: number; value: ReturnType<LlmLink["config"]> } = { at: 0, value: null };

  /** 所有房间共用管理员配置的模型（读数据库，缓存 2 秒） */
  llmLink: LlmLink = {
    config: () => {
      const now = Date.now();
      if (now - this.llmCache.at > 2000) {
        const s = this.db.llmSettings();
        this.llmCache = { at: now, value: s.baseUrl && s.apiKey && s.model ? { ...s } : null };
      }
      return this.llmCache.value;
    },
  };

  constructor(db: Db) {
    this.db = db;
  }

  connect(ws: WebSocket): void {
    let conn: Conn | null = null;
    const send = (msg: ServerMsg) => {
      if (ws.readyState === 1) ws.send(JSON.stringify(msg));
    };
    ws.on("message", (raw) => {
      let msg: ClientMsg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      try {
        if (!conn) {
          if (msg.t !== "hello") return;
          const user = this.db.sessionUser(String(msg.token ?? ""), SESSION_MAX_AGE);
          if (!user) {
            send({ t: "error", message: "登录已过期，请重新登录" });
            ws.close(4001, "unauthorized");
            return;
          }
          const old = this.conns.get(user.id);
          if (old) {
            old.send({ t: "error", message: "你在别的页面登录了，这里已断开" });
            old.room?.leave(old, true);
            old.ws.close(4002, "replaced");
          }
          conn = { ws, user, room: null, send };
          this.conns.set(user.id, conn);
          send({ t: "welcome", user: this.db.selfUser(user) });
          // 断线重连：回到原来的房间
          for (const r of this.rooms.values()) {
            if (r.members.some((m) => m.userId === user.id)) {
              r.join(conn);
              break;
            }
          }
          if (!conn.room) send({ t: "room", room: null });
          this.broadcastLobby();
          return;
        }
        this.handle(conn, msg);
      } catch (e) {
        send({ t: "error", message: `服务器出错：${(e as Error).message}` });
        console.error(e);
      }
    });
    ws.on("close", () => {
      if (!conn) return;
      if (this.conns.get(conn.user.id) === conn) this.conns.delete(conn.user.id);
      conn.room?.leave(conn, true);
      this.broadcastLobby();
    });
  }

  private handle(conn: Conn, msg: ClientMsg): void {
    switch (msg.t) {
      case "createRoom": {
        conn.room?.leave(conn, false);
        const id = (++this.roomSeq).toString(36) + Math.random().toString(36).slice(2, 5);
        const room = new Room(this, id, String(msg.name ?? ""), msg.mode as GameMode);
        this.rooms.set(id, room);
        room.join(conn);
        return;
      }
      case "joinRoom": {
        const room = this.rooms.get(String(msg.roomId));
        if (!room) return conn.send({ t: "error", message: "这个房间已经没了" });
        if (conn.room === room) return;
        conn.room?.leave(conn, false);
        const r = room.join(conn);
        if (typeof r === "string") {
          conn.send({ t: "error", message: r });
          conn.send({ t: "room", room: null });
        }
        return;
      }
      case "leaveRoom":
      case "leaveGame":
        conn.room?.leave(conn, false);
        conn.send({ t: "room", room: null });
        this.broadcastLobby();
        return;
      default:
        conn.room?.handle(conn, msg);
    }
  }

  removeRoom(room: Room): void {
    room.dispose();
    this.rooms.delete(room.id);
    this.broadcastLobby();
  }

  broadcastLobby(): void {
    const msg: ServerMsg = { t: "lobby", rooms: [...this.rooms.values()].map((r) => r.summary()), online: this.conns.size };
    for (const c of this.conns.values()) c.send(msg);
  }

  /** 资料或战绩变了：给这个人推最新的资料，并同步到他所在的房间 */
  userChanged(userId: number): void {
    const c = this.conns.get(userId);
    if (!c) return;
    this.pushUser(c);
    c.room?.refreshUser(c);
  }

  pushUser(c: Conn): void {
    const u = this.db.userById(c.user.id);
    if (!u) return;
    c.user = u;
    c.send({ t: "user", user: this.db.selfUser(u) });
  }
}
