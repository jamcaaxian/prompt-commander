// 入口：登录 → 大厅 → 房间 → 对局。

import "./style.css";
import { api, getToken, setToken } from "./api.ts";
import { h, toast } from "./dom.ts";
import { net } from "./net.ts";
import { set, state, subscribe } from "./store.ts";
import { sound } from "./audio.ts";
import { renderAuth } from "./screens/auth.ts";
import { renderLobby } from "./screens/lobby.ts";
import { renderRoom } from "./screens/room.ts";
import { mountGame, type GameView } from "./screens/game.ts";
import type { UserSelf } from "../../shared/protocol.ts";

const app = document.getElementById("app")!;
let view: "auth" | "lobby" | "room" | "game" | "" = "";
let cleanup: (() => void) | null = null;
let game: GameView | null = null;

document.addEventListener("pointerdown", () => sound.unlock(), { capture: true });
document.addEventListener("click", (e) => {
  if ((e.target as HTMLElement).closest("button")) sound.play("click", 0.6);
});

function show(next: typeof view, render: (root: HTMLElement) => (() => void) | void): void {
  cleanup?.();
  cleanup = null;
  view = next;
  const root = h("div", { class: `screen screen-${next}` });
  app.replaceChildren(root);
  cleanup = render(root) ?? null;
}

function route(): void {
  if (!state.user) return;
  if (game) return; // 对局画面自己管自己，结束后回来
  if (state.room && view !== "room") {
    sound.setBgmMode("menu");
    show("room", renderRoom);
  } else if (!state.room && view !== "lobby") {
    sound.setBgmMode("menu");
    show("lobby", renderLobby);
  }
}

function loggedIn(user: UserSelf): void {
  set("user", user);
  net.start();
  show("lobby", renderLobby);
}

export function logout(): void {
  void api("POST", "/api/logout").catch(() => undefined);
  setToken("");
  net.stop();
  game?.destroy();
  game = null;
  set("user", null);
  set("room", null);
  show("auth", (root) => renderAuth(root, loggedIn));
}

net.onUnauthorized = () => {
  toast("登录已过期，请重新登录", "error");
  logout();
};
net.onState = (c) => set("connected", c);

net.on((msg) => {
  switch (msg.t) {
    case "welcome":
    case "user":
      set("user", msg.user);
      break;
    case "lobby":
      state.online = msg.online;
      set("rooms", msg.rooms);
      break;
    case "room":
      if (!msg.room || msg.room.id !== state.room?.id) state.chat = [];
      set("room", msg.room);
      if (!msg.room && game) {
        game.destroy();
        game = null;
      }
      route();
      break;
    case "chat":
      state.chat.push(msg.line);
      if (state.chat.length > 80) state.chat.shift();
      set("chat", state.chat);
      break;
    case "init":
      game?.destroy();
      cleanup?.();
      cleanup = null;
      view = "game";
      sound.setBgmMode("battle");
      game = mountGame(app, msg.init, () => {
        // 看完结算回房间
        game?.destroy();
        game = null;
        view = "";
        route();
      });
      break;
    case "error":
      toast(msg.message, "error");
      break;
    default:
      break;
  }
  game?.onMessage(msg);
});

subscribe((_s, key) => {
  if (key === "room" || key === "user") route();
});

async function boot(): Promise<void> {
  if (getToken()) {
    try {
      const r = await api<{ user: UserSelf }>("GET", "/api/me");
      loggedIn(r.user);
      return;
    } catch {
      setToken("");
    }
  }
  show("auth", (root) => renderAuth(root, loggedIn));
}

void boot();
