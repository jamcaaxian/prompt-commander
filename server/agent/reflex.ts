// 反射层：每 tick 确定性执行，把大脑给的目标、规则、战术变成具体的移动/瞄准/开火。

import { DT } from "../../shared/constants.ts";
import { evalExpr, parseExpr, type Expr } from "../../shared/expr.ts";
import { blocksBullet, T } from "../../shared/tiles.ts";
import { ITEMS } from "../../shared/items.ts";
import { WEAPONS } from "../../shared/weapons.ts";
import type { Game } from "../game/sim.ts";
import type { Player } from "../game/types.ts";
import { findPath, walkLine } from "../game/path.ts";
import { Tactic, compileTactic, type TacticOutput } from "./tactics.ts";

export type MoveGoal =
  | { k: "point"; x: number; y: number; label?: string }
  | { k: "follow"; id: string }
  | { k: "retreat"; fromId: string | null; until: number }
  | { k: "hold" }
  | { k: "patrol"; points: [number, number][]; i: number }
  | { k: "explore" };

export type Stance = "balanced" | "aggressive" | "defensive" | "stealth" | "guerrilla";
export const STANCE_NAMES: Record<Stance, string> = {
  balanced: "均衡",
  aggressive: "激进",
  defensive: "保守",
  stealth: "潜行",
  guerrilla: "游击",
};

export interface Rule {
  name: string;
  src: string;
  cond: Expr;
  steps: unknown;
  cooldown: number;
  lastFired: number;
}

export interface ReflexConfig {
  autofire: boolean;
  dodge: boolean;
  lowhp: number | null;
  kite: number | null;
  explore: boolean;
}

export interface EnemyTrack {
  id: string;
  name: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  hp: number;
  maxHp: number;
  weapon: string;
  seenAt: number;
  visible: boolean;
}

export class Reflex {
  cfg: ReflexConfig;
  goal: MoveGoal | null = null;
  targetId: string | null = null;
  targetMode: "nearest" | "weakest" | null = null;
  fireMode: "auto" | "hold" | "always" = "auto";
  aimOverride: { x: number; y: number; until: number } | null = null;
  stance: Stance = "balanced";
  rules: Rule[] = [];
  tactics: Tactic[] = [];
  enemies = new Map<string, EnemyTrack>();
  explored: Uint8Array | null = null;
  private path: { x: number; y: number }[] = [];
  private pathKey = "";
  private pathAt = -99;
  private lastPos = { x: 0, y: 0, t: 0 };
  private stuckUntil = -1e9;
  private stuckDir = { x: 0, y: 0 };
  private exploreGoal: { x: number; y: number } | null = null;
  private mineTimer = 0;
  sayText: string | null = null;
  /** 玩家亲自下的移动/目标指令：在这之前内置大脑不会改掉它（LLM 大脑自己读指令决定） */
  order: { goal: MoveGoal | null; targetId: string | null; until: number; text: string } | null = null;

  /** 玩家指令是否还在生效：移动目标没走到、没被别的指令替换、没超时 */
  orderActive(t: number): { move: boolean; target: boolean } {
    const o = this.order;
    if (!o || t >= o.until) return { move: false, target: false };
    const move = !!o.goal && this.goal === o.goal;
    const target = !!o.targetId && this.targetId === o.targetId;
    if (!move && !target) this.order = null;
    return { move, target };
  }

  constructor(cfg: ReflexConfig) {
    this.cfg = cfg;
  }

  maxTactics(g: Game, p: Player): number {
    return 1 + g.hasPassive(p, "tactic_core");
  }

  addRule(name: string, when: string, steps: unknown, cooldown: number, t: number): string | null {
    let cond: Expr;
    try {
      cond = parseExpr(when);
    } catch (e) {
      return `条件「${when}」有误：${(e as Error).message}`;
    }
    try {
      compileTactic(steps);
    } catch (e) {
      return `规则动作有误：${(e as Error).message}`;
    }
    this.rules = this.rules.filter((r) => r.name !== name);
    if (this.rules.length >= 8) return "规则最多 8 条，先 remove_rule";
    this.rules.push({ name, src: when, cond, steps, cooldown: Math.max(0.5, cooldown || 4), lastFired: t - 999 });
    return null;
  }

  runTactic(g: Game, p: Player, name: string, raw: unknown, source: Tactic["source"]): string | null {
    let steps;
    try {
      steps = compileTactic(raw);
    } catch (e) {
      return (e as Error).message;
    }
    this.tactics = this.tactics.filter((t) => t.name !== name);
    const max = this.maxTactics(g, p);
    while (this.tactics.length >= max) {
      // 规则触发的战术优先保留
      const idx = source === "rule" ? this.tactics.findIndex((t) => t.source !== "rule") : 0;
      this.tactics.splice(idx >= 0 ? idx : 0, 1);
    }
    this.tactics.push(new Tactic(name, steps, source));
    return null;
  }

  // ---------------- 每 tick ----------------

  track(g: Game, p: Player): Player[] {
    const vis = g.visibleEnemies(p);
    const seen = new Set<string>();
    for (const e of vis) {
      seen.add(e.id);
      const prev = this.enemies.get(e.id);
      const vx = prev && prev.visible ? (e.x - prev.x) / DT : 0;
      const vy = prev && prev.visible ? (e.y - prev.y) / DT : 0;
      this.enemies.set(e.id, {
        id: e.id, name: e.name, x: e.x, y: e.y,
        vx: prev ? prev.vx * 0.6 + vx * 0.4 : 0, vy: prev ? prev.vy * 0.6 + vy * 0.4 : 0,
        hp: e.hp, maxHp: e.maxHp, weapon: e.weapon.id, seenAt: g.t, visible: true,
      });
    }
    for (const [id, tr] of this.enemies) {
      if (!seen.has(id)) tr.visible = false;
      const pl = g.player(id);
      if (pl && !pl.alive) this.enemies.delete(id);
    }
    // 探索记录
    if (!this.explored) this.explored = new Uint8Array(g.map.w * g.map.h);
    const mask = g.visibility(p).mask;
    for (let i = 0; i < mask.length; i++) if (mask[i]) this.explored[i] = 1;
    return vis;
  }

  resolveTarget(g: Game, p: Player, vis: Player[]): Player | null {
    if (this.targetId) {
      const t = g.player(this.targetId);
      if (!t || !t.alive) this.targetId = null;
      else if (vis.includes(t)) return t;
      else if (!this.cfg.autofire) return null;
      // 指定目标看不见时，自动开火节点会先打眼前的敌人
    }
    if (!vis.length) return null;
    if (this.targetMode === "weakest") return vis.reduce((a, b) => (a.hp < b.hp ? a : b));
    if (this.targetMode === "nearest" || this.cfg.autofire)
      return vis.reduce((a, b) => (Math.hypot(a.x - p.x, a.y - p.y) < Math.hypot(b.x - p.x, b.y - p.y) ? a : b));
    return null;
  }

  vars(g: Game, p: Player, vis: Player[], target: Player | null): Record<string, number> {
    const nearest = vis.length ? vis.reduce((a, b) => (Math.hypot(a.x - p.x, a.y - p.y) < Math.hypot(b.x - p.x, b.y - p.y) ? a : b)) : null;
    const tTrack = this.targetId ? this.enemies.get(this.targetId) : null;
    return {
      hp: p.hp / p.maxHp,
      hp_abs: p.hp,
      enemy_visible: vis.length ? 1 : 0,
      enemies_visible: vis.length,
      enemy_dist: nearest ? Math.hypot(nearest.x - p.x, nearest.y - p.y) : 999,
      enemy_hp: nearest ? nearest.hp / nearest.maxHp : 1,
      target_visible: target ? 1 : 0,
      target_dist: target ? Math.hypot(target.x - p.x, target.y - p.y) : 999,
      target_hp: target ? target.hp / target.maxHp : tTrack ? tTrack.hp / tTrack.maxHp : 1,
      bullets_incoming: this.incoming(g, p).length,
      in_grass: g.tile(p.x, p.y) === T.GRASS ? 1 : 0,
      weapon_ready: p.weapon.cd <= 0 ? 1 : 0,
      time: g.t,
      alive: g.alivePlayers().length,
      hurt_recently: g.t - p.hurtAt < 1 ? 1 : 0,
      overtime: g.phase === "overtime" ? 1 : 0,
    };
  }

  incoming(g: Game, p: Player): { x: number; y: number; vx: number; vy: number }[] {
    const out = [];
    for (const b of g.bullets) {
      if (b.owner === p.id) continue;
      const dx = p.x - b.x;
      const dy = p.y - b.y;
      const d = Math.hypot(dx, dy);
      if (d > 4.5) continue;
      if (!g.tileVisible(p, b.x, b.y)) continue;
      const sp = Math.hypot(b.vx, b.vy) || 1;
      const along = (dx * b.vx + dy * b.vy) / sp;
      if (along <= 0) continue;
      const perp = Math.abs(dx * b.vy - dy * b.vx) / sp;
      if (perp < 0.75) out.push({ x: b.x, y: b.y, vx: b.vx, vy: b.vy });
    }
    return out;
  }

  clearShot(g: Game, x0: number, y0: number, x1: number, y1: number): boolean {
    const d = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.ceil(d * 4);
    for (let i = 1; i < steps; i++) {
      const x = x0 + ((x1 - x0) * i) / steps;
      const y = y0 + ((y1 - y0) * i) / steps;
      if (blocksBullet(g.tile(x, y))) return false;
    }
    return true;
  }

  aimAngle(g: Game, p: Player, t: { x: number; y: number; id?: string }, lead: boolean): number {
    let tx = t.x;
    let ty = t.y;
    if (lead && t.id) {
      const tr = this.enemies.get(t.id);
      const sp = WEAPONS[p.weapon.id].speed || 20;
      if (tr) {
        const time = Math.hypot(tx - p.x, ty - p.y) / sp;
        tx += tr.vx * time;
        ty += tr.vy * time;
      }
    }
    return Math.atan2(ty - p.y, tx - p.x);
  }

  /** 每 tick 计算意图写入 p.intent */
  control(g: Game, p: Player, resolveItem: (name: string) => number): void {
    const vis = this.track(g, p);
    const target = this.resolveTarget(g, p, vis);
    const vars = this.vars(g, p, vis, target);
    const evalCond = (e: Expr) => !!evalExpr(e, vars);
    // 规则
    for (const r of this.rules) {
      if (g.t - r.lastFired < r.cooldown) continue;
      if (evalCond(r.cond)) {
        r.lastFired = g.t;
        this.runTactic(g, p, `规则:${r.name}`, r.steps, "rule");
      }
    }
    // 战术
    const tpos = target ? { x: target.x, y: target.y } : this.lastKnownTarget();
    const outs: TacticOutput[] = [];
    for (const t of this.tactics) outs.push(t.tick({ dt: DT, vars, self: p, target: tpos, evalCond }));
    this.tactics = this.tactics.filter((t) => !t.done);
    const tac: TacticOutput = { uses: [] };
    for (const o of outs) {
      tac.move ??= o.move;
      tac.moveTo ??= o.moveTo;
      tac.aim ??= o.aim;
      tac.fire ??= o.fire;
      tac.switchWeapon ||= o.switchWeapon;
      tac.uses.push(...o.uses);
      if (o.say) this.sayText = o.say;
    }
    const intent = p.intent;
    intent.switchWeapon = !!tac.switchWeapon;
    for (const u of tac.uses) {
      const slot = resolveItem(u.item);
      if (slot < 0) continue;
      const pt = u.at === "self" ? { x: p.x, y: p.y } : u.at === "front" ? undefined : Array.isArray(u.at) ? { x: u.at[0], y: u.at[1] } : tpos ?? undefined;
      intent.uses.push({ slot, x: pt?.x, y: pt?.y, targetId: target?.id });
    }

    // ---- 移动 ----
    let mv: { x: number; y: number } | null = null;
    let reflexMoved = false;
    // 残血撤退
    if (this.cfg.lowhp !== null && p.hp < p.maxHp * this.cfg.lowhp && vis.length) {
      const near = vis.reduce((a, b) => (Math.hypot(a.x - p.x, a.y - p.y) < Math.hypot(b.x - p.x, b.y - p.y) ? a : b));
      mv = this.fleeVector(g, p, near.x, near.y);
      reflexMoved = true;
      const rep = p.slots.findIndex((s) => s && s.itemId === "repair" && s.cd <= 0);
      if (rep >= 0) intent.uses.push({ slot: rep });
    }
    if (!mv && tac.move) mv = tac.move === "stop" ? { x: 0, y: 0 } : tac.move;
    if (!mv && tac.moveTo) {
      const dest = tac.moveTo === "target" ? tpos : tac.moveTo === "cover" ? this.coverPoint(g, p, tpos) : { x: tac.moveTo[0], y: tac.moveTo[1] };
      if (dest) mv = this.pathVector(g, p, dest.x, dest.y);
    }
    if (!mv) mv = this.goalVector(g, p, target, vis);
    // 保持距离
    if (!reflexMoved && !tac.move && !tac.moveTo && this.cfg.kite !== null && target && (!this.goal || this.goal.k === "follow" || this.goal.k === "explore")) {
      let want = this.cfg.kite;
      if (this.stance === "aggressive") want *= 0.6;
      if (this.stance === "defensive") want *= 1.4;
      const d = Math.hypot(target.x - p.x, target.y - p.y);
      if (d < want - 1) mv = this.fleeVector(g, p, target.x, target.y);
      else if (d > want + 1.5) mv = this.pathVector(g, p, target.x, target.y);
      else {
        // 在理想距离上横向游走
        const a = Math.atan2(target.y - p.y, target.x - p.x) + Math.PI / 2 * (Math.sin(g.t * 0.7) > 0 ? 1 : -1);
        mv = { x: Math.cos(a) * 0.6, y: Math.sin(a) * 0.6 };
      }
    }
    // 躲子弹（最高优先，瞬时）
    if (this.cfg.dodge) {
      const inc = this.incoming(g, p);
      if (inc.length) {
        const b = inc[0];
        const sp = Math.hypot(b.vx, b.vy) || 1;
        let px = -b.vy / sp;
        let py = b.vx / sp;
        // 选远离子弹轨迹的那一侧
        const side = (p.x - b.x) * px + (p.y - b.y) * py;
        if (side < 0) {
          px = -px;
          py = -py;
        }
        if (g.collides(p.x + px * 0.5, p.y + py * 0.5)) {
          px = -px;
          py = -py;
        }
        mv = { x: px, y: py };
      }
    }
    // 卡住检测
    if (g.t - this.lastPos.t > 0.8) {
      const moved = Math.hypot(p.x - this.lastPos.x, p.y - this.lastPos.y);
      if (mv && Math.hypot(mv.x, mv.y) > 0.3 && moved < 0.2) {
        this.stuckUntil = g.t + 0.5;
        const a = g.rnd() * Math.PI * 2;
        this.stuckDir = { x: Math.cos(a), y: Math.sin(a) };
        this.pathAt = -99;
        this.exploreGoal = null;
      }
      this.lastPos = { x: p.x, y: p.y, t: g.t };
    }
    if (g.t < this.stuckUntil) mv = this.stuckDir;
    const ml = mv ? Math.hypot(mv.x, mv.y) : 0;
    intent.mx = ml > 0.01 ? mv!.x / Math.max(1, ml) : 0;
    intent.my = ml > 0.01 ? mv!.y / Math.max(1, ml) : 0;
    if (ml > 1) {
      intent.mx = mv!.x / ml;
      intent.my = mv!.y / ml;
    }

    // ---- 瞄准与开火 ----
    const lead = g.hasPassive(p, "predict_chip") > 0;
    let aim = p.aim;
    let aimPoint: { x: number; y: number } | null = null;
    if (tac.aim !== undefined) {
      if (typeof tac.aim === "number") aim = (tac.aim * Math.PI) / 180;
      else if (Array.isArray(tac.aim)) {
        aimPoint = { x: tac.aim[0], y: tac.aim[1] };
        aim = Math.atan2(aimPoint.y - p.y, aimPoint.x - p.x);
      } else if (target) {
        aim = this.aimAngle(g, p, target, tac.aim === "lead" || lead);
        aimPoint = target;
      }
    } else if (this.aimOverride && g.t < this.aimOverride.until) {
      aimPoint = this.aimOverride;
      aim = Math.atan2(aimPoint.y - p.y, aimPoint.x - p.x);
    } else if (target) {
      aim = this.aimAngle(g, p, target, lead);
      aimPoint = target;
    } else if (Math.abs(intent.mx) + Math.abs(intent.my) > 0.1) {
      aim = Math.atan2(intent.my, intent.mx);
    }
    intent.aim = aim;
    intent.aimX = aimPoint?.x ?? p.x + Math.cos(aim) * 6;
    intent.aimY = aimPoint?.y ?? p.y + Math.sin(aim) * 6;

    let fire = false;
    if (tac.fire !== undefined) fire = tac.fire;
    else if (this.fireMode === "always") fire = true;
    else if (this.fireMode === "auto" && target) {
      const w = p.weapon.id;
      const range = g.weaponRange(p, p.weapon);
      const d = Math.hypot(target.x - p.x, target.y - p.y);
      if (w === "mines") {
        // 地雷：敌人靠近时往它前进方向埋雷
        fire = d < 6;
        const tr = this.enemies.get(target.id);
        if (tr) {
          intent.aimX = target.x + tr.vx * 0.8;
          intent.aimY = target.y + tr.vy * 0.8;
          intent.aim = Math.atan2(intent.aimY - p.y, intent.aimX - p.x);
        }
      } else if (w === "mortar") fire = d <= range;
      else if (w === "bounce") fire = d <= range;
      else fire = d <= range * 0.95 && this.clearShot(g, p.x, p.y, target.x, target.y);
    }
    // 地雷流：没敌人时每隔几秒在路上埋一颗
    if (!fire && p.weapon.id === "mines" && this.fireMode !== "hold" && tac.fire === undefined) {
      this.mineTimer += DT;
      if (this.mineTimer > 6) {
        this.mineTimer = 0;
        fire = true;
        intent.aimX = p.x;
        intent.aimY = p.y;
      }
    }
    intent.fire = fire;
  }

  lastKnownTarget(): { x: number; y: number } | null {
    if (!this.targetId) return null;
    const tr = this.enemies.get(this.targetId);
    return tr ? { x: tr.x, y: tr.y } : null;
  }

  fleeVector(g: Game, p: Player, fx: number, fy: number): { x: number; y: number } {
    // 在 8 个方向里选一个能走、离敌人最远的
    let best = { x: p.x - fx, y: p.y - fy };
    let bestScore = -Infinity;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const nx = p.x + Math.cos(a) * 1.5;
      const ny = p.y + Math.sin(a) * 1.5;
      if (!walkLine(g.map, p.x, p.y, nx, ny, 0.36)) continue;
      let score = Math.hypot(nx - fx, ny - fy);
      if (g.tile(nx, ny) === T.GRASS) score += 0.8;
      if (!this.clearShot(g, fx, fy, nx, ny)) score += 1.5; // 有掩体
      if (score > bestScore) {
        bestScore = score;
        best = { x: Math.cos(a), y: Math.sin(a) };
      }
    }
    return best;
  }

  coverPoint(g: Game, p: Player, from: { x: number; y: number } | null): { x: number; y: number } | null {
    if (!from) {
      const nearest = [...this.enemies.values()].sort((a, b) => b.seenAt - a.seenAt)[0];
      if (!nearest) return null;
      from = nearest;
    }
    let best: { x: number; y: number } | null = null;
    let bd = Infinity;
    for (let dy = -6; dy <= 6; dy++)
      for (let dx = -6; dx <= 6; dx++) {
        const x = Math.floor(p.x) + dx + 0.5;
        const y = Math.floor(p.y) + dy + 0.5;
        if (g.collides(x, y)) continue;
        if (this.clearShot(g, from.x, from.y, x, y) && g.tile(x, y) !== T.GRASS) continue;
        const d = Math.hypot(x - p.x, y - p.y) - Math.hypot(x - from.x, y - from.y) * 0.3;
        if (d < bd) {
          bd = d;
          best = { x, y };
        }
      }
    return best;
  }

  pathVector(g: Game, p: Player, x: number, y: number): { x: number; y: number } | null {
    const dx = x - p.x;
    const dy = y - p.y;
    const d = Math.hypot(dx, dy);
    if (d < 0.25) return { x: 0, y: 0 };
    if (walkLine(g.map, p.x, p.y, x, y, 0.36)) return { x: dx / d, y: dy / d };
    const key = `${Math.floor(x)},${Math.floor(y)}`;
    if (key !== this.pathKey || g.t - this.pathAt > 1.5 || !this.path.length) {
      this.path = findPath(g.map, p.x, p.y, x, y) ?? [];
      this.pathKey = key;
      this.pathAt = g.t;
    }
    while (this.path.length && Math.hypot(this.path[0].x - p.x, this.path[0].y - p.y) < 0.3) this.path.shift();
    const wp = this.path[0];
    if (!wp) return { x: dx / d, y: dy / d };
    const wd = Math.hypot(wp.x - p.x, wp.y - p.y) || 1;
    return { x: (wp.x - p.x) / wd, y: (wp.y - p.y) / wd };
  }

  goalVector(g: Game, p: Player, target: Player | null, vis: Player[]): { x: number; y: number } | null {
    const goal = this.goal;
    if (goal) {
      switch (goal.k) {
        case "point": {
          if (Math.hypot(goal.x - p.x, goal.y - p.y) < 0.5) {
            this.goal = null;
            return { x: 0, y: 0 };
          }
          return this.pathVector(g, p, goal.x, goal.y);
        }
        case "follow": {
          const pl = g.player(goal.id);
          if (!pl || !pl.alive) {
            this.goal = null;
            break;
          }
          const vis2 = vis.find((v) => v.id === goal.id);
          const pos = vis2 ?? this.enemies.get(goal.id);
          if (!pos) {
            this.goal = null;
            break;
          }
          const want = Math.max(1.2, g.weaponRange(p, p.weapon) * 0.6);
          if (vis2 && Math.hypot(pos.x - p.x, pos.y - p.y) < want && this.clearShot(g, p.x, p.y, pos.x, pos.y)) return { x: 0, y: 0 };
          return this.pathVector(g, p, pos.x, pos.y);
        }
        case "retreat": {
          if (g.t > goal.until) {
            this.goal = null;
            break;
          }
          const from = goal.fromId ? vis.find((v) => v.id === goal.fromId) ?? this.enemies.get(goal.fromId) : vis[0] ?? (p.lastHit ? { x: p.lastHit.x, y: p.lastHit.y } : null);
          if (!from) return { x: 0, y: 0 };
          return this.fleeVector(g, p, from.x, from.y);
        }
        case "hold":
          return { x: 0, y: 0 };
        case "patrol": {
          const pt = goal.points[goal.i % goal.points.length];
          if (Math.hypot(pt[0] - p.x, pt[1] - p.y) < 0.6) goal.i++;
          const q = goal.points[goal.i % goal.points.length];
          return this.pathVector(g, p, q[0], q[1]);
        }
        case "explore":
          return this.exploreVector(g, p);
      }
    }
    if (this.cfg.explore && !target) return this.exploreVector(g, p);
    return { x: 0, y: 0 };
  }

  exploreVector(g: Game, p: Player): { x: number; y: number } | null {
    if (this.exploreGoal && Math.hypot(this.exploreGoal.x - p.x, this.exploreGoal.y - p.y) < 1) this.exploreGoal = null;
    if (!this.exploreGoal) {
      // 优先去可用的补给点，其次去最近的未探索区域，最后去最近看到敌人的地方
      const sup = g.map.supplies
        .map((s, i) => ({ x: s.x + 0.5, y: s.y + 0.5, i }))
        .filter((s) => g.supplyCd[s.i] <= 0)
        .sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y))[0];
      const recent = [...this.enemies.values()].filter((e) => g.t - e.seenAt < 15).sort((a, b) => b.seenAt - a.seenAt)[0];
      if (recent && (this.stance === "aggressive" || g.rnd() < 0.5)) this.exploreGoal = { x: recent.x, y: recent.y };
      else if (sup && Math.hypot(sup.x - p.x, sup.y - p.y) < 22 && g.rnd() < 0.6) this.exploreGoal = { x: sup.x, y: sup.y };
      else {
        const ex = this.explored!;
        let best: { x: number; y: number } | null = null;
        let bd = Infinity;
        for (let k = 0; k < 60; k++) {
          const x = 1 + Math.floor(g.rnd() * (g.map.w - 2));
          const y = 1 + Math.floor(g.rnd() * (g.map.h - 2));
          if (ex[y * g.map.w + x] || g.collides(x + 0.5, y + 0.5)) continue;
          const d = Math.hypot(x - p.x, y - p.y);
          if (d < bd) {
            bd = d;
            best = { x: x + 0.5, y: y + 0.5 };
          }
        }
        this.exploreGoal = best ?? { x: g.map.w / 2, y: g.map.h / 2 };
      }
    }
    return this.pathVector(g, p, this.exploreGoal.x, this.exploreGoal.y);
  }

  describeGoal(g: Game): string {
    const gl = this.goal;
    if (!gl) return this.cfg.explore ? "自动探索" : "无";
    switch (gl.k) {
      case "point": return `前往 (${gl.x.toFixed(1)}, ${gl.y.toFixed(1)})${gl.label ? ` ${gl.label}` : ""}`;
      case "follow": return `追踪 ${g.player(gl.id)?.name ?? gl.id}`;
      case "retreat": return "撤退中";
      case "hold": return "原地防守";
      case "patrol": return `巡逻 ${gl.points.length} 个点`;
      case "explore": return "自动探索";
    }
  }

  itemSlotByName(p: Player, name: string): number {
    const s = String(name).trim();
    const n = Number(s);
    if (Number.isInteger(n) && n >= 1 && n <= p.slots.length) return p.slots[n - 1] ? n - 1 : -1;
    const lower = s.toLowerCase();
    return p.slots.findIndex((sl) => {
      if (!sl) return false;
      const def = ITEMS[sl.itemId];
      return sl.itemId === lower || def.name === s || def.name.includes(s) || (s.length >= 2 && s.includes(def.name));
    });
  }
}
