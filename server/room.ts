// 房间：大厅、开局、对局循环和消息分发。一台服务器一个房间，适合内网和朋友一起玩。

import type { WebSocket } from "ws";
import { COMMAND_COOLDOWN, MAX_PLAYERS, MIN_PLAYERS, PLAYER_COLOR_NAMES, TICK_RATE, REGULAR_TIME } from "../shared/constants.ts";
import { TEMPLATES, validateGraph, type AgentGraph, type ModelProfile } from "../shared/nodes.ts";
import type { ClientMsg, LobbyState, LogEntry, RoomSettings, ServerMsg } from "../shared/protocol.ts";
import { Game, type PlayerSetup } from "./game/sim.ts";
import { AgentRuntime } from "./agent/runtime.ts";

interface Member {
  id: string;
  name: string;
  ws: WebSocket | null;
  agent: AgentGraph | null;
  profiles: ModelProfile[];
  ready: boolean;
  isBot: boolean;
  spectator: boolean;
  color: number;
  lastOffer: string;
}

let idSeq = 0;
const newId = (p: string) => `${p}${(++idSeq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export class Room {
  members: Member[] = [];
  settings: RoomSettings = { regularTime: REGULAR_TIME, thinkBudget: 0, mapSeed: 0 };
  game: Game | null = null;
  runtimes = new Map<string, AgentRuntime>();
  timer: NodeJS.Timeout | null = null;
  lanUrls: string[];
  hostId: string | null = null;
  inGameIds = new Set<string>();

  constructor(lanUrls: string[]) {
    this.lanUrls = lanUrls;
  }

  // ---------------- 连接 ----------------

  connect(ws: WebSocket): void {
    let me: Member | null = null;
    ws.on("message", (raw) => {
      let msg: ClientMsg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      try {
        if (msg.t === "join") {
          me = this.join(ws, msg.name, msg.agent, msg.profiles);
          return;
        }
        if (!me) return;
        this.handle(me, msg);
      } catch (e) {
        this.send(ws, { t: "error", message: `服务器出错：${(e as Error).message}` });
        console.error(e);
      }
    });
    ws.on("close", () => {
      if (!me) return;
      me.ws = null;
      if (!this.game || !this.inGameIds.has(me.id)) {
        // 大厅里断线就移除；对局中保留，Agent 继续打
        this.members = this.members.filter((m) => m !== me);
      }
      this.fixHost();
      this.broadcastLobby();
    });
  }

  private join(ws: WebSocket, rawName: string, agent: AgentGraph, profiles: ModelProfile[]): Member {
    const name = String(rawName || "玩家").trim().slice(0, 16) || "玩家";
    // 同名断线玩家：重新接管
    const existing = this.members.find((m) => !m.isBot && m.name === name && !m.ws);
    let me: Member;
    if (existing) {
      existing.ws = ws;
      existing.agent = agent ?? existing.agent;
      existing.profiles = profiles ?? existing.profiles;
      me = existing;
    } else {
      if (this.members.some((m) => m.name === name)) {
        this.send(ws, { t: "error", message: `名字「${name}」已经有人用了，换一个吧` });
        ws.close();
        throw new Error("重名");
      }
      me = {
        id: newId("p"), name, ws, agent, profiles: profiles ?? [], ready: false, isBot: false,
        spectator: !!this.game, color: this.freeColor(), lastOffer: "",
      };
      this.members.push(me);
    }
    this.fixHost();
    this.send(ws, { t: "welcome", id: me.id });
    this.broadcastLobby();
    if (this.game) {
      this.send(ws, { t: "init", init: this.game.init(this.inGameIds.has(me.id) ? me.id : null) });
      me.lastOffer = "";
    }
    this.checkAgent(me);
    return me;
  }

  private handle(me: Member, msg: ClientMsg): void {
    const g = this.game;
    switch (msg.t) {
      case "agent":
        me.agent = msg.agent;
        me.profiles = msg.profiles ?? [];
        me.ready = false;
        this.checkAgent(me);
        this.broadcastLobby();
        break;
      case "ready":
        if (msg.ready && !this.checkAgent(me)) return;
        me.ready = msg.ready;
        me.spectator = false;
        this.broadcastLobby();
        break;
      case "spectate":
        me.spectator = !me.spectator;
        me.ready = false;
        this.broadcastLobby();
        break;
      case "addBot": {
        if (me.id !== this.hostId) return this.err(me, "只有房主可以加 Bot");
        if (this.members.filter((m) => !m.spectator).length >= MAX_PLAYERS) return this.err(me, `最多 ${MAX_PLAYERS} 人`);
        const tpl = TEMPLATES.find((t) => t.id === msg.template && !t.needsKey) ?? TEMPLATES[0];
        const styles = ["balanced", "aggressive", "sneaky"];
        const agent = tpl.make();
        const style = styles[this.members.filter((m) => m.isBot).length % 3];
        for (const n of agent.nodes) if (n.type === "brain_builtin") n.config.style = style;
        const color = this.freeColor();
        const label = { balanced: "均衡", aggressive: "激进", sneaky: "潜行" }[style];
        agent.name = `内置 AI·${label}`;
        this.members.push({
          id: newId("b"), name: `Bot-${PLAYER_COLOR_NAMES[color]}`, ws: null, agent, profiles: [], ready: true, isBot: true,
          spectator: false, color, lastOffer: "",
        });
        this.broadcastLobby();
        break;
      }
      case "removeBot":
        if (me.id !== this.hostId) return;
        this.members = this.members.filter((m) => !(m.isBot && m.id === msg.id));
        this.broadcastLobby();
        break;
      case "settings":
        if (me.id !== this.hostId) return;
        if (msg.settings.regularTime !== undefined) this.settings.regularTime = Math.max(60, Math.min(1800, Math.round(Number(msg.settings.regularTime))));
        if (msg.settings.thinkBudget !== undefined) this.settings.thinkBudget = Math.max(0, Math.round(Number(msg.settings.thinkBudget)));
        if (msg.settings.mapSeed !== undefined) this.settings.mapSeed = Math.max(0, Math.round(Number(msg.settings.mapSeed)));
        this.broadcastLobby();
        break;
      case "start":
        if (me.id !== this.hostId) return this.err(me, "只有房主可以开始");
        this.start(me);
        break;
      case "cmd": {
        if (!g || !this.inGameIds.has(me.id)) return;
        const p = g.player(me.id);
        if (!p || !p.alive) return;
        const text = String(msg.text).slice(0, 500);
        const pick = text.match(/^\/pick\s+(\d+)/);
        if (pick) {
          const err = g.pick(p, Number(pick[1]) - 1, "player");
          if (err) this.logTo(me, err, "error");
          return;
        }
        if (p.cmdCd > 0) return this.logTo(me, `命令太快了，${p.cmdCd.toFixed(1)} 秒后再发`, "error");
        p.cmdCd = COMMAND_COOLDOWN;
        g.log(text, "command", me.id, me.id);
        const rush = p.rushNext;
        p.rushNext = false;
        this.runtimes.get(me.id)?.onCommand(g, p, text, rush);
        break;
      }
      case "pick": {
        if (!g) return;
        const p = g.player(me.id);
        if (!p) return;
        const err = g.pick(p, msg.index, "player");
        if (err) this.logTo(me, err, "error");
        break;
      }
      case "reroll": {
        if (!g) return;
        const p = g.player(me.id);
        if (!p) return;
        const err = g.reroll(p);
        if (err) this.logTo(me, err, "error");
        break;
      }
      case "force": {
        if (!g) return;
        const p = g.player(me.id);
        if (!p || g.phase === "weapon_pick") return;
        const err = g.forceMove(p, Number(msg.x), Number(msg.y));
        if (err) this.logTo(me, err, "error");
        break;
      }
      case "slot": {
        if (!g) return;
        const p = g.player(me.id);
        if (!p || !p.alive || g.phase === "weapon_pick") return;
        if (!p.slots[msg.slot]) return this.logTo(me, `道具槽 ${msg.slot + 1} 是空的`, "error");
        // 直接操控：放进运行时队列，下一 tick 执行
        this.runtimes.get(me.id)?.queuedUses.push({ slot: msg.slot, x: Number(msg.x), y: Number(msg.y) });
        break;
      }
      case "ping": {
        if (!g) return;
        const p = g.player(me.id);
        if (!p || !p.alive) return;
        this.runtimes.get(me.id)?.onCommand(g, p, `/ping ${Number(msg.x).toFixed(1)},${Number(msg.y).toFixed(1)}`, false);
        break;
      }
      case "leaveGame":
        // 观战者/已淘汰的人回大厅看
        break;
    }
  }

  private checkAgent(me: Member): boolean {
    if (me.isBot) return true;
    if (!me.agent) {
      this.err(me, "还没有选择 Agent");
      return false;
    }
    const v = validateGraph(me.agent, me.profiles.map((p) => p.name));
    if (v.errors.length) {
      this.err(me, `你的 Agent「${me.agent.name}」还不能出战：${v.errors.join("；")}`);
      return false;
    }
    return true;
  }

  private err(me: Member, message: string): void {
    if (me.ws) this.send(me.ws, { t: "error", message });
  }

  private logTo(me: Member, text: string, kind: LogEntry["kind"]): void {
    if (me.ws) this.send(me.ws, { t: "log", entries: [{ t: Math.max(0, this.game?.t ?? 0), kind, text }] });
  }

  private freeColor(): number {
    for (let i = 0; i < 8; i++) if (!this.members.some((m) => m.color === i)) return i;
    return Math.floor(Math.random() * 8);
  }

  private fixHost(): void {
    const humans = this.members.filter((m) => !m.isBot && m.ws);
    if (!humans.some((m) => m.id === this.hostId)) this.hostId = humans[0]?.id ?? null;
  }

  // ---------------- 对局 ----------------

  private start(host: Member): void {
    if (this.game) return this.err(host, "对局已经在进行中");
    const fighters = this.members.filter((m) => !m.spectator && (m.isBot || m.ready));
    const notReady = this.members.filter((m) => !m.isBot && !m.spectator && !m.ready && m.ws);
    if (notReady.length) return this.err(host, `还有人没准备：${notReady.map((m) => m.name).join("、")}`);
    if (fighters.length < MIN_PLAYERS) return this.err(host, `至少需要 ${MIN_PLAYERS} 人（可以加 Bot）`);
    if (fighters.length > MAX_PLAYERS) return this.err(host, `最多 ${MAX_PLAYERS} 人`);
    const setups: PlayerSetup[] = [];
    const runtimes = new Map<string, AgentRuntime>();
    for (const m of fighters) {
      const rt = new AgentRuntime(m.agent!, m.profiles, { thinkBudget: this.settings.thinkBudget });
      runtimes.set(m.id, rt);
      setups.push({ id: m.id, name: m.name, color: m.color, agentName: m.agent!.name, usesLLM: rt.usesLLM, autoPick: m.isBot });
    }
    const game = new Game(setups, { seed: this.settings.mapSeed || undefined, regularTime: this.settings.regularTime });
    for (const [id, rt] of runtimes) {
      game.controllers.set(id, rt);
      rt.bind(game, game.player(id)!);
    }
    this.game = game;
    this.runtimes = runtimes;
    this.inGameIds = new Set(fighters.map((m) => m.id));
    for (const m of this.members) {
      m.lastOffer = "";
      if (m.ws) this.send(m.ws, { t: "init", init: game.init(this.inGameIds.has(m.id) ? m.id : null) });
    }
    this.broadcastLobby();
    console.log(`[对局] 开始：${fighters.map((m) => m.name).join("、")}，地图 ${game.map.w}×${game.map.h}`);
    let last = performance.now();
    let acc = 0;
    const stepMs = 1000 / TICK_RATE;
    this.timer = setInterval(() => {
      const now = performance.now();
      acc += now - last;
      last = now;
      let steps = 0;
      while (acc >= stepMs && steps < 4) {
        acc -= stepMs;
        steps++;
        game.step();
        this.broadcastTick();
        if (game.ended) break;
      }
      if (acc > stepMs * 4) acc = 0;
      if (game.ended) this.end();
    }, stepMs / 2);
  }

  private broadcastTick(): void {
    const g = this.game!;
    const changes = g.tileChanges;
    g.tileChanges = [];
    const logs = g.logs;
    g.logs = [];
    for (const m of this.members) {
      if (!m.ws) continue;
      const pid = this.inGameIds.has(m.id) ? m.id : null;
      const snap = g.snapshotFor(pid);
      snap.tileChanges = changes;
      this.send(m.ws, { t: "snap", snap });
      const p = pid ? g.player(pid) : null;
      const omni = !p || !p.alive;
      const mine = logs
        .filter((l) => l.to === "all" || l.to === m.id || (omni && (l.entry.kind === "thought" || l.entry.kind === "action")))
        .map((l) => l.entry);
      if (mine.length) this.send(m.ws, { t: "log", entries: mine });
      if (p) {
        const offer = g.offerView(p);
        const key = JSON.stringify(offer);
        if (key !== m.lastOffer) {
          m.lastOffer = key;
          this.send(m.ws, { t: "offer", offer });
        }
      }
    }
  }

  private end(): void {
    const g = this.game!;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const standings = g.standings();
    const thoughts: Record<string, LogEntry[]> = {};
    for (const [id, rt] of this.runtimes) {
      thoughts[id] = rt.thoughts().slice(-200);
      rt.dispose();
    }
    for (const m of this.members) if (m.ws) this.send(m.ws, { t: "end", standings, thoughts });
    const winner = standings.find((s) => s.place === 1);
    console.log(`[对局] 结束：${winner ? `${winner.name} 获胜` : "平局"}`);
    this.game = null;
    this.runtimes = new Map();
    this.inGameIds = new Set();
    // 对局中掉线的人现在移除
    this.members = this.members.filter((m) => m.isBot || m.ws);
    for (const m of this.members) if (!m.isBot) m.ready = false;
    this.fixHost();
    this.broadcastLobby();
  }

  // ---------------- 大厅广播 ----------------

  lobbyState(): LobbyState {
    return {
      players: this.members.map((m) => ({
        id: m.id, name: m.name, color: m.color, agentName: m.agent?.name ?? "（未选择）", ready: m.ready || m.isBot,
        isBot: m.isBot, isHost: m.id === this.hostId, usesLLM: !!m.agent?.nodes.some((n) => n.type === "brain_llm"),
        connected: m.isBot || !!m.ws,
        spectator: m.spectator,
      })),
      settings: this.settings,
      phase: this.game ? "game" : "lobby",
      hostId: this.hostId,
      lanUrls: this.lanUrls,
    };
  }

  broadcastLobby(): void {
    const state = this.lobbyState();
    for (const m of this.members) if (m.ws) this.send(m.ws, { t: "lobby", state });
  }

  send(ws: WebSocket, msg: ServerMsg): void {
    if (ws.readyState === 1) ws.send(JSON.stringify(msg));
  }
}
