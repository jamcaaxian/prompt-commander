// 房间：成员、队伍、Bot、开局、对局循环、消息分发、结算（积分和成就）。

import {
  AVATAR_COLORS, MAX_PLAYERS, MIN_PLAYERS, REGULAR_TIME, SAY_COOLDOWN, TACTIC_COOLDOWN, TEAM_NAMES, TICK_RATE, teamSize, type GameMode,
} from "../shared/constants.ts";
import { FACES, KILL_POINTS, placePoints } from "../shared/profile.ts";
import { MAP_NAMES, type ChatLine, type ClientMsg, type EndResult, type LogEntry, type MapTheme, type RoomMember, type RoomSettings, type RoomState, type RoomSummary, type ServerMsg } from "../shared/protocol.ts";
import { DEFAULT_LOADOUT, PERSONALITIES, PERSONALITY_MAP, isPersonalityId, isTacticId, type PersonalityId, type TacticId } from "../shared/tactics.ts";
import { Game } from "./game/sim.ts";
import { THEMES } from "./game/map.ts";
import type { PlayerSetup } from "./game/types.ts";
import { FixedAgent } from "./agent/agent.ts";
import type { Conn, Lobby } from "./lobby.ts";

const MODES: GameMode[] = ["ffa", "2v2", "3v3", "4v4"];
const MAX_MEMBERS = 16;

export interface Member {
  id: string;
  userId: number | null;
  name: string;
  face: string;
  color: number;
  title: string;
  team: number;
  ready: boolean;
  isBot: boolean;
  spectator: boolean;
  personality: PersonalityId;
  loadout: TacticId[];
  conn: Conn | null;
  /** 主动离开了，但对局还在打（智能体替他打完） */
  left: boolean;
  lastOffer: string;
  lastSay: number;
  lastTactic: number;
}

let botSeq = 0;

export class Room {
  lobby: Lobby;
  id: string;
  settings: RoomSettings;
  members: Member[] = [];
  hostId = "";
  game: Game | null = null;
  agents = new Map<string, FixedAgent>();
  inGame = new Set<string>();
  chat: ChatLine[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(lobby: Lobby, id: string, name: string, mode: GameMode) {
    this.lobby = lobby;
    this.id = id;
    this.settings = { name: name.trim().slice(0, 20) || "新房间", mode: MODES.includes(mode) ? mode : "ffa", map: "random", regularTime: REGULAR_TIME };
  }

  // ---------------- 成员 ----------------

  maxFighters(): number {
    return this.settings.mode === "ffa" ? MAX_PLAYERS : teamSize(this.settings.mode) * 2;
  }

  fighters(): Member[] {
    return this.members.filter((m) => !m.spectator && !m.left);
  }

  humans(): Member[] {
    return this.members.filter((m) => !m.isBot && !m.left);
  }

  member(conn: Conn): Member | undefined {
    return this.members.find((m) => m.userId === conn.user.id);
  }

  private smallerTeam(): number {
    const f = this.fighters();
    return f.filter((m) => m.team === 0).length <= f.filter((m) => m.team === 1).length ? 0 : 1;
  }

  join(conn: Conn): Member | string {
    const existing = this.member(conn);
    if (existing) {
      existing.conn = conn;
      existing.left = false;
      conn.room = this;
      this.afterJoin(existing);
      return existing;
    }
    if (this.members.length >= MAX_MEMBERS) return "房间满了";
    const u = this.lobby.db.selfUser(conn.user);
    const late = !!this.game;
    const m: Member = {
      id: `u${u.id}`, userId: u.id, name: u.username, face: u.face, color: u.color, title: u.title,
      team: this.smallerTeam(), ready: false, isBot: false, spectator: late || this.fighters().length >= this.maxFighters(),
      personality: u.personality, loadout: u.loadout, conn, left: false, lastOffer: "", lastSay: -99, lastTactic: -99,
    };
    this.members.push(m);
    conn.room = this;
    if (!this.hostId || !this.members.some((x) => x.id === this.hostId && x.conn)) this.hostId = m.id;
    this.afterJoin(m);
    return m;
  }

  private afterJoin(m: Member): void {
    this.broadcastRoom();
    this.lobby.broadcastLobby();
    if (this.game && m.conn) {
      m.lastOffer = "";
      m.conn.send({ t: "init", init: this.game.init(this.inGame.has(m.id) ? m.id : null, m.loadout) });
    }
    for (const line of this.chat.slice(-20)) m.conn?.send({ t: "chat", line });
  }

  /** 主动离开或断线 */
  leave(conn: Conn, disconnected: boolean): void {
    const m = this.member(conn);
    conn.room = null;
    if (!m) return;
    m.conn = null;
    if (this.game && this.inGame.has(m.id)) {
      // 对局里：智能体替他打完，结算照常
      if (!disconnected) m.left = true;
    } else {
      this.members = this.members.filter((x) => x !== m);
    }
    this.fixHost();
    if (!this.members.some((x) => !x.isBot && x.conn) && !this.game) {
      this.lobby.removeRoom(this);
      return;
    }
    this.broadcastRoom();
    this.lobby.broadcastLobby();
  }

  private fixHost(): void {
    const host = this.members.find((m) => m.id === this.hostId);
    if (host && host.conn && !host.left) return;
    const next = this.members.find((m) => !m.isBot && m.conn && !m.left);
    if (next) this.hostId = next.id;
  }

  /** 资料改了（脸、颜色、称号、性格、战术）就同步到房间 */
  refreshUser(conn: Conn): void {
    const m = this.member(conn);
    if (!m) return;
    const u = this.lobby.db.selfUser(conn.user);
    m.face = u.face;
    m.color = u.color;
    m.title = u.title;
    m.loadout = u.loadout;
    if (!this.game || !this.inGame.has(m.id)) m.personality = u.personality;
    this.broadcastRoom();
  }

  private freeColor(): number {
    const used = new Set(this.members.map((m) => m.color));
    const free = AVATAR_COLORS.map((_, i) => i).filter((i) => !used.has(i));
    return free.length ? free[Math.floor(Math.random() * free.length)] : Math.floor(Math.random() * AVATAR_COLORS.length);
  }

  private addBot(team?: number): Member {
    const personality = PERSONALITIES[botSeq % PERSONALITIES.length].id;
    botSeq++;
    const base = `Bot·${PERSONALITY_MAP[personality].name}`;
    let name = base;
    for (let i = 2; this.members.some((m) => m.name === name); i++) name = `${base}${i}`;
    const baseFaces = FACES.filter((f) => !f.unlock);
    const m: Member = {
      id: `b${botSeq}`, userId: null, name, face: baseFaces[Math.floor(Math.random() * baseFaces.length)].id, color: this.freeColor(), title: "",
      team: team ?? this.smallerTeam(), ready: true, isBot: true, spectator: false, personality, loadout: [...DEFAULT_LOADOUT],
      conn: null, left: false, lastOffer: "", lastSay: -99, lastTactic: -99,
    };
    this.members.push(m);
    return m;
  }

  // ---------------- 消息 ----------------

  handle(conn: Conn, msg: ClientMsg): void {
    const me = this.member(conn);
    if (!me) return;
    const isHost = me.id === this.hostId;
    const g = this.game;
    const p = g && this.inGame.has(me.id) ? g.player(me.id) : undefined;
    const agent = this.agents.get(me.id);
    const err = (message: string) => conn.send({ t: "error", message });
    switch (msg.t) {
      case "chat": {
        const text = String(msg.text ?? "").trim().slice(0, 200);
        if (!text) return;
        const line = { from: me.name, text, at: Date.now() };
        this.chat.push(line);
        if (this.chat.length > 50) this.chat.shift();
        for (const m of this.members) m.conn?.send({ t: "chat", line });
        return;
      }
      case "setTeam":
        if (g) return;
        if (this.settings.mode === "ffa") return;
        me.team = msg.team === 1 ? 1 : 0;
        me.ready = false;
        break;
      case "setPersonality":
        if (!isPersonalityId(msg.personality) || (g && this.inGame.has(me.id))) return;
        me.personality = msg.personality;
        this.lobby.db.updateProfile(conn.user.id, { personality: msg.personality });
        break;
      case "ready":
        if (g) return;
        if (me.spectator && msg.ready) {
          if (this.fighters().length >= this.maxFighters()) return err("参战人数满了");
          me.spectator = false;
          me.team = this.smallerTeam();
        }
        me.ready = !!msg.ready;
        break;
      case "spectate":
        if (g) return;
        if (!msg.on && this.fighters().length >= this.maxFighters()) return err("参战人数满了");
        me.spectator = !!msg.on;
        me.ready = false;
        if (!me.spectator) me.team = this.smallerTeam();
        break;
      case "roomSettings": {
        if (!isHost) return err("只有房主可以改设置");
        if (g) return err("对局进行中，打完再改");
        const s = msg.settings ?? {};
        if (s.name !== undefined) this.settings.name = String(s.name).trim().slice(0, 20) || this.settings.name;
        if (s.map !== undefined && (s.map === "random" || THEMES.includes(s.map as MapTheme))) this.settings.map = s.map;
        if (s.regularTime !== undefined) this.settings.regularTime = Math.max(60, Math.min(1800, Math.round(Number(s.regularTime) || REGULAR_TIME)));
        if (s.mode !== undefined && MODES.includes(s.mode) && s.mode !== this.settings.mode) {
          this.settings.mode = s.mode;
          this.fitToMode();
        }
        this.lobby.broadcastLobby();
        break;
      }
      case "addBot":
        if (!isHost) return err("只有房主可以加 Bot");
        if (g) return;
        if (this.fighters().length >= this.maxFighters()) return err(`这个模式最多 ${this.maxFighters()} 人`);
        this.addBot();
        this.lobby.broadcastLobby();
        break;
      case "removeBot":
        if (!isHost || g) return;
        this.members = this.members.filter((m) => !(m.isBot && m.id === msg.id));
        this.lobby.broadcastLobby();
        break;
      case "balanceTeams": {
        if (!isHost || g || this.settings.mode === "ffa") return;
        const f = this.fighters();
        for (let i = f.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [f[i], f[j]] = [f[j], f[i]];
        }
        // 先分真人，再用 Bot 补齐，两队真人数尽量一样
        const humans = f.filter((m) => !m.isBot);
        const bots = f.filter((m) => m.isBot);
        humans.forEach((m, i) => (m.team = i % 2));
        const c = [humans.filter((m) => m.team === 0).length, humans.filter((m) => m.team === 1).length];
        for (const b of bots) {
          b.team = c[0] <= c[1] ? 0 : 1;
          c[b.team]++;
        }
        for (const m of humans) if (m.id !== this.hostId) m.ready = false;
        break;
      }
      case "start":
        if (!isHost) return err("只有房主可以开始");
        this.start(err);
        return;
      case "say":
        if (!p || !agent || !g || g.ended) return;
        if (!p.alive) return err("你的角色已经倒下了");
        if (g.t - me.lastSay < SAY_COOLDOWN && g.t > me.lastSay) return err("说得太快了，等一下");
        me.lastSay = g.t;
        agent.playerSay(g, p, String(msg.text ?? ""));
        return;
      case "tactic":
        if (!p || !agent || !g || !p.alive || g.ended) return;
        if (msg.id !== null && !(isTacticId(msg.id) && me.loadout.includes(msg.id))) return err("这个战术没带进场");
        if (g.t - me.lastTactic < TACTIC_COOLDOWN && g.t > me.lastTactic) return;
        me.lastTactic = g.t;
        agent.playerTactic(g, p, msg.id);
        return;
      case "moveTo":
        if (!p || !agent || !g || !p.alive || g.phase === "weapon_pick") return;
        if (!Number.isFinite(Number(msg.x)) || !Number.isFinite(Number(msg.y))) return;
        agent.playerMove(g, p, Number(msg.x), Number(msg.y));
        return;
      case "useItem":
        if (!p || !agent || !g || !p.alive || g.phase === "weapon_pick") return;
        if (!p.slots[msg.slot]) return err("这个道具槽是空的");
        agent.playerUse(g, p, Number(msg.slot));
        return;
      case "pick": {
        if (!p || !g) return;
        const e = g.pick(p, Number(msg.index), "player");
        if (e) err(e);
        return;
      }
      case "reroll": {
        if (!p || !g) return;
        const e = g.reroll(p);
        if (e) err(e);
        return;
      }
      default:
        return;
    }
    this.broadcastRoom();
  }

  /** 换模式后：人数超了的转观战，队伍重新分 */
  private fitToMode(): void {
    const max = this.maxFighters();
    // 先删多余的 Bot，再把多出来的人转观战
    let f = this.fighters();
    while (f.length > max && f.some((m) => m.isBot)) {
      const bot = [...f].reverse().find((m) => m.isBot)!;
      this.members = this.members.filter((m) => m !== bot);
      f = this.fighters();
    }
    f.slice(max).forEach((m) => {
      m.spectator = true;
      m.ready = false;
    });
    if (this.settings.mode !== "ffa") {
      const c = [0, 0];
      for (const m of this.fighters()) {
        if (c[m.team] >= max / 2) m.team = 1 - m.team;
        c[m.team]++;
      }
    }
  }

  // ---------------- 对局 ----------------

  private start(err: (m: string) => void): void {
    if (this.game) return err("对局已经在进行中");
    const notReady = this.members.filter((m) => !m.isBot && !m.spectator && !m.left && m.conn && !m.ready && m.id !== this.hostId);
    if (notReady.length) return err(`还有人没准备：${notReady.map((m) => m.name).join("、")}`);
    const mode = this.settings.mode;
    if (mode !== "ffa") {
      const size = teamSize(mode);
      for (const t of [0, 1]) {
        const n = this.fighters().filter((m) => m.team === t).length;
        if (n > size) return err(`${TEAM_NAMES[t]}人太多了（${n}/${size}），换一下队伍或点「随机分队」`);
        for (let i = n; i < size; i++) this.addBot(t);
      }
    }
    const fighters = this.fighters().filter((m) => m.conn || m.isBot);
    if (fighters.length < MIN_PLAYERS) return err(`至少需要 ${MIN_PLAYERS} 人（可以加 Bot）`);
    if (fighters.length > this.maxFighters()) return err(`最多 ${this.maxFighters()} 人`);
    // 同一局里颜色不重复
    const used = new Set<number>();
    const setups: PlayerSetup[] = fighters.map((m) => {
      let color = m.color;
      if (used.has(color)) color = AVATAR_COLORS.map((_, i) => i).find((i) => !used.has(i)) ?? color;
      used.add(color);
      return { id: m.id, name: m.name, color, face: m.face, team: mode === "ffa" ? -1 : m.team, personality: m.personality, isBot: m.isBot };
    });
    const theme = this.settings.map === "random" ? THEMES[Math.floor(Math.random() * THEMES.length)] : this.settings.map;
    const game = new Game(setups, { mode, theme, regularTime: this.settings.regularTime });
    const agents = new Map<string, FixedAgent>();
    for (const m of fighters) {
      const a = new FixedAgent({ personality: m.personality, loadout: m.loadout, isBot: m.isBot, llm: m.isBot ? null : this.lobby.llmLink });
      agents.set(m.id, a);
      game.controllers.set(m.id, a);
    }
    this.game = game;
    this.agents = agents;
    this.inGame = new Set(fighters.map((m) => m.id));
    for (const m of this.members) {
      m.lastOffer = "";
      m.lastSay = -99;
      m.lastTactic = -99;
      m.conn?.send({ t: "init", init: game.init(this.inGame.has(m.id) ? m.id : null, m.loadout) });
    }
    this.broadcastRoom();
    this.lobby.broadcastLobby();
    console.log(`[房间 ${this.settings.name}] 开局：${fighters.map((m) => m.name).join("、")}，${MAP_NAMES[theme]} ${game.map.w}×${game.map.h}`);
    let last = performance.now();
    let acc = 0;
    const stepMs = 1000 / TICK_RATE;
    this.timer = setInterval(() => {
      const now = performance.now();
      acc += now - last;
      last = now;
      let steps = 0;
      try {
        while (acc >= stepMs && steps < 4) {
          acc -= stepMs;
          steps++;
          game.step();
          this.broadcastTick();
          if (game.ended) break;
        }
      } catch (e) {
        console.error("[对局出错]", e);
        game.ended = true;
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
      if (!m.conn) continue;
      const pid = this.inGame.has(m.id) ? m.id : null;
      const snap = g.snapshotFor(pid);
      snap.tileChanges = changes;
      m.conn.send({ t: "snap", snap });
      const p = pid ? g.player(pid) : null;
      const team = p && g.teams ? `team:${p.team}` : null;
      const omni = snap.spectating;
      const mine = logs
        .filter((l) => l.to === "all" || l.to === pid || (team && l.to === team) || (omni && ["thought", "say", "player", "action"].includes(l.entry.kind)))
        .map((l) => l.entry);
      if (mine.length) m.conn.send({ t: "log", entries: mine });
      if (p) {
        const offer = g.offerView(p);
        const key = JSON.stringify(offer);
        if (key !== m.lastOffer) {
          m.lastOffer = key;
          m.conn.send({ t: "offer", offer });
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
    for (const [id, a] of this.agents) {
      thoughts[id] = a.thoughts().slice(-150);
      a.dispose();
    }
    const unlocked: Record<string, string[]> = {};
    try {
      this.record(g, standings, unlocked);
    } catch (e) {
      console.error("[结算出错]", e);
    }
    const result: EndResult = { standings, winnerTeam: g.winnerTeam, thoughts, unlocked };
    for (const m of this.members) m.conn?.send({ t: "end", result });
    const winner = g.teams ? (g.winnerTeam !== null ? TEAM_NAMES[g.winnerTeam] : "平局") : standings.find((s) => s.place === 1)?.name ?? "平局";
    console.log(`[房间 ${this.settings.name}] 结束：${winner}`);
    this.game = null;
    this.agents = new Map();
    this.inGame = new Set();
    // 离开了或断线的人现在移除；组队补的 Bot 留着
    this.members = this.members.filter((m) => m.isBot || (m.conn && !m.left));
    for (const m of this.members) if (!m.isBot) m.ready = false;
    this.fixHost();
    if (!this.members.some((m) => !m.isBot && m.conn)) {
      this.lobby.removeRoom(this);
      return;
    }
    this.broadcastRoom();
    this.lobby.broadcastLobby();
    for (const m of this.members) if (m.conn) this.lobby.pushUser(m.conn);
  }

  /** 写战绩、算积分、发成就 */
  private record(g: Game, standings: EndResult["standings"], unlocked: Record<string, string[]>): void {
    const db = this.lobby.db;
    const rows: Parameters<typeof db.recordMatch>[1] = [];
    const byId = new Map(this.members.map((m) => [m.id, m]));
    for (const s of standings) {
      s.points = placePoints(s.place) + KILL_POINTS * s.kills;
      const m = byId.get(s.id);
      const p = g.player(s.id)!;
      if (!m?.userId) continue;
      rows.push({ userId: m.userId, place: s.place, kills: s.kills, damage: s.damage, points: s.points, team: s.team, crates: p.crates });
    }
    if (!rows.length) return;
    db.recordMatch({ mode: g.mode, map: g.map.theme, players: g.players.length, duration: Math.max(0, g.t) }, rows);
    for (const s of standings) {
      const m = byId.get(s.id);
      if (!m?.userId) continue;
      const u = db.userById(m.userId)!;
      const have = new Set(db.achievementsOf(u.id));
      const p = g.player(s.id)!;
      const stats = this.agents.get(s.id)?.stats() ?? { llmCalls: 0, says: 0, tacticsUsed: 0 };
      const won = s.place === 1;
      const teamDamage = g.teams ? Math.max(...standings.filter((o) => o.team === s.team).map((o) => o.damage)) : 0;
      const cand: [string, boolean][] = [
        ["debut", true],
        ["first_win", won],
        ["streak3", u.streak >= 3],
        ["five_kills", s.kills >= 5],
        ["hundred_kills", u.kills >= 100],
        ["comeback", won && p.alive && p.hp / p.maxHp < 0.1],
        ["pacifist", won && s.kills === 0],
        ["zone_survivor", won && p.alive && p.aliveAtZone],
        ["chatty", stats.says >= 20],
        ["tactician", stats.tacticsUsed >= 4],
        ["demolisher", u.crates >= 50],
        ["sharpshooter", p.longestKill >= 15],
        ["team_star", g.teams && won && s.damage > 0 && s.damage >= teamDamage],
        ["veteran", u.matches >= 50],
      ];
      const fresh = cand.filter(([id, ok]) => ok && !have.has(id)).map(([id]) => id);
      if (fresh.length) {
        db.grant(u.id, fresh);
        unlocked[s.id] = fresh;
      }
    }
  }

  // ---------------- 广播 ----------------

  state(): RoomState {
    return {
      id: this.id,
      hostId: this.hostId,
      settings: this.settings,
      phase: this.game ? "game" : "lobby",
      llmReady: !!this.lobby.llmLink.config(),
      members: this.members
        .filter((m) => !m.left)
        .map(
          (m): RoomMember => ({
            id: m.id, name: m.name, face: m.face, color: m.color, title: m.title, team: m.team, ready: m.ready || m.isBot,
            isBot: m.isBot, isHost: m.id === this.hostId, spectator: m.spectator, connected: m.isBot || !!m.conn, personality: m.personality,
          }),
        ),
    };
  }

  summary(): RoomSummary {
    const host = this.members.find((m) => m.id === this.hostId);
    return {
      id: this.id, name: this.settings.name, mode: this.settings.mode, players: this.fighters().length, max: this.maxFighters(),
      phase: this.game ? "game" : "lobby", host: host?.name ?? "",
    };
  }

  broadcastRoom(): void {
    const room = this.state();
    for (const m of this.members) m.conn?.send({ t: "room", room });
  }

  send(m: Member, msg: ServerMsg): void {
    m.conn?.send(msg);
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    for (const a of this.agents.values()) a.dispose();
  }
}
