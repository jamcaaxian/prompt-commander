// WebSocket 连接（断线自动重连）。

import type { ClientMsg, ServerMsg } from "../../shared/protocol.ts";

type Handler = (msg: ServerMsg) => void;

export class Net {
  ws: WebSocket | null = null;
  handlers = new Set<Handler>();
  onOpen: (() => void) | null = null;
  onClose: (() => void) | null = null;
  private retry = 0;
  private closedByUser = false;

  connect(): void {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.onOpen?.();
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
    ws.onclose = () => {
      this.onClose?.();
      if (this.closedByUser) return;
      this.retry++;
      setTimeout(() => this.connect(), Math.min(5000, 500 * this.retry));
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
