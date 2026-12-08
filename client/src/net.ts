// WebSocket 连接：连上先用登录令牌打招呼，断线自动重连。

import type { ClientMsg, ServerMsg } from "../../shared/protocol.ts";
import { getToken } from "./api.ts";

type Handler = (msg: ServerMsg) => void;

export class Net {
  ws: WebSocket | null = null;
  handlers = new Set<Handler>();
  onState: ((connected: boolean) => void) | null = null;
  /** 令牌失效（被服务器拒绝） */
  onUnauthorized: (() => void) | null = null;
  private retry = 0;
  private stopped = true;

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    this.ws?.close();
    this.ws = null;
  }

  private open(): void {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      ws.send(JSON.stringify({ t: "hello", token: getToken() } satisfies ClientMsg));
      this.onState?.(true);
    };
    ws.onmessage = (ev) => {
      let msg: ServerMsg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      for (const h of this.handlers) h(msg);
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.onState?.(false);
      if (ev.code === 4001) {
        this.stopped = true;
        this.onUnauthorized?.();
        return;
      }
      if (ev.code === 4002 || this.stopped) return;
      this.retry++;
      setTimeout(() => {
        if (!this.stopped) this.open();
      }, Math.min(5000, 500 * this.retry));
    };
  }

  send(msg: ClientMsg): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  on(h: Handler): () => void {
    this.handlers.add(h);
    return () => this.handlers.delete(h);
  }
}

export const net = new Net();
