// 固定智能体：性格 + 战术层（规则）+ 大模型层（平台模型，可选）。
// 玩家通过战术按钮、说话、点地图、点道具指挥它；Bot 只用战术层。

import { ORDER_LOCK, DT } from "../../shared/constants.ts";
import { ITEMS, type Rarity } from "../../shared/items.ts";
import { PERSONALITY_MAP, TACTIC_MAP, isTacticId, type PersonalityDef, type PersonalityId, type TacticId } from "../../shared/tactics.ts";
import { T } from "../../shared/tiles.ts";
import type { LogEntry } from "../../shared/protocol.ts";
import { evalExpr } from "../../shared/expr.ts";
import type { Controller, Game } from "../game/sim.ts";
import type { AgentEvent, ItemUse, Offer, Player } from "../game/types.ts";
import { Motor, dist, type Vec } from "./motor.ts";
import { Playbook, preferredRange, type PlayOut } from "./playbook.ts";
import { parseSpeech } from "./keywords.ts";
import { callLLM, extractJson, type LlmConfig } from "./llm.ts";
import { observation, systemPrompt } from "./observe.ts";
import { Combo, compileCombo, describeSteps } from "./script.ts";

/** 房间给智能体的大模型入口（所有玩家共用管理员配置） */
export interface LlmLink {
  config(): (LlmConfig & { maxCallsPerMatch: number; thinkInterval: number }) | null;
}

export interface AgentOptions {
  personality: PersonalityId;
  loadout: TacticId[];
  isBot: boolean;
  llm: LlmLink | null;
}

const RARITY_SCORE: Record<Rarity, number> = { common: 1, rare: 2, epic: 3.2, legendary: 4.5 };

export class FixedAgent implements Controller {
  personality: PersonalityDef;
  loadout: TacticId[];
  isBot: boolean;
  llm: LlmLink | null;
  motor = new Motor();
  book = new Playbook();
  /** 当前战术；null = 自由发挥 */
  tactic: TacticId | null = null;
  auto: TacticId;
  byPlayer = false;
  lockUntil = -1e9;
  moveTarget: (Vec & { byPlayer: boolean; until: number }) | null = null;
  focusId: string | null = null;
  focusUntil = 0;
  combo: Combo | null = null;
  allyCall: { id: string; by: string | null; t: number } | null = null;
  thoughtLog: LogEntry[] = [];
  llmCalls = 0;
  says = 0;
  tacticsUsed = new Set<TacticId>();
  disposed = false;
  private queued: number[] = [];
  private out: PlayOut | null = null;
  private autoSince = -99;
  private itemsAt = -99;
  private lastShoutAt = -99;
  private started = false;
  private lastEnemyAt = 0;
  private lastRuleThought = "";
  private llmThoughtUntil = -1;
  private busy = false;
  private speech: string[] = [];
  private lastThinkAt = -99;
  private wantThink = false;
  private errors = 0;
  private lastErrorAt = -99;
  private budgetWarned = false;
  private abort: AbortController | null = null;

  constructor(opts: AgentOptions) {
    this.personality = PERSONALITY_MAP[opts.personality];
    this.loadout = opts.loadout;
    this.isBot = opts.isBot;
    this.llm = opts.isBot ? null : opts.llm;
    this.auto = this.personality.defaultTactic;
  }

  // ---------------- 玩家指令 ----------------

  playerTactic(g: Game, p: Player, id: TacticId | null): void {
    if (id && TACTIC_MAP[id].teamOnly && !g.teams) {
      this.note(g, p, "混战里没有队友，这个战术用不了");
      return;
    }
    this.tactic = id;
    this.byPlayer = id !== null;
    this.lockUntil = g.t + ORDER_LOCK;
    this.moveTarget = null;
    this.combo = null;
    if (id && this.loadout.includes(id)) this.tacticsUsed.add(id);
    this.note(g, p, id ? `收到：${TACTIC_MAP[id].name}` : "收到：自由发挥");
  }

  playerMove(g: Game, p: Player, x: number, y: number): void {
    const cx = Math.max(1, Math.min(g.map.w - 1, x));
    const cy = Math.max(1, Math.min(g.map.h - 1, y));
    this.moveTarget = { x: cx, y: cy, byPlayer: true, until: g.t + ORDER_LOCK };
    this.combo = null;
  }

  playerUse(g: Game, p: Player, slot: number): void {
    if (!p.slots[slot]) return;
    this.queued.push(slot);
  }

  playerSay(g: Game, p: Player, raw: string): void {
    const text = raw.trim().slice(0, 120);
    if (!text) return;
    this.says++;
    g.logTeam(p, `${p.name}：${text}`, "player");
    const parsed = parseSpeech(text, { w: g.map.w, h: g.map.h, enemies: g.players.filter((o) => o.alive && !g.allies(p, o)).map((o) => o.name) });
    // 关键词先让它马上动起来；有大模型时再由模型细化
    if (parsed.tactic !== undefined && !(parsed.tactic && TACTIC_MAP[parsed.tactic].teamOnly && !g.teams)) {
      this.tactic = parsed.tactic;
      this.byPlayer = parsed.tactic !== null;
      this.lockUntil = g.t + ORDER_LOCK;
      this.combo = null;
      if (!parsed.move) this.moveTarget = null;
    }
    if (parsed.move) this.moveTarget = { x: parsed.move.x, y: parsed.move.y, byPlayer: true, until: g.t + ORDER_LOCK };
    if (parsed.targetName) {
      const t = g.players.find((o) => o.name === parsed.targetName);
      if (t) {
        this.focusId = t.id;
        this.focusUntil = g.t + ORDER_LOCK;
      }
    }
    for (const id of parsed.items) {
      const slot = p.slots.findIndex((s) => s && s.itemId === id);
      if (slot >= 0) this.queued.push(slot);
    }
    if (this.llmConfig()) this.speech.push(text);
    else this.note(g, p, parsed.reply);
  }

  // ---------------- 对局回调 ----------------

  tick(g: Game, p: Player): void {
    const vis = this.motor.track(g, p);
    if (vis.length) this.lastEnemyAt = g.t;
    if (!this.started && g.t >= 0) {
      this.started = true;
      if (g.rnd() < 0.7) this.shout(g, p, "start", true);
    }
    if (this.focusId && (g.t > this.focusUntil || !g.player(this.focusId)?.alive)) this.focusId = null;
    if (this.byPlayer && g.t >= this.lockUntil) this.byPlayer = false;

    // 1. 现在用哪个战术
    const eff = this.effectiveTactic(g, p, vis);
    // 2. 战术层给出走位和目标
    const ctx = { g, p, m: this.motor, vis, personality: this.personality, focusId: this.focusId, allyCall: this.allyCall };
    let out = this.book.run(eff, ctx);
    let mv = out.mv;
    let thought = out.thought;
    // 3. 点地图 / 模型指定的去处优先
    const mt = this.moveTarget;
    if (mt) {
      if (dist(p, mt) < 0.6 || g.t > mt.until) {
        this.moveTarget = null;
        this.book.anchor = { x: p.x, y: p.y };
      } else {
        mv = this.motor.pathVector(g, p, mt.x, mt.y);
        thought = mt.byPlayer ? `按你说的去 (${mt.x.toFixed(0)}, ${mt.y.toFixed(0)})` : `去 (${mt.x.toFixed(0)}, ${mt.y.toFixed(0)})`;
        out = { ...out, dodge: false, aimPoint: null };
      }
    }
    // 4. 连招（模型写的）
    let comboAim: ComboAim = null;
    let comboFire: boolean | undefined;
    if (this.combo) {
      const target = out.targetId ? g.player(out.targetId) ?? null : null;
      const vars = this.vars(g, p, vis, target);
      const co = this.combo.tick({ dt: DT, vars, self: p, target, evalCond: (e) => !!evalExpr(e, vars) });
      if (co.move) mv = co.move === "stop" ? { x: 0, y: 0 } : co.move;
      else if (co.moveTo) {
        const dest = co.moveTo === "target" ? target : co.moveTo === "cover" ? (target ? this.motor.coverPoint(g, p, target) : null) : { x: co.moveTo[0], y: co.moveTo[1] };
        if (dest) mv = this.motor.pathVector(g, p, dest.x, dest.y);
      }
      comboAim = co.aim ?? null;
      comboFire = co.fire;
      for (const u of co.uses) {
        const n = Number(u.item);
        const slot = Number.isInteger(n) && n >= 1 ? n - 1 : p.slots.findIndex((s) => s && (s.itemId === u.item || ITEMS[s.itemId].name === u.item));
        if (slot >= 0 && p.slots[slot]) p.intent.uses.push(this.useTarget(g, p, slot, Array.isArray(u.at) ? { x: u.at[0], y: u.at[1] } : u.at === "self" ? p : undefined));
      }
      if (co.say) this.shoutText(g, p, co.say, true);
      thought = `连招：${this.combo.desc.slice(0, 30)}`;
      if (this.combo.done) this.combo = null;
    }
    // 5. 缩圈：快出圈了就往圈里走
    if (g.zone && !mt && dist(p, g.zone) > g.zoneRadius() - 1.2) {
      mv = this.motor.pathVector(g, p, g.zone.x, g.zone.y);
      thought = "毒圈来了，往圈里跑";
    }
    // 6. 躲子弹
    if (out.dodge && !this.combo && this.personality.id !== "brute") {
      const d = this.motor.dodge(g, p);
      if (d) mv = d;
    }
    mv = this.motor.unstick(g, p, mv);
    const ml = Math.hypot(mv.x, mv.y);
    p.intent.mx = ml > 1 ? mv.x / ml : mv.x;
    p.intent.my = ml > 1 ? mv.y / ml : mv.y;
    this.out = out;

    // 7. 瞄准和开火
    this.aimAndFire(g, p, out, vis, comboAim, comboFire);
    // 8. 道具：玩家点的 + 战术层自己用
    for (const slot of this.queued.splice(0)) if (p.slots[slot]) p.intent.uses.push(this.useTarget(g, p, slot));
    if (g.t - this.itemsAt >= 0.5) {
      this.itemsAt = g.t;
      this.autoItems(g, p, vis, eff);
    }
    // 9. 想法
    if (g.t > this.llmThoughtUntil) p.thought = thought;
    if (eff !== this.lastRuleThought && !this.isBot) {
      this.lastRuleThought = eff;
      this.remember(g, `切换到「${TACTIC_MAP[eff].name}」：${thought}`);
    }
    // 10. 大模型
    this.maybeThink(g, p);
  }

  onEvent(g: Game, p: Player, ev: AgentEvent): void {
    switch (ev.type) {
      case "kill":
        if (g.rnd() < 0.8) this.shout(g, p, "kill");
        this.wantThink = true;
        break;
      case "low_hp":
        if (g.rnd() < 0.8) this.shout(g, p, "low");
        this.wantThink = true;
        break;
      case "hurt":
        if (ev.amount >= 15 && g.rnd() < 0.12) this.shout(g, p, "hurt");
        break;
      case "ally_hurt":
        this.allyCall = { id: ev.id, by: ev.by, t: g.t };
        break;
      case "enemy_seen":
        if (g.t - this.lastEnemyAt > 5) this.wantThink = true;
        break;
      case "zone":
        this.wantThink = true;
        break;
      case "pick_start":
        if (ev.kind === "item") this.wantThink = true;
        break;
    }
  }

  onOffer(g: Game, p: Player, o: Offer): void {
    o.agentSuggestion = this.suggest(g, p, o);
    if (this.isBot) {
      while (p.offer === o && o.picksLeft > 0 && o.options.length) g.pick(p, this.suggest(g, p, o), "agent");
    }
  }

  currentTarget(): string | null {
    return this.out?.targetId ?? null;
  }

  selfInfo(): { tactic: TacticId | null; byPlayer: boolean; moveTarget: { x: number; y: number } | null } {
    // 自由发挥时报告它自己挑的战术，界面上能看到它在干什么
    return { tactic: this.tactic ?? this.auto, byPlayer: this.byPlayer, moveTarget: this.moveTarget?.byPlayer ? { x: this.moveTarget.x, y: this.moveTarget.y } : null };
  }

  stats(): { llmCalls: number; says: number; tacticsUsed: number } {
    return { llmCalls: this.llmCalls, says: this.says, tacticsUsed: this.tacticsUsed.size };
  }

  thoughts(): LogEntry[] {
    return this.thoughtLog;
  }

  dispose(): void {
    this.disposed = true;
    this.abort?.abort();
  }

  // ---------------- 战术层 ----------------

  private effectiveTactic(g: Game, p: Player, vis: Player[]): TacticId {
    const hp = p.hp / p.maxHp;
    const danger = hp < this.personality.retreatAt && (vis.length > 0 || g.t - p.hurtAt < 2);
    const locked = this.byPlayer && g.t < this.lockUntil;
    if (this.tactic) return danger && !locked ? "survive" : this.tactic;
    // 自由发挥：按性格和局势自己挑，至少保持 2 秒，危险时立刻撤
    if (danger) {
      if (this.auto !== "survive") this.autoSince = g.t;
      this.auto = "survive";
      return this.auto;
    }
    if (g.t - this.autoSince < 2 && this.auto !== "survive") return this.auto;
    let next = this.personality.defaultTactic;
    const quiet = g.t - this.lastEnemyAt;
    if (next === "ambush" && quiet > 20 && g.t > 20) next = "flank";
    if (this.personality.id === "survivor" && g.zone) next = "zone";
    if (!vis.length && quiet > 8 && this.motor.nearestTile(g, p, (t) => t === T.CRATE, 10) && p.slots.filter(Boolean).length < 2) next = "supply";
    if (g.teams && this.allyCall && g.t - this.allyCall.t < 4 && (this.personality.id === "strategist" || this.personality.id === "brute")) next = "cover";
    if (next !== this.auto) {
      this.auto = next;
      this.autoSince = g.t;
    }
    return this.auto;
  }

  private vars(g: Game, p: Player, vis: Player[], target: Player | null): Record<string, number> {
    const nearest = vis.length ? vis.reduce((a, b) => (dist(a, p) < dist(b, p) ? a : b)) : null;
    return {
      hp: p.hp / p.maxHp,
      hp_abs: p.hp,
      enemy_visible: vis.length ? 1 : 0,
      enemies_visible: vis.length,
      enemy_dist: nearest ? dist(nearest, p) : 999,
      enemy_hp: nearest ? nearest.hp / nearest.maxHp : 1,
      target_visible: target && vis.includes(target) ? 1 : 0,
      target_dist: target && vis.includes(target) ? dist(target, p) : 999,
      target_hp: target ? target.hp / target.maxHp : 1,
      bullets_incoming: this.motor.incoming(g, p).length,
      in_grass: g.tile(p.x, p.y) === T.GRASS ? 1 : 0,
      weapon_ready: p.weapon.cd <= 0 ? 1 : 0,
      time: g.t,
      alive: g.alivePlayers().length,
      hurt_recently: g.t - p.hurtAt < 1 ? 1 : 0,
      zone: g.zone ? 1 : 0,
      in_zone: g.inZone(p.x, p.y) ? 1 : 0,
    };
  }

  private aimAndFire(g: Game, p: Player, out: PlayOut, vis: Player[], comboAim: ComboAim, comboFire: boolean | undefined): void {
    const it = p.intent;
    let target = out.targetId ? vis.find((e) => e.id === out.targetId) ?? null : null;
    // 目标看不见了，就打眼前最近的
    if (!target && vis.length && !out.aimPoint) target = vis.reduce((a, b) => (dist(a, p) < dist(b, p) ? a : b));
    let aimPt: Vec | null = null;
    if (comboAim !== null) {
      if (typeof comboAim === "number") aimPt = { x: p.x + Math.cos((comboAim * Math.PI) / 180) * 6, y: p.y + Math.sin((comboAim * Math.PI) / 180) * 6 };
      else if (Array.isArray(comboAim)) aimPt = { x: comboAim[0], y: comboAim[1] };
      else if (target) aimPt = this.lead(p, target);
    } else if (target) aimPt = this.lead(p, target);
    else if (out.aimPoint) aimPt = out.aimPoint;
    if (aimPt) {
      it.aim = Math.atan2(aimPt.y - p.y, aimPt.x - p.x);
      it.aimX = aimPt.x;
      it.aimY = aimPt.y;
    } else {
      if (Math.abs(it.mx) + Math.abs(it.my) > 0.1) it.aim = Math.atan2(it.my, it.mx);
      it.aimX = p.x + Math.cos(it.aim) * 6;
      it.aimY = p.y + Math.sin(it.aim) * 6;
    }
    if (comboFire !== undefined) {
      it.fire = comboFire;
      return;
    }
    const range = g.weaponRange(p, p.weapon);
    if (target) {
      const d = dist(p, target);
      const lob = p.weapon.id === "mortar" || p.weapon.id === "bounce";
      const limit = out.fire === "near" ? Math.min(out.fireRange, range) : range * 0.95;
      it.fire = d <= limit && (lob || this.motor.clearShot(g, p, target));
      return;
    }
    if (out.aimPoint) {
      it.fire = dist(p, out.aimPoint) <= Math.min(range, 6);
      return;
    }
    it.fire = false;
  }

  private lead(p: Player, t: Player): Vec {
    if (p.weapon.id === "laser") return { x: t.x, y: t.y };
    if (p.weapon.id === "mortar") {
      const tr = this.motor.enemies.get(t.id);
      return tr ? { x: t.x + tr.vx * 0.8, y: t.y + tr.vy * 0.8 } : t;
    }
    return this.motor.aimAt(p, t, true);
  }

  /** 给道具选目标：往哪冲、闪到哪、炸药扔哪 */
  private useTarget(g: Game, p: Player, slot: number, at?: Vec): ItemUse {
    const s = p.slots[slot];
    if (!s || at) return { slot, x: at?.x, y: at?.y };
    const vis = g.visibleEnemies(p);
    const near = vis.length ? vis.reduce((a, b) => (dist(a, p) < dist(b, p) ? a : b)) : null;
    const target = (this.out?.targetId && vis.find((e) => e.id === this.out!.targetId)) || near;
    const escaping = p.hp / p.maxHp < this.personality.retreatAt + 0.1 || this.tactic === "survive" || this.auto === "survive";
    const away = (from: Vec, d: number): Vec => {
      const a = Math.atan2(p.y - from.y, p.x - from.x);
      return { x: p.x + Math.cos(a) * d, y: p.y + Math.sin(a) * d };
    };
    switch (s.itemId) {
      case "dash":
      case "blink": {
        const r = s.itemId === "dash" ? 4 : 7;
        if (this.moveTarget) return { slot, x: this.moveTarget.x, y: this.moveTarget.y };
        if (target && escaping) return { slot, ...away(target, r) };
        if (target) return { slot, x: target.x, y: target.y };
        return { slot };
      }
      case "dynamite":
        if (target) {
          const pt = this.lead(p, target);
          return { slot, x: pt.x, y: pt.y, targetId: target.id };
        }
        return { slot };
      case "smoke":
        return escaping || !target ? { slot, x: p.x, y: p.y } : { slot, x: (p.x + target.x) / 2, y: (p.y + target.y) / 2 };
      default:
        return { slot, targetId: target?.id };
    }
  }

  /** 战术层自己用道具 */
  private autoItems(g: Game, p: Player, vis: Player[], eff: TacticId): void {
    const hp = p.hp / p.maxHp;
    const near = vis.length ? vis.reduce((a, b) => (dist(a, p) < dist(b, p) ? a : b)) : null;
    const d = near ? dist(near, p) : 999;
    const escaping = eff === "survive";
    const want = preferredRange(g, p);
    const use = (id: string): boolean => {
      const slot = p.slots.findIndex((s) => s && s.itemId === id && s.cd <= 0);
      if (slot < 0) return false;
      p.intent.uses.push(this.useTarget(g, p, slot));
      return true;
    };
    if (hp < 0.45 || (hp < 0.7 && !near)) use("repair");
    if (near) {
      if (g.t - p.hurtAt < 0.5 && d < 10) use("shield");
      if (d <= 6) use("dynamite");
      if (d < 8) use("turret");
      if (escaping && d < 7) {
        use("smoke") || use("cloak") || use("blink") || use("dash");
        if (d < 5) use("wall_builder");
      } else if (["charge", "focus_weak", "flank"].includes(eff) && d > want + 3) use("dash");
    } else {
      if (g.t - this.lastEnemyAt > 8 && g.rnd() < 0.3) use("radar");
      if (eff === "ambush" && g.tile(p.x, p.y) !== T.GRASS && g.rnd() < 0.05) use("cloak");
    }
  }

  private suggest(g: Game, p: Player, o: Offer): number {
    if (o.kind === "weapon") {
      const likes = this.personality.likes;
      let best = 0;
      let bs = Infinity;
      o.options.forEach((id, i) => {
        const r = likes.indexOf(id);
        const score = r >= 0 ? r : 10 + Math.floor(g.rnd() * 5);
        if (score < bs) {
          bs = score;
          best = i;
        }
      });
      return best;
    }
    let best = 0;
    let bs = -Infinity;
    const pid = this.personality.id;
    o.options.forEach((id, i) => {
      const it = ITEMS[id];
      let s = RARITY_SCORE[it.rarity] + g.rnd() * 0.8;
      if (it.category === "weapon") s += 0.6;
      if (it.category === "survive") s += 0.4;
      if (it.category === "card") s -= 0.6;
      if (id === "weapon_up" && p.weapon.level < 3) s += 1;
      if (it.kind === "active" && p.slots.every((x) => x)) s -= 1.2;
      if (pid === "sneaky" && ["cloak", "smoke", "eagle", "radar"].includes(id)) s += 1;
      if (pid === "brute" && ["berserk", "dash", "lifesteal", "shield", "armor"].includes(id)) s += 1;
      if (pid === "survivor" && ["totem", "repair", "blink", "armor"].includes(id)) s += 1;
      if (pid === "strategist" && ["turret", "wall_builder", "radar", "reroll", "more_options"].includes(id)) s += 1;
      if (s > bs) {
        bs = s;
        best = i;
      }
    });
    return best;
  }

  // ---------------- 说话和想法 ----------------

  private shout(g: Game, p: Player, kind: keyof PersonalityDef["lines"], force = false): void {
    const lines = this.personality.lines[kind];
    this.shoutText(g, p, lines[Math.floor(g.rnd() * lines.length)], force);
  }

  private shoutText(g: Game, p: Player, text: string, force = false): void {
    if (!force && g.t - this.lastShoutAt < 4) return;
    this.lastShoutAt = g.t;
    g.shout(p, text);
  }

  /** 智能体回复玩家（自己和队友能看到） */
  private note(g: Game, p: Player, text: string): void {
    p.thought = text;
    this.llmThoughtUntil = g.t + 3;
    g.logTeam(p, `${p.name}：${text}`, "thought");
    this.remember(g, text);
  }

  private remember(g: Game, text: string): void {
    this.thoughtLog.push({ t: Math.max(0, g.t), kind: "thought", text });
    if (this.thoughtLog.length > 300) this.thoughtLog.splice(0, 50);
  }

  // ---------------- 大模型层 ----------------

  private llmConfig(): ReturnType<LlmLink["config"]> {
    const cfg = this.llm?.config() ?? null;
    if (!cfg) return null;
    if (cfg.maxCallsPerMatch > 0 && this.llmCalls >= cfg.maxCallsPerMatch) return null;
    return cfg;
  }

  private maybeThink(g: Game, p: Player): void {
    if (this.busy || this.disposed || !this.llm || !p.alive || g.phase === "weapon_pick") return;
    const cfg = this.llm.config();
    if (!cfg) return;
    if (cfg.maxCallsPerMatch > 0 && this.llmCalls >= cfg.maxCallsPerMatch) {
      if (!this.budgetWarned) {
        this.budgetWarned = true;
        this.note(g, p, "这局的模型次数用完了，之后只按战术按钮和关键词行动");
      }
      // 还没处理的话按关键词理解过了，这里只清掉
      this.speech = [];
      return;
    }
    const interval = Math.max(2, cfg.thinkInterval || 5);
    if (g.t < this.lastThinkAt) return; // 出错后的退避
    const due = this.speech.length > 0 || (this.wantThink && g.t - this.lastThinkAt >= interval / 2) || g.t - this.lastThinkAt >= interval;
    if (!due) return;
    this.wantThink = false;
    this.lastThinkAt = g.t;
    const speech = this.speech.splice(0);
    const fromSpeech = speech.length > 0;
    this.busy = true;
    this.llmCalls++;
    this.abort = new AbortController();
    const sys = systemPrompt(g, p, this.personality.persona);
    const user = observation(g, p, this.motor, {
      tactic: this.tactic, auto: this.auto, byPlayer: this.byPlayer, lockLeft: this.lockUntil - g.t,
      moveTarget: this.moveTarget, speech,
    });
    callLLM(cfg, sys, user, 400, this.abort.signal)
      .then((res) => {
        if (this.disposed || g.ended || !p.alive) return;
        this.errors = 0;
        this.apply(g, p, extractJson(res.text) as Record<string, unknown>, fromSpeech);
      })
      .catch((e: Error) => {
        if (this.disposed || g.ended) return;
        this.errors++;
        this.lastThinkAt = g.t + Math.min(30, 4 * this.errors);
        if (g.t - this.lastErrorAt > 15) {
          this.lastErrorAt = g.t;
          g.log(`模型没有回应：${e.name === "TimeoutError" ? "超时了" : e.message}`, "error", p.id);
        }
        if (fromSpeech) this.note(g, p, "模型没回应，先按关键词理解你的话");
      })
      .finally(() => {
        this.busy = false;
        this.abort = null;
      });
  }

  private apply(g: Game, p: Player, d: Record<string, unknown>, fromSpeech: boolean): void {
    const locked = this.byPlayer && g.t < this.lockUntil && !fromSpeech;
    if (typeof d.thought === "string" && d.thought.trim()) {
      const text = d.thought.trim().slice(0, 60);
      p.thought = text;
      this.llmThoughtUntil = g.t + 6;
      g.logTeam(p, `${p.name}：${text}`, "thought");
      this.remember(g, text);
    }
    if (typeof d.say === "string" && d.say.trim()) this.shoutText(g, p, d.say.trim().slice(0, 30), fromSpeech);
    if (d.tactic !== undefined && !locked) {
      if (d.tactic === "free" || d.tactic === null) {
        this.tactic = null;
        this.byPlayer = false;
      } else if (isTacticId(d.tactic) && !(TACTIC_MAP[d.tactic].teamOnly && !g.teams)) {
        this.tactic = d.tactic;
        this.byPlayer = fromSpeech;
        if (fromSpeech) this.lockUntil = g.t + ORDER_LOCK;
      }
    }
    if (typeof d.target === "string" && d.target.trim()) {
      const name = d.target.trim();
      const t = g.players.find((o) => o.alive && !g.allies(p, o) && (o.name === name || o.name.includes(name) || name.includes(o.name)));
      if (t) {
        this.focusId = t.id;
        this.focusUntil = g.t + 15;
      }
    }
    const moveLocked = this.moveTarget?.byPlayer && !fromSpeech;
    if (Array.isArray(d.move) && d.move.length >= 2 && !moveLocked) {
      const x = Number(d.move[0]);
      const y = Number(d.move[1]);
      if (Number.isFinite(x) && Number.isFinite(y))
        this.moveTarget = { x: Math.max(1, Math.min(g.map.w - 1, x)), y: Math.max(1, Math.min(g.map.h - 1, y)), byPlayer: fromSpeech, until: g.t + (fromSpeech ? ORDER_LOCK : 12) };
    }
    if (Array.isArray(d.use))
      for (const v of d.use.slice(0, 3)) {
        const n = Number(v) - 1;
        if (Number.isInteger(n) && p.slots[n]) this.queued.push(n);
      }
    if (d.pick !== undefined && p.offer && p.offer.kind === "item") {
      const n = Number(d.pick) - 1;
      if (Number.isInteger(n) && n >= 0 && n < p.offer.options.length) p.offer.agentSuggestion = n;
    }
    if (Array.isArray(d.combo) && d.combo.length && !locked) {
      try {
        const steps = compileCombo(d.combo);
        this.combo = new Combo("连招", steps);
        this.remember(g, `连招：${describeSteps(steps)}`);
      } catch (e) {
        g.log(`连招写错了：${(e as Error).message}`, "error", p.id);
      }
    }
  }
}

type ComboAim = "target" | "lead" | [number, number] | number | null;
