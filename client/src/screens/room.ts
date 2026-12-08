// 房间：成员、队伍、性格、准备、房主设置、聊天。

import { MODE_NAMES, TEAM_NAMES, type GameMode } from "../../../shared/constants.ts";
import { ACHIEVEMENT_MAP } from "../../../shared/profile.ts";
import { MAP_NAMES, type MapChoice, type RoomMember, type RoomState } from "../../../shared/protocol.ts";
import { PERSONALITY_MAP, type PersonalityId } from "../../../shared/tactics.ts";
import { fill, h, svg } from "../dom.ts";
import { faceSvg, teamColor } from "../look.ts";
import { net } from "../net.ts";
import { state, subscribe } from "../store.ts";
import { personalityPicker, topbar } from "./lobby.ts";
import { openProfile } from "./profile.ts";

const TIMES = [180, 300, 600, 900];

export function renderRoom(root: HTMLElement): () => void {
  const bar = topbar();
  const head = h("div", { class: "room-head card" });
  const board = h("div", { class: "room-board" });
  const mine = h("div", { class: "card room-mine" });
  const chatLog = h("div", { class: "chat-log" });
  const chatInput = h("input", { class: "input", placeholder: "在房间里聊天…", maxlength: 200 });
  const chatForm = h("form", { class: "chat-form" }, chatInput, h("button", { class: "btn", type: "submit" }, "发送"));
  chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = chatInput.value.trim();
    if (!text) return;
    net.send({ t: "chat", text });
    chatInput.value = "";
  });

  const draw = () => {
    const room = state.room;
    const u = state.user;
    if (!room || !u) return;
    const me = room.members.find((m) => m.id === `u${u.id}`);
    const isHost = room.hostId === me?.id;
    drawHead(head, room, isHost);
    drawBoard(board, room, isHost);
    drawMine(mine, room, me, isHost);
  };
  const drawChat = () => {
    fill(
      chatLog,
      ...state.chat.map((c) => h("div", { class: "chat-line" }, h("b", {}, c.from), h("span", {}, c.text))),
      !state.chat.length && h("div", { class: "muted small" }, "打个招呼吧"),
    );
    chatLog.scrollTop = chatLog.scrollHeight;
  };
  draw();
  drawChat();
  const off = subscribe((_s, k) => {
    if (k === "room" || k === "user") draw();
    if (k === "chat") drawChat();
  });
  root.append(
    bar,
    h(
      "main",
      { class: "room" },
      h("section", { class: "room-left" }, head, board),
      h("aside", { class: "room-right" }, mine, h("div", { class: "card chat" }, h("h3", {}, "聊天"), chatLog, chatForm)),
    ),
  );
  return () => {
    off();
    (bar as HTMLElement & { _off?: () => void })._off?.();
  };
}

function drawHead(el: HTMLElement, room: RoomState, isHost: boolean): void {
  const s = room.settings;
  const setting = (patch: Partial<RoomState["settings"]>) => net.send({ t: "roomSettings", settings: patch });
  const live = room.phase === "game";
  fill(
    el,
    h(
      "div",
      { class: "room-title" },
      h("button", { class: "btn ghost", onclick: () => net.send({ t: "leaveRoom" }) }, "← 离开"),
      h("h2", {}, s.name),
      live && h("span", { class: "badge live" }, "对局中"),
      h("span", { class: `llm-state ${room.llmReady ? "ok" : ""}` }, room.llmReady ? "平台模型已就绪：可以对角色说人话" : "管理员还没配模型：角色只听战术按钮和关键词"),
    ),
    h(
      "div",
      { class: "room-settings" },
      h(
        "div",
        { class: "field-inline" },
        h("span", {}, "模式"),
        h(
          "div",
          { class: "seg" },
          ...(Object.keys(MODE_NAMES) as GameMode[]).map((m) =>
            h("button", { class: m === s.mode ? "on" : "", disabled: !isHost || live, onclick: () => setting({ mode: m }) }, MODE_NAMES[m]),
          ),
        ),
      ),
      h(
        "div",
        { class: "field-inline" },
        h("span", {}, "地图"),
        h(
          "div",
          { class: "seg" },
          ...(["random", "candy", "island", "factory"] as MapChoice[]).map((m) =>
            h("button", { class: m === s.map ? "on" : "", disabled: !isHost || live, onclick: () => setting({ map: m }) }, m === "random" ? "随机" : MAP_NAMES[m]),
          ),
        ),
      ),
      h(
        "div",
        { class: "field-inline" },
        h("span", {}, "缩圈前"),
        h(
          "div",
          { class: "seg" },
          ...TIMES.map((t) => h("button", { class: t === s.regularTime ? "on" : "", disabled: !isHost || live, onclick: () => setting({ regularTime: t }) }, `${t / 60} 分钟`)),
        ),
      ),
    ),
  );
}

function memberCard(m: RoomMember, room: RoomState, isHost: boolean): HTMLElement {
  const ring = room.settings.mode !== "ffa" && !m.spectator ? teamColor(m.team) : undefined;
  return h(
    "div",
    { class: `member ${m.connected ? "" : "offline"}` },
    h("button", { class: "member-face", onclick: () => !m.isBot && void openProfile(m.name) }, svg(faceSvg(m.face, m.color, 46, ring))),
    h(
      "div",
      { class: "member-info" },
      h("div", { class: "member-name" }, m.name, m.isHost && h("span", { class: "badge host" }, "房主")),
      h(
        "div",
        { class: "member-tags" },
        h("span", { class: "badge persona" }, PERSONALITY_MAP[m.personality].name),
        m.title && h("span", { class: "title-tag" }, ACHIEVEMENT_MAP[m.title]?.name ?? ""),
      ),
    ),
    m.spectator
      ? h("span", { class: "badge" }, "观战")
      : m.isBot
        ? isHost && room.phase === "lobby"
          ? h("button", { class: "icon-btn", title: "移除这个 Bot", onclick: () => net.send({ t: "removeBot", id: m.id }) }, "✕")
          : h("span", { class: "badge" }, "Bot")
        : m.isHost
          ? null
          : h("span", { class: `badge ${m.ready ? "ready" : "wait"}` }, m.ready ? "已准备" : "未准备"),
  );
}

function drawBoard(el: HTMLElement, room: RoomState, isHost: boolean): void {
  const fighters = room.members.filter((m) => !m.spectator);
  const specs = room.members.filter((m) => m.spectator);
  const size = room.settings.mode === "ffa" ? 8 : Number(room.settings.mode[0]);
  const slots = (list: RoomMember[], n: number) => [
    ...list.map((m) => memberCard(m, room, isHost)),
    ...Array.from({ length: Math.max(0, n - list.length) }, () => h("div", { class: "member empty-slot" }, room.settings.mode === "ffa" ? "空位" : "空位（开局时用 Bot 补上）")),
  ];
  const cols =
    room.settings.mode === "ffa"
      ? [h("div", { class: "team-col ffa" }, h("h3", {}, `参战（${fighters.length}/8）`), h("div", { class: "member-grid" }, ...slots(fighters, 8)))]
      : [0, 1].map((t) => {
          const list = fighters.filter((m) => m.team === t);
          return h(
            "div",
            { class: "team-col", style: `--team:${teamColor(t)}` },
            h("h3", {}, h("i", { class: "team-dot" }), `${TEAM_NAMES[t]}（${list.length}/${size}）`),
            h("div", { class: "member-list" }, ...slots(list, size)),
          );
        });
  fill(
    el,
    h("div", { class: `teams ${room.settings.mode === "ffa" ? "" : "versus"}` }, ...cols),
    specs.length > 0 && h("div", { class: "spectators" }, h("h3", {}, "观战"), h("div", { class: "member-grid" }, ...specs.map((m) => memberCard(m, room, isHost)))),
  );
}

function drawMine(el: HTMLElement, room: RoomState, me: RoomMember | undefined, isHost: boolean): void {
  const u = state.user;
  if (!me || !u) return fill(el);
  const live = room.phase === "game";
  const teamMode = room.settings.mode !== "ffa";
  fill(
    el,
    h("h3", {}, "这一局"),
    !live && !me.spectator && personalityPicker({ ...u, personality: me.personality }, (id) => net.send({ t: "setPersonality", personality: id as PersonalityId })),
    !live &&
      teamMode &&
      !me.spectator &&
      h(
        "div",
        { class: "row" },
        ...[0, 1].map((t) =>
          h("button", { class: `btn team-btn ${me.team === t ? "on" : ""}`, style: `--team:${teamColor(t)}`, onclick: () => net.send({ t: "setTeam", team: t }) }, `去${TEAM_NAMES[t]}`),
        ),
      ),
    live
      ? h("div", { class: "muted" }, "对局进行中，下一局开始前就能加入。")
      : h(
          "div",
          { class: "row wrap" },
          !isHost &&
            !me.spectator &&
            h("button", { class: `btn big ${me.ready ? "" : "primary"}`, onclick: () => net.send({ t: "ready", ready: !me.ready }) }, me.ready ? "取消准备" : "准备"),
          h("button", { class: "btn", onclick: () => net.send({ t: "spectate", on: !me.spectator }) }, me.spectator ? "我要参战" : "只看不打"),
        ),
    isHost &&
      !live &&
      h(
        "div",
        { class: "host-tools" },
        h("div", { class: "muted small" }, "房主"),
        h(
          "div",
          { class: "row wrap" },
          h("button", { class: "btn", onclick: () => net.send({ t: "addBot" }) }, "+ 加 Bot"),
          teamMode && h("button", { class: "btn", onclick: () => net.send({ t: "balanceTeams" }) }, "随机分队"),
          h("button", { class: "btn primary big", onclick: () => net.send({ t: "start" }) }, "开始对局"),
        ),
      ),
  );
}
