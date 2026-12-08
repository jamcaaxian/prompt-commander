// 应用入口：首页 / 大厅 / 搭建器 / 对局 之间切换。

import "./style.css";
import { PLAYER_COLORS, MIN_PLAYERS, MAX_PLAYERS } from "../../shared/constants.ts";
import { TEMPLATES, validateGraph } from "../../shared/nodes.ts";
import type { LobbyState, ServerMsg } from "../../shared/protocol.ts";
import { fill, h, toast } from "./dom.ts";
import { net } from "./net.ts";
import { store } from "./store.ts";
import { openEditor } from "./editor.ts";
import { openProfiles } from "./profiles.ts";
import { GameScreen } from "./game.ts";

const app = document.getElementById("app")!;

const state = {
  joined: false,
  wantJoin: false,
  myId: "",
  lobby: null as LobbyState | null,
  screen: "home" as "home" | "lobby" | "editor" | "game",
  game: null as GameScreen | null,
  connected: false,
};

function joinMsg() {
  const a = store.selected();
  return { t: "join" as const, name: store.name, agent: a.graph, profiles: store.profiles() };
}

function sendAgent() {
  if (!state.joined) return;
  const a = store.selected();
  net.send({ t: "agent", agent: a.graph, profiles: store.profiles() });
}

net.onOpen = () => {
  state.connected = true;
  if (state.wantJoin) net.send(joinMsg());
  render();
};
net.onClose = () => {
  state.connected = false;
  state.joined = false;
  if (state.screen === "lobby") render();
};
net.on((m: ServerMsg) => {
  switch (m.t) {
    case "welcome":
      state.joined = true;
      state.myId = m.id;
      if (state.screen === "home") state.screen = "lobby";
      render();
      break;
    case "lobby":
      state.lobby = m.state;
      if (state.screen === "lobby") render();
      break;
    case "error":
      toast(m.message, 6000);
      if (/名字/.test(m.message)) {
        state.wantJoin = false;
        state.screen = "home";
        render();
      }
      break;
    case "init":
      state.game?.destroy();
      state.screen = "game";
      state.game = new GameScreen(app, m.init, () => {
        state.game?.destroy();
        state.game = null;
        state.screen = "lobby";
        render();
      });
      break;
  }
});
net.connect();

function render(): void {
  if (state.screen === "game") return;
  if (state.screen === "editor") return;
  if (state.screen === "home" || !state.joined) return renderHome();
  renderLobby();
}

function title() {
  return h("div", { class: "title-bar" },
    h("h1", {}, "PROMPT COMMANDER"),
    h("span", { class: "muted" }, "用提示词指挥你的 AI Agent 打仗 · 搭出最强的智能体"),
    h("span", { class: "grow" }),
    h("span", { class: state.connected ? "okc small" : "err small" }, state.connected ? "● 已连接服务器" : "● 正在连接服务器…"),
  );
}

function openAgentEditor() {
  state.screen = "editor";
  openEditor(app, store.selected(), () => {
    state.screen = state.joined ? "lobby" : "home";
    sendAgent();
    render();
  });
}

function renderHome(): void {
  const name = h("input", { value: store.name, placeholder: "你的名字", maxlength: 16, style: "font-size:18px;width:220px" }) as HTMLInputElement;
  const go = () => {
    const n = name.value.trim();
    if (!n) return toast("先起个名字");
    store.name = n;
    state.wantJoin = true;
    if (state.connected) net.send(joinMsg());
  };
  name.addEventListener("keydown", (e) => e.key === "Enter" && go());
  fill(app, h("div", { class: "lobby" },
    title(),
    h("div", { class: "px", style: "max-width:640px;margin:40px auto;padding:24px" },
      h("h2", {}, "进入房间"),
      h("p", { class: "muted small" }, "同一个局域网里的朋友打开同一个地址，就会进入同一个房间。"),
      h("div", { class: "row" }, name, h("button", { class: "btn primary", onclick: go }, "进入房间")),
      h("div", { class: "row", style: "margin-top:16px" },
        h("button", { class: "btn", onclick: openAgentEditor }, "搭建我的 Agent"),
        h("button", { class: "btn", onclick: () => openProfiles(() => render()) }, "模型 Key"),
      ),
      h("p", { class: "muted small", style: "margin-top:16px" }, `当前 Agent：${store.selected().graph.name}`),
    ),
  ));
  setTimeout(() => name.focus(), 0);
}

function renderLobby(): void {
  const L = state.lobby;
  if (!L) {
    fill(app, h("div", { class: "lobby" }, title(), h("p", {}, "加载中…")));
    return;
  }
  const me = L.players.find((p) => p.id === state.myId);
  const isHost = L.hostId === state.myId;
  const agents = store.agents();
  const selected = store.selected();
  const v = validateGraph(selected.graph, store.profiles().map((p) => p.name));
  const fighters = L.players.filter((p) => !p.spectator);

  const players = h("div", { class: "px" },
    h("h2", {}, `玩家（${fighters.length}/${MAX_PLAYERS}）`),
    ...L.players.map((p) => h("div", { class: "player-row" },
      h("span", { class: "swatch", style: `background:${PLAYER_COLORS[p.color]}` }),
      h("span", { class: "grow" }, p.name, p.id === state.myId ? h("span", { class: "muted" }, "（你）") : null,
        h("div", { class: "small muted" }, p.agentName)),
      p.isHost ? h("span", { class: "badge host" }, "房主") : null,
      p.isBot ? h("span", { class: "badge bot" }, "Bot") : null,
      p.usesLLM ? h("span", { class: "badge llm" }, "LLM") : null,
      !p.connected ? h("span", { class: "badge no" }, "掉线") : null,
      p.spectator ? h("span", { class: "badge" }, "观战") : h("span", { class: `badge ${p.ready ? "ok" : "no"}` }, p.ready ? "已准备" : "未准备"),
      isHost && p.isBot ? h("button", { class: "btn small warn", onclick: () => net.send({ t: "removeBot", id: p.id }) }, "移除") : null,
    )),
    isHost ? h("div", { class: "row", style: "margin-top:10px" },
      h("button", { class: "btn", onclick: () => net.send({ t: "addBot", template: "rookie" }) }, "＋ 加一个内置 AI Bot"),
    ) : null,
  );

  const mine = h("div", { class: "px" },
    h("h2", {}, "我的 Agent"),
    h("div", { class: "row" },
      h("select", { class: "grow", onchange: (e: Event) => {
        store.selectedId = (e.target as HTMLSelectElement).value;
        sendAgent();
        render();
      } }, ...agents.map((a) => h("option", { value: a.id, selected: a.id === selected.id }, `${a.graph.name}（v${a.version}）`))),
      h("button", { class: "btn", onclick: openAgentEditor }, "编辑 / 搭建"),
      h("button", { class: "btn", onclick: () => openProfiles(() => { sendAgent(); render(); }) }, "模型 Key"),
    ),
    h("div", { class: "small", style: "margin:10px 0" },
      `芯片 ${v.cost}/100 · ${selected.graph.nodes.length} 个节点 · `,
      selected.graph.nodes.some((n) => n.type === "brain_llm") ? h("span", { class: "badge llm" }, "LLM 大脑") : h("span", { class: "badge bot" }, "内置 AI"),
    ),
    v.errors.length ? h("div", {}, ...v.errors.map((e) => h("div", { class: "err small" }, `✗ ${e}`))) : h("div", { class: "okc small" }, "✓ 可以出战"),
    h("div", { class: "row", style: "margin-top:12px" },
      me && !me.spectator
        ? h("button", { class: `btn ${me.ready ? "" : "primary"}`, disabled: v.errors.length > 0 && !me.ready, onclick: () => net.send({ t: "ready", ready: !me.ready }) }, me.ready ? "取消准备" : "准备")
        : h("button", { class: "btn primary", disabled: v.errors.length > 0, onclick: () => net.send({ t: "ready", ready: true }) }, "参战"),
      h("button", { class: "btn", onclick: () => net.send({ t: "spectate" }) }, me?.spectator ? "不观战了" : "只观战"),
    ),
    h("h3", { style: "margin-top:16px" }, "从模板新建 Agent"),
    ...TEMPLATES.map((t) => h("div", { class: "row small", style: "margin-bottom:6px" },
      h("button", { class: "btn small", onclick: () => {
        const a = { id: `a${Date.now()}`, graph: t.make(), updatedAt: Date.now(), version: 1 };
        store.saveAgent(a);
        store.selectedId = a.id;
        sendAgent();
        render();
      } }, "用这个"),
      h("span", {}, h("b", {}, t.name), h("span", { class: "muted" }, ` ${t.desc}`)),
    )),
    isHost ? h("div", { style: "margin-top:16px" },
      h("h3", {}, "房间设置（房主）"),
      h("div", { class: "row small" },
        "常规时间（分钟）",
        h("input", { type: "number", min: 1, max: 30, value: L.settings.regularTime / 60, style: "width:70px", onchange: (e: Event) => net.send({ t: "settings", settings: { regularTime: Number((e.target as HTMLInputElement).value) * 60 } }) }),
        "每人每局 LLM 调用上限（0 = 不限）",
        h("input", { type: "number", min: 0, value: L.settings.thinkBudget, style: "width:80px", onchange: (e: Event) => net.send({ t: "settings", settings: { thinkBudget: Number((e.target as HTMLInputElement).value) } }) }),
        "地图种子（0 = 随机）",
        h("input", { type: "number", min: 0, value: L.settings.mapSeed, style: "width:100px", onchange: (e: Event) => net.send({ t: "settings", settings: { mapSeed: Number((e.target as HTMLInputElement).value) } }) }),
      ),
      h("div", { class: "row", style: "margin-top:12px" },
        h("button", { class: "btn primary", style: "font-size:18px;padding:10px 26px", disabled: fighters.length < MIN_PLAYERS || L.phase === "game", onclick: () => net.send({ t: "start" }) }, "开始对局"),
        fighters.length < MIN_PLAYERS ? h("span", { class: "muted small" }, `至少 ${MIN_PLAYERS} 人，可以加 Bot`) : null,
      ),
    ) : h("p", { class: "muted small", style: "margin-top:16px" }, "等待房主开始…"),
    L.phase === "game" ? h("p", { class: "warnc" }, "对局进行中，下一局再加入（你可以在对局结束后回到这里）。") : null,
  );

  const help = h("div", { class: "px help" },
    h("h2", {}, "怎么玩"),
    h("ol", { class: "small", style: "padding-left:18px;line-height:1.6" },
      h("li", {}, "在「编辑 / 搭建」里用节点拼出你的 Agent。没有模型 Key 就先用「新手·内置 AI」模板。"),
      h("li", {}, "有 Key 的话在「模型 Key」里填好，再用「LLM 指挥官」模板，把大脑节点的模型选上。"),
      h("li", {}, "开局三选一武器，之后每 60 秒三选一道具；你不选时用 Agent 的建议，Agent 不会因为你在选卡而停下。"),
      h("li", {}, "对局中输入 /命令 或直接打字给 Agent 下指令；右键地图强制移动，数字键直接用道具。"),
      h("li", {}, "常规时间结束后每秒扣 1% 最大血量，直到只剩一人。"),
    ),
    h("h3", {}, "邀请朋友"),
    h("div", { class: "small" }, "让同一个局域网里的朋友在浏览器打开："),
    ...L.lanUrls.map((u) => h("div", {}, h("a", { href: u }, u))),
    L.lanUrls.length ? null : h("div", { class: "muted small" }, location.origin),
  );

  fill(app, h("div", { class: "lobby" }, title(), h("div", { class: "lobby-grid" }, players, mine, help)));
}

render();
