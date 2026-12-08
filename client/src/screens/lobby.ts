// 大厅：房间列表、建房、我的智能体（性格 + 4 个战术按钮）。

import { LOADOUT_SIZE, MODE_NAMES, type GameMode } from "../../../shared/constants.ts";
import { PERSONALITIES, TACTICS, type TacticId } from "../../../shared/tactics.ts";
import { ACHIEVEMENT_MAP } from "../../../shared/profile.ts";
import { api } from "../api.ts";
import { fill, glyph, h, svg, toast } from "../dom.ts";
import { faceSvg, TACTIC_GLYPH } from "../look.ts";
import { net } from "../net.ts";
import { state, subscribe, set } from "../store.ts";
import { openProfile } from "./profile.ts";
import { openLeaderboard } from "./leaderboard.ts";
import { openAdmin } from "./admin.ts";
import { openSettings } from "./settings.ts";
import { logout } from "../main.ts";
import type { UserSelf } from "../../../shared/protocol.ts";

export function topbar(): HTMLElement {
  const bar = h("header", { class: "topbar" });
  const draw = () => {
    const u = state.user;
    if (!u) return;
    fill(
      bar,
      h("div", { class: "logo small" }, "Prompt Commander"),
      h("span", { class: `online ${state.connected ? "" : "off"}` }, state.connected ? `${state.online} 人在线` : "重新连接中…"),
      h("div", { class: "spacer" }),
      h("button", { class: "btn ghost", onclick: () => openLeaderboard() }, "排行榜"),
      u.isAdmin && h("button", { class: "btn ghost", onclick: () => openAdmin() }, "模型设置"),
      h("button", { class: "btn ghost", onclick: () => openSettings() }, "声音"),
      h(
        "button",
        { class: "me-chip", onclick: () => openProfile(u.username) },
        svg(faceSvg(u.face, u.color, 30)),
        h("span", {}, u.username),
        u.title && h("span", { class: "title-tag" }, ACHIEVEMENT_MAP[u.title]?.name ?? ""),
      ),
      h("button", { class: "btn ghost", onclick: () => logout() }, "退出"),
    );
  };
  draw();
  const off = subscribe((_s, k) => {
    if (k === "user" || k === "connected" || k === "rooms") draw();
  });
  (bar as HTMLElement & { _off?: () => void })._off = off;
  return bar;
}

export function renderLobby(root: HTMLElement): () => void {
  const bar = topbar();
  // ---- 建房 ----
  let mode: GameMode = "ffa";
  const name = h("input", { class: "input", placeholder: `${state.user?.username ?? ""}的房间`, maxlength: 20 });
  const modeSeg = h("div", { class: "seg" });
  const drawMode = () =>
    fill(
      modeSeg,
      ...(Object.keys(MODE_NAMES) as GameMode[]).map((m) =>
        h("button", { class: m === mode ? "on" : "", onclick: () => ((mode = m), drawMode()) }, MODE_NAMES[m]),
      ),
    );
  drawMode();
  const create = h(
    "form",
    { class: "create-room" },
    name,
    modeSeg,
    h("button", { class: "btn primary", type: "submit" }, "创建房间"),
  );
  create.addEventListener("submit", (e) => {
    e.preventDefault();
    net.send({ t: "createRoom", name: name.value.trim() || `${state.user?.username}的房间`, mode });
  });
  const list = h("div", { class: "room-list" });
  const drawRooms = () => {
    if (!state.rooms.length) {
      fill(list, h("div", { class: "empty" }, h("div", { class: "empty-face", html: faceSvg("sleepy", 5, 64) }), "还没有房间，建一个叫朋友来玩吧"));
      return;
    }
    fill(
      list,
      ...state.rooms.map((r) =>
        h(
          "div",
          { class: "room-card card" },
          h("div", { class: "room-main" }, h("div", { class: "room-name" }, r.name), h("div", { class: "muted small" }, `房主 ${r.host}`)),
          h("span", { class: `badge mode-${r.mode}` }, MODE_NAMES[r.mode]),
          h("span", { class: "room-count" }, `${r.players}/${r.max}`),
          h("span", { class: `badge ${r.phase === "game" ? "live" : "wait"}` }, r.phase === "game" ? "对局中" : "等人中"),
          h("button", { class: "btn", onclick: () => net.send({ t: "joinRoom", roomId: r.id }) }, r.phase === "game" ? "观战" : "加入"),
        ),
      ),
    );
  };
  drawRooms();

  // ---- 我的智能体 ----
  const mine = h("div", { class: "card my-agent" });
  const drawMine = () => {
    const u = state.user;
    if (!u) return;
    fill(mine, h("h2", {}, "我的小圆球"), personalityPicker(u), loadoutPicker(u), statsLine(u));
  };
  drawMine();
  const off = subscribe((_s, k) => {
    if (k === "rooms") drawRooms();
    if (k === "user") drawMine();
  });
  root.append(
    bar,
    h(
      "main",
      { class: "lobby" },
      h("section", { class: "rooms" }, h("div", { class: "section-head" }, h("h2", {}, "房间"), h("span", { class: "muted small" }, "局域网里的朋友打开同一个网址就能看到")), create, list),
      h("aside", {}, mine),
    ),
  );
  return () => {
    off();
    (bar as HTMLElement & { _off?: () => void })._off?.();
  };
}

async function saveProfile(patch: Record<string, unknown>): Promise<void> {
  try {
    const r = await api<{ user: UserSelf }>("PATCH", "/api/me", patch);
    set("user", r.user);
  } catch (e) {
    toast((e as Error).message, "error");
  }
}

export function personalityPicker(u: UserSelf, onPick?: (id: string) => void): HTMLElement {
  return h(
    "div",
    { class: "picker" },
    h("div", { class: "picker-title" }, "性格", h("span", { class: "muted small" }, "每局开打前还能换")),
    h(
      "div",
      { class: "persona-grid" },
      ...PERSONALITIES.map((p) =>
        h(
          "button",
          {
            class: `persona ${u.personality === p.id ? "on" : ""}`,
            onclick: () => (onPick ? onPick(p.id) : void saveProfile({ personality: p.id })),
          },
          h("b", {}, p.name),
          h("span", {}, p.desc),
        ),
      ),
    ),
  );
}

export function loadoutPicker(u: UserSelf): HTMLElement {
  const chosen = new Set<TacticId>(u.loadout);
  const wrap = h("div", { class: "picker" });
  const draw = () =>
    fill(
      wrap,
      h("div", { class: "picker-title" }, "带进场的战术按钮", h("span", { class: "muted small" }, `选 ${LOADOUT_SIZE} 个（${chosen.size}/${LOADOUT_SIZE}）`)),
      h(
        "div",
        { class: "tactic-grid" },
        ...TACTICS.map((t) => {
          const [ch, color] = TACTIC_GLYPH[t.id];
          return h(
            "button",
            {
              class: `tactic-chip ${chosen.has(t.id) ? "on" : ""}`,
              title: t.desc,
              onclick: () => {
                if (chosen.has(t.id)) chosen.delete(t.id);
                else if (chosen.size < LOADOUT_SIZE) chosen.add(t.id);
                else return toast(`最多带 ${LOADOUT_SIZE} 个，先点掉一个`);
                draw();
                if (chosen.size === LOADOUT_SIZE) void saveProfile({ loadout: TACTICS.filter((x) => chosen.has(x.id)).map((x) => x.id) });
              },
            },
            glyph(ch, color),
            h("span", { class: "chip-text" }, h("b", {}, t.name, t.teamOnly && h("i", { class: "team-only" }, "组队")), h("span", {}, t.desc)),
          );
        }),
      ),
    );
  draw();
  return wrap;
}

function statsLine(u: UserSelf): HTMLElement {
  const s = u.stats;
  return h(
    "div",
    { class: "stats-line" },
    ...[
      ["积分", s.points],
      ["对局", s.matches],
      ["第一", s.wins],
      ["击杀", s.kills],
    ].map(([k, v]) => h("div", {}, h("b", {}, String(v)), h("span", {}, String(k)))),
  );
}
