// 战术层：把「当前战术」变成这一刻往哪走、打谁、什么时候开火。没有大模型也能完整打完一局。

import { T } from "../../shared/tiles.ts";
import { TACTIC_MAP, type PersonalityDef, type TacticId } from "../../shared/tactics.ts";
import type { WeaponId } from "../../shared/weapons.ts";
import type { Game } from "../game/sim.ts";
import type { Player } from "../game/types.ts";
import { dist, type Motor, type Track, type Vec } from "./motor.ts";

export interface PlayCtx {
  g: Game;
  p: Player;
  m: Motor;
  /** 看得见的敌人 */
  vis: Player[];
  personality: PersonalityDef;
  /** 被指定集火的敌人 */
  focusId: string | null;
  /** 最近一次喊救命的队友 */
  allyCall: { id: string; by: string | null; t: number } | null;
}

export interface PlayOut {
  mv: Vec;
  /** 要打的敌人 */
  targetId: string | null;
  /** 没有敌人时要打的点（补给箱） */
  aimPoint: Vec | null;
  /** auto：射程内就打；near：敌人靠近到 fireRange 才打 */
  fire: "auto" | "near";
  fireRange: number;
  /** 要不要躲子弹 */
  dodge: boolean;
  thought: string;
}

const PREF: Record<WeaponId, number> = { cannon: 7, mg: 4.5, sniper: 14, shotgun: 2.8, bounce: 6.5, mortar: 8, laser: 6.5, missile: 10 };

export function preferredRange(g: Game, p: Player): number {
  return Math.min(PREF[p.weapon.id], g.weaponRange(p, p.weapon) * 0.9);
}

const ZERO: Vec = { x: 0, y: 0 };

export class Playbook {
  anchor: Vec | null = null;
  private ambush: { spot: Vec | null; at: number } = { spot: null, at: -99 };
  private cover: { spot: Vec | null; at: number } = { spot: null, at: -99 };
  private crate: { spot: Vec | null; at: number } = { spot: null, at: -99 };
  private flankSide = 1;
  private flankFor = "";
  private strafeDir = 1;
  private strafeFlipAt = 0;
  private patrol = -1;
  private explore: Vec | null = null;
  private last: TacticId | null = null;

  run(tactic: TacticId, c: PlayCtx): PlayOut {
    const { g, p } = c;
    if (tactic !== this.last) {
      if (tactic === "hold") this.anchor = { x: p.x, y: p.y };
      if (tactic === "scout") this.patrol = -1;
      this.last = tactic;
    }
    // 组队专用战术在混战里退化成稳打
    if (TACTIC_MAP[tactic].teamOnly && !g.teams) tactic = "steady";
    switch (tactic) {
      case "charge": return this.charge(c);
      case "steady": return this.steady(c);
      case "kite": return this.kite(c);
      case "flank": return this.flank(c);
      case "ambush": return this.ambushPlay(c);
      case "supply": return this.supply(c, false);
      case "crates": return this.supply(c, true);
      case "survive": return this.survive(c);
      case "focus_weak": return this.focusWeak(c);
      case "hold": return this.hold(c);
      case "scout": return this.scout(c);
      case "strafe": return this.strafe(c);
      case "zone": return this.zone(c);
      case "regroup": return this.regroup(c);
      case "cover": return this.coverAlly(c);
    }
  }

  // ---------------- 小工具 ----------------

  private out(mv: Vec, target: Player | Track | null, thought: string, extra: Partial<PlayOut> = {}): PlayOut {
    return { mv, targetId: target?.id ?? null, aimPoint: null, fire: "auto", fireRange: 99, dodge: true, thought, ...extra };
  }

  private nearest<T extends Vec>(p: Vec, list: T[]): T | null {
    let best: T | null = null;
    let bd = Infinity;
    for (const e of list) {
      const d = dist(p, e);
      if (d < bd) {
        bd = d;
        best = e;
      }
    }
    return best;
  }

  private focused(c: PlayCtx): Player | null {
    if (!c.focusId) return null;
    return c.vis.find((e) => e.id === c.focusId) ?? null;
  }

  /** 看得见的敌人里最值得打的：血少 + 近 */
  private best(c: PlayCtx): Player | null {
    const f = this.focused(c);
    if (f) return f;
    let best: Player | null = null;
    let bs = Infinity;
    for (const e of c.vis) {
      const s = e.hp / e.maxHp + dist(c.p, e) / 20;
      if (s < bs) {
        bs = s;
        best = e;
      }
    }
    return best;
  }

  /** 保持距离对枪：太远就靠近，太近就后撤，打不到就换位置，距离合适就小幅横移 */
  private engage(c: PlayCtx, t: Player, want: number): Vec {
    const { g, p, m } = c;
    const d = dist(p, t);
    const lob = p.weapon.id === "mortar" || p.weapon.id === "bounce";
    if (!lob && !m.clearShot(g, p, t)) return m.pathVector(g, p, t.x, t.y);
    if (d > want + 1.5) return m.pathVector(g, p, t.x, t.y);
    if (d < want - 1.2) return m.fleeVector(g, p, t);
    const a = Math.atan2(t.y - p.y, t.x - p.x) + (Math.PI / 2) * (Math.sin(g.t * 0.7 + p.x) > 0 ? 1 : -1);
    return { x: Math.cos(a) * 0.5, y: Math.sin(a) * 0.5 };
  }

  /** 没看到人时：去最后见到敌人的地方，否则去没看过的地方 */
  private seek(c: PlayCtx, aggressive: boolean): { mv: Vec; thought: string } {
    const { g, p, m } = c;
    const last = m.recent(g, aggressive ? 20 : 10)[0];
    if (last && dist(p, last) > 1.5) return { mv: m.pathVector(g, p, last.x, last.y), thought: `去 ${last.name} 最后出现的地方` };
    if (!this.explore || dist(p, this.explore) < 1.5 || !g.inZone(this.explore.x, this.explore.y)) this.explore = m.unexplored(g, p);
    return { mv: m.pathVector(g, p, this.explore.x, this.explore.y), thought: "到处转转找人" };
  }

  // ---------------- 15 个战术 ----------------

  private charge(c: PlayCtx): PlayOut {
    const { g, p, m } = c;
    const t = this.focused(c) ?? this.nearest(p, c.vis);
    if (t) {
      const want = Math.max(1.4, preferredRange(g, p) * 0.5);
      const mv = dist(p, t) > want ? m.pathVector(g, p, t.x, t.y) : ZERO;
      return this.out(mv, t, `冲向 ${t.name}！`, { dodge: false });
    }
    const s = this.seek(c, true);
    return this.out(s.mv, null, s.thought, { dodge: false });
  }

  private steady(c: PlayCtx): PlayOut {
    const t = this.best(c);
    if (t) return this.out(this.engage(c, t, preferredRange(c.g, c.p)), t, `和 ${t.name} 保持距离对枪`);
    const s = this.seek(c, false);
    return this.out(s.mv, null, s.thought);
  }

  private kite(c: PlayCtx): PlayOut {
    const { g, p } = c;
    const t = this.focused(c) ?? this.nearest(p, c.vis);
    if (t) {
      const want = Math.max(preferredRange(g, p), g.weaponRange(p, p.weapon) * 0.85);
      return this.out(this.engage(c, t, want), t, `风筝 ${t.name}，打了就跑`);
    }
    const s = this.seek(c, false);
    return this.out(s.mv, null, s.thought);
  }

  private flank(c: PlayCtx): PlayOut {
    const { g, p, m } = c;
    const t: Player | Track | null = this.best(c) ?? m.recent(g, 12)[0] ?? null;
    if (!t) {
      const s = this.seek(c, true);
      return this.out(s.mv, null, s.thought);
    }
    if (t.id !== this.flankFor) {
      this.flankFor = t.id;
      this.flankSide = g.rnd() < 0.5 ? 1 : -1;
    }
    const d = dist(p, t);
    const r = Math.min(preferredRange(g, p), 6);
    const base = Math.atan2(p.y - t.y, p.x - t.x) + this.flankSide * 1.75;
    let fp = { x: t.x + Math.cos(base) * r, y: t.y + Math.sin(base) * r };
    if (g.collides(fp.x, fp.y)) {
      this.flankSide = -this.flankSide;
      const b2 = Math.atan2(p.y - t.y, p.x - t.x) + this.flankSide * 1.75;
      fp = { x: t.x + Math.cos(b2) * r, y: t.y + Math.sin(b2) * r };
    }
    const visible = c.vis.find((e) => e.id === t.id);
    if (dist(p, fp) > 1.5 && d > 2.5) return this.out(m.pathVector(g, p, fp.x, fp.y), visible ?? null, `绕到 ${t.name} 的侧面`);
    if (visible) return this.out(this.engage(c, visible, r), visible, `从侧面打 ${t.name}`);
    return this.out(m.pathVector(g, p, t.x, t.y), null, `摸到 ${t.name} 附近`);
  }

  private ambushPlay(c: PlayCtx): PlayOut {
    const { g, p, m } = c;
    if (g.t - this.ambush.at > 8 || (this.ambush.spot && !g.inZone(this.ambush.spot.x, this.ambush.spot.y))) {
      const spot = m.nearestTile(g, p, (t) => t === T.GRASS, 14);
      this.ambush = { spot: spot && g.inZone(spot.x, spot.y) ? spot : null, at: g.t };
    }
    const hurt = g.t - p.hurtAt < 2;
    const t = this.nearest(p, c.vis);
    const range = Math.min(g.weaponRange(p, p.weapon), p.weapon.id === "sniper" ? 16 : 6.5);
    const extra: Partial<PlayOut> = { fire: hurt ? "auto" : "near", fireRange: range, dodge: false };
    const spot = this.ambush.spot;
    if (spot && dist(p, spot) > 0.45) return this.out(m.pathVector(g, p, spot.x, spot.y), t, "去草丛里蹲着", extra);
    return this.out(ZERO, t, t && dist(p, t) < range ? `${t.name} 送上门了！` : "蹲着等人路过", extra);
  }

  private supply(c: PlayCtx, cratesFirst: boolean): PlayOut {
    const { g, p, m } = c;
    const enemy = this.nearest(p, c.vis);
    const near = enemy && dist(p, enemy) < 6 ? enemy : null;
    const pickups = g.objects.filter((o) => o.kind === "pickup" && g.tileVisible(p, o.x, o.y) && g.inZone(o.x, o.y));
    const pk = this.nearest(p, pickups);
    if (pk && (!cratesFirst || dist(p, pk) < 4)) return this.out(m.pathVector(g, p, pk.x, pk.y), near, "去捡掉在地上的道具");
    if (g.t - this.crate.at > 1 || (this.crate.spot && g.tile(this.crate.spot.x, this.crate.spot.y) !== T.CRATE)) {
      const spot = m.nearestTile(g, p, (t) => t === T.CRATE, cratesFirst ? 18 : 24);
      this.crate = { spot: spot && g.inZone(spot.x, spot.y) ? spot : null, at: g.t };
    }
    const cr = this.crate.spot;
    if (cr) {
      const d = dist(p, cr);
      // 站到能打到箱子的地方再开火
      const back = { x: cr.x - ((cr.x - p.x) / d) * 0.7, y: cr.y - ((cr.y - p.y) / d) * 0.7 };
      const canHit = d < Math.min(6, g.weaponRange(p, p.weapon)) && m.clearShot(g, p, back);
      const mv = canHit && d < 4 ? ZERO : m.pathVector(g, p, cr.x, cr.y);
      if (near) return this.out(mv, near, `一边拆箱子一边防着 ${near.name}`);
      return this.out(mv, null, "去拆补给箱", { aimPoint: canHit ? cr : null });
    }
    if (pk) return this.out(m.pathVector(g, p, pk.x, pk.y), near, "去捡掉在地上的道具");
    return this.steady(c);
  }

  private survive(c: PlayCtx): PlayOut {
    const { g, p, m } = c;
    const t = this.nearest(p, c.vis);
    const threat: Vec | null = t ?? (p.lastHit && g.t - p.lastHit.t < 4 ? p.lastHit : null) ?? m.recent(g, 5)[0] ?? null;
    if (!threat) {
      const grass = m.nearestTile(g, p, (x) => x === T.GRASS, 8);
      if (grass && g.inZone(grass.x, grass.y) && dist(p, grass) > 0.45) return this.out(m.pathVector(g, p, grass.x, grass.y), null, "找个草丛躲一躲");
      return this.out(ZERO, null, "先缓一口气");
    }
    const d = dist(p, threat);
    if (d < 4.5) return this.out(m.fleeVector(g, p, threat), t, t ? `躲开 ${t.name}！` : "快跑！");
    if (g.t - this.cover.at > 1) this.cover = { spot: m.coverPoint(g, p, threat), at: g.t };
    const cv = this.cover.spot;
    if (cv && dist(p, cv) > 0.5) return this.out(m.pathVector(g, p, cv.x, cv.y), t, "找掩体躲起来");
    if (cv) return this.out(ZERO, t, "躲在掩体后面");
    return this.out(m.fleeVector(g, p, threat), t, "往远处撤");
  }

  private focusWeak(c: PlayCtx): PlayOut {
    const { g, p, m } = c;
    let t: Player | null = this.focused(c);
    for (const e of c.vis) if (!t || e.hp < t.hp) t = e;
    if (t) return this.out(this.engage(c, t, preferredRange(g, p) * 0.8), t, `集火血最少的 ${t.name}`);
    const weak = [...m.enemies.values()].filter((e) => g.t - e.seenAt < 15).sort((a, b) => a.hp - b.hp)[0];
    if (weak) return this.out(m.pathVector(g, p, weak.x, weak.y), null, `去找残血的 ${weak.name}`);
    const s = this.seek(c, true);
    return this.out(s.mv, null, s.thought);
  }

  private hold(c: PlayCtx): PlayOut {
    const { g, p, m } = c;
    const a = this.anchor ?? (this.anchor = { x: p.x, y: p.y });
    const t = this.best(c);
    const mv = dist(p, a) > 0.8 ? m.pathVector(g, p, a.x, a.y) : ZERO;
    return this.out(mv, t, t ? `守住这里，打 ${t.name}` : "守在这里", { dodge: false });
  }

  private scout(c: PlayCtx): PlayOut {
    const { g, p, m } = c;
    const N = g.map.w;
    const cx = g.zone ? g.zone.x : N / 2;
    const cy = g.zone ? g.zone.y : N / 2;
    const R = g.zone ? Math.max(2, g.zoneRadius() * 0.6) : N * 0.3;
    const pts: Vec[] = [];
    for (let i = 0; i < 6; i++) pts.push({ x: cx + Math.cos((i / 6) * Math.PI * 2) * R, y: cy + Math.sin((i / 6) * Math.PI * 2) * R });
    if (this.patrol < 0) {
      let bi = 0;
      pts.forEach((q, i) => {
        if (dist(p, q) < dist(p, pts[bi])) bi = i;
      });
      this.patrol = bi;
    }
    let wp = pts[this.patrol % 6];
    if (dist(p, wp) < 1.8 || g.collides(wp.x, wp.y)) {
      this.patrol++;
      wp = pts[this.patrol % 6];
    }
    const t = this.nearest(p, c.vis);
    return this.out(m.pathVector(g, p, wp.x, wp.y), t, t ? `巡逻中发现了 ${t.name}` : "沿着地图巡逻");
  }

  private strafe(c: PlayCtx): PlayOut {
    const { g, p } = c;
    const t = this.focused(c) ?? this.nearest(p, c.vis);
    if (!t) {
      const s = this.seek(c, false);
      return this.out(s.mv, null, s.thought);
    }
    if (g.t > this.strafeFlipAt) {
      this.strafeDir = -this.strafeDir;
      this.strafeFlipAt = g.t + 0.6 + g.rnd() * 0.7;
    }
    const want = preferredRange(g, p);
    const d = dist(p, t);
    const a = Math.atan2(t.y - p.y, t.x - p.x);
    const radial = d > want + 1 ? 0.6 : d < want - 1 ? -0.6 : 0;
    let mv = { x: Math.cos(a + (Math.PI / 2) * this.strafeDir) + Math.cos(a) * radial, y: Math.sin(a + (Math.PI / 2) * this.strafeDir) + Math.sin(a) * radial };
    if (g.collides(p.x + mv.x * 0.6, p.y + mv.y * 0.6)) {
      this.strafeDir = -this.strafeDir;
      mv = { x: -mv.x, y: -mv.y };
    }
    return this.out(mv, t, `左右横跳和 ${t.name} 对枪`);
  }

  private zone(c: PlayCtx): PlayOut {
    const { g, p, m } = c;
    const center = g.zone ? { x: g.zone.x, y: g.zone.y } : { x: g.map.w / 2, y: g.map.h / 2 };
    const t = this.best(c);
    const near = g.zone ? Math.min(3.5, g.zoneRadius() * 0.5) : 4;
    if (dist(p, center) > near) return this.out(m.pathVector(g, p, center.x, center.y), t, "往安全区中心走");
    return this.out(t ? this.engage(c, t, preferredRange(g, p)) : ZERO, t, t ? `在圈里守着，打 ${t.name}` : "在圈中心等着");
  }

  private mates(c: PlayCtx): Player[] {
    return c.g.teammates(c.p).filter((o) => o.alive);
  }

  private regroup(c: PlayCtx): PlayOut {
    const { g, p, m } = c;
    const mate = this.nearest(p, this.mates(c));
    if (!mate) return this.steady(c);
    const t = this.best(c);
    if (dist(p, mate) > 2.8) return this.out(m.pathVector(g, p, mate.x, mate.y), t, `跟上 ${mate.name}`);
    return this.out(t ? this.engage(c, t, Math.min(preferredRange(g, p), 5)) : ZERO, t, t ? `和 ${mate.name} 一起打 ${t.name}` : `跟着 ${mate.name}`);
  }

  private coverAlly(c: PlayCtx): PlayOut {
    const { g, p, m } = c;
    const mates = this.mates(c);
    if (!mates.length) return this.steady(c);
    let mate: Player | null = null;
    let attacker: string | null = null;
    if (c.allyCall && g.t - c.allyCall.t < 6) {
      mate = mates.find((o) => o.id === c.allyCall!.id) ?? null;
      attacker = c.allyCall.by;
    }
    if (!mate) mate = mates.reduce((a, b) => (a.hp / a.maxHp < b.hp / b.maxHp ? a : b));
    const t = c.vis.find((e) => e.id === attacker) ?? this.nearest(mate, c.vis);
    const want = Math.min(preferredRange(g, p), 5);
    if (dist(p, mate) > want + 1) return this.out(m.pathVector(g, p, mate.x, mate.y), t, `去支援 ${mate.name}`);
    return this.out(t ? this.engage(c, t, want) : ZERO, t, t ? `掩护 ${mate.name}，打 ${t.name}` : `守在 ${mate.name} 身边`);
  }
}
