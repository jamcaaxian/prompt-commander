// Phaser 4 战场：地图、圆球角色、子弹、道具、特效、柔和迷雾、缩圈、镜头和点地图。

import Phaser from "phaser";
import { PLAYER_RADIUS, VISION_RADIUS } from "../../../shared/constants.ts";
import { computeVisibleTiles, T } from "../../../shared/tiles.ts";
import type { EffectView, GameInit, ObjectView, PlayerView, Snapshot } from "../../../shared/protocol.ts";
import { avatarColor, darken, drawFace, hexNum, itemGlyph, lighten, PALETTES, teamColor, type Pen, type ThemePalette } from "../look.ts";
import { sound } from "../audio.ts";
import { TS, buildTileset, tileIndex } from "./tileset.ts";

const FONT = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif';
const R = PLAYER_RADIUS * TS;

interface Track {
  px: number;
  py: number;
  cx: number;
  cy: number;
}

interface Fx {
  e: EffectView;
  t0: number;
  dur: number;
  seed: number;
}

interface Floater {
  text: Phaser.GameObjects.Text;
  t0: number;
  x: number;
  y: number;
}

export interface BattleHooks {
  /** 点了地图（格子坐标） */
  onClick(x: number, y: number): void;
  /** 当前要跟随的人（观战用），null = 自己或自由视角 */
  follow(): string | null;
  /** 观战时拖了地图：改成自由视角 */
  release(): void;
}

export class BattleScene extends Phaser.Scene {
  init0: GameInit;
  hooks: BattleHooks;
  pal: ThemePalette;
  tiles: number[];
  snap: Snapshot | null = null;
  snapAt = 0;
  ready = false;
  private layer!: Phaser.Tilemaps.TilemapLayer;
  private anim!: Phaser.GameObjects.Graphics;
  private under!: Phaser.GameObjects.Graphics;
  private bodies!: Phaser.GameObjects.Graphics;
  private shots!: Phaser.GameObjects.Graphics;
  private fxG!: Phaser.GameObjects.Graphics;
  private smokeG!: Phaser.GameObjects.Graphics;
  private zoneG!: Phaser.GameObjects.Graphics;
  private ui!: Phaser.GameObjects.Graphics;
  private fogTex!: Phaser.Textures.CanvasTexture;
  private fogImg!: Phaser.GameObjects.Image;
  private fogData!: ImageData;
  private tracks = new Map<string, Track>();
  private fx: Fx[] = [];
  private floaters: Floater[] = [];
  private names = new Map<string, Phaser.GameObjects.Text>();
  private bubbles = new Map<string, Phaser.GameObjects.Text>();
  private thinks = new Map<string, Phaser.GameObjects.Text>();
  private pickupLabels = new Map<number, Phaser.GameObjects.Text>();
  private lastHp = new Map<string, number>();
  private zoomMul = 1;
  private camX = 0;
  private camY = 0;
  private drag: { x: number; y: number; sx: number; sy: number; moved: boolean } | null = null;
  private clickMark: { x: number; y: number; t0: number } | null = null;
  private portals: number[] = [];
  private belts: number[] = [];
  private bounces: number[] = [];

  constructor(init: GameInit, hooks: BattleHooks) {
    super("battle");
    this.init0 = init;
    this.hooks = hooks;
    this.pal = PALETTES[init.theme];
    this.tiles = [...init.tiles];
  }

  create(): void {
    const { w, h } = this.init0;
    this.cameras.main.setBackgroundColor(this.pal.bg);
    this.textures.addCanvas("tiles", buildTileset(this.init0.theme));
    const data: number[][] = [];
    for (let y = 0; y < h; y++) {
      const row: number[] = [];
      for (let x = 0; x < w; x++) row.push(tileIndex(this.tiles[y * w + x], x, y));
      data.push(row);
    }
    const map = this.make.tilemap({ data, tileWidth: TS, tileHeight: TS });
    const ts = map.addTilesetImage("tiles", "tiles", TS, TS, 0, 0)!;
    this.layer = map.createLayer(0, ts, 0, 0) as Phaser.Tilemaps.TilemapLayer;
    this.scanSpecial();
    this.anim = this.add.graphics();
    this.under = this.add.graphics();
    this.bodies = this.add.graphics();
    this.shots = this.add.graphics();
    this.fxG = this.add.graphics();
    this.smokeG = this.add.graphics();
    // 迷雾：每格一个像素，放大后线性过滤，边缘自然变柔和
    this.fogTex = this.textures.createCanvas("fog", w, h)!;
    this.fogData = this.fogTex.context.createImageData(w, h);
    this.fogImg = this.add.image(0, 0, "fog").setOrigin(0, 0).setDisplaySize(w * TS, h * TS);
    this.zoneG = this.add.graphics();
    this.ui = this.add.graphics();
    this.ui.setDepth(10);

    const cam = this.cameras.main;
    cam.setBounds(-TS * 4, -TS * 4, (w + 8) * TS, (h + 8) * TS);
    this.camX = (w * TS) / 2;
    this.camY = (h * TS) / 2;
    this.fitZoom();
    this.scale.on("resize", () => this.fitZoom());
    this.ready = true;
    if (this.snap) this.updateFog(this.snap);

    this.input.on("pointerdown", (p: Phaser.Input.Pointer) => {
      if (p.rightButtonDown()) return;
      this.drag = { x: p.x, y: p.y, sx: this.camX, sy: this.camY, moved: false };
    });
    this.input.on("pointermove", (p: Phaser.Input.Pointer) => {
      const d = this.drag;
      if (!d || !p.isDown) return;
      if (!d.moved && Math.hypot(p.x - d.x, p.y - d.y) > 8) {
        d.moved = true;
        if (this.canPan()) {
          this.hooks.release();
          d.sx = this.camX;
          d.sy = this.camY;
        }
      }
      if (d.moved && this.canPan()) {
        this.camX = d.sx - (p.x - d.x) / cam.zoom;
        this.camY = d.sy - (p.y - d.y) / cam.zoom;
      }
    });
    this.input.on("pointerup", (p: Phaser.Input.Pointer) => {
      const d = this.drag;
      this.drag = null;
      if (!d || d.moved) return;
      const wp = cam.getWorldPoint(p.x, p.y);
      this.clickMark = { x: wp.x, y: wp.y, t0: this.time.now };
      this.hooks.onClick(wp.x / TS, wp.y / TS);
    });
    this.input.on("wheel", (_p: unknown, _o: unknown, _dx: number, dy: number) => {
      this.zoomMul = Phaser.Math.Clamp(this.zoomMul * (dy > 0 ? 0.9 : 1.1), 0.45, 1.8);
      this.fitZoom();
    });
  }

  private fitZoom(): void {
    const cam = this.cameras.main;
    const span = (VISION_RADIUS * 2 + 3) * TS;
    const base = Math.min(cam.width, cam.height) / span;
    cam.setZoom(Phaser.Math.Clamp(base * this.zoomMul, 0.25, 3));
  }

  /** 自己死了或在观战：可以拖动镜头 */
  private canPan(): boolean {
    return !this.snap?.self?.alive;
  }

  private scanSpecial(): void {
    this.portals = [];
    this.belts = [];
    this.bounces = [];
    this.tiles.forEach((t, i) => {
      if (t === T.PORTAL) this.portals.push(i);
      else if (t >= T.BELT_E && t <= T.BELT_N) this.belts.push(i);
      else if (t === T.BOUNCE) this.bounces.push(i);
    });
  }

  applyTiles(changes: [number, number][]): void {
    if (!changes.length) return;
    const w = this.init0.w;
    for (const [i, t] of changes) {
      this.tiles[i] = t;
      const x = i % w;
      const y = Math.floor(i / w);
      // 场景还没建好时只改数据，建好时会按最新数据画
      this.layer?.putTileAt(tileIndex(t, x, y), x, y);
    }
    this.scanSpecial();
  }

  // ---------------- 收到新画面 ----------------

  onSnap(s: Snapshot): void {
    if (!this.ready) {
      this.snap = s;
      return;
    }
    const now = this.time.now;
    const seen = new Set<string>();
    const upd = (id: string, x: number, y: number) => {
      seen.add(id);
      const tr = this.tracks.get(id);
      if (!tr) this.tracks.set(id, { px: x, py: y, cx: x, cy: y });
      else {
        const k = this.alpha(now);
        tr.px = tr.px + (tr.cx - tr.px) * k;
        tr.py = tr.py + (tr.cy - tr.py) * k;
        // 瞬移（传送门、闪现）不要拖出一条线
        if (Math.hypot(x - tr.cx, y - tr.cy) > 2.5) {
          tr.px = x;
          tr.py = y;
        }
        tr.cx = x;
        tr.cy = y;
      }
    };
    for (const p of s.players) upd(p.id, p.x, p.y);
    for (const b of s.bullets) upd(`b${b.id}`, b.x, b.y);
    for (const id of this.tracks.keys()) if (!seen.has(id)) this.tracks.delete(id);
    // 掉血飘字
    for (const p of s.players) {
      const prev = this.lastHp.get(p.id);
      if (prev !== undefined && p.hp < prev - 0.5) this.floater(p.x, p.y, `-${Math.round(prev - p.hp)}`, p.id === s.self?.id ? "#ff6f8f" : "#3a3350");
      if (prev !== undefined && p.hp > prev + 5) this.floater(p.x, p.y, `+${Math.round(p.hp - prev)}`, "#3fbf7f");
      this.lastHp.set(p.id, p.hp);
    }
    // 特效和声音
    const me = s.self ?? s.players.find((p) => p.id === this.hooks.follow());
    const ex = me ? me.x : this.camX / TS;
    const ey = me ? me.y : this.camY / TS;
    for (const e of s.effects) {
      const dur = { hit: 0.3, explosion: 0.55, heal: 0.7, teleport: 0.45, laser: 0.08, bounce: 0.35, crate: 0.7, muzzle: 0.07, death: 0.9, pickup: 0.6 }[e.kind];
      this.fx.push({ e, t0: now, dur: dur * 1000, seed: Math.random() * 1000 });
      const d = Math.hypot(e.x - ex, e.y - ey);
      const vol = Math.max(0, 1 - d / 16);
      const name = { hit: "hit", explosion: "explosion", heal: "heal", teleport: "teleport", laser: "", bounce: "bounce", crate: "crate", muzzle: "shoot", death: "death", pickup: "pickup" }[e.kind];
      if (e.kind === "muzzle") {
        const shooter = s.players.find((p) => Math.hypot(p.x - e.x, p.y - e.y) < 1);
        const w = shooter?.weapon;
        sound.play(w === "sniper" || w === "mortar" || w === "shotgun" ? "shoot_heavy" : "shoot", vol * (shooter?.id === s.self?.id ? 1 : 0.6));
      } else if (e.kind === "laser") sound.play("shoot_laser", vol * 0.5);
      else if (name) sound.play(name, vol);
      if (e.kind === "explosion" && d < 6) this.cameras.main.shake(160, 0.004 * (1 - d / 6));
    }
    if (this.fx.length > 400) this.fx.splice(0, this.fx.length - 400);
    this.snap = s;
    this.snapAt = now;
    this.updateFog(s);
  }

  private alpha(now: number): number {
    return Phaser.Math.Clamp((now - this.snapAt) / 50, 0, 1);
  }

  private pos(id: string, fallback: { x: number; y: number }, now: number): { x: number; y: number } {
    const tr = this.tracks.get(id);
    if (!tr) return { x: fallback.x * TS, y: fallback.y * TS };
    const k = this.alpha(now);
    return { x: (tr.px + (tr.cx - tr.px) * k) * TS, y: (tr.py + (tr.cy - tr.py) * k) * TS };
  }

  private floater(x: number, y: number, text: string, color: string): void {
    const t = this.add.text(x * TS, y * TS - R, text, { fontFamily: FONT, fontSize: "20px", fontStyle: "bold", color, stroke: "#ffffff", strokeThickness: 5, resolution: 2 });
    t.setOrigin(0.5, 1).setDepth(12);
    this.floaters.push({ text: t, t0: this.time.now, x: x * TS + (Math.random() - 0.5) * 20, y: y * TS - R });
  }

  private updateFog(s: Snapshot): void {
    const { w, h } = this.init0;
    const d = this.fogData.data;
    if (s.spectating) {
      d.fill(0);
    } else {
      const smokes = s.objects.filter((o) => o.kind === "smoke");
      const vis = computeVisibleTiles({ w, h, tiles: this.tiles }, s.vision, (x, y) => smokes.some((o) => Math.hypot(o.x - x, o.y - y) < (o.r ?? 3)));
      const c = hexNum(this.pal.fog);
      for (let i = 0; i < w * h; i++) {
        d[i * 4] = (c >> 16) & 255;
        d[i * 4 + 1] = (c >> 8) & 255;
        d[i * 4 + 2] = c & 255;
        d[i * 4 + 3] = vis[i] ? 0 : 105;
      }
    }
    this.fogTex.context.putImageData(this.fogData, 0, 0);
    this.fogTex.refresh();
  }

  // ---------------- 每帧绘制 ----------------

  update(time: number): void {
    const s = this.snap;
    this.drawAnimTiles(time);
    this.under.clear();
    this.bodies.clear();
    this.shots.clear();
    this.fxG.clear();
    this.smokeG.clear();
    this.zoneG.clear();
    this.ui.clear();
    if (!s) return;
    const selfId = s.self?.id ?? null;
    const inv = 1 / this.cameras.main.zoom;
    const usedNames = new Set<string>();
    const usedBubbles = new Set<string>();
    const usedThinks = new Set<string>();

    // 物件（地上）
    const usedPickups = new Set<number>();
    for (const o of s.objects) this.drawObject(o, time, usedPickups);
    for (const [id, t] of this.pickupLabels) if (!usedPickups.has(id)) (t.destroy(), this.pickupLabels.delete(id));

    // 自己的目的地
    const mt = s.self?.moveTarget;
    if (mt && s.self?.alive) {
      const bob = Math.sin(time / 180) * 4;
      this.under.fillStyle(hexNum(avatarColor(s.self.color)), 0.35);
      this.under.fillEllipse(mt.x * TS, mt.y * TS + 6, 26, 10);
      this.under.lineStyle(4, hexNum(darken(avatarColor(s.self.color), 0.3)), 1);
      this.under.lineBetween(mt.x * TS, mt.y * TS + 4, mt.x * TS, mt.y * TS - 30 + bob);
      this.under.fillStyle(hexNum(avatarColor(s.self.color)), 1);
      this.under.fillTriangle(mt.x * TS, mt.y * TS - 30 + bob, mt.x * TS + 22, mt.y * TS - 23 + bob, mt.x * TS, mt.y * TS - 16 + bob);
    }

    // 角色
    const players = [...s.players].sort((a, b) => a.y - b.y);
    for (const p of players) {
      if (!p.alive) continue;
      const at = this.pos(p.id, p, time);
      this.drawPlayer(p, at.x, at.y, time, p.id === selfId);
      // 名字
      let name = this.names.get(p.id);
      if (!name) {
        name = this.add.text(0, 0, p.name, { fontFamily: FONT, fontSize: "15px", fontStyle: "bold", color: "#3a3350", stroke: "#ffffff", strokeThickness: 4, resolution: 2 });
        name.setOrigin(0.5, 0).setDepth(11);
        this.names.set(p.id, name);
      }
      name.setScale(inv).setPosition(at.x, at.y + R + 6).setVisible(true);
      usedNames.add(p.id);
      // 血条
      const bw = 50;
      const hp = Math.max(0, p.hp / p.maxHp);
      const by = at.y - R - 18;
      this.ui.fillStyle(0xffffff, 0.9);
      this.ui.fillRoundedRect(at.x - bw / 2 - 2, by - 2, bw + 4, 10, 5);
      this.ui.fillStyle(hp > 0.5 ? 0x6fd6a0 : hp > 0.25 ? 0xffc94d : 0xff6f8f, 1);
      if (hp > 0.02) this.ui.fillRoundedRect(at.x - bw / 2, by, bw * hp, 6, 3);
      // 喊话气泡（所有人能看到）、想法（自己和队友）
      if (p.say) {
        let b = this.bubbles.get(p.id);
        if (!b) {
          b = this.add.text(0, 0, "", { fontFamily: FONT, fontSize: "15px", color: "#3a3350", resolution: 2, wordWrap: { width: 220, useAdvancedWrap: true } });
          b.setOrigin(0.5, 1).setDepth(13);
          this.bubbles.set(p.id, b);
          sound.play("pop", 0.5);
        }
        if (b.text !== p.say) b.setText(p.say);
        const ty = by - 12 * inv;
        b.setScale(inv).setPosition(at.x, ty - 6 * inv).setVisible(true);
        this.bubbleBg(at.x, ty, b, 0xffffff, 1, inv, bubbleEdge(p));
        usedBubbles.add(p.id);
      } else if (p.thought && (p.id === selfId || s.spectating || (s.self && p.team === s.self.team && p.team >= 0))) {
        let t = this.thinks.get(p.id);
        if (!t) {
          t = this.add.text(0, 0, "", { fontFamily: FONT, fontSize: "13px", fontStyle: "italic", color: "#6b6283", resolution: 2 });
          t.setOrigin(0.5, 1).setDepth(12);
          this.thinks.set(p.id, t);
        }
        const txt = p.thought.length > 16 ? p.thought.slice(0, 16) + "…" : p.thought;
        if (t.text !== txt) t.setText(txt);
        const ty = by - 12 * inv;
        t.setScale(inv).setPosition(at.x, ty - 5 * inv).setVisible(true);
        this.bubbleBg(at.x, ty, t, 0xffffff, 0.72, inv, null, true);
        usedThinks.add(p.id);
      }
    }
    for (const [id, t] of this.names) if (!usedNames.has(id)) t.setVisible(false);
    for (const [id, t] of this.bubbles) if (!usedBubbles.has(id)) (t.destroy(), this.bubbles.delete(id));
    for (const [id, t] of this.thinks) if (!usedThinks.has(id)) t.setVisible(false);

    // 子弹
    for (const b of s.bullets) {
      const at = this.pos(`b${b.id}`, b, time);
      const col = hexNum(avatarColor(b.color));
      if (b.kind === "missile") {
        const tr = this.tracks.get(`b${b.id}`);
        const a = tr ? Math.atan2(tr.cy - tr.py, tr.cx - tr.px) : 0;
        this.shots.fillStyle(0xffffff, 0.6);
        this.shots.fillCircle(at.x - Math.cos(a) * 14, at.y - Math.sin(a) * 14, 5);
        this.shots.fillStyle(hexNum(darken(avatarColor(b.color), 0.3)), 1);
        this.shots.fillCircle(at.x, at.y, 9);
        this.shots.fillStyle(col, 1);
        this.shots.fillCircle(at.x + Math.cos(a) * 4, at.y + Math.sin(a) * 4, 6);
      } else {
        const r = b.kind === "turret" ? 4.5 : 6.5;
        this.shots.fillStyle(hexNum(darken(avatarColor(b.color), 0.25)), 1);
        this.shots.fillCircle(at.x, at.y, r + 2);
        this.shots.fillStyle(col, 1);
        this.shots.fillCircle(at.x, at.y, r);
        this.shots.fillStyle(0xffffff, 0.9);
        this.shots.fillCircle(at.x - r * 0.3, at.y - r * 0.3, r * 0.35);
      }
    }

    this.drawFx(time);
    this.drawZone(s, time);
    // 点地图的涟漪
    if (this.clickMark) {
      const k = (time - this.clickMark.t0) / 500;
      if (k > 1) this.clickMark = null;
      else {
        this.ui.lineStyle(4 * (1 - k), 0x3a3350, 0.6 * (1 - k));
        this.ui.strokeCircle(this.clickMark.x, this.clickMark.y, 10 + 26 * k);
      }
    }
    // 飘字
    this.floaters = this.floaters.filter((f) => {
      const k = (time - f.t0) / 800;
      if (k >= 1) {
        f.text.destroy();
        return false;
      }
      f.text.setScale(inv).setPosition(f.x, f.y - 40 * k * inv).setAlpha(1 - k * k);
      return true;
    });
    this.updateCamera(s, time);
  }

  /** 文字气泡的圆角底板和小尾巴（想法用三个小圆点当尾巴） */
  private bubbleBg(x: number, bottom: number, t: Phaser.GameObjects.Text, fill: number, alpha: number, inv: number, edge: number | null, cloud = false): void {
    const g = this.ui;
    const padX = 10 * inv;
    const padY = 6 * inv;
    const w = t.displayWidth + padX * 2;
    const hh = t.displayHeight + padY * 2;
    const top = bottom - hh;
    g.fillStyle(fill, alpha);
    g.fillRoundedRect(x - w / 2, top, w, hh, Math.min(14 * inv, hh / 2));
    if (edge !== null) {
      g.lineStyle(2.5 * inv, edge, 1);
      g.strokeRoundedRect(x - w / 2, top, w, hh, Math.min(14 * inv, hh / 2));
    }
    if (cloud) {
      g.fillCircle(x - 4 * inv, bottom + 5 * inv, 4 * inv);
      g.fillCircle(x - 9 * inv, bottom + 12 * inv, 2.5 * inv);
    } else {
      g.fillTriangle(x - 8 * inv, bottom - 1, x + 8 * inv, bottom - 1, x, bottom + 9 * inv);
    }
  }

  private updateCamera(s: Snapshot, now: number): void {
    const cam = this.cameras.main;
    const follow = s.self?.alive ? s.self.id : this.hooks.follow();
    const target = follow ? s.players.find((p) => p.id === follow && p.alive) : null;
    if (target) {
      const at = this.pos(target.id, target, now);
      this.camX += (at.x - this.camX) * 0.12;
      this.camY += (at.y - this.camY) * 0.12;
    }
    cam.centerOn(this.camX, this.camY);
  }

  centerOnMap(): void {
    this.camX = (this.init0.w * TS) / 2;
    this.camY = (this.init0.h * TS) / 2;
  }

  private drawAnimTiles(time: number): void {
    const g = this.anim;
    g.clear();
    const w = this.init0.w;
    for (const i of this.portals) {
      const x = (i % w) * TS + TS / 2;
      const y = Math.floor(i / w) * TS + TS / 2;
      const col = hexNum(this.pal.portal);
      for (let k = 0; k < 3; k++) {
        const a = time / 400 + (k * Math.PI * 2) / 3;
        g.lineStyle(4, k % 2 ? 0xffffff : col, 0.9);
        g.beginPath();
        g.arc(x, y, 14 + k * 3, a, a + 1.6);
        g.strokePath();
      }
    }
    for (const i of this.belts) {
      const t = this.tiles[i];
      const x = (i % w) * TS;
      const y = Math.floor(i / w) * TS;
      const dir = [[1, 0], [0, 1], [-1, 0], [0, -1]][t - T.BELT_E];
      const off = ((time / 18) % TS) - TS / 2;
      g.fillStyle(0xffffff, 0.45);
      for (const k of [-TS, 0]) {
        const px = x + TS / 2 + dir[0] * (off + k / 1);
        const py = y + TS / 2 + dir[1] * (off + k / 1);
        if (px > x + 4 && px < x + TS - 4 && py > y + 4 && py < y + TS - 4) g.fillCircle(px, py, 4);
      }
    }
    for (const i of this.bounces) {
      const x = (i % w) * TS + TS / 2;
      const y = Math.floor(i / w) * TS + TS / 2;
      const k = (time / 900 + i * 0.37) % 1;
      g.lineStyle(3, 0xffffff, 0.7 * (1 - k));
      g.strokeEllipse(x, y, 30 + 24 * k, 24 + 20 * k);
    }
  }

  private pen(g: Phaser.GameObjects.Graphics, cx: number, cy: number, r: number): Pen {
    const P = (pts: [number, number][]) => pts.map(([x, y]) => ({ x: cx + x * r, y: cy + y * r })) as Phaser.Math.Vector2[];
    return {
      circle: (x, y, rr, fill, a = 1) => {
        g.fillStyle(hexNum(fill), a);
        g.fillCircle(cx + x * r, cy + y * r, rr * r);
      },
      ellipse: (x, y, rx, ry, fill) => {
        g.fillStyle(hexNum(fill), 1);
        g.fillEllipse(cx + x * r, cy + y * r, rx * 2 * r, ry * 2 * r);
      },
      poly: (pts, fill) => {
        g.fillStyle(hexNum(fill), 1);
        g.fillPoints(P(pts), true);
      },
      line: (pts, stroke, w) => {
        g.lineStyle(Math.max(1.5, w * r), hexNum(stroke), 1);
        g.strokePoints(P(pts), false);
      },
      rrect: (x, y, w, h, rr, fill) => {
        g.fillStyle(hexNum(fill), 1);
        g.fillRoundedRect(cx + x * r, cy + y * r, w * r, h * r, rr * r);
      },
    };
  }

  private drawPlayer(p: PlayerView, x: number, y: number, time: number, isSelf: boolean): void {
    const g = this.bodies;
    const color = avatarColor(p.color);
    const flags = new Set(p.flags);
    const flying = flags.has("flying");
    const hurt = flags.has("hurt");
    const lift = flying ? 14 : 0;
    const alpha = flags.has("cloak") ? 0.4 : 1;
    const squash = hurt ? 1.08 : 1;
    // 脚下
    if (isSelf) {
      this.under.lineStyle(3, hexNum(color), 0.5 + 0.3 * Math.sin(time / 250));
      this.under.strokeEllipse(x, y + R * 0.55, R * 2.6, R * 1.1);
    }
    g.fillStyle(0x3a3350, 0.16 * alpha);
    g.fillEllipse(x, y + R * 0.8, R * (flying ? 1.3 : 1.8), R * (flying ? 0.45 : 0.6));
    const by = y - lift;
    // 狙击瞄准线
    if (p.chargeLine) {
      g.lineStyle(2, 0xff6f8f, 0.55);
      g.lineBetween(x, by, x + Math.cos(p.aim) * p.chargeLine * TS, by + Math.sin(p.aim) * p.chargeLine * TS);
    }
    // 武器：从身体伸出的一小截
    const ca = Math.cos(p.aim);
    const sa = Math.sin(p.aim);
    const wl = p.weapon === "sniper" ? 1.55 : p.weapon === "shotgun" || p.weapon === "mortar" ? 1.25 : 1.35;
    const ww = p.weapon === "mortar" || p.weapon === "shotgun" ? 8 : 6;
    g.lineStyle(ww * 2, hexNum(darken(color, 0.4)), alpha);
    g.lineBetween(x + ca * R * 0.5, by + sa * R * 0.5, x + ca * R * wl, by + sa * R * wl);
    g.fillStyle(hexNum(darken(color, 0.4)), alpha);
    g.fillCircle(x + ca * R * wl, by + sa * R * wl, ww);
    // 身体
    if (p.team >= 0) {
      g.lineStyle(4, hexNum(teamColor(p.team)), alpha);
      g.strokeCircle(x, by, R * squash + 4);
    }
    g.fillStyle(hexNum(darken(color, 0.22)), alpha);
    g.fillCircle(x, by + 3, R * squash);
    g.fillStyle(hexNum(hurt ? lighten(color, 0.45) : color), alpha);
    g.fillCircle(x, by, R * squash);
    g.fillStyle(0xffffff, 0.35 * alpha);
    g.fillEllipse(x - R * 0.28, by - R * 0.45, R * 0.75, R * 0.38);
    if (alpha > 0.5) drawFace(this.pen(g, x, by, R * squash), p.face, { lookX: ca, lookY: sa, blink: hurt, color });
    // 状态
    if (flags.has("shield")) {
      g.lineStyle(6, 0x8fcdf5, 0.95);
      g.beginPath();
      g.arc(x, by, R + 10, p.aim - 1.1, p.aim + 1.1);
      g.strokePath();
    }
    if (flags.has("invuln")) {
      g.lineStyle(4, 0xffd25e, 0.6 + 0.4 * Math.sin(time / 80));
      g.strokeCircle(x, by, R + 8);
    }
    if (flags.has("revealed")) {
      g.lineStyle(3, 0xff6f8f, 0.8);
      g.strokeCircle(x, by, R + 13);
    }
    if (flags.has("overheat")) {
      g.fillStyle(0xffffff, 0.7);
      for (let k = 0; k < 3; k++) g.fillCircle(x + ca * R * 1.3 + Math.sin(time / 90 + k) * 5, by + sa * R * 1.3 - k * 8 - ((time / 15) % 8), 4 - k);
    }
  }

  private drawObject(o: ObjectView, time: number, used: Set<number>): void {
    const x = o.x * TS;
    const y = o.y * TS;
    const col = o.color >= 0 ? avatarColor(o.color) : "#ffffff";
    switch (o.kind) {
      case "smoke": {
        const r = (o.r ?? 3) * TS;
        this.smokeG.fillStyle(0xe9e4f5, 0.82);
        for (let k = 0; k < 7; k++) {
          const a = (k / 7) * Math.PI * 2 + time / 3000;
          this.smokeG.fillCircle(x + Math.cos(a) * r * 0.5, y + Math.sin(a) * r * 0.5, r * 0.55);
        }
        this.smokeG.fillCircle(x, y, r * 0.6);
        break;
      }
      case "mortar_mark": {
        const k = 1 - Math.min(1, (o.ttl ?? 0) / 0.8);
        const r = (o.r ?? 1.5) * TS;
        this.under.fillStyle(0xff6f8f, 0.12 + 0.2 * k);
        this.under.fillCircle(x, y, r);
        this.under.lineStyle(3, 0xff6f8f, 0.8);
        this.under.strokeCircle(x, y, r * (1 - k * 0.6));
        break;
      }
      case "dynamite": {
        this.bodies.fillStyle(0xff6f8f, 1);
        this.bodies.fillRoundedRect(x - 14, y - 7, 28, 14, 5);
        this.bodies.fillStyle(0xffd25e, Math.sin(time / 40) > 0 ? 1 : 0.4);
        this.bodies.fillCircle(x + 16, y - 9, 5);
        this.under.lineStyle(2, 0xff6f8f, 0.6);
        this.under.strokeCircle(x, y, (o.r ?? 2) * TS);
        break;
      }
      case "turret": {
        this.bodies.fillStyle(hexNum(darken(col, 0.3)), 1);
        this.bodies.fillCircle(x, y + 3, 16);
        this.bodies.fillStyle(hexNum(col), 1);
        this.bodies.fillCircle(x, y, 16);
        const a = time / 600;
        this.bodies.lineStyle(8, hexNum(darken(col, 0.45)), 1);
        this.bodies.lineBetween(x, y, x + Math.cos(a) * 22, y + Math.sin(a) * 22);
        this.bodies.fillStyle(0xffffff, 1);
        this.bodies.fillCircle(x, y, 6);
        break;
      }
      case "pickup": {
        const bob = Math.sin(time / 260 + o.id) * 4;
        const [ch, gc] = o.itemId ? itemGlyph(o.itemId) : ["?", "#ddd"];
        this.under.fillStyle(0x3a3350, 0.12);
        this.under.fillEllipse(x, y + 16, 30, 10);
        this.bodies.fillStyle(0xffffff, 1);
        this.bodies.fillCircle(x, y - 6 + bob, 19);
        this.bodies.lineStyle(4, hexNum(gc), 1);
        this.bodies.strokeCircle(x, y - 6 + bob, 19);
        let t = this.pickupLabels.get(o.id);
        if (!t) {
          t = this.add.text(0, 0, ch, { fontFamily: FONT, fontSize: "18px", fontStyle: "bold", color: darken(gc, 0.45), resolution: 2 });
          t.setOrigin(0.5).setDepth(5);
          this.pickupLabels.set(o.id, t);
        }
        t.setPosition(x, y - 6 + bob);
        used.add(o.id);
        break;
      }
    }
  }

  private drawFx(time: number): void {
    const g = this.fxG;
    this.fx = this.fx.filter((f) => time - f.t0 < f.dur);
    for (const f of this.fx) {
      const k = (time - f.t0) / f.dur;
      const e = f.e;
      const x = e.x * TS;
      const y = e.y * TS;
      const col = e.color !== undefined && e.color >= 0 ? hexNum(avatarColor(e.color)) : 0xffffff;
      switch (e.kind) {
        case "hit":
          for (let i = 0; i < 5; i++) {
            const a = f.seed + i * 1.26;
            g.fillStyle(i % 2 ? 0xffffff : col, 1 - k);
            g.fillCircle(x + Math.cos(a) * 18 * k, y + Math.sin(a) * 18 * k, 5 * (1 - k));
          }
          break;
        case "muzzle":
          g.fillStyle(0xffffff, 1 - k);
          g.fillCircle(x, y, 10 * (1 - k * 0.5));
          break;
        case "explosion": {
          const r = (e.r ?? 1) * TS;
          g.fillStyle(0xffe07a, 0.7 * (1 - k));
          g.fillCircle(x, y, r * (0.4 + 0.7 * k));
          g.fillStyle(0xff9eb5, 0.5 * (1 - k));
          g.fillCircle(x, y, r * (0.25 + 0.5 * k));
          g.lineStyle(5 * (1 - k), 0xffffff, 1 - k);
          g.strokeCircle(x, y, r * (0.5 + 0.8 * k));
          for (let i = 0; i < 8; i++) {
            const a = f.seed + i * 0.785;
            g.fillStyle([0xffb38a, 0xffe07a, 0xb8a8f5][i % 3], 1 - k);
            g.fillCircle(x + Math.cos(a) * r * 1.2 * k, y + Math.sin(a) * r * 1.2 * k, 6 * (1 - k));
          }
          break;
        }
        case "heal":
          g.fillStyle(0x6fd6a0, 1 - k);
          for (let i = 0; i < 3; i++) {
            const px = x + (i - 1) * 16;
            const py = y - 20 - 30 * k - i * 6;
            g.fillRect(px - 6, py - 2, 12, 4);
            g.fillRect(px - 2, py - 6, 4, 12);
          }
          break;
        case "teleport":
          for (const [px, py] of [[x, y], [(e.x2 ?? e.x) * TS, (e.y2 ?? e.y) * TS]]) {
            g.lineStyle(5 * (1 - k), col, 1 - k);
            g.strokeCircle(px, py, 10 + 30 * k);
          }
          break;
        case "laser": {
          const x2 = (e.x2 ?? e.x) * TS;
          const y2 = (e.y2 ?? e.y) * TS;
          g.lineStyle(12, col, 0.45);
          g.lineBetween(x, y, x2, y2);
          g.lineStyle(4, 0xffffff, 0.95);
          g.lineBetween(x, y, x2, y2);
          break;
        }
        case "bounce":
          g.lineStyle(5 * (1 - k), 0xffe07a, 1 - k);
          g.strokeEllipse(x, y, 30 + 50 * k, 20 + 34 * k);
          break;
        case "crate":
        case "pickup":
        case "death": {
          const n = e.kind === "death" ? 14 : 10;
          const spread = e.kind === "death" ? 60 : 38;
          for (let i = 0; i < n; i++) {
            const a = f.seed + (i * Math.PI * 2) / n;
            const c = e.kind === "death" ? (i % 2 ? col : 0xffffff) : [0xff9eb5, 0xffe07a, 0x8fcdf5, 0x9be5c4, 0xb8a8f5][i % 5];
            g.fillStyle(c, 1 - k);
            const dist = spread * Math.sqrt(k);
            g.fillCircle(x + Math.cos(a) * dist, y + Math.sin(a) * dist + 30 * k * k, (e.kind === "death" ? 8 : 5) * (1 - k * 0.7));
          }
          if (e.kind === "death") {
            g.lineStyle(6 * (1 - k), col, 1 - k);
            g.strokeCircle(x, y, R + 40 * k);
          }
          break;
        }
      }
    }
  }

  private drawZone(s: Snapshot, time: number): void {
    const z = s.zone;
    if (!z) return;
    const g = this.zoneG;
    const r = z.r * TS;
    const cx = z.x * TS;
    const cy = z.y * TS;
    // 圈外：一个带圆洞的大多边形（外圈顺时针、内圈逆时针，中间一条零宽的缝）
    const big = Math.max(this.init0.w, this.init0.h) * TS * 2.5;
    const n = 72;
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      pts.push({ x: cx + Math.cos(a) * big, y: cy + Math.sin(a) * big });
    }
    for (let i = n; i >= 0; i--) {
      const a = (i / n) * Math.PI * 2;
      pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
    }
    g.fillStyle(0x9a6ad6, 0.22);
    g.fillPoints(pts as Phaser.Math.Vector2[], true);
    g.lineStyle(6, 0xd36fd6, 0.65 + 0.25 * Math.sin(time / 200));
    g.strokeCircle(cx, cy, r);
    // 正在缩：再画一圈虚一点的最终位置提示
    if (z.shrinking) {
      g.lineStyle(3, 0xffffff, 0.5);
      g.strokeCircle(cx, cy, Math.max(0, r - 8));
    }
  }

  shutdown(): void {
    for (const t of this.names.values()) t.destroy();
    for (const t of this.bubbles.values()) t.destroy();
  }
}

/** 喊话气泡的描边：组队时用队伍色 */
function bubbleEdge(p: PlayerView): number | null {
  return p.team < 0 ? null : hexNum(teamColor(p.team));
}

export function createBattle(parent: HTMLElement, init: GameInit, hooks: BattleHooks): { game: Phaser.Game; scene: BattleScene } {
  const scene = new BattleScene(init, hooks);
  const game = new Phaser.Game({
    type: Phaser.WEBGL,
    parent,
    backgroundColor: PALETTES[init.theme].bg,
    scale: { mode: Phaser.Scale.RESIZE, width: parent.clientWidth || 800, height: parent.clientHeight || 600 },
    banner: false,
    audio: { noAudio: true },
    antialias: true,
    disableContextMenu: true,
    scene,
  });
  return { game, scene };
}
