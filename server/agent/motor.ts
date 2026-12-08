// 运动小脑：记住看到过的敌人，寻路、逃跑、找掩体、躲子弹、防卡住、瞄准。

import { DT } from "../../shared/constants.ts";
import { blocksBullet, T } from "../../shared/tiles.ts";
import { WEAPONS } from "../../shared/weapons.ts";
import type { Game } from "../game/sim.ts";
import type { Player } from "../game/types.ts";
import { findPath, walkLine } from "../game/path.ts";

export interface Vec {
  x: number;
  y: number;
}

export interface Track {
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

export const dist = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);

export class Motor {
  enemies = new Map<string, Track>();
  explored: Uint8Array | null = null;
  private path: Vec[] = [];
  private pathKey = "";
  private pathAt = -99;
  private lastPos = { x: 0, y: 0, t: -99 };
  private stuckUntil = -1e9;
  private stuckDir: Vec = { x: 0, y: 0 };

  /** 更新敌人记录，返回当前看得见的敌人 */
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
      if (!pl || !pl.alive) this.enemies.delete(id);
    }
    if (!this.explored) this.explored = new Uint8Array(g.map.w * g.map.h);
    if (Math.floor(g.t * 2) !== Math.floor((g.t - DT) * 2)) {
      const mask = g.visibility(p).mask;
      for (let i = 0; i < mask.length; i++) if (mask[i]) this.explored[i] = 1;
    }
    return vis;
  }

  /** 最近见过的敌人（看不见的也算，越新越靠前） */
  recent(g: Game, within = 15): Track[] {
    return [...this.enemies.values()].filter((e) => g.t - e.seenAt < within).sort((a, b) => b.seenAt - a.seenAt);
  }

  clearShot(g: Game, a: Vec, b: Vec): boolean {
    const d = dist(a, b);
    const steps = Math.ceil(d * 4);
    for (let i = 1; i < steps; i++) {
      const x = a.x + ((b.x - a.x) * i) / steps;
      const y = a.y + ((b.y - a.y) * i) / steps;
      if (blocksBullet(g.tile(x, y))) return false;
    }
    return true;
  }

  /** 预判瞄准 */
  aimAt(p: Player, t: Vec & { id?: string }, lead: boolean): Vec {
    let tx = t.x;
    let ty = t.y;
    if (lead && t.id) {
      const tr = this.enemies.get(t.id);
      const sp = WEAPONS[p.weapon.id].speed || 20;
      if (tr) {
        const time = Math.min(1.2, dist(p, t) / sp);
        tx += tr.vx * time;
        ty += tr.vy * time;
      }
    }
    return { x: tx, y: ty };
  }

  pathVector(g: Game, p: Player, x: number, y: number): Vec {
    const dx = x - p.x;
    const dy = y - p.y;
    const d = Math.hypot(dx, dy);
    if (d < 0.25) return { x: 0, y: 0 };
    if (d < 12 && walkLine(g.map, p.x, p.y, x, y, 0.36)) return { x: dx / d, y: dy / d };
    const key = `${Math.floor(x)},${Math.floor(y)}`;
    if (key !== this.pathKey || g.t - this.pathAt > 1.5 || !this.path.length) {
      this.path = findPath(g.map, p.x, p.y, x, y) ?? [];
      this.pathKey = key;
      this.pathAt = g.t;
    }
    while (this.path.length > 1 && dist(this.path[0], p) < 0.3) this.path.shift();
    // 能直接走到后面的路点就跳过前面的
    while (this.path.length > 1 && walkLine(g.map, p.x, p.y, this.path[1].x, this.path[1].y, 0.36)) this.path.shift();
    const wp = this.path[0];
    if (!wp) return { x: dx / d, y: dy / d };
    const wd = dist(wp, p) || 1;
    return { x: (wp.x - p.x) / wd, y: (wp.y - p.y) / wd };
  }

  /** 往远离 from 的方向跑，偏好草丛和有掩体的位置 */
  fleeVector(g: Game, p: Player, from: Vec): Vec {
    let best = { x: p.x - from.x, y: p.y - from.y };
    let bestScore = -Infinity;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const nx = p.x + Math.cos(a) * 1.5;
      const ny = p.y + Math.sin(a) * 1.5;
      if (!walkLine(g.map, p.x, p.y, nx, ny, 0.36)) continue;
      let score = Math.hypot(nx - from.x, ny - from.y);
      if (g.tile(nx, ny) === T.GRASS) score += 0.8;
      if (!this.clearShot(g, from, { x: nx, y: ny })) score += 1.5;
      if (!g.inZone(nx, ny)) score -= 3;
      if (score > bestScore) {
        bestScore = score;
        best = { x: Math.cos(a), y: Math.sin(a) };
      }
    }
    return best;
  }

  /** 附近一个 from 打不到的位置 */
  coverPoint(g: Game, p: Player, from: Vec): Vec | null {
    let best: Vec | null = null;
    let bd = Infinity;
    for (let dy = -6; dy <= 6; dy++)
      for (let dx = -6; dx <= 6; dx++) {
        const x = Math.floor(p.x) + dx + 0.5;
        const y = Math.floor(p.y) + dy + 0.5;
        if (g.collides(x, y) || !g.inZone(x, y)) continue;
        if (this.clearShot(g, from, { x, y }) && g.tile(x, y) !== T.GRASS) continue;
        const d = Math.hypot(x - p.x, y - p.y) - Math.hypot(x - from.x, y - from.y) * 0.3;
        if (d < bd) {
          bd = d;
          best = { x, y };
        }
      }
    return best;
  }

  /** 最近的某种格子（按直线距离） */
  nearestTile(g: Game, p: Vec, want: (t: number) => boolean, radius: number): Vec | null {
    let best: Vec | null = null;
    let bd = Infinity;
    const cx = Math.floor(p.x);
    const cy = Math.floor(p.y);
    for (let y = Math.max(1, cy - radius); y <= Math.min(g.map.h - 2, cy + radius); y++)
      for (let x = Math.max(1, cx - radius); x <= Math.min(g.map.w - 2, cx + radius); x++) {
        if (!want(g.map.tiles[y * g.map.w + x])) continue;
        const d = Math.hypot(x + 0.5 - p.x, y + 0.5 - p.y);
        if (d < bd) {
          bd = d;
          best = { x: x + 0.5, y: y + 0.5 };
        }
      }
    return best;
  }

  /** 离自己最近的一块没去看过的空地 */
  unexplored(g: Game, p: Player): Vec {
    const ex = this.explored;
    let best: Vec | null = null;
    let bd = Infinity;
    for (let k = 0; k < 80; k++) {
      const x = 1 + Math.floor(g.rnd() * (g.map.w - 2));
      const y = 1 + Math.floor(g.rnd() * (g.map.h - 2));
      if ((ex && ex[y * g.map.w + x]) || g.collides(x + 0.5, y + 0.5) || !g.inZone(x + 0.5, y + 0.5)) continue;
      const d = Math.hypot(x - p.x, y - p.y);
      if (d < bd) {
        bd = d;
        best = { x: x + 0.5, y: y + 0.5 };
      }
    }
    return best ?? { x: g.map.w / 2, y: g.map.h / 2 };
  }

  /** 正朝自己飞来的子弹 */
  incoming(g: Game, p: Player): { x: number; y: number; vx: number; vy: number }[] {
    const out = [];
    for (const b of g.bullets) {
      if (b.owner === p.id || (g.teams && b.team === p.team)) continue;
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

  /** 躲子弹：往垂直于弹道、远离弹道的一侧闪 */
  dodge(g: Game, p: Player): Vec | null {
    const inc = this.incoming(g, p);
    if (!inc.length) return null;
    const b = inc[0];
    const sp = Math.hypot(b.vx, b.vy) || 1;
    let px = -b.vy / sp;
    let py = b.vx / sp;
    if ((p.x - b.x) * px + (p.y - b.y) * py < 0) {
      px = -px;
      py = -py;
    }
    if (g.collides(p.x + px * 0.5, p.y + py * 0.5)) {
      px = -px;
      py = -py;
    }
    return { x: px, y: py };
  }

  /** 卡住检测：一段时间没动就随机换个方向走一下 */
  unstick(g: Game, p: Player, mv: Vec): Vec {
    if (g.t - this.lastPos.t > 0.8) {
      const moved = Math.hypot(p.x - this.lastPos.x, p.y - this.lastPos.y);
      if (Math.hypot(mv.x, mv.y) > 0.3 && moved < 0.2 && !p.launch) {
        this.stuckUntil = g.t + 0.5;
        const a = g.rnd() * Math.PI * 2;
        this.stuckDir = { x: Math.cos(a), y: Math.sin(a) };
        this.pathAt = -99;
      }
      this.lastPos = { x: p.x, y: p.y, t: g.t };
    }
    return g.t < this.stuckUntil ? this.stuckDir : mv;
  }
}
