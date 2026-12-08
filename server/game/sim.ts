// 服务端权威对局模拟：移动与地图机关、武器、子弹、道具、迷雾、组队、选卡、缩圈。

import {
  DT, PICK_INTERVAL, PICK_WINDOW, WEAPON_PICK_WINDOW, PLAYER_RADIUS, PLAYER_SPEED, PLAYER_MAX_HP, VISION_RADIUS,
  GRASS_REVEAL_DIST, BASE_ACTIVE_SLOTS, REGULAR_TIME, ZONE_SHRINK_TIME, ZONE_MIN_RADIUS, ZONE_DPS_BASE, ZONE_DPS_STEP,
} from "../../shared/constants.ts";
import { T, isSolid, blocksBullet, tileAt, computeVisibleTiles, isBelt, beltDir, WALL_HP, CRATE_HP, type VisionSource } from "../../shared/tiles.ts";
import { WEAPONS, WEAPON_IDS, MAX_WEAPON_LEVEL, type WeaponId } from "../../shared/weapons.ts";
import { ITEMS, ITEM_LIST, type Rarity } from "../../shared/items.ts";
import type { GameMode } from "../../shared/constants.ts";
import type {
  Snapshot, PlayerView, SelfView, BulletView, ObjectView, EffectView, LogEntry, PickOffer, Standing, GameInit, MapTheme, ZoneView,
} from "../../shared/protocol.ts";
import type { TacticId } from "../../shared/tactics.ts";
import { generateMap, mulberry32, type GameMap } from "./map.ts";
import type { Player, PlayerSetup, Bullet, GameObject, Sound, AgentEvent, WeaponState, Offer, Intent } from "./types.ts";
import { applyPassive, useActive } from "./items.ts";

export type { PlayerSetup } from "./types.ts";

export interface Controller {
  /** 每 tick 调用，写入 p.intent */
  tick(game: Game, p: Player): void;
  onEvent?(game: Game, p: Player, ev: AgentEvent): void;
  /** 选卡开始时调用，可异步给出建议 */
  onOffer?(game: Game, p: Player, offer: Offer): void;
  /** 当前目标（追踪弹用） */
  currentTarget?(): string | null;
  /** 给玩家自己看的智能体状态 */
  selfInfo?(): { tactic: TacticId | null; byPlayer: boolean; moveTarget: { x: number; y: number } | null };
  stats?(): { llmCalls: number; says?: number; tacticsUsed?: number };
  thoughts?(): LogEntry[];
  dispose?(): void;
}

export interface GameOptions {
  seed?: number;
  regularTime?: number;
  mode?: GameMode;
  theme?: MapTheme;
}

const RARITY_ORDER: Rarity[] = ["common", "rare", "epic", "legendary"];

export function emptyIntent(aim = 0): Intent {
  return { mx: 0, my: 0, aim, aimX: 0, aimY: 0, fire: false, uses: [] };
}

function newWeapon(id: WeaponId): WeaponState {
  return { id, level: 1, cd: 0, charge: 0, heat: 0, overheatUntil: -1e9, dmgBonus: 0 };
}

export function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export class Game {
  map: GameMap;
  mode: GameMode;
  teams: boolean;
  t: number;
  phase: Snapshot["phase"] = "weapon_pick";
  regularTime: number;
  players: Player[] = [];
  bullets: Bullet[] = [];
  objects: GameObject[] = [];
  sounds: Sound[] = [];
  effects: EffectView[] = [];
  tileChanges: [number, number][] = [];
  controllers = new Map<string, Controller>();
  logs: { entry: LogEntry; to: string | "all" | `team:${number}` }[] = [];
  rnd: () => number;
  nextId = 1;
  pickRound = 0;
  ended = false;
  winnerTeam: number | null = null;
  zone: { x: number; y: number; r0: number; startT: number } | null = null;
  private crateRespawn = new Map<number, number>();
  private teamOut = new Map<number, number>(); // 队伍 -> 全灭时间
  private lastUseError = new Map<string, { text: string; t: number }>();
  private seenPrev = new Map<string, Set<string>>();
  visCache = new Map<string, { mask: Uint8Array; sources: VisionSource[] }>();

  constructor(setups: PlayerSetup[], opts: GameOptions = {}) {
    const seed = opts.seed || Math.floor(Math.random() * 1e9);
    this.rnd = mulberry32(seed ^ 0x5bd1e995);
    this.mode = opts.mode ?? "ffa";
    this.teams = this.mode !== "ffa";
    const theme = opts.theme ?? (["candy", "island", "factory"] as MapTheme[])[seed % 3];
    this.map = generateMap({ players: setups.length, teams: this.teams, theme, seed });
    this.regularTime = opts.regularTime ?? REGULAR_TIME;
    this.t = -WEAPON_PICK_WINDOW;
    // 出生点：组队按队伍分，混战打乱
    const spawns = [...this.map.spawns];
    for (let i = spawns.length - 1; i > 0; i--) {
      const j = Math.floor(this.rnd() * (i + 1));
      [spawns[i], spawns[j]] = [spawns[j], spawns[i]];
    }
    const used = new Set<number>();
    for (const s of setups) {
      const team = this.teams ? s.team : -1;
      let idx = spawns.findIndex((sp, i) => !used.has(i) && (!this.teams || sp.team === team));
      if (idx < 0) idx = spawns.findIndex((_, i) => !used.has(i));
      if (idx < 0) idx = 0;
      used.add(idx);
      const sp = spawns[idx];
      const c = this.map.w / 2;
      const aim = Math.atan2(c - sp.y, c - sp.x);
      this.players.push({
        ...s,
        team,
        x: sp.x, y: sp.y, vx: 0, vy: 0, aim,
        hp: PLAYER_MAX_HP, maxHp: PLAYER_MAX_HP, alive: true, diedAt: 0, place: 0,
        weapon: newWeapon("cannon"), passives: {}, slots: [null, null, null],
        intent: emptyIntent(aim),
        shieldUntil: -1e9, cloakUntil: -1e9, invulnUntil: -1e9, revealedUntil: -1e9, radarUntil: -1e9,
        totemUsed: false, launch: null, portalCd: 0, bounceCd: 0,
        offer: null, next: { pickCount: 1, rerolls: 0 }, optionCount: 3,
        kills: 0, damage: 0, crates: 0, longestKill: 0, hurtAt: -99, lastHit: null,
        thought: "", say: "", sayUntil: -1, lastFireSoundAt: -99, aliveAtZone: false,
      });
    }
  }

  // ---------------- 工具函数 ----------------

  id(): number {
    return this.nextId++;
  }
  player(id: string): Player | undefined {
    return this.players.find((p) => p.id === id);
  }
  alivePlayers(): Player[] {
    return this.players.filter((p) => p.alive);
  }
  /** 同一队（或就是自己）；混战里只有自己算 */
  allies(a: Player, b: Player): boolean {
    return a.id === b.id || (this.teams && a.team === b.team);
  }
  teammates(p: Player): Player[] {
    return this.players.filter((o) => o !== p && this.allies(p, o));
  }
  tile(x: number, y: number): number {
    return tileAt(this.map, x, y);
  }
  setTile(ix: number, iy: number, t: number): void {
    if (ix <= 0 || iy <= 0 || ix >= this.map.w - 1 || iy >= this.map.h - 1) return;
    const i = iy * this.map.w + ix;
    if (this.map.tiles[i] === t) return;
    this.map.tiles[i] = t;
    this.map.hp[i] = t === T.WALL ? WALL_HP : t === T.CRATE ? CRATE_HP : 0;
    this.tileChanges.push([i, t]);
  }
  log(text: string, kind: LogEntry["kind"] = "event", to: Game["logs"][number]["to"] = "all", who?: string): void {
    this.logs.push({ entry: { t: Math.max(0, this.t), kind, text, who }, to });
  }
  /** 只给这个人和他的队友看的日志 */
  logTeam(p: Player, text: string, kind: LogEntry["kind"]): void {
    this.log(text, kind, this.teams ? `team:${p.team}` : p.id, p.id);
  }
  emit(p: Player, ev: AgentEvent): void {
    this.controllers.get(p.id)?.onEvent?.(this, p, ev);
  }
  effect(e: EffectView): void {
    this.effects.push(e);
  }
  sound(x: number, y: number, kind: string, owner: string): void {
    this.sounds.push({ x, y, t: this.t, kind, owner });
  }
  hasPassive(p: Player, id: string): number {
    return p.passives[id] ?? 0;
  }
  /** 智能体喊一句话（头顶气泡，所有看得见的人都能看到） */
  shout(p: Player, text: string): void {
    p.say = text.slice(0, 40);
    p.sayUntil = this.t + 3.5;
    this.log(`${p.name}：${p.say}`, "say", "all", p.id);
  }

  smokeAt = (x: number, y: number): boolean => {
    for (const o of this.objects) if (o.kind === "smoke" && Math.hypot(o.x - x, o.y - y) < o.r) return true;
    return false;
  };

  visionRadius(p: Player): number {
    return VISION_RADIUS + 2 * this.hasPassive(p, "eagle");
  }

  /** 一个人自己的视野来源 */
  ownSources(p: Player): VisionSource[] {
    const out: VisionSource[] = [];
    if (!p.alive) return out;
    out.push({ x: p.x, y: p.y, r: this.visionRadius(p) });
    if (this.t < p.radarUntil) out.push({ x: p.x, y: p.y, r: 15, xray: true });
    for (const o of this.objects) if (o.owner === p.id && o.kind === "turret") out.push({ x: o.x, y: o.y, r: 5 });
    return out;
  }

  /** 视野（组队时和队友共享） */
  visibility(p: Player): { mask: Uint8Array; sources: VisionSource[] } {
    const key = this.teams ? `team${p.team}` : p.id;
    let v = this.visCache.get(key);
    if (!v) {
      const sources = this.teams ? this.players.filter((o) => this.allies(p, o)).flatMap((o) => this.ownSources(o)) : this.ownSources(p);
      v = { sources, mask: computeVisibleTiles(this.map, sources, this.smokeAt) };
      this.visCache.set(key, v);
    }
    return v;
  }

  tileVisible(viewer: Player, x: number, y: number): boolean {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= this.map.w || iy >= this.map.h) return false;
    return this.visibility(viewer).mask[iy * this.map.w + ix] === 1;
  }

  /** viewer 这一方能不能看到 target（迷雾、草丛、隐身规则都在这里） */
  canSee(viewer: Player, target: Player): boolean {
    if (!target.alive) return false;
    if (this.allies(viewer, target)) return true;
    if (this.t < target.revealedUntil) return true;
    const eyes = this.teams ? this.players.filter((o) => o.alive && this.allies(viewer, o)) : [viewer];
    if (eyes.some((e) => this.t < e.radarUntil && Math.hypot(e.x - target.x, e.y - target.y) <= 15)) return true;
    if (!this.tileVisible(viewer, target.x, target.y)) return false;
    if (this.t < target.cloakUntil) return false;
    if (this.tile(target.x, target.y) === T.GRASS) {
      if (!eyes.some((e) => Math.hypot(e.x - target.x, e.y - target.y) <= GRASS_REVEAL_DIST)) return false;
    }
    return true;
  }

  visibleEnemies(p: Player): Player[] {
    return this.players.filter((o) => !this.allies(p, o) && this.canSee(p, o));
  }

  // ---------------- 主循环 ----------------

  step(): void {
    if (this.ended) return;
    this.t += DT;
    this.visCache.clear();
    this.effects = [];
    if (this.phase === "weapon_pick") {
      if (this.t >= 0) {
        for (const p of this.players) if (p.offer) this.resolveOfferTimeout(p);
        this.phase = "battle";
        this.log("战斗开始！", "system");
      } else if (this.players.every((p) => !p.offer) && this.t > -WEAPON_PICK_WINDOW + 1) {
        this.t = 0;
        this.phase = "battle";
        this.log("所有人都选好了武器，战斗开始！", "system");
      }
    }
    if (this.phase === "weapon_pick") {
      if (this.t <= -WEAPON_PICK_WINDOW + DT * 1.5) this.startWeaponPick();
      return;
    }
    if (this.phase === "battle" && this.t >= this.regularTime) this.startZone();
    const round = Math.floor(this.t / PICK_INTERVAL);
    if (round > this.pickRound) {
      this.pickRound = round;
      this.startItemRound(round);
    }
    for (const p of this.players) if (p.offer && this.t >= p.offer.deadline) this.resolveOfferTimeout(p);

    const alive = this.alivePlayers();
    for (const p of alive) {
      p.intent.uses = [];
      const c = this.controllers.get(p.id);
      try {
        c?.tick(this, p);
      } catch (e) {
        this.log(`智能体运行出错：${(e as Error).message}`, "error", p.id);
      }
    }
    for (const p of alive) this.movePlayer(p);
    for (const p of alive) this.updateWeapon(p);
    for (const p of alive) {
      for (const u of p.intent.uses) {
        const err = useActive(this, p, u.slot, u);
        if (err) {
          const last = this.lastUseError.get(p.id);
          if (!last || last.text !== err || this.t - last.t > 8) {
            this.lastUseError.set(p.id, { text: err, t: this.t });
            this.log(err, "error", p.id);
            this.emit(p, { type: "intel", text: `道具使用失败：${err}` });
          }
        }
      }
      for (const s of p.slots) if (s) s.cd = Math.max(0, s.cd - DT);
    }
    this.updateBullets();
    this.updateObjects();
    this.updateCrates();
    this.updateZone();
    this.updateSeen();
    this.sounds = this.sounds.filter((s) => this.t - s.t < 4);
    this.resolveDeaths();
  }

  // ---------------- 移动与地图机关 ----------------

  speedOf(p: Player): number {
    let s = PLAYER_SPEED * (1 + 0.15 * this.hasPassive(p, "engine"));
    if (p.weapon.id === "sniper" && p.weapon.charge > 0) s *= 0.5;
    return s;
  }

  collides(x: number, y: number, r = PLAYER_RADIUS): boolean {
    for (const [ox, oy] of [[-r, -r], [r, -r], [-r, r], [r, r]]) if (isSolid(this.tile(x + ox, y + oy))) return true;
    return false;
  }

  tryMove(p: { x: number; y: number }, dx: number, dy: number): boolean {
    const nx = p.x + dx;
    const ny = p.y + dy;
    if (this.collides(nx, ny)) return false;
    p.x = nx;
    p.y = ny;
    return true;
  }

  movePlayer(p: Player): void {
    p.portalCd = Math.max(0, p.portalCd - DT);
    p.bounceCd = Math.max(0, p.bounceCd - DT);
    if (p.launch) {
      const dx = p.launch.x - p.x;
      const dy = p.launch.y - p.y;
      const d = Math.hypot(dx, dy);
      const stepLen = p.launch.speed * DT;
      if (d <= stepLen) {
        this.tryMove(p, dx, dy);
        p.launch = null;
      } else if (!this.tryMove(p, (dx / d) * stepLen, (dy / d) * stepLen)) p.launch = null;
      this.tileEffects(p);
      return;
    }
    let mx = p.intent.mx;
    let my = p.intent.my;
    const m = Math.hypot(mx, my);
    if (m > 1) {
      mx /= m;
      my /= m;
    }
    const sp = this.speedOf(p);
    const here = this.tile(p.x, p.y);
    if (here === T.ICE) {
      // 冰面：有惯性
      p.vx += (mx * sp - p.vx) * Math.min(1, DT * 1.5);
      p.vy += (my * sp - p.vy) * Math.min(1, DT * 1.5);
    } else {
      p.vx = mx * sp;
      p.vy = my * sp;
    }
    let ex = 0;
    let ey = 0;
    if (isBelt(here)) {
      const d = beltDir(here);
      ex = d.x * 2.4;
      ey = d.y * 2.4;
    }
    const okx = this.tryMove(p, (p.vx + ex) * DT, 0);
    const oky = this.tryMove(p, 0, (p.vy + ey) * DT);
    if (!okx) p.vx = 0;
    if (!oky) p.vy = 0;
    // 人和人之间互相推开
    for (const o of this.players) {
      if (o === p || !o.alive) continue;
      const dx = p.x - o.x;
      const dy = p.y - o.y;
      const d = Math.hypot(dx, dy);
      const min = PLAYER_RADIUS * 2;
      if (d < min && d > 0.0001) {
        const push = (min - d) / 2;
        this.tryMove(p, (dx / d) * push, (dy / d) * push);
      }
    }
    this.tileEffects(p);
  }

  /** 踩到弹射板、传送门 */
  tileEffects(p: Player): void {
    const ix = Math.floor(p.x);
    const iy = Math.floor(p.y);
    const i = iy * this.map.w + ix;
    const t = this.map.tiles[i];
    if (t === T.BOUNCE && p.bounceCd <= 0 && !p.launch) {
      let a = Math.atan2(p.vy, p.vx);
      if (Math.hypot(p.vx, p.vy) < 0.3) a = p.aim;
      p.launch = { x: p.x + Math.cos(a) * 4.5, y: p.y + Math.sin(a) * 4.5, speed: 13 };
      p.bounceCd = 1;
      this.effect({ kind: "bounce", x: ix + 0.5, y: iy + 0.5, color: p.color });
      this.sound(p.x, p.y, "弹射", p.id);
    }
    if (t === T.PORTAL && p.portalCd <= 0) {
      const j = this.map.portalPair.get(i);
      if (j !== undefined) {
        const tx = (j % this.map.w) + 0.5;
        const ty = Math.floor(j / this.map.w) + 0.5;
        this.effect({ kind: "teleport", x: p.x, y: p.y, x2: tx, y2: ty, color: p.color });
        p.x = tx;
        p.y = ty;
        p.launch = null;
        p.portalCd = 1.5;
      }
    }
  }

  teleport(p: Player, x: number, y: number): boolean {
    if (this.collides(x, y)) {
      for (let r = 0.5; r <= 2; r += 0.5)
        for (let a = 0; a < Math.PI * 2; a += Math.PI / 4) {
          const tx = x + Math.cos(a) * r;
          const ty = y + Math.sin(a) * r;
          if (!this.collides(tx, ty)) {
            p.x = tx;
            p.y = ty;
            return true;
          }
        }
      return false;
    }
    p.x = x;
    p.y = y;
    return true;
  }

  // ---------------- 武器 ----------------

  weaponDamage(p: Player, w: WeaponState): number {
    let d = WEAPONS[w.id].damage * (1 + 0.25 * (w.level - 1) + w.dmgBonus);
    if (this.hasPassive(p, "berserk") && p.hp < p.maxHp * 0.3) d *= 1.4;
    return d;
  }
  weaponRange(_p: Player, w: WeaponState): number {
    return WEAPONS[w.id].range;
  }
  weaponCooldown(p: Player, w: WeaponState): number {
    return WEAPONS[w.id].cooldown * Math.pow(0.9, w.level - 1) * Math.pow(0.8, this.hasPassive(p, "reload"));
  }

  updateWeapon(p: Player): void {
    const it = p.intent;
    p.aim = it.aim;
    const w = p.weapon;
    w.cd = Math.max(0, w.cd - DT);
    if (w.id === "laser" && !it.fire) w.heat = Math.max(0, w.heat - 50 * DT);
    if (!it.fire || p.launch) {
      w.charge = 0;
      return;
    }
    this.fireWeapon(p, w);
  }

  fireWeapon(p: Player, w: WeaponState): void {
    const def = WEAPONS[w.id];
    if (w.id === "laser") {
      if (this.t < w.overheatUntil) return;
      w.heat += 33 * DT;
      if (w.heat >= 100) {
        w.heat = 0;
        w.overheatUntil = this.t + 2;
      }
      this.fireLaser(p, w);
      if (this.t - p.lastFireSoundAt > 0.5) {
        this.sound(p.x, p.y, "激光", p.id);
        p.lastFireSoundAt = this.t;
      }
      p.cloakUntil = Math.min(p.cloakUntil, this.t);
      return;
    }
    if (w.cd > 0) return;
    if (w.id === "sniper") {
      const need = Math.max(0.4, 1 - 0.2 * (w.level - 1));
      w.charge += DT;
      if (w.charge < need) return;
      w.charge = 0;
    }
    w.cd = this.weaponCooldown(p, w);
    p.cloakUntil = Math.min(p.cloakUntil, this.t);
    if (this.t - p.lastFireSoundAt > 0.4) {
      this.sound(p.x, p.y, def.name, p.id);
      p.lastFireSoundAt = this.t;
    }
    const dmg = this.weaponDamage(p, w);
    const range = this.weaponRange(p, w);
    const a = p.aim;
    const twin = this.hasPassive(p, "twin");
    this.effect({ kind: "muzzle", x: p.x + Math.cos(a) * 0.5, y: p.y + Math.sin(a) * 0.5, r: a, color: p.color });
    switch (w.id) {
      case "mortar": {
        const dx = p.intent.aimX - p.x;
        const dy = p.intent.aimY - p.y;
        const d = Math.min(range, Math.hypot(dx, dy) || range);
        const tx = p.x + Math.cos(a) * d;
        const ty = p.y + Math.sin(a) * d;
        for (let k = 0; k <= twin; k++) {
          const off = k === 0 ? 0 : 0.8 * k;
          this.addObject({
            kind: "mortar_mark", owner: p.id, x: tx + Math.cos(a + Math.PI / 2) * off, y: ty + Math.sin(a + Math.PI / 2) * off,
            r: 1.5, until: this.t + 0.8, hp: 0, cd: 0, data: { dmg },
          });
        }
        return;
      }
      case "shotgun": {
        const n = 5 + 2 * (w.level - 1);
        for (let i = 0; i < n; i++) this.spawnBullet(p, w, a + (i / (n - 1) - 0.5) * 0.55, dmg, range, 0);
        return;
      }
      case "mg": {
        this.spawnBullet(p, w, a + (this.rnd() - 0.5) * 0.12, dmg, range, 0);
        for (let k = 1; k <= twin; k++) this.spawnBullet(p, w, a, dmg, range, 0.25 * k);
        return;
      }
      default: {
        this.spawnBullet(p, w, a, dmg, range, 0);
        for (let k = 1; k <= twin; k++) this.spawnBullet(p, w, a, dmg, range, 0.28 * (k % 2 ? k : -k));
      }
    }
  }

  spawnBullet(p: Player, w: WeaponState, a: number, dmg: number, range: number, offset: number): void {
    const def = WEAPONS[w.id];
    const ox = Math.cos(a + Math.PI / 2) * offset;
    const oy = Math.sin(a + Math.PI / 2) * offset;
    this.bullets.push({
      id: this.id(), owner: p.id, team: p.team, color: p.color,
      x: p.x + Math.cos(a) * 0.5 + ox, y: p.y + Math.sin(a) * 0.5 + oy,
      vx: Math.cos(a) * def.speed, vy: Math.sin(a) * def.speed,
      dmg, range, bounces: w.id === "bounce" ? 2 + (w.level - 1) : 0,
      pierce: this.hasPassive(p, "pierce"), hit: new Set(), kind: w.id === "missile" ? "missile" : "shell",
      splash: this.hasPassive(p, "explosive") > 0,
      targetId: w.id === "missile" ? this.missileTarget(p) : null,
      lifesteal: this.hasPassive(p, "lifesteal") > 0,
    });
  }

  missileTarget(p: Player): string | null {
    const t = this.controllers.get(p.id)?.currentTarget?.();
    if (t) return t;
    let best: Player | null = null;
    let bd = Infinity;
    for (const e of this.visibleEnemies(p)) {
      const d = Math.hypot(e.x - p.x, e.y - p.y);
      if (d < bd) {
        bd = d;
        best = e;
      }
    }
    return best?.id ?? null;
  }

  fireLaser(p: Player, w: WeaponState): void {
    const range = this.weaponRange(p, w);
    const dps = this.weaponDamage(p, w);
    const cx = Math.cos(p.aim);
    const cy = Math.sin(p.aim);
    let end = range;
    let hitP: Player | null = null;
    let hitO: GameObject | null = null;
    for (let d = 0.5; d <= range; d += 0.1) {
      const x = p.x + cx * d;
      const y = p.y + cy * d;
      const t = this.tile(x, y);
      if (blocksBullet(t)) {
        end = d;
        if (t === T.CRATE || t === T.WALL) this.hitTile(Math.floor(x), Math.floor(y), DT * 1.5, p);
        break;
      }
      const target = this.players.find((o) => o.alive && !this.allies(p, o) && Math.hypot(o.x - x, o.y - y) < PLAYER_RADIUS + 0.05);
      if (target) {
        hitP = target;
        end = d;
        break;
      }
      const obj = this.objects.find((o) => this.isHittableObject(o, p) && Math.hypot(o.x - x, o.y - y) < 0.45);
      if (obj) {
        hitO = obj;
        end = d;
        break;
      }
    }
    this.effect({ kind: "laser", x: p.x, y: p.y, x2: p.x + cx * end, y2: p.y + cy * end, color: p.color });
    if (hitP) this.damage(hitP, dps * DT, p, p.x, p.y, { lifesteal: this.hasPassive(p, "lifesteal") > 0 });
    if (hitO) this.damageObject(hitO, dps * DT);
  }

  // ---------------- 子弹 ----------------

  isHittableObject(o: GameObject, by: Player): boolean {
    if (o.kind !== "turret") return false;
    const owner = this.player(o.owner);
    return !owner || !this.allies(owner, by);
  }

  updateBullets(): void {
    const keep: Bullet[] = [];
    for (const b of this.bullets) if (this.moveBullet(b)) keep.push(b);
    // 导弹可以被敌方子弹打爆
    const dead = new Set<Bullet>();
    for (const m of keep) {
      if (m.kind !== "missile") continue;
      for (const b of keep) {
        if (b === m || dead.has(b) || b.owner === m.owner || (this.teams && b.team === m.team)) continue;
        if (Math.hypot(b.x - m.x, b.y - m.y) < 0.4) {
          dead.add(m);
          dead.add(b);
          this.effect({ kind: "explosion", x: m.x, y: m.y, r: 0.6 });
        }
      }
    }
    this.bullets = keep.filter((b) => !dead.has(b));
  }

  /** 返回 false 表示子弹消失 */
  moveBullet(b: Bullet): boolean {
    if (b.kind === "missile" && b.targetId) {
      const t = this.player(b.targetId);
      if (t && t.alive) {
        const want = Math.atan2(t.y - b.y, t.x - b.x);
        const cur = Math.atan2(b.vy, b.vx);
        const d = angleDiff(want, cur);
        const turn = Math.max(-2.4 * DT, Math.min(2.4 * DT, d));
        const sp = Math.hypot(b.vx, b.vy);
        b.vx = Math.cos(cur + turn) * sp;
        b.vy = Math.sin(cur + turn) * sp;
      }
    }
    const sp = Math.hypot(b.vx, b.vy);
    const steps = Math.max(1, Math.ceil((sp * DT) / 0.2));
    const owner = this.player(b.owner);
    for (let s = 0; s < steps; s++) {
      const sx = (b.vx * DT) / steps;
      const sy = (b.vy * DT) / steps;
      b.range -= Math.hypot(sx, sy);
      if (b.range <= 0) return false;
      const nx = b.x + sx;
      const ny = b.y + sy;
      const tNew = this.tile(nx, ny);
      if (blocksBullet(tNew)) {
        if (b.bounces > 0) {
          const hx = blocksBullet(this.tile(nx, b.y));
          const hy = blocksBullet(this.tile(b.x, ny));
          if (hx || !hy) b.vx = -b.vx;
          if (hy || !hx) b.vy = -b.vy;
          b.bounces--;
          this.effect({ kind: "hit", x: b.x, y: b.y, color: b.color });
          return true;
        }
        this.hitTile(Math.floor(nx), Math.floor(ny), 1, owner);
        if (b.splash) this.splash(b, nx, ny);
        this.effect({ kind: "hit", x: b.x, y: b.y, color: b.color });
        return false;
      }
      b.x = nx;
      b.y = ny;
      for (const p of this.players) {
        if (!p.alive || p.id === b.owner || b.hit.has(p.id)) continue;
        if (this.teams && p.team === b.team) continue; // 不误伤队友
        if (Math.hypot(p.x - b.x, p.y - b.y) < PLAYER_RADIUS + 0.1) {
          b.hit.add(p.id);
          this.damage(p, b.dmg, owner ?? null, b.x - b.vx * 0.05, b.y - b.vy * 0.05, { lifesteal: b.lifesteal, bulletDir: Math.atan2(b.vy, b.vx) });
          this.effect({ kind: "hit", x: b.x, y: b.y, color: b.color });
          if (b.splash) this.splash(b, b.x, b.y, p.id);
          if (b.pierce > 0) {
            b.pierce--;
            continue;
          }
          return false;
        }
      }
      for (const o of this.objects) {
        if (o.kind !== "turret") continue;
        const oo = this.player(o.owner);
        if (o.owner === b.owner || (oo && this.teams && oo.team === b.team)) continue;
        if (Math.hypot(o.x - b.x, o.y - b.y) < 0.4) {
          this.damageObject(o, b.dmg);
          this.effect({ kind: "hit", x: b.x, y: b.y, color: b.color });
          return false;
        }
      }
    }
    return true;
  }

  splash(b: Bullet, x: number, y: number, exclude?: string): void {
    const owner = this.player(b.owner) ?? null;
    this.effect({ kind: "explosion", x, y, r: 1 });
    for (const p of this.players) {
      if (!p.alive || p.id === b.owner || p.id === exclude || (this.teams && p.team === b.team)) continue;
      if (Math.hypot(p.x - x, p.y - y) < 1.1) this.damage(p, b.dmg * 0.5, owner, x, y, {});
    }
  }

  /** 打软墙 / 补给箱；dmg 是「下数」 */
  hitTile(ix: number, iy: number, dmg: number, by: Player | null | undefined): void {
    const i = iy * this.map.w + ix;
    const t = this.map.tiles[i];
    if (t !== T.WALL && t !== T.CRATE) return;
    this.map.hp[i] = Math.max(0, this.map.hp[i] - dmg);
    if (this.map.hp[i] > 0) return;
    this.setTile(ix, iy, T.EMPTY);
    if (t === T.CRATE) {
      this.effect({ kind: "crate", x: ix + 0.5, y: iy + 0.5 });
      if (by) by.crates++;
      this.crateRespawn.set(i, this.t + 45);
      const pool = ITEM_LIST.filter((it) => it.rarity === "common" || it.rarity === "rare");
      const item = pool[Math.floor(this.rnd() * pool.length)];
      this.addObject({ kind: "pickup", owner: "", x: ix + 0.5, y: iy + 0.5, r: 0.5, until: this.t + 40, hp: 0, cd: 0, data: { itemId: item.id } });
    }
  }

  explode(x: number, y: number, r: number, dmg: number, owner: Player | null, tileDmg: number): void {
    this.effect({ kind: "explosion", x, y, r });
    this.sound(x, y, "爆炸", owner?.id ?? "");
    for (const p of this.players) {
      if (!p.alive || (owner && this.allies(owner, p))) continue;
      if (Math.hypot(p.x - x, p.y - y) < r + PLAYER_RADIUS) this.damage(p, dmg, owner, x, y, {});
    }
    for (const o of [...this.objects]) if (owner && this.isHittableObject(o, owner) && Math.hypot(o.x - x, o.y - y) < r) this.damageObject(o, dmg);
    if (tileDmg > 0) {
      for (let iy = Math.floor(y - r); iy <= Math.floor(y + r); iy++)
        for (let ix = Math.floor(x - r); ix <= Math.floor(x + r); ix++)
          if (Math.hypot(ix + 0.5 - x, iy + 0.5 - y) <= r) this.hitTile(ix, iy, tileDmg, owner);
    }
  }

  // ---------------- 伤害 ----------------

  damage(p: Player, amount: number, src: Player | null, fromX: number, fromY: number, opts: { lifesteal?: boolean; bulletDir?: number; pure?: boolean }): void {
    if (!p.alive || amount <= 0) return;
    if (!opts.pure) {
      if (this.t < p.invulnUntil) return;
      if (this.t < p.shieldUntil) {
        const inDir = opts.bulletDir !== undefined ? opts.bulletDir + Math.PI : Math.atan2(fromY - p.y, fromX - p.x);
        if (Math.abs(angleDiff(inDir, p.aim)) < Math.PI / 2) return;
      }
    }
    const before = p.hp;
    p.hp -= amount;
    if (src && src.id !== p.id) {
      src.damage += Math.min(amount, Math.max(0, before));
      if (opts.lifesteal) src.hp = Math.min(src.maxHp, src.hp + amount * 0.1);
      p.lastHit = { by: src.id, x: src.x, y: src.y, t: this.t };
    }
    if (!opts.pure) {
      const recentlyHurt = this.t - p.hurtAt < 0.4;
      p.hurtAt = this.t;
      if (!recentlyHurt || amount >= 5) {
        this.emit(p, { type: "hurt", amount: Math.round(amount), by: src?.id ?? null, x: fromX, y: fromY });
        for (const m of this.teammates(p)) if (m.alive) this.emit(m, { type: "ally_hurt", id: p.id, by: src?.id ?? null });
      }
      if (before >= p.maxHp * 0.3 && p.hp < p.maxHp * 0.3 && p.hp > 0) this.emit(p, { type: "low_hp" });
    }
    if (p.hp <= 0 && this.hasPassive(p, "totem") && !p.totemUsed && !opts.pure) {
      p.totemUsed = true;
      p.hp = 1;
      p.invulnUntil = this.t + 1.5;
      this.log(`${p.name} 的不死护符发动了！`, "event");
      this.effect({ kind: "heal", x: p.x, y: p.y });
    }
  }

  damageObject(o: GameObject, amount: number): void {
    o.hp -= amount;
    if (o.hp <= 0) {
      this.effect({ kind: "explosion", x: o.x, y: o.y, r: 0.5 });
      this.removeObject(o);
    }
  }

  heal(p: Player, amount: number): void {
    p.hp = Math.min(p.maxHp, p.hp + amount);
    this.effect({ kind: "heal", x: p.x, y: p.y });
  }

  // ---------------- 物件、补给箱、缩圈 ----------------

  addObject(o: Omit<GameObject, "id">): GameObject {
    const obj = { ...o, id: this.id() };
    this.objects.push(obj);
    return obj;
  }
  removeObject(o: GameObject): void {
    this.objects = this.objects.filter((x) => x !== o);
  }

  updateObjects(): void {
    for (const o of [...this.objects]) {
      if (!this.objects.includes(o)) continue;
      const owner = this.player(o.owner) ?? null;
      if (this.t >= o.until) {
        if (o.kind === "mortar_mark") this.explode(o.x, o.y, 1.5, Number(o.data.dmg), owner, 1);
        if (o.kind === "dynamite") this.explode(o.x, o.y, 2, 120, owner, 3);
        this.removeObject(o);
        continue;
      }
      if (o.kind === "pickup") {
        const p = this.players.find((q) => q.alive && Math.hypot(q.x - o.x, q.y - o.y) < 0.75);
        if (p) {
          const id = String(o.data.itemId);
          this.removeObject(o);
          this.grantItem(p, id);
          this.effect({ kind: "pickup", x: o.x, y: o.y, color: p.color });
          this.log(`${p.name} 捡到了「${ITEMS[id]?.name ?? id}」`, "event", p.id);
        }
        continue;
      }
      if (o.kind === "turret") {
        if (!owner || !owner.alive) {
          this.removeObject(o);
          continue;
        }
        o.cd = Math.max(0, o.cd - DT);
        if (o.cd > 0) continue;
        let target: Player | null = null;
        let bd = Infinity;
        for (const e of this.visibleEnemies(owner)) {
          const d = Math.hypot(e.x - o.x, e.y - o.y);
          if (d <= 7 && d < bd) {
            bd = d;
            target = e;
          }
        }
        if (target) {
          const a = Math.atan2(target.y - o.y, target.x - o.x);
          this.bullets.push({
            id: this.id(), owner: o.owner, team: owner.team, color: owner.color, x: o.x + Math.cos(a) * 0.3, y: o.y + Math.sin(a) * 0.3,
            vx: Math.cos(a) * 12, vy: Math.sin(a) * 12, dmg: 8, range: 7, bounces: 0, pierce: 0, hit: new Set(),
            kind: "turret", splash: false, targetId: null, lifesteal: false,
          });
          o.cd = 0.6;
        }
      }
    }
  }

  updateCrates(): void {
    if (Math.floor(this.t * 2) === Math.floor((this.t - DT) * 2)) return; // 每 0.5 秒检查一次
    for (const [i, at] of this.crateRespawn) {
      if (this.t < at) continue;
      const x = (i % this.map.w) + 0.5;
      const y = Math.floor(i / this.map.w) + 0.5;
      const blocked = this.map.tiles[i] !== T.EMPTY || this.players.some((p) => p.alive && Math.hypot(p.x - x, p.y - y) < 1.2) || this.objects.some((o) => o.kind === "pickup" && Math.hypot(o.x - x, o.y - y) < 0.5);
      if (blocked) {
        this.crateRespawn.set(i, this.t + 5);
        continue;
      }
      this.crateRespawn.delete(i);
      this.setTile(i % this.map.w, Math.floor(i / this.map.w), T.CRATE);
    }
  }

  startZone(): void {
    this.phase = "zone";
    const c = this.map.w / 2;
    let x = c;
    let y = c;
    for (let k = 0; k < 30; k++) {
      const tx = c + (this.rnd() - 0.5) * this.map.w * 0.3;
      const ty = c + (this.rnd() - 0.5) * this.map.h * 0.3;
      if (!isSolid(this.tile(tx, ty))) {
        x = tx;
        y = ty;
        break;
      }
    }
    this.zone = { x, y, r0: Math.hypot(this.map.w, this.map.h) * 0.75, startT: this.t };
    for (const p of this.alivePlayers()) {
      p.aliveAtZone = true;
      this.emit(p, { type: "zone" });
    }
    this.log("常规时间结束！安全区开始缩小，圈外会持续掉血。", "system");
  }

  zoneRadius(): number {
    if (!this.zone) return Infinity;
    const k = Math.min(1, (this.t - this.zone.startT) / ZONE_SHRINK_TIME);
    return this.zone.r0 + (ZONE_MIN_RADIUS - this.zone.r0) * k;
  }

  inZone(x: number, y: number): boolean {
    if (!this.zone) return true;
    return Math.hypot(x - this.zone.x, y - this.zone.y) <= this.zoneRadius();
  }

  updateZone(): void {
    if (!this.zone) return;
    const rate = ZONE_DPS_BASE + ZONE_DPS_STEP * Math.floor((this.t - this.zone.startT) / 30);
    for (const p of this.alivePlayers()) if (!this.inZone(p.x, p.y)) this.damage(p, p.maxHp * rate * DT, null, p.x, p.y, { pure: true });
  }

  updateSeen(): void {
    for (const p of this.alivePlayers()) {
      const now = new Set(this.visibleEnemies(p).map((e) => e.id));
      const prev = this.seenPrev.get(p.id) ?? new Set();
      for (const id of now) if (!prev.has(id)) this.emit(p, { type: "enemy_seen", id });
      for (const id of prev) if (!now.has(id)) this.emit(p, { type: "enemy_lost", id });
      this.seenPrev.set(p.id, now);
    }
  }

  // ---------------- 淘汰与结束 ----------------

  resolveDeaths(): void {
    const dying = this.players.filter((p) => p.alive && p.hp <= 0);
    if (!dying.length) return;
    dying.sort((a, b) => a.hp - b.hp);
    const remaining = this.alivePlayers().length;
    dying.forEach((p, i) => {
      p.alive = false;
      p.diedAt = this.t;
      p.place = remaining - i;
      p.launch = null;
      this.effect({ kind: "death", x: p.x, y: p.y, color: p.color });
      this.sound(p.x, p.y, "爆炸", p.id);
      const killer = p.lastHit && this.t - p.lastHit.t < 5 ? this.player(p.lastHit.by) : undefined;
      if (killer && killer !== p && killer.alive) {
        killer.kills++;
        killer.longestKill = Math.max(killer.longestKill, Math.hypot(killer.x - p.x, killer.y - p.y));
        this.log(`${killer.name} 击败了 ${p.name}`, "event");
        this.emit(killer, { type: "kill", victim: p.id });
      } else {
        this.log(`${p.name} 被淘汰了`, "event");
      }
      this.objects = this.objects.filter((o) => !(o.owner === p.id && o.kind === "turret"));
      p.offer = null;
    });
    if (this.teams) {
      for (const team of new Set(this.players.map((p) => p.team))) {
        if (!this.teamOut.has(team) && !this.players.some((p) => p.team === team && p.alive)) this.teamOut.set(team, this.t);
      }
      const aliveTeams = new Set(this.alivePlayers().map((p) => p.team));
      if (aliveTeams.size <= 1) this.finish([...aliveTeams][0] ?? null);
      return;
    }
    const alive = this.alivePlayers();
    if (alive.length === 1 && this.players.length > 1) {
      alive[0].place = 1;
      this.finish(null);
    } else if (alive.length === 0) this.finish(null);
  }

  finish(winnerTeam: number | null): void {
    this.ended = true;
    this.phase = "ended";
    if (this.teams) {
      // 组队按队伍排名：赢的队第 1，其余按全灭先后
      const teams = [...new Set(this.players.map((p) => p.team))];
      teams.sort((a, b) => (a === winnerTeam ? -1 : b === winnerTeam ? 1 : (this.teamOut.get(b) ?? 0) - (this.teamOut.get(a) ?? 0)));
      for (const p of this.players) p.place = teams.indexOf(p.team) + 1;
      this.winnerTeam = winnerTeam;
      this.log(winnerTeam !== null ? `🏆 ${winnerTeam === 0 ? "粉队" : "蓝队"}获胜！` : "平局！", "system");
      return;
    }
    const winner = this.players.find((p) => p.place === 1);
    this.log(winner ? `🏆 ${winner.name} 获胜！` : "平局！", "system");
  }

  standings(): Standing[] {
    return [...this.players]
      .sort((a, b) => (a.place || 1) - (b.place || 1) || b.kills - a.kills)
      .map((p) => ({
        id: p.id, name: p.name, color: p.color, face: p.face, team: p.team, place: p.place || 1, kills: p.kills,
        damage: Math.round(p.damage), survived: Math.round(p.alive ? this.t : p.diedAt),
        llmCalls: this.controllers.get(p.id)?.stats?.().llmCalls ?? 0, points: 0,
      }));
  }

  // ---------------- 选卡 ----------------

  startWeaponPick(): void {
    for (const p of this.players) {
      const pool = [...WEAPON_IDS];
      const options: string[] = [];
      while (options.length < 3) options.push(pool.splice(Math.floor(this.rnd() * pool.length), 1)[0]);
      p.offer = { round: 0, kind: "weapon", options, picksLeft: 1, rerolls: 0, deadline: 0, agentSuggestion: null, chosen: [] };
      this.controllers.get(p.id)?.onOffer?.(this, p, p.offer);
      this.emit(p, { type: "pick_start", kind: "weapon" });
    }
  }

  rollItems(p: Player, count: number, round: number): string[] {
    const weights = [Math.max(20, 62 - 4 * round), 26 + round, 9 + 2 * round, 3 + round];
    const total = weights.reduce((a, b) => a + b, 0);
    const out: string[] = [];
    let guard = 0;
    while (out.length < count && guard++ < 200) {
      let r = this.rnd() * total;
      let ri = 0;
      while (ri < 3 && r >= weights[ri]) {
        r -= weights[ri];
        ri++;
      }
      let pool = ITEM_LIST.filter((i) => i.rarity === RARITY_ORDER[ri] && !out.includes(i.id));
      pool = pool.filter((i) => !(i.id === "weapon_up" && p.weapon.level >= MAX_WEAPON_LEVEL && this.rnd() < 0.5));
      pool = pool.filter((i) => !(i.id === "more_options" && p.optionCount >= 4));
      if (!pool.length) continue;
      out.push(pool[Math.floor(this.rnd() * pool.length)].id);
    }
    return out;
  }

  startItemRound(round: number): void {
    this.log(`第 ${round} 轮道具三选一（${PICK_WINDOW} 秒）`, "system");
    for (const p of this.alivePlayers()) {
      if (p.offer) this.resolveOfferTimeout(p);
      const options = this.rollItems(p, p.optionCount, round);
      p.offer = { round, kind: "item", options, picksLeft: p.next.pickCount, rerolls: p.next.rerolls, deadline: this.t + PICK_WINDOW, agentSuggestion: null, chosen: [] };
      p.next = { pickCount: 1, rerolls: 0 };
    }
    for (const p of this.alivePlayers()) {
      if (!p.offer) continue;
      this.controllers.get(p.id)?.onOffer?.(this, p, p.offer);
      this.emit(p, { type: "pick_start", kind: "item" });
    }
  }

  offerView(p: Player): PickOffer | null {
    const o = p.offer;
    if (!o) return null;
    return {
      round: o.round, kind: o.kind, options: o.options.map((id) => ({ id })),
      picksLeft: o.picksLeft, rerolls: o.rerolls, deadline: o.deadline, agentSuggestion: o.agentSuggestion,
    };
  }

  /** 玩家或智能体选卡；返回错误信息或 null */
  pick(p: Player, index: number, by: "player" | "agent"): string | null {
    const o = p.offer;
    if (!o) return "现在没有可选的卡";
    if (index < 0 || index >= o.options.length) return "没有这张卡";
    const id = o.options[index];
    o.options.splice(index, 1);
    o.chosen.push(id);
    o.picksLeft--;
    const suffix = by === "agent" ? "（智能体代选）" : "";
    if (o.kind === "weapon") {
      p.weapon = newWeapon(id as WeaponId);
      this.log(`${p.name} 选择了 ${WEAPONS[id as WeaponId].name}${suffix}`, "event", p.id);
      this.emit(p, { type: "item_got", itemId: id });
    } else {
      this.grantItem(p, id);
      this.log(`${p.name} 选择了「${ITEMS[id].name}」${suffix}`, "event", p.id);
    }
    if (o.picksLeft <= 0 || o.options.length === 0) p.offer = null;
    else o.agentSuggestion = null;
    return null;
  }

  reroll(p: Player): string | null {
    const o = p.offer;
    if (!o || o.kind !== "item") return "现在不能重抽";
    if (o.rerolls <= 0) return "没有重抽券";
    o.rerolls--;
    o.options = this.rollItems(p, o.options.length, o.round);
    o.agentSuggestion = null;
    this.controllers.get(p.id)?.onOffer?.(this, p, o);
    return null;
  }

  resolveOfferTimeout(p: Player): void {
    const o = p.offer;
    if (!o) return;
    while (p.offer === o && o.picksLeft > 0 && o.options.length) {
      const idx = o.agentSuggestion !== null && o.agentSuggestion < o.options.length ? o.agentSuggestion : Math.floor(this.rnd() * o.options.length);
      this.pick(p, idx, "agent");
    }
    p.offer = null;
  }

  grantItem(p: Player, id: string): void {
    const def = ITEMS[id];
    if (!def) return;
    if (def.kind === "passive") {
      p.passives[id] = (p.passives[id] ?? 0) + 1;
      applyPassive(this, p, id);
    } else {
      while (p.slots.length < BASE_ACTIVE_SLOTS) p.slots.push(null);
      let idx = p.slots.findIndex((s) => !s);
      if (idx < 0) {
        let oldest = 0;
        p.slots.forEach((s, i) => {
          if (s && p.slots[oldest] && s.gotAt < p.slots[oldest]!.gotAt) oldest = i;
        });
        this.log(`道具槽满了，「${ITEMS[p.slots[oldest]!.itemId].name}」被换掉`, "event", p.id);
        idx = oldest;
      }
      p.slots[idx] = { itemId: id, charges: def.charges ? def.charges : -1, cd: 0, gotAt: this.t };
    }
    this.emit(p, { type: "item_got", itemId: id });
  }

  // ---------------- 视图 ----------------

  playerView(p: Player, viewer: Player | null, omni: boolean): PlayerView {
    const flags: string[] = [];
    if (this.t < p.shieldUntil) flags.push("shield");
    if (this.t < p.cloakUntil) flags.push("cloak");
    if (this.t < p.invulnUntil) flags.push("invuln");
    if (this.t < p.revealedUntil) flags.push("revealed");
    if (this.t - p.hurtAt < 0.25) flags.push("hurt");
    if (p.weapon.charge > 0) flags.push("charging");
    if (this.t < p.weapon.overheatUntil) flags.push("overheat");
    if (p.launch) flags.push("flying");
    const v: PlayerView = {
      id: p.id, name: p.name, color: p.color, face: p.face, team: p.team, x: p.x, y: p.y, aim: p.aim,
      hp: Math.max(0, p.hp), maxHp: p.maxHp, weapon: p.weapon.id, weaponLevel: p.weapon.level, alive: p.alive, flags,
    };
    if (p.weapon.id === "sniper" && p.weapon.charge > 0) v.chargeLine = this.weaponRange(p, p.weapon);
    if (omni || (viewer && this.allies(viewer, p))) v.thought = p.thought;
    if (this.t < p.sayUntil) v.say = p.say;
    return v;
  }

  zoneView(): ZoneView | null {
    if (!this.zone) return null;
    return { x: this.zone.x, y: this.zone.y, r: this.zoneRadius(), shrinking: this.t - this.zone.startT < ZONE_SHRINK_TIME };
  }

  snapshotFor(viewerId: string | null): Snapshot {
    const viewer = viewerId ? this.player(viewerId) ?? null : null;
    // 阵亡后：组队还有队友活着就跟着队友的视野，否则看全图
    const teamAlive = viewer && this.teams && this.players.some((o) => o.alive && this.allies(viewer, o));
    const omni = !viewer || this.ended || (!viewer.alive && !teamAlive);
    const players: PlayerView[] = [];
    for (const p of this.players) {
      if (!p.alive && p.id !== viewer?.id) continue;
      if (omni || this.canSee(viewer!, p)) players.push(this.playerView(p, viewer, omni));
    }
    const vis = (x: number, y: number) => omni || this.tileVisible(viewer!, x, y);
    const bullets: BulletView[] = this.bullets.filter((b) => vis(b.x, b.y)).map((b) => ({ id: b.id, x: b.x, y: b.y, kind: b.kind, color: b.color }));
    const objects: ObjectView[] = [];
    for (const o of this.objects) {
      const owner = this.player(o.owner);
      const mine = !!(viewer && owner && this.allies(viewer, owner));
      const always = o.kind === "smoke" || o.kind === "mortar_mark";
      if (!(omni || mine || always || vis(o.x, o.y))) continue;
      objects.push({
        id: o.id, kind: o.kind, x: o.x, y: o.y, r: o.r, color: owner?.color ?? -1,
        ttl: Number.isFinite(o.until) ? Math.max(0, o.until - this.t) : undefined,
        hp: o.kind === "turret" ? o.hp : undefined,
        itemId: o.kind === "pickup" ? String(o.data.itemId) : undefined,
      });
    }
    const effects = this.effects.filter((e) => vis(e.x, e.y) || (e.x2 !== undefined && vis(e.x2, e.y2!)));
    let self: SelfView | null = null;
    if (viewer) {
      const info = this.controllers.get(viewer.id)?.selfInfo?.() ?? { tactic: null, byPlayer: false, moveTarget: null };
      self = {
        ...this.playerView(viewer, viewer, true),
        slots: viewer.slots.map((s) => (s ? { itemId: s.itemId, charges: s.charges, cooldown: s.cd } : null)),
        passives: viewer.passives,
        weaponCooldown: viewer.weapon.cd,
        heat: viewer.weapon.heat,
        kills: viewer.kills,
        tactic: info.tactic,
        tacticByPlayer: info.byPlayer,
        moveTarget: info.moveTarget,
      };
    }
    return {
      t: this.t, phase: this.phase, alive: this.alivePlayers().length, self, players, bullets, objects, effects,
      vision: omni ? [{ x: this.map.w / 2, y: this.map.h / 2, r: this.map.w * 2, xray: true }] : this.visibility(viewer!).sources,
      tileChanges: [], zone: this.zoneView(), spectating: omni,
      dead: this.players.filter((p) => !p.alive).map((p) => p.id),
    };
  }

  init(you: string | null, loadout: TacticId[] = []): GameInit {
    return {
      w: this.map.w, h: this.map.h, tiles: Array.from(this.map.tiles), theme: this.map.theme, you, mode: this.mode,
      roster: this.players.map((p) => ({ id: p.id, name: p.name, color: p.color, face: p.face, team: p.team, personality: p.personality, isBot: p.isBot })),
      regularTime: this.regularTime, loadout,
    };
  }
}
