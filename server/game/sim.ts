// 服务端权威对局模拟：移动、武器、子弹、物件、迷雾、选卡、计时与加时。

import {
  DT, PICK_INTERVAL, PICK_WINDOW, WEAPON_PICK_WINDOW, PLAYER_RADIUS, PLAYER_SPEED, PLAYER_MAX_HP,
  VISION_RADIUS, GRASS_REVEAL_DIST, BASE_ACTIVE_SLOTS, OVERTIME_DRAIN, REGULAR_TIME,
} from "../../shared/constants.ts";
import { T, isSolid, blocksBullet, tileAt, computeVisibleTiles, BRICK_HP, type VisionSource } from "../../shared/tiles.ts";
import { WEAPONS, WEAPON_IDS, MAX_WEAPON_LEVEL, type WeaponId } from "../../shared/weapons.ts";
import { ITEMS, ITEM_LIST, type Rarity } from "../../shared/items.ts";
import type {
  Snapshot, PlayerView, SelfView, BulletView, ObjectView, EffectView, LogEntry, PickOffer, Standing, GameInit,
} from "../../shared/protocol.ts";
import { generateMap, mulberry32, type GameMap } from "./map.ts";
import type { Player, Bullet, GameObject, Sound, AgentEvent, WeaponState, Offer, Intent } from "./types.ts";
import { applyPassive, useActive } from "./items.ts";

export interface PlayerSetup {
  id: string;
  name: string;
  color: number;
  agentName: string;
  usesLLM: boolean;
  autoPick?: boolean;
}

export interface Controller {
  /** 每 tick 调用，写入 p.intent */
  tick(game: Game, p: Player): void;
  onEvent?(game: Game, p: Player, ev: AgentEvent): void;
  /** 选卡开始时调用，可异步给出建议 */
  onOffer?(game: Game, p: Player, offer: Offer): void;
  /** 玩家指令 */
  onCommand?(game: Game, p: Player, text: string, rush: boolean): void;
  stats?(): { llmCalls: number; tokensIn: number; tokensOut: number };
  thoughts?(): LogEntry[];
  dispose?(): void;
}

const RARITY_ORDER: Rarity[] = ["common", "rare", "epic", "legendary"];

export function emptyIntent(aim = 0): Intent {
  return { mx: 0, my: 0, aim, aimX: 0, aimY: 0, fire: false, uses: [], switchWeapon: false };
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
  logs: { entry: LogEntry; to: string | "all" }[] = [];
  rnd: () => number;
  nextId = 1;
  flareUntil = -1e9;
  pickRound = 0;
  supplyCd: number[];
  deathOrder: string[] = [];
  ended = false;
  startedWith: number;
  chat: { t: number; from: string; text: string }[] = [];
  private lastUseError = new Map<string, { text: string; t: number }>();
  /** 每个玩家上一 tick 看得到的敌人（用于「发现新敌人」事件） */
  private seenPrev = new Map<string, Set<string>>();
  private visCache = new Map<string, { mask: Uint8Array; sources: VisionSource[] }>();

  constructor(setups: PlayerSetup[], opts: { seed?: number; regularTime?: number } = {}) {
    const seed = opts.seed || Math.floor(Math.random() * 1e9);
    this.rnd = mulberry32(seed ^ 0x5bd1e995);
    this.map = generateMap(setups.length, seed);
    this.regularTime = opts.regularTime ?? REGULAR_TIME;
    this.t = -WEAPON_PICK_WINDOW;
    this.supplyCd = this.map.supplies.map(() => 0);
    this.startedWith = setups.length;
    const spawns = [...this.map.spawns];
    // 打乱出生点
    for (let i = spawns.length - 1; i > 0; i--) {
      const j = Math.floor(this.rnd() * (i + 1));
      [spawns[i], spawns[j]] = [spawns[j], spawns[i]];
    }
    setups.forEach((s, i) => {
      const sp = spawns[i % spawns.length];
      const c = this.map.w / 2;
      const aim = Math.atan2(c - sp.y, c - sp.x);
      const p: Player = {
        ...s,
        x: sp.x, y: sp.y, vx: 0, vy: 0, aim,
        hp: PLAYER_MAX_HP, maxHp: PLAYER_MAX_HP, alive: true, diedAt: 0, place: 0,
        weapon: newWeapon("cannon"), second: null, passives: {}, slots: [null, null, null], element: null,
        intent: emptyIntent(aim),
        shieldUntil: -1e9, cloakUntil: -1e9, frozenUntil: -1e9, stunUntil: -1e9, slowUntil: -1e9, slowMul: 1, chill: 0, chillUntil: -1e9,
        burnUntil: -1e9, invulnUntil: -1e9, revealedUntil: -1e9, radarUntil: -1e9, jammedUntil: -1e9, omniNext: false, rushNext: false,
        totemUsed: false, pull: null, portalCd: 0,
        offer: null,
        next: { pickCount: 1, rerolls: 0, minRarity: 0, blind: false, peek: false, optionCount: null, hacked: false },
        optionCount: 3,
        supplyIdx: -1, supplyProgress: 0,
        forceMove: null, forceCd: 0, cmdCd: 0,
        kills: 0, damage: 0, hurtAt: -99, lastHit: null, droneRespawnAt: 0, thought: "", lastFireSoundAt: -99,
      };
      this.players.push(p);
    });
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
  tile(x: number, y: number): number {
    return tileAt(this.map, x, y);
  }
  setTile(ix: number, iy: number, t: number): void {
    if (ix <= 0 || iy <= 0 || ix >= this.map.w - 1 || iy >= this.map.h - 1) return;
    const i = iy * this.map.w + ix;
    if (this.map.tiles[i] === t) return;
    this.map.tiles[i] = t;
    this.map.hp[i] = t === T.BRICK ? BRICK_HP : 0;
    this.tileChanges.push([i, t]);
  }
  log(text: string, kind: LogEntry["kind"] = "event", to: string | "all" = "all", who?: string): void {
    this.logs.push({ entry: { t: Math.max(0, this.t), kind, text, who }, to });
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
  slotCount(p: Player): number {
    return BASE_ACTIVE_SLOTS + this.hasPassive(p, "hoard");
  }

  smokeAt = (x: number, y: number): boolean => {
    for (const o of this.objects) if (o.kind === "smoke" && Math.hypot(o.x - x, o.y - y) < o.r) return true;
    return false;
  };

  visionRadius(p: Player): number {
    return VISION_RADIUS + 2 * this.hasPassive(p, "eagle");
  }

  visionSources(p: Player): VisionSource[] {
    if (this.t < this.flareUntil) return [{ x: this.map.w / 2, y: this.map.h / 2, r: this.map.w * 2, xray: true }];
    const out: VisionSource[] = [];
    if (p.alive) out.push({ x: p.x, y: p.y, r: this.visionRadius(p) });
    if (p.alive && this.t < p.radarUntil) out.push({ x: p.x, y: p.y, r: 15, xray: true });
    for (const o of this.objects) {
      if (o.owner !== p.id) continue;
      if (o.kind === "scout") out.push({ x: o.x, y: o.y, r: 6 });
      if (o.kind === "turret") out.push({ x: o.x, y: o.y, r: 5 });
      if (o.kind === "drone") out.push({ x: o.x, y: o.y, r: 4 });
    }
    return out;
  }

  visibility(p: Player): { mask: Uint8Array; sources: VisionSource[] } {
    let v = this.visCache.get(p.id);
    if (!v) {
      const sources = this.visionSources(p);
      v = { sources, mask: computeVisibleTiles(this.map, sources, this.smokeAt) };
      this.visCache.set(p.id, v);
    }
    return v;
  }

  tileVisible(viewer: Player, x: number, y: number): boolean {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= this.map.w || iy >= this.map.h) return false;
    return this.visibility(viewer).mask[iy * this.map.w + ix] === 1;
  }

  /** viewer 是否能看到 target（迷雾、草丛、隐身规则都在这里） */
  canSee(viewer: Player, target: Player): boolean {
    if (!target.alive) return false;
    if (viewer.id === target.id) return true;
    if (this.t < this.flareUntil || this.t < target.revealedUntil) return true;
    if (this.t < viewer.radarUntil && viewer.alive && Math.hypot(viewer.x - target.x, viewer.y - target.y) <= 15) return true;
    if (!this.tileVisible(viewer, target.x, target.y)) return false;
    const thermal = this.hasPassive(viewer, "thermal") > 0;
    if (this.t < target.cloakUntil && !thermal) return false;
    if (this.tile(target.x, target.y) === T.GRASS && !thermal) {
      const reveal = this.hasPassive(target, "grass_master") ? 0.9 : GRASS_REVEAL_DIST;
      const d = viewer.alive ? Math.hypot(viewer.x - target.x, viewer.y - target.y) : 99;
      if (d > reveal) return false;
    }
    return true;
  }

  visibleEnemies(p: Player): Player[] {
    return this.players.filter((o) => o.id !== p.id && this.canSee(p, o));
  }

  // ---------------- 主循环 ----------------

  step(): void {
    if (this.ended) return;
    this.t += DT;
    this.visCache.clear();
    this.effects = [];
    // 阶段推进
    if (this.phase === "weapon_pick") {
      if (this.t >= 0) {
        for (const p of this.players) if (p.offer) this.resolveOfferTimeout(p);
        this.phase = "battle";
        this.log("战斗开始！", "system");
      } else if (this.players.every((p) => !p.offer) && this.t > -WEAPON_PICK_WINDOW + 1) {
        // 所有人都选好了：提前开战
        this.t = 0;
        this.phase = "battle";
        this.log("所有人都选好了武器，战斗开始！", "system");
      }
    }
    if (this.phase === "weapon_pick") {
      if (this.t <= -WEAPON_PICK_WINDOW + DT * 1.5) this.startWeaponPick();
      return;
    }
    if (this.phase === "battle" && this.t >= this.regularTime) {
      this.phase = "overtime";
      this.log("常规时间结束！进入加时：每秒扣除最大血量的 1%。", "system");
    }
    // 道具轮
    const round = Math.floor(this.t / PICK_INTERVAL);
    if (round > this.pickRound) {
      this.pickRound = round;
      this.startItemRound(round);
    }
    for (const p of this.players) if (p.offer && this.t >= p.offer.deadline) this.resolveOfferTimeout(p);

    const alive = this.alivePlayers();
    // 控制器写入意图
    for (const p of alive) {
      p.intent.uses = [];
      p.intent.switchWeapon = false;
      p.forceCd = Math.max(0, p.forceCd - DT);
      p.cmdCd = Math.max(0, p.cmdCd - DT);
      const c = this.controllers.get(p.id);
      try {
        c?.tick(this, p);
      } catch (e) {
        this.log(`Agent 运行出错：${(e as Error).message}`, "error", p.id);
      }
      if (p.forceMove) {
        const dx = p.forceMove.x - p.x;
        const dy = p.forceMove.y - p.y;
        const d = Math.hypot(dx, dy);
        if (d < 0.3 || this.t > p.forceMove.until) p.forceMove = null;
        else {
          p.intent.mx = dx / d;
          p.intent.my = dy / d;
        }
      }
    }
    for (const p of alive) this.movePlayer(p);
    for (const p of alive) this.updateWeapons(p);
    for (const p of alive) {
      for (const u of p.intent.uses) {
        const err = useActive(this, p, u.slot, u);
        if (err) {
          // 同一句失败提示 8 秒内只说一次，免得 Agent 反复尝试时刷屏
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
    this.updateStatuses();
    this.updateSupplies();
    this.updateSeen();
    this.sounds = this.sounds.filter((s) => this.t - s.t < 4);
    this.chat = this.chat.filter((c) => this.t - c.t < 20);
    this.resolveDeaths();
  }

  // ---------------- 移动 ----------------

  speedOf(p: Player): number {
    let s = PLAYER_SPEED * (1 + 0.15 * this.hasPassive(p, "engine"));
    if (this.t < p.slowUntil) s *= p.slowMul;
    if (this.t < p.chillUntil) s *= Math.max(0.3, 1 - 0.15 * p.chill);
    if (this.inSlowField(p)) s *= 0.5;
    if (p.weapon.id === "sniper" && p.weapon.charge > 0) s *= 0.5;
    return s;
  }

  inSlowField(p: Player): boolean {
    return this.objects.some((o) => o.kind === "slow_field" && o.owner !== p.id && Math.hypot(o.x - p.x, o.y - p.y) < o.r);
  }

  collides(x: number, y: number, r = PLAYER_RADIUS): boolean {
    for (const [ox, oy] of [[-r, -r], [r, -r], [-r, r], [r, r]]) if (isSolid(this.tile(x + ox, y + oy))) return true;
    return false;
  }

  movePlayer(p: Player): void {
    if (p.pull) {
      const dx = p.pull.x - p.x;
      const dy = p.pull.y - p.y;
      const d = Math.hypot(dx, dy);
      const stepLen = p.pull.speed * DT;
      if (d <= stepLen) {
        this.tryMove(p, dx, dy);
        p.pull = null;
      } else if (!this.tryMove(p, (dx / d) * stepLen, (dy / d) * stepLen)) p.pull = null;
      return;
    }
    if (this.t < p.frozenUntil || this.t < p.stunUntil) {
      p.vx = p.vy = 0;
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
    const onIce = this.tile(p.x, p.y) === T.ICE;
    if (onIce) {
      // 冰面：有惯性
      p.vx += (mx * sp - p.vx) * Math.min(1, DT * 1.5);
      p.vy += (my * sp - p.vy) * Math.min(1, DT * 1.5);
    } else {
      p.vx = mx * sp;
      p.vy = my * sp;
    }
    const okx = this.tryMove(p, p.vx * DT, 0);
    const oky = this.tryMove(p, 0, p.vy * DT);
    if (!okx) p.vx = 0;
    if (!oky) p.vy = 0;
    // 玩家之间互相推开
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
    // 传送门
    if (p.portalCd > 0) p.portalCd -= DT;
    else {
      for (const o of this.objects) {
        if (o.kind !== "portal" || Math.hypot(o.x - p.x, o.y - p.y) > 0.55) continue;
        const other = this.objects.find((q) => q.kind === "portal" && q.id === o.data.pair);
        if (other) {
          this.effect({ kind: "teleport", x: p.x, y: p.y, x2: other.x, y2: other.y });
          p.x = other.x;
          p.y = other.y;
          p.portalCd = 1.2;
          break;
        }
      }
    }
  }

  tryMove(p: { x: number; y: number }, dx: number, dy: number): boolean {
    const nx = p.x + dx;
    const ny = p.y + dy;
    if (this.collides(nx, ny)) return false;
    p.x = nx;
    p.y = ny;
    return true;
  }

  teleport(p: Player, x: number, y: number): boolean {
    if (this.collides(x, y)) {
      // 找附近空位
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
  weaponRange(p: Player, w: WeaponState): number {
    return WEAPONS[w.id].range * Math.pow(1.3, Math.min(3, this.hasPassive(p, "barrel")));
  }
  weaponCooldown(p: Player, w: WeaponState): number {
    return WEAPONS[w.id].cooldown * Math.pow(0.9, w.level - 1) * Math.pow(0.8, this.hasPassive(p, "reload"));
  }

  updateWeapons(p: Player): void {
    const it = p.intent;
    p.aim = it.aim;
    if (it.switchWeapon && p.second) {
      const tmp = p.weapon;
      p.weapon = p.second;
      p.second = tmp;
      this.log(`${p.name} 切换到 ${WEAPONS[p.weapon.id].name}`, "action", p.id, p.id);
    }
    const disabled = this.t < p.frozenUntil || this.t < p.stunUntil;
    const fused = this.hasPassive(p, "fusion") > 0;
    for (const w of [p.weapon, p.second]) {
      if (!w) continue;
      w.cd = Math.max(0, w.cd - DT);
      if (w.id === "laser" && !(it.fire && w === p.weapon)) w.heat = Math.max(0, w.heat - 50 * DT);
    }
    // 无人机舱：主武器或融合时维持无人机
    for (const w of [p.weapon, fused ? p.second : null]) if (w && w.id === "drone") this.maintainDrones(p, w);
    if (!it.fire || disabled) {
      p.weapon.charge = 0;
      return;
    }
    this.fireWeapon(p, p.weapon);
    if (fused && p.second) this.fireWeapon(p, p.second);
  }

  fireWeapon(p: Player, w: WeaponState): void {
    const def = WEAPONS[w.id];
    if (w.id === "drone") return; // 本体不能开火
    if (w.id === "laser") {
      if (this.t < w.overheatUntil) return;
      w.heat += 33 * DT;
      if (w.heat >= 100) {
        w.heat = 0;
        w.overheatUntil = this.t + 2;
        this.log(`${p.name} 的激光过热了`, "event", p.id);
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
    switch (w.id) {
      case "mortar": {
        const dx = p.intent.aimX - p.x;
        const dy = p.intent.aimY - p.y;
        const d = Math.min(range, Math.hypot(dx, dy) || range);
        const tx = p.x + Math.cos(a) * d;
        const ty = p.y + Math.sin(a) * d;
        for (let k = 0; k <= twin; k++) {
          const off = k === 0 ? 0 : 0.8 * k;
          this.addObject({ kind: "mortar_mark", owner: p.id, x: tx + Math.cos(a + Math.PI / 2) * off, y: ty + Math.sin(a + Math.PI / 2) * off, r: 1.5, until: this.t + 0.8, hp: 0, cd: 0, data: { dmg, color: p.color } });
        }
        return;
      }
      case "mines": {
        const max = 5 + 2 * (w.level - 1);
        const mine = this.objects.filter((o) => o.kind === "mine" && o.owner === p.id);
        if (mine.length >= max) this.removeObject(mine[0]);
        const dx = p.intent.aimX - p.x;
        const dy = p.intent.aimY - p.y;
        const d = Math.min(range, Math.hypot(dx, dy));
        let mx = p.x + Math.cos(a) * d;
        let my = p.y + Math.sin(a) * d;
        if (isSolid(this.tile(mx, my))) {
          mx = p.x;
          my = p.y;
        }
        this.addObject({ kind: "mine", owner: p.id, x: mx, y: my, r: 0.7, until: Infinity, hp: 1, cd: 0.6, data: { dmg } });
        return;
      }
      case "shotgun": {
        const n = 5 + 2 * (w.level - 1);
        for (let i = 0; i < n; i++) {
          const aa = a + (i / (n - 1) - 0.5) * 0.55;
          this.spawnBullet(p, w, aa, dmg, range, 0);
        }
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
    const kindMap: Partial<Record<WeaponId, Bullet["kind"]>> = {
      flame: "flame", missile: "missile", grapple: "grapple", drill: "drill", freeze: "freeze",
    };
    const b: Bullet = {
      id: this.id(), owner: p.id, color: p.color,
      x: p.x + Math.cos(a) * 0.5 + ox, y: p.y + Math.sin(a) * 0.5 + oy,
      vx: Math.cos(a) * def.speed, vy: Math.sin(a) * def.speed,
      dmg, range, bounces: w.id === "bounce" ? 2 + (w.level - 1) : 0,
      pierce: this.hasPassive(p, "pierce"), hit: new Set(), kind: kindMap[w.id] ?? "shell",
      drilled: 0, elem: p.element, splash: this.hasPassive(p, "explosive") > 0,
      targetId: w.id === "missile" ? this.missileTarget(p) : null,
      lifesteal: this.hasPassive(p, "lifesteal") > 0,
    };
    this.bullets.push(b);
  }

  missileTarget(p: Player): string | null {
    const ctl = this.controllers.get(p.id) as (Controller & { currentTarget?: () => string | null }) | undefined;
    const t = ctl?.currentTarget?.();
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
      if (blocksBullet(this.tile(x, y))) {
        end = d;
        break;
      }
      const target = this.players.find((o) => o.alive && o !== p && Math.hypot(o.x - x, o.y - y) < PLAYER_RADIUS + 0.05);
      if (target) {
        hitP = target;
        end = d;
        break;
      }
      const obj = this.objects.find((o) => this.isHittableObject(o, p.id) && Math.hypot(o.x - x, o.y - y) < 0.45);
      if (obj) {
        hitO = obj;
        end = d;
        break;
      }
    }
    this.effect({ kind: "laser", x: p.x, y: p.y, x2: p.x + cx * end, y2: p.y + cy * end, r: p.color });
    if (hitP) this.damage(hitP, dps * DT, p, p.x, p.y, { lifesteal: this.hasPassive(p, "lifesteal") > 0 });
    if (hitO) this.damageObject(hitO, dps * DT);
  }

  maintainDrones(p: Player, w: WeaponState): void {
    const count = w.level >= 3 ? 2 : 1;
    const mine = this.objects.filter((o) => o.kind === "drone" && o.owner === p.id);
    if (mine.length < count && this.t >= p.droneRespawnAt) {
      this.addObject({ kind: "drone", owner: p.id, x: p.x, y: p.y, r: 0.3, until: Infinity, hp: 30, cd: 0.5, data: { slot: mine.length, dmg: this.weaponDamage(p, w), cmdTarget: null, cmdPoint: null } });
      p.droneRespawnAt = this.t + 1;
    }
  }

  // ---------------- 子弹 ----------------

  isHittableObject(o: GameObject, by: string): boolean {
    return o.owner !== by && (o.kind === "turret" || o.kind === "drone" || o.kind === "decoy");
  }

  updateBullets(): void {
    const keep: Bullet[] = [];
    for (const b of this.bullets) {
      if (this.moveBullet(b)) keep.push(b);
    }
    // 导弹可以被其他子弹打爆
    const missiles = keep.filter((b) => b.kind === "missile");
    const dead = new Set<Bullet>();
    for (const m of missiles) {
      for (const b of keep) {
        if (b === m || b.owner === m.owner || dead.has(b)) continue;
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
      if (b.range <= 0) {
        if (b.kind === "flame") this.burnGrass(b.x, b.y);
        return false;
      }
      // 分轴检测墙
      const nx = b.x + sx;
      const ny = b.y + sy;
      const tNew = this.tile(nx, ny);
      if (b.kind === "flame" && tNew === T.GRASS) this.burnGrass(nx, ny);
      if (blocksBullet(tNew)) {
        const ix = Math.floor(nx);
        const iy = Math.floor(ny);
        if (b.kind === "drill" && tNew === T.BRICK && b.drilled === 0) {
          b.drilled = Math.floor(nx) * 10000 + Math.floor(ny) + 1;
          b.dmg *= 0.5;
        } else if (b.kind === "drill" && b.drilled === ix * 10000 + iy + 1) {
          // 正在穿过同一格砖
        } else if (b.kind === "grapple") {
          if (owner && owner.alive) {
            const back = Math.hypot(b.vx, b.vy);
            owner.pull = { x: b.x - (b.vx / back) * 0.5, y: b.y - (b.vy / back) * 0.5, speed: 16 };
            this.effect({ kind: "grapple", x: owner.x, y: owner.y, x2: b.x, y2: b.y });
          }
          return false;
        } else if (b.bounces > 0 || tNew === T.MIRROR) {
          const hx = blocksBullet(this.tile(nx, b.y));
          const hy = blocksBullet(this.tile(b.x, ny));
          if (hx || !hy) b.vx = -b.vx;
          if (hy || !hx) b.vy = -b.vy;
          if (tNew !== T.MIRROR) b.bounces--;
          else b.hit.clear(); // 镜面反弹回来的子弹可以打到自己以外的任何人
          this.effect({ kind: "hit", x: b.x, y: b.y });
          return true;
        } else {
          if (tNew === T.BRICK && b.kind !== "flame") this.hitBrick(ix, iy, 1);
          if (b.splash) this.splash(b, nx, ny);
          this.effect({ kind: "hit", x: b.x, y: b.y });
          return false;
        }
      }
      b.x = nx;
      b.y = ny;
      // 命中玩家
      for (const p of this.players) {
        if (!p.alive || p.id === b.owner || b.hit.has(p.id)) continue;
        if (Math.hypot(p.x - b.x, p.y - b.y) < PLAYER_RADIUS + 0.1) {
          b.hit.add(p.id);
          this.bulletHitPlayer(b, p, owner);
          if (b.pierce > 0 && b.kind !== "grapple") {
            b.pierce--;
            continue;
          }
          return false;
        }
      }
      for (const o of this.objects) {
        if (!this.isHittableObject(o, b.owner)) continue;
        if (Math.hypot(o.x - b.x, o.y - b.y) < 0.4) {
          this.damageObject(o, b.dmg);
          this.effect({ kind: "hit", x: b.x, y: b.y });
          return false;
        }
      }
    }
    return true;
  }

  bulletHitPlayer(b: Bullet, p: Player, owner: Player | undefined): void {
    const src = owner ?? null;
    const fromX = b.x - b.vx * 0.05;
    const fromY = b.y - b.vy * 0.05;
    this.damage(p, b.dmg, src, fromX, fromY, { lifesteal: b.lifesteal, bulletDir: Math.atan2(b.vy, b.vx) });
    this.effect({ kind: "hit", x: b.x, y: b.y });
    if (b.kind === "flame") p.burnUntil = Math.max(p.burnUntil, this.t + 3);
    if (b.kind === "freeze") this.applyChill(p);
    if (b.kind === "grapple" && owner) {
      p.stunUntil = this.t + 0.5;
      const a = Math.atan2(p.y - owner.y, p.x - owner.x);
      p.pull = { x: owner.x + Math.cos(a) * 1.0, y: owner.y + Math.sin(a) * 1.0, speed: 14 };
      this.effect({ kind: "grapple", x: owner.x, y: owner.y, x2: p.x, y2: p.y });
    }
    if (b.elem === "fire") p.burnUntil = Math.max(p.burnUntil, this.t + 2);
    if (b.elem === "ice") this.applyChill(p);
    if (b.elem === "elec") {
      const next = this.players.find((o) => o.alive && o !== p && o.id !== b.owner && Math.hypot(o.x - p.x, o.y - p.y) < 3);
      if (next) {
        this.damage(next, b.dmg * 0.5, src, p.x, p.y, {});
        this.effect({ kind: "chain", x: p.x, y: p.y, x2: next.x, y2: next.y });
      }
    }
    if (b.splash) this.splash(b, b.x, b.y, p.id);
  }

  splash(b: Bullet, x: number, y: number, exclude?: string): void {
    const owner = this.player(b.owner) ?? null;
    this.effect({ kind: "explosion", x, y, r: 1 });
    for (const p of this.players) {
      if (!p.alive || p.id === b.owner || p.id === exclude) continue;
      if (Math.hypot(p.x - x, p.y - y) < 1.1) this.damage(p, b.dmg * 0.5, owner, x, y, {});
    }
  }

  applyChill(p: Player): void {
    p.chill = this.t < p.chillUntil ? p.chill + 1 : 1;
    p.chillUntil = this.t + 2;
    if (p.chill >= 4) {
      p.frozenUntil = this.t + 1;
      p.chill = 0;
      p.chillUntil = 0;
    }
  }

  hitBrick(ix: number, iy: number, dmg: number): void {
    const i = iy * this.map.w + ix;
    if (this.map.tiles[i] !== T.BRICK) return;
    this.map.hp[i] = Math.max(0, this.map.hp[i] - dmg);
    if (this.map.hp[i] === 0) this.setTile(ix, iy, T.EMPTY);
  }

  burnGrass(x: number, y: number): void {
    if (this.tile(x, y) === T.GRASS) {
      this.setTile(Math.floor(x), Math.floor(y), T.EMPTY);
      this.effect({ kind: "explosion", x: Math.floor(x) + 0.5, y: Math.floor(y) + 0.5, r: 0.4 });
    }
  }

  explode(x: number, y: number, r: number, dmg: number, owner: Player | null, brickDmg: number): void {
    this.effect({ kind: "explosion", x, y, r });
    this.sound(x, y, "爆炸", owner?.id ?? "");
    for (const p of this.players) {
      if (!p.alive) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < r + PLAYER_RADIUS) this.damage(p, dmg * (p.id === owner?.id ? 0.5 : 1), owner, x, y, {});
    }
    for (const o of [...this.objects]) if ((o.kind === "turret" || o.kind === "drone" || o.kind === "decoy") && Math.hypot(o.x - x, o.y - y) < r) this.damageObject(o, dmg);
    if (brickDmg > 0) {
      for (let iy = Math.floor(y - r); iy <= Math.floor(y + r); iy++)
        for (let ix = Math.floor(x - r); ix <= Math.floor(x + r); ix++)
          if (Math.hypot(ix + 0.5 - x, iy + 0.5 - y) <= r) this.hitBrick(ix, iy, brickDmg);
    }
  }

  // ---------------- 伤害 ----------------

  damage(
    p: Player,
    amount: number,
    src: Player | null,
    fromX: number,
    fromY: number,
    opts: { lifesteal?: boolean; bulletDir?: number; pure?: boolean },
  ): void {
    if (!p.alive || amount <= 0) return;
    if (!opts.pure) {
      if (this.t < p.invulnUntil) return;
      if (this.t < p.shieldUntil) {
        const inDir = opts.bulletDir !== undefined ? opts.bulletDir + Math.PI : Math.atan2(fromY - p.y, fromX - p.x);
        if (Math.abs(angleDiff(inDir, p.aim)) < Math.PI / 2) {
          this.effect({ kind: "hit", x: p.x + Math.cos(inDir) * 0.5, y: p.y + Math.sin(inDir) * 0.5 });
          return;
        }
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
      if (!recentlyHurt || amount >= 5) this.emit(p, { type: "hurt", amount: Math.round(amount), by: src?.id ?? null, x: fromX, y: fromY });
      if (before >= p.maxHp * 0.3 && p.hp < p.maxHp * 0.3 && p.hp > 0) this.emit(p, { type: "low_hp" });
    }
    if (p.hp <= 0 && this.hasPassive(p, "totem") && !p.totemUsed && !opts.pure) {
      p.totemUsed = true;
      p.hp = 1;
      p.invulnUntil = this.t + 1.5;
      this.log(`${p.name} 的不死图腾发动了！`, "event");
      this.effect({ kind: "heal", x: p.x, y: p.y });
    }
    if (p.hp <= 0) p.lastHit = src ? { by: src.id, x: src.x, y: src.y, t: this.t } : p.lastHit;
  }

  damageObject(o: GameObject, amount: number): void {
    o.hp -= amount;
    if (o.hp <= 0) {
      this.effect({ kind: "explosion", x: o.x, y: o.y, r: 0.5 });
      if (o.kind === "drone") {
        const p = this.player(o.owner);
        if (p) p.droneRespawnAt = this.t + 8;
      }
      this.removeObject(o);
    }
  }

  heal(p: Player, amount: number): void {
    p.hp = Math.min(p.maxHp, p.hp + amount);
    this.effect({ kind: "heal", x: p.x, y: p.y });
  }

  // ---------------- 物件 ----------------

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
        if (o.kind === "portal") {
          const pair = this.objects.find((q) => q.id === o.data.pair);
          if (pair) this.removeObject(pair);
        }
        this.removeObject(o);
        continue;
      }
      switch (o.kind) {
        case "mine": {
          o.cd = Math.max(0, o.cd - DT);
          if (o.cd > 0) break;
          const victim = this.players.find((p) => p.alive && p.id !== o.owner && Math.hypot(p.x - o.x, p.y - o.y) < o.r);
          if (victim) {
            this.removeObject(o);
            this.explode(o.x, o.y, 1.2, Number(o.data.dmg), owner, 1);
          }
          break;
        }
        case "tripwire": {
          const victim = this.players.find((p) => p.alive && p.id !== o.owner && Math.hypot(p.x - o.x, p.y - o.y) < 0.7);
          if (victim) {
            victim.revealedUntil = this.t + 3;
            victim.slowUntil = this.t + 2;
            victim.slowMul = 0.5;
            this.removeObject(o);
            this.log(`${victim.name} 触发了绊雷，被暴露 3 秒！`, "event");
            if (owner) this.emit(owner, { type: "intel", text: `${victim.name} 触发了你在 (${o.x.toFixed(0)},${o.y.toFixed(0)}) 的绊雷` });
          }
          break;
        }
        case "turret":
        case "drone": {
          if (!owner || !owner.alive) {
            this.removeObject(o);
            break;
          }
          if (o.kind === "drone") {
            // 跟随主人或者去指定点
            const slot = Number(o.data.slot ?? 0);
            const cmdPoint = o.data.cmdPoint as { x: number; y: number } | null;
            const ang = this.t * 1.5 + slot * Math.PI;
            const gx = cmdPoint ? cmdPoint.x : owner.x + Math.cos(ang) * 1.3;
            const gy = cmdPoint ? cmdPoint.y : owner.y + Math.sin(ang) * 1.3;
            const dx = gx - o.x;
            const dy = gy - o.y;
            const d = Math.hypot(dx, dy);
            const sp = 6 * DT;
            if (d > sp) {
              o.x += (dx / d) * sp;
              o.y += (dy / d) * sp;
            }
          }
          o.cd = Math.max(0, o.cd - DT);
          if (o.cd > 0) break;
          const range = o.kind === "turret" ? 7 : 7;
          let target: Player | null = null;
          const forced = o.data.cmdTarget ? this.player(String(o.data.cmdTarget)) : null;
          if (forced && forced.alive && this.canSee(owner, forced) && Math.hypot(forced.x - o.x, forced.y - o.y) <= range) target = forced;
          if (!target) {
            let bd = Infinity;
            for (const e of this.visibleEnemies(owner)) {
              const d = Math.hypot(e.x - o.x, e.y - o.y);
              if (d <= range && d < bd) {
                bd = d;
                target = e;
              }
            }
          }
          if (target) {
            const a = Math.atan2(target.y - o.y, target.x - o.x);
            const dmg = o.kind === "turret" ? 8 : Number(o.data.dmg ?? 8);
            this.bullets.push({
              id: this.id(), owner: o.owner, color: owner.color, x: o.x + Math.cos(a) * 0.3, y: o.y + Math.sin(a) * 0.3,
              vx: Math.cos(a) * 12, vy: Math.sin(a) * 12, dmg, range, bounces: 0, pierce: 0, hit: new Set(),
              kind: o.kind === "turret" ? "turret" : "drone", drilled: 0, elem: null, splash: false, targetId: null, lifesteal: false,
            });
            o.cd = o.kind === "turret" ? 0.6 : 0.5;
          }
          break;
        }
        case "scout": {
          const tx = Number(o.data.tx);
          const ty = Number(o.data.ty);
          const dx = tx - o.x;
          const dy = ty - o.y;
          const d = Math.hypot(dx, dy);
          const sp = 9 * DT;
          if (d > sp) {
            o.x += (dx / d) * sp;
            o.y += (dy / d) * sp;
          }
          break;
        }
        case "decoy": {
          const tx = Number(o.data.tx);
          const ty = Number(o.data.ty);
          const dx = tx - o.x;
          const dy = ty - o.y;
          const d = Math.hypot(dx, dy);
          const sp = PLAYER_SPEED * DT;
          if (d > sp) {
            const nx = o.x + (dx / d) * sp;
            const ny = o.y + (dy / d) * sp;
            if (!this.collides(nx, ny)) {
              o.x = nx;
              o.y = ny;
            }
          }
          break;
        }
      }
    }
  }

  // ---------------- 状态、补给、加时 ----------------

  updateStatuses(): void {
    for (const p of this.alivePlayers()) {
      if (this.t < p.burnUntil) this.damage(p, p.maxHp * 0.01 * DT, null, p.x, p.y, { pure: true });
      if (this.hasPassive(p, "grass_master") && this.tile(p.x, p.y) === T.GRASS) p.hp = Math.min(p.maxHp, p.hp + p.maxHp * 0.02 * DT);
      if (this.phase === "overtime") {
        p.hp -= p.maxHp * OVERTIME_DRAIN * DT;
      }
    }
  }

  updateSupplies(): void {
    this.supplyCd = this.supplyCd.map((c) => Math.max(0, c - DT));
    for (const p of this.alivePlayers()) {
      const idx = this.map.supplies.findIndex((s) => Math.hypot(s.x + 0.5 - p.x, s.y + 0.5 - p.y) < 0.7);
      if (idx < 0 || this.supplyCd[idx] > 0) {
        p.supplyIdx = -1;
        p.supplyProgress = 0;
        continue;
      }
      if (p.supplyIdx !== idx) {
        p.supplyIdx = idx;
        p.supplyProgress = 0;
      }
      p.supplyProgress += DT;
      p.revealedUntil = Math.max(p.revealedUntil, this.t + 0.2);
      if (p.supplyProgress >= 3) {
        p.supplyProgress = 0;
        this.supplyCd[idx] = 45;
        const pool = ITEM_LIST.filter((i) => (i.rarity === "common" || i.rarity === "rare") && i.category !== "E");
        const item = pool[Math.floor(this.rnd() * pool.length)];
        this.grantItem(p, item.id);
        this.log(`${p.name} 占领补给点，获得「${item.name}」`, "event");
      }
    }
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

  resolveDeaths(): void {
    const dying = this.players.filter((p) => p.alive && p.hp <= 0);
    if (!dying.length) return;
    // 同一 tick 死亡：溢出伤害少的（血量更高的）算后死
    dying.sort((a, b) => a.hp - b.hp);
    const remaining = this.players.filter((p) => p.alive).length;
    dying.forEach((p, i) => {
      p.alive = false;
      p.diedAt = this.t;
      p.place = remaining - i;
      this.deathOrder.push(p.id);
      this.effect({ kind: "explosion", x: p.x, y: p.y, r: 1.4 });
      this.sound(p.x, p.y, "爆炸", p.id);
      const killer = p.lastHit && this.t - p.lastHit.t < 5 ? this.player(p.lastHit.by) : undefined;
      if (killer && killer !== p && killer.alive) {
        killer.kills++;
        this.log(`${killer.name} 击败了 ${p.name}`, "event");
        this.emit(killer, { type: "kill", victim: p.id });
        if (this.hasPassive(killer, "plunder")) this.plunder(killer, p);
      } else {
        this.log(`${p.name} 被淘汰了`, "event");
      }
      // 清理归属物件
      this.objects = this.objects.filter((o) => !(o.owner === p.id && (o.kind === "drone" || o.kind === "turret" || o.kind === "decoy")));
      p.offer = null;
    });
    const alive = this.alivePlayers();
    if (alive.length === 1 && this.startedWith > 1) {
      // 如果最后两人同时死，dying 中最后一个（血量最高）的 place 已是 1，这里处理只剩一人的情况
      alive[0].place = 1;
      this.finish();
    } else if (alive.length === 0) {
      this.finish();
    }
  }

  plunder(killer: Player, victim: Player): void {
    const owned: string[] = [
      ...victim.slots.filter((s): s is NonNullable<typeof s> => !!s).map((s) => s.itemId),
      ...Object.keys(victim.passives).filter((k) => !ITEMS[k] || ITEMS[k].category !== "E"),
    ];
    if (!owned.length) return;
    const id = owned[Math.floor(this.rnd() * owned.length)];
    this.grantItem(killer, id);
    this.log(`${killer.name} 掠夺了 ${victim.name} 的「${ITEMS[id]?.name ?? id}」`, "event");
  }

  finish(): void {
    this.ended = true;
    this.phase = "ended";
    const winner = this.players.find((p) => p.place === 1);
    this.log(winner ? `🏆 ${winner.name} 获胜！` : "平局！", "system");
  }

  standings(): Standing[] {
    return [...this.players]
      .sort((a, b) => (a.place || 1) - (b.place || 1))
      .map((p) => {
        const s = this.controllers.get(p.id)?.stats?.() ?? { llmCalls: 0, tokensIn: 0, tokensOut: 0 };
        return {
          id: p.id, name: p.name, color: p.color, place: p.place || 1, kills: p.kills, damage: Math.round(p.damage),
          llmCalls: s.llmCalls, tokensIn: s.tokensIn, tokensOut: s.tokensOut,
          survived: Math.round(p.alive ? this.t : p.diedAt),
        };
      });
  }

  // ---------------- 选卡 ----------------

  startWeaponPick(): void {
    for (const p of this.players) {
      const pool = [...WEAPON_IDS];
      const options: string[] = [];
      while (options.length < 3) options.push(pool.splice(Math.floor(this.rnd() * pool.length), 1)[0]);
      p.offer = {
        round: 0, kind: "weapon", options, hidden: false, picksLeft: 1, rerolls: 0,
        deadline: 0, agentSuggestion: null, hacked: false, chosen: [],
      };
      this.controllers.get(p.id)?.onOffer?.(this, p, p.offer);
      this.emit(p, { type: "pick_start", kind: "weapon" });
    }
  }

  rollItems(p: Player, count: number, minRarity: number, round: number): string[] {
    const weights = [Math.max(20, 62 - 4 * round), 26 + round, 9 + 2 * round, 3 + round];
    for (let i = 0; i < minRarity; i++) weights[i] = 0;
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
      const rarity = RARITY_ORDER[ri];
      let pool = ITEM_LIST.filter((i) => i.rarity === rarity && !out.includes(i.id));
      // 不再给已经无意义的卡
      pool = pool.filter((i) => !(i.id === "weapon_up" && p.weapon.level >= MAX_WEAPON_LEVEL && this.rnd() < 0.5));
      if (!pool.length) continue;
      out.push(pool[Math.floor(this.rnd() * pool.length)].id);
    }
    return out;
  }

  startItemRound(round: number): void {
    this.log(`第 ${round} 轮道具抽取开始（${PICK_WINDOW} 秒）`, "system");
    const peekers: Player[] = [];
    for (const p of this.alivePlayers()) {
      if (p.offer) this.resolveOfferTimeout(p);
      const n = p.next;
      const count = n.optionCount ?? p.optionCount;
      const options = this.rollItems(p, count, Math.max(n.minRarity, n.blind ? 1 : 0), round);
      p.offer = {
        round, kind: "item", options, hidden: n.blind, picksLeft: n.pickCount, rerolls: n.rerolls,
        deadline: this.t + PICK_WINDOW, agentSuggestion: null, hacked: n.hacked, chosen: [],
      };
      if (n.peek) peekers.push(p);
      p.next = { pickCount: 1, rerolls: 0, minRarity: 0, blind: false, peek: false, optionCount: null, hacked: false };
    }
    for (const p of peekers) {
      const others = this.alivePlayers().filter((o) => o !== p && o.offer);
      if (others.length && p.offer) p.offer.peek = { targetId: others[Math.floor(this.rnd() * others.length)].id };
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
    const view: PickOffer = {
      round: o.round, kind: o.kind,
      options: o.options.map((id) => ({ id: o.hidden ? "?" : id, hidden: o.hidden })),
      picksLeft: o.picksLeft, rerolls: o.rerolls, deadline: o.deadline, agentSuggestion: o.agentSuggestion,
    };
    if (o.peek) {
      const t = this.player(o.peek.targetId);
      if (t) view.peek = { name: t.name, options: t.offer?.options ?? [], chosen: t.offer?.chosen[0] ?? null };
    }
    return view;
  }

  /** 玩家或 Agent 选卡；返回错误信息或 null */
  pick(p: Player, index: number, by: "player" | "agent"): string | null {
    const o = p.offer;
    if (!o) return "现在没有可选的卡";
    if (index < 0 || index >= o.options.length) return "没有这张卡";
    const id = o.options[index];
    o.options.splice(index, 1);
    o.chosen.push(id);
    o.picksLeft--;
    if (o.kind === "weapon") {
      p.weapon = newWeapon(id as WeaponId);
      this.log(`${p.name} 选择了 ${WEAPONS[id as WeaponId].name}${by === "agent" ? "（Agent 代选）" : ""}`, "event", p.id);
      // 狙击和地雷等武器的 Agent 需要知道
      this.emit(p, { type: "item_got", itemId: id });
    } else {
      this.grantItem(p, id);
      this.log(`${p.name} 选择了「${ITEMS[id].name}」${by === "agent" ? "（Agent 代选）" : ""}`, "event", p.id);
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
    o.options = this.rollItems(p, o.options.length, 0, o.round);
    o.agentSuggestion = null;
    this.controllers.get(p.id)?.onOffer?.(this, p, o);
    return null;
  }

  resolveOfferTimeout(p: Player): void {
    const o = p.offer;
    if (!o) return;
    while (p.offer === o && o.picksLeft > 0 && o.options.length) {
      let idx: number;
      if (o.hacked && o.kind === "item") {
        // 黑客：拿最差的那张
        idx = 0;
        let worst = 9;
        o.options.forEach((id, i) => {
          const r = RARITY_ORDER.indexOf(ITEMS[id].rarity);
          if (r < worst) {
            worst = r;
            idx = i;
          }
        });
        this.log(`${p.name} 的选卡被黑客篡改了！`, "event");
      } else if (o.agentSuggestion !== null && o.agentSuggestion < o.options.length) idx = o.agentSuggestion;
      else idx = Math.floor(this.rnd() * o.options.length);
      this.pick(p, idx, o.agentSuggestion !== null ? "agent" : "player");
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
      const n = this.slotCount(p);
      while (p.slots.length < n) p.slots.push(null);
      let idx = p.slots.findIndex((s) => !s);
      if (idx < 0) {
        // 槽满：替换最早拿到的
        let oldest = 0;
        p.slots.forEach((s, i) => {
          if (s && p.slots[oldest] && s.gotAt < p.slots[oldest]!.gotAt) oldest = i;
        });
        this.log(`道具槽已满，「${ITEMS[p.slots[oldest]!.itemId].name}」被替换`, "event", p.id);
        idx = oldest;
      }
      p.slots[idx] = { itemId: id, charges: def.charges ? def.charges : -1, cd: 0, gotAt: this.t };
    }
    this.emit(p, { type: "item_got", itemId: id });
  }

  // ---------------- 直接操控 ----------------

  forceMove(p: Player, x: number, y: number): string | null {
    if (!p.alive) return "你已经被淘汰了";
    if (p.forceCd > 0) return `强制移动冷却中（${p.forceCd.toFixed(1)} 秒）`;
    p.forceCd = 3;
    p.forceMove = { x, y, until: this.t + 6 };
    this.emit(p, { type: "forced", x, y });
    return null;
  }

  // ---------------- 视图 ----------------

  playerView(p: Player, viewer: Player | null): PlayerView {
    const flags: string[] = [];
    if (this.t < p.shieldUntil) flags.push("shield");
    if (this.t < p.cloakUntil) flags.push("cloak");
    if (this.t < p.frozenUntil) flags.push("frozen");
    if (this.t < p.stunUntil) flags.push("stunned");
    if (this.t < p.burnUntil) flags.push("burning");
    if (this.t < p.slowUntil || this.t < p.chillUntil || this.inSlowField(p)) flags.push("slowed");
    if (this.t < p.invulnUntil) flags.push("invuln");
    if (this.t < p.revealedUntil) flags.push("revealed");
    if (p.weapon.charge > 0) flags.push("charging");
    if (this.t < p.weapon.overheatUntil) flags.push("overheat");
    if (p.supplyIdx >= 0) flags.push("capturing");
    const v: PlayerView = {
      id: p.id, name: p.name, color: p.color, x: p.x, y: p.y, aim: p.aim, hp: Math.max(0, p.hp), maxHp: p.maxHp,
      weapon: p.weapon.id, weaponLevel: p.weapon.level, alive: p.alive, flags,
    };
    if (p.weapon.id === "sniper" && p.weapon.charge > 0) v.chargeLine = this.weaponRange(p, p.weapon);
    if (!viewer || viewer.id === p.id || !viewer.alive) v.thought = p.thought;
    return v;
  }

  snapshotFor(viewerId: string | null): Snapshot {
    const viewer = viewerId ? this.player(viewerId) ?? null : null;
    const omni = !viewer || !viewer.alive || this.ended;
    const players: PlayerView[] = [];
    for (const p of this.players) {
      if (!p.alive && p.id !== viewer?.id) continue;
      if (omni || this.canSee(viewer!, p)) players.push(this.playerView(p, viewer));
    }
    const vis = (x: number, y: number) => omni || this.tileVisible(viewer!, x, y);
    const bullets: BulletView[] = this.bullets.filter((b) => vis(b.x, b.y)).map((b) => ({ id: b.id, x: b.x, y: b.y, kind: b.kind, color: b.color }));
    const objects: ObjectView[] = [];
    for (const o of this.objects) {
      const mine = viewer && o.owner === viewer.id;
      const hiddenKinds = o.kind === "mine" || o.kind === "tripwire";
      if (hiddenKinds && !mine && !omni) {
        // 热成像能看到 3 格内的地雷
        if (!(viewer && this.hasPassive(viewer, "thermal") && Math.hypot(o.x - viewer.x, o.y - viewer.y) < 3)) continue;
      }
      if (o.kind === "intel_blip" && !mine && !omni) continue;
      if (o.kind === "decoy") {
        // 替身在别人眼里就是本人
        const p = this.player(o.owner);
        if (p && (omni || mine || vis(o.x, o.y))) {
          const pv = this.playerView(p, viewer);
          players.push({ ...pv, id: `decoy-${o.id}`, x: o.x, y: o.y, flags: omni || mine ? [...pv.flags, "decoy"] : pv.flags.filter((f) => f !== "cloak") });
        }
        continue;
      }
      const always = o.kind === "smoke" || o.kind === "fake_blip" || o.kind === "portal" || o.kind === "mortar_mark";
      if (!(omni || mine || always || vis(o.x, o.y))) continue;
      const owner = this.player(o.owner);
      objects.push({
        id: o.id, kind: o.kind, x: o.x, y: o.y, r: o.r, color: owner?.color ?? -1,
        ttl: Number.isFinite(o.until) ? Math.max(0, o.until - this.t) : undefined,
        hp: o.kind === "turret" || o.kind === "drone" ? o.hp : undefined,
      });
    }
    const effects = this.effects.filter((e) => vis(e.x, e.y) || (e.x2 !== undefined && vis(e.x2, e.y2!)));
    let self: SelfView | null = null;
    if (viewer) {
      const ctl = this.controllers.get(viewer.id) as (Controller & { selfInfo?: () => { stance: string; rules: string[]; tactics: string[] } }) | undefined;
      const info = ctl?.selfInfo?.() ?? { stance: "", rules: [], tactics: [] };
      self = {
        ...this.playerView(viewer, viewer),
        secondWeapon: viewer.second?.id ?? null,
        slots: viewer.slots.map((s) => (s ? { itemId: s.itemId, charges: s.charges, cooldown: s.cd } : null)),
        passives: viewer.passives,
        weaponCooldown: viewer.weapon.cd,
        heat: viewer.weapon.heat,
        forceCooldown: viewer.forceCd,
        commandCooldown: viewer.cmdCd,
        stance: info.stance,
        kills: viewer.kills,
        rules: info.rules,
        tactics: info.tactics,
      };
    }
    return {
      t: this.t, phase: this.phase, alive: this.alivePlayers().length, self, players, bullets, objects, effects,
      vision: omni ? [{ x: this.map.w / 2, y: this.map.h / 2, r: this.map.w * 2, xray: true }] : this.visibility(viewer!).sources,
      tileChanges: [], spectating: omni,
    };
  }

  init(you: string | null): GameInit {
    return {
      w: this.map.w, h: this.map.h, tiles: Array.from(this.map.tiles), you,
      roster: this.players.map((p) => ({ id: p.id, name: p.name, color: p.color, agentName: p.agentName, usesLLM: p.usesLLM })),
      regularTime: this.regularTime,
    };
  }

  // 便于测试：随机武器
  randomWeapon(): WeaponId {
    return WEAPON_IDS[Math.floor(this.rnd() * WEAPON_IDS.length)];
  }
}
