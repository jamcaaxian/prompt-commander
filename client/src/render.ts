// 像素风渲染：整个场景先画到「每格 8 像素」的离屏画布，再用最近邻放大到屏幕。

import { PLAYER_COLORS } from "../../shared/constants.ts";
import { T, computeVisibleTiles } from "../../shared/tiles.ts";
import type { EffectView, GameInit, ObjectView, PlayerView, Snapshot } from "../../shared/protocol.ts";

export const TP = 8; // 每格的美术像素

function hash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) ^ 0x5bd1e995;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function shade(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.max(0, Math.min(255, Math.round(((n >> 16) & 255) * f)));
  const g = Math.max(0, Math.min(255, Math.round(((n >> 8) & 255) * f)));
  const b = Math.max(0, Math.min(255, Math.round((n & 255) * f)));
  return `rgb(${r},${g},${b})`;
}

interface LiveEffect extends EffectView {
  born: number;
}

export class Renderer {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  off: HTMLCanvasElement;
  octx: CanvasRenderingContext2D;
  w: number;
  h: number;
  tiles: Uint8Array;
  explored: Uint8Array;
  tileCache: HTMLCanvasElement;
  tileDirty = true;
  effects: LiveEffect[] = [];
  scale = 1;
  ox = 0;
  oy = 0;
  zoom = 2.2; // 1 = 全图；默认跟随自己
  you: string | null;
  center: { x: number; y: number } | null = null;

  constructor(canvas: HTMLCanvasElement, init: GameInit) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    this.w = init.w;
    this.h = init.h;
    this.you = init.you;
    this.tiles = Uint8Array.from(init.tiles);
    this.explored = new Uint8Array(this.w * this.h);
    this.off = document.createElement("canvas");
    this.off.width = this.w * TP;
    this.off.height = this.h * TP;
    this.octx = this.off.getContext("2d")!;
    this.tileCache = document.createElement("canvas");
    this.tileCache.width = this.w * TP;
    this.tileCache.height = this.h * TP;
  }

  applyChanges(changes: [number, number][]): void {
    for (const [i, t] of changes) this.tiles[i] = t;
    if (changes.length) this.tileDirty = true;
  }

  addEffects(list: EffectView[], now: number): void {
    for (const e of list) this.effects.push({ ...e, born: now });
  }

  /** 屏幕坐标 → 地图格坐标 */
  toWorld(sx: number, sy: number): { x: number; y: number } {
    return { x: (sx - this.ox) / this.scale / TP, y: (sy - this.oy) / this.scale / TP };
  }

  private drawTile(c: CanvasRenderingContext2D, x: number, y: number, t: number): void {
    const px = x * TP;
    const py = y * TP;
    const r = hash(x, y);
    const dot = (dx: number, dy: number, col: string) => {
      c.fillStyle = col;
      c.fillRect(px + dx, py + dy, 1, 1);
    };
    switch (t) {
      case T.EMPTY:
      case T.SUPPLY:
        c.fillStyle = (x + y) % 2 ? "#262b35" : "#242934";
        c.fillRect(px, py, TP, TP);
        if (r < 0.35) dot(Math.floor(r * 20) % 8, Math.floor(r * 77) % 8, "#30364a");
        if (r > 0.85) dot(Math.floor(r * 33) % 8, Math.floor(r * 91) % 8, "#1d212a");
        if (t === T.SUPPLY) {
          c.fillStyle = "#6a5010";
          c.fillRect(px, py, TP, TP);
          c.fillStyle = "#c89a20";
          c.fillRect(px + 1, py + 1, 6, 6);
          c.fillStyle = "#fff2b0";
          c.fillRect(px + 3, py + 2, 2, 4);
          c.fillRect(px + 2, py + 3, 4, 2);
        }
        break;
      case T.BRICK:
        c.fillStyle = "#8a3a24";
        c.fillRect(px, py, TP, TP);
        c.fillStyle = "#b85a34";
        for (let row = 0; row < 4; row++) {
          const off = row % 2 ? 0 : 2;
          for (let k = -1; k < 2; k++) c.fillRect(px + off + k * 4, py + row * 2, 3, 1);
        }
        c.fillStyle = "#5a2416";
        c.fillRect(px, py + 7, TP, 1);
        break;
      case T.STEEL:
        c.fillStyle = "#7a8494";
        c.fillRect(px, py, TP, TP);
        c.fillStyle = "#a8b2c2";
        c.fillRect(px, py, TP, 1);
        c.fillRect(px, py, 1, TP);
        c.fillStyle = "#4a5260";
        c.fillRect(px + 7, py, 1, TP);
        c.fillRect(px, py + 7, TP, 1);
        dot(2, 2, "#d0d8e4");
        dot(5, 5, "#3a4250");
        break;
      case T.GRASS:
        c.fillStyle = "#1f5a2a";
        c.fillRect(px, py, TP, TP);
        c.fillStyle = "#2f8a3a";
        for (let k = 0; k < 6; k++) {
          const hx = Math.floor(hash(x + k, y * 3) * 8);
          const hy = Math.floor(hash(x * 5, y + k) * 7);
          c.fillRect(px + hx, py + hy, 1, 2);
        }
        c.fillStyle = "#58c060";
        dot(Math.floor(r * 8), Math.floor(r * 53) % 7, "#58c060");
        break;
      case T.WATER:
        c.fillStyle = "#1a3e7a";
        c.fillRect(px, py, TP, TP);
        c.fillStyle = "#3a6ec0";
        c.fillRect(px + ((x * 3) % 4), py + 2, 3, 1);
        c.fillRect(px + ((x * 5 + 2) % 4) + 2, py + 5, 3, 1);
        break;
      case T.ICE:
        c.fillStyle = "#9ad4e8";
        c.fillRect(px, py, TP, TP);
        c.fillStyle = "#e0f6ff";
        c.fillRect(px + 1, py + 1, 2, 1);
        c.fillRect(px + 5, py + 4, 1, 2);
        c.fillStyle = "#78b4cc";
        dot(6, 1, "#78b4cc");
        break;
      case T.MIRROR:
        c.fillStyle = "#b8c8e0";
        c.fillRect(px, py, TP, TP);
        c.fillStyle = "#ffffff";
        for (let k = 0; k < 8; k++) c.fillRect(px + k, py + 7 - k, 1, 1);
        c.fillStyle = "#6878a0";
        c.fillRect(px, py + 7, TP, 1);
        break;
    }
  }

  private rebuildTiles(): void {
    const c = this.tileCache.getContext("2d")!;
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) this.drawTile(c, x, y, this.tiles[y * this.w + x]);
    this.tileDirty = false;
  }

  private layout(): void {
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (this.canvas.width !== Math.round(cw * dpr) || this.canvas.height !== Math.round(ch * dpr)) {
      this.canvas.width = Math.round(cw * dpr);
      this.canvas.height = Math.round(ch * dpr);
    }
    const fit = Math.min(cw / this.off.width, ch / this.off.height);
    this.scale = fit * this.zoom;
    const fullW = this.off.width * this.scale;
    const fullH = this.off.height * this.scale;
    if (this.zoom > 1 && this.center) {
      this.ox = cw / 2 - this.center.x * TP * this.scale;
      this.oy = ch / 2 - this.center.y * TP * this.scale;
      this.ox = fullW <= cw ? (cw - fullW) / 2 : Math.min(0, Math.max(cw - fullW, this.ox));
      this.oy = fullH <= ch ? (ch - fullH) / 2 : Math.min(0, Math.max(ch - fullH, this.oy));
    } else {
      this.ox = (cw - fullW) / 2;
      this.oy = (ch - fullH) / 2;
    }
  }

  draw(snap: Snapshot, now: number, roster: Map<string, { name: string; color: number }>): void {
    if (this.tileDirty) this.rebuildTiles();
    const o = this.octx;
    o.imageSmoothingEnabled = false;
    o.drawImage(this.tileCache, 0, 0);
    const smokes = snap.objects.filter((x) => x.kind === "smoke");
    const vis = computeVisibleTiles({ w: this.w, h: this.h, tiles: this.tiles }, snap.vision, (x, y) => smokes.some((s) => Math.hypot(s.x - x, s.y - y) < (s.r ?? 3)));
    for (let i = 0; i < vis.length; i++) if (vis[i]) this.explored[i] = 1;
    // 物件（地面层）
    for (const ob of snap.objects) this.drawObject(o, ob, now, true);
    // 子弹
    for (const b of snap.bullets) {
      const x = Math.round(b.x * TP);
      const y = Math.round(b.y * TP);
      const col = b.color >= 0 ? PLAYER_COLORS[b.color] : "#fff";
      if (b.kind === "flame") {
        o.fillStyle = Math.random() < 0.5 ? "#ffb030" : "#ff5020";
        o.fillRect(x - 1, y - 1, 2, 2);
      } else if (b.kind === "missile") {
        o.fillStyle = "#ffffff";
        o.fillRect(x - 1, y - 1, 3, 3);
        o.fillStyle = col;
        o.fillRect(x, y, 1, 1);
      } else if (b.kind === "freeze") {
        o.fillStyle = "#a0e8ff";
        o.fillRect(x - 1, y - 1, 2, 2);
      } else if (b.kind === "grapple") {
        o.fillStyle = "#d0d0d0";
        o.fillRect(x - 1, y - 1, 2, 2);
      } else {
        o.fillStyle = "#fff6c0";
        o.fillRect(x - 1, y - 1, 2, 2);
        o.fillStyle = col;
        o.fillRect(x, y, 1, 1);
      }
    }
    // 玩家
    for (const p of snap.players) this.drawPlayer(o, p, now);
    // 草丛盖在人上面（半透明），营造躲进草里的感觉
    o.globalAlpha = 0.55;
    for (const p of snap.players) {
      const tx = Math.floor(p.x);
      const ty = Math.floor(p.y);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const ix = tx + dx;
          const iy = ty + dy;
          if (ix < 0 || iy < 0 || ix >= this.w || iy >= this.h) continue;
          if (this.tiles[iy * this.w + ix] === T.GRASS) o.drawImage(this.tileCache, ix * TP, iy * TP, TP, TP, ix * TP, iy * TP, TP, TP);
        }
    }
    o.globalAlpha = 1;
    // 物件（空中层）
    for (const ob of snap.objects) this.drawObject(o, ob, now, false);
    // 特效
    this.effects = this.effects.filter((e) => now - e.born < 0.45);
    for (const e of this.effects) this.drawEffect(o, e, now - e.born);
    // 迷雾
    if (!snap.spectating) {
      for (let y = 0; y < this.h; y++)
        for (let x = 0; x < this.w; x++) {
          const i = y * this.w + x;
          if (vis[i]) continue;
          o.fillStyle = this.explored[i] ? "rgba(6,8,14,0.62)" : "rgba(6,8,14,0.93)";
          o.fillRect(x * TP, y * TP, TP, TP);
        }
    }
    // 迷雾外也能看到的东西（雷达点、迫击炮落点）
    for (const ob of snap.objects) if (ob.kind === "fake_blip" || ob.kind === "intel_blip" || ob.kind === "mortar_mark") this.drawObject(o, ob, now, false, true);

    // ---- 放大到屏幕 ----
    const self = snap.self;
    if (self) this.center = { x: self.x, y: self.y };
    this.layout();
    const c = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.imageSmoothingEnabled = false;
    c.fillStyle = "#07090d";
    c.fillRect(0, 0, this.canvas.width, this.canvas.height);
    c.drawImage(this.off, this.ox, this.oy, this.off.width * this.scale, this.off.height * this.scale);
    // 文字层（不像素化）：名字、血条、头顶想法
    c.font = `${Math.max(10, Math.min(13, this.scale * 5))}px ui-monospace, Menlo, monospace`;
    c.textAlign = "center";
    for (const p of snap.players) {
      if (!p.alive) continue;
      const sx = this.ox + p.x * TP * this.scale;
      const sy = this.oy + p.y * TP * this.scale;
      const bw = Math.max(22, TP * this.scale * 1.2);
      const top = sy - TP * this.scale * 0.75;
      c.fillStyle = "#000";
      c.fillRect(sx - bw / 2 - 1, top - 5, bw + 2, 5);
      c.fillStyle = p.hp / p.maxHp > 0.5 ? "#50d070" : p.hp / p.maxHp > 0.25 ? "#e0b030" : "#f05040";
      c.fillRect(sx - bw / 2, top - 4, (bw * Math.max(0, p.hp)) / p.maxHp, 3);
      c.fillStyle = PLAYER_COLORS[p.color];
      c.strokeStyle = "#000";
      c.lineWidth = 3;
      const name = p.flags.includes("decoy") ? `${p.name}（替身）` : p.name;
      c.strokeText(name, sx, top - 8);
      c.fillText(name, sx, top - 8);
      if (p.thought) this.bubble(c, sx, top - 24, p.thought, p.id === this.you);
    }
    void roster;
  }

  private bubble(c: CanvasRenderingContext2D, x: number, y: number, text: string, mine: boolean): void {
    const t = text.length > 26 ? `${text.slice(0, 25)}…` : text;
    const w = c.measureText(t).width + 12;
    const hgt = 18;
    c.fillStyle = mine ? "rgba(40,30,70,0.92)" : "rgba(20,24,34,0.88)";
    c.fillRect(x - w / 2, y - hgt, w, hgt);
    c.fillRect(x - 3, y, 6, 3);
    c.fillStyle = mine ? "#d8c8ff" : "#c8ccd6";
    c.fillText(t, x, y - 5);
  }

  private drawPlayer(o: CanvasRenderingContext2D, p: PlayerView, now: number): void {
    if (!p.alive) return;
    const col = PLAYER_COLORS[p.color];
    const cx = Math.round(p.x * TP);
    const cy = Math.round(p.y * TP);
    const cloak = p.flags.includes("cloak");
    o.globalAlpha = cloak ? 0.35 : 1;
    // 履带
    o.fillStyle = "#1a1a1a";
    o.fillRect(cx - 4, cy - 3, 8, 2);
    o.fillRect(cx - 4, cy + 2, 8, 2);
    o.fillStyle = "#4a4a4a";
    const tread = Math.floor(now * 8) % 2;
    for (let k = -4 + tread; k < 4; k += 2) {
      o.fillRect(cx + k, cy - 3, 1, 1);
      o.fillRect(cx + k, cy + 3, 1, 1);
    }
    // 车身
    o.fillStyle = shade(col, 0.7);
    o.fillRect(cx - 3, cy - 2, 6, 5);
    o.fillStyle = col;
    o.fillRect(cx - 3, cy - 2, 6, 4);
    o.fillStyle = shade(col, 1.35);
    o.fillRect(cx - 2, cy - 1, 2, 1);
    // 炮管
    const len = p.weapon === "sniper" ? 7 : p.weapon === "mg" ? 5 : p.weapon === "mines" || p.weapon === "drone" ? 3 : 5;
    o.fillStyle = p.weapon === "laser" ? "#ff80ff" : p.weapon === "flame" ? "#ffa030" : p.weapon === "freeze" ? "#a0e8ff" : "#d8d8d8";
    for (let k = 1; k <= len; k++) o.fillRect(Math.round(cx + Math.cos(p.aim) * k), Math.round(cy + Math.sin(p.aim) * k), 1, 1);
    o.fillStyle = "#202020";
    o.fillRect(cx - 1, cy - 1, 2, 2);
    o.globalAlpha = 1;
    // 状态
    if (p.flags.includes("shield")) {
      o.fillStyle = "rgba(120,200,255,0.9)";
      for (let k = -6; k <= 6; k++) {
        const a = p.aim + (k / 6) * (Math.PI / 2);
        o.fillRect(Math.round(cx + Math.cos(a) * 6), Math.round(cy + Math.sin(a) * 6), 1, 1);
      }
    }
    if (p.flags.includes("frozen")) {
      o.fillStyle = "rgba(170,230,255,0.6)";
      o.fillRect(cx - 5, cy - 5, 10, 10);
    }
    if (p.flags.includes("burning") && Math.floor(now * 10) % 2) {
      o.fillStyle = "#ff7020";
      o.fillRect(cx - 3 + Math.floor(Math.random() * 6), cy - 4, 1, 2);
    }
    if (p.flags.includes("invuln")) {
      o.strokeStyle = "#ffe060";
      o.strokeRect(cx - 5.5, cy - 5.5, 11, 11);
    }
    if (p.flags.includes("capturing")) {
      o.fillStyle = "#ffe060";
      o.fillRect(cx - 4, cy + 5, Math.floor(Math.sin(now * 6) * 2 + 6), 1);
    }
    if (p.chargeLine) {
      o.strokeStyle = "rgba(255,40,40,0.6)";
      o.lineWidth = 1;
      o.beginPath();
      o.moveTo(cx + 0.5, cy + 0.5);
      o.lineTo(cx + Math.cos(p.aim) * p.chargeLine * TP, cy + Math.sin(p.aim) * p.chargeLine * TP);
      o.stroke();
    }
  }

  private drawObject(o: CanvasRenderingContext2D, ob: ObjectView, now: number, ground: boolean, overlay = false): void {
    const x = Math.round(ob.x * TP);
    const y = Math.round(ob.y * TP);
    const col = ob.color >= 0 ? PLAYER_COLORS[ob.color] : "#ccc";
    const groundKinds = ["mine", "tripwire", "portal", "slow_field", "dynamite"];
    const overlayKinds = ["fake_blip", "intel_blip", "mortar_mark"];
    if (overlay !== overlayKinds.includes(ob.kind)) return;
    if (!overlay && ground !== groundKinds.includes(ob.kind)) return;
    switch (ob.kind) {
      case "mine":
        o.fillStyle = "#303030";
        o.fillRect(x - 2, y - 1, 4, 3);
        o.fillStyle = Math.floor(now * 3) % 2 ? "#ff3030" : "#802020";
        o.fillRect(x - 1, y - 1, 1, 1);
        break;
      case "tripwire":
        o.fillStyle = col;
        for (let k = -3; k <= 3; k += 2) o.fillRect(x + k, y, 1, 1);
        break;
      case "portal": {
        o.strokeStyle = Math.floor(now * 4) % 2 ? "#c070ff" : "#8040c0";
        o.lineWidth = 1;
        o.strokeRect(x - 3.5, y - 3.5, 7, 7);
        o.fillStyle = "rgba(150,80,255,0.35)";
        o.fillRect(x - 3, y - 3, 6, 6);
        break;
      }
      case "slow_field":
        o.fillStyle = "rgba(80,140,255,0.18)";
        o.beginPath();
        o.arc(x, y, (ob.r ?? 2.5) * TP, 0, Math.PI * 2);
        o.fill();
        break;
      case "dynamite":
        o.fillStyle = "#c02020";
        o.fillRect(x - 1, y - 2, 3, 4);
        o.fillStyle = Math.floor(now * 8) % 2 ? "#fff" : "#ff0";
        o.fillRect(x, y - 3, 1, 1);
        break;
      case "smoke":
        o.fillStyle = "rgba(160,165,175,0.75)";
        for (let k = 0; k < 14; k++) {
          const a = k * 2.4 + now * 0.4;
          const rr = ((k % 5) / 5) * (ob.r ?? 3) * TP;
          o.beginPath();
          o.arc(x + Math.cos(a) * rr, y + Math.sin(a) * rr, TP * 1.2, 0, Math.PI * 2);
          o.fill();
        }
        break;
      case "turret":
        o.fillStyle = "#505a68";
        o.fillRect(x - 3, y - 3, 6, 6);
        o.fillStyle = col;
        o.fillRect(x - 2, y - 2, 4, 4);
        o.fillStyle = "#222";
        o.fillRect(x - 1, y - 1, 2, 2);
        break;
      case "drone":
        o.fillStyle = col;
        o.fillRect(x - 1, y - 2, 2, 4);
        o.fillRect(x - 2, y - 1, 4, 2);
        o.fillStyle = Math.floor(now * 12) % 2 ? "#fff" : "#888";
        o.fillRect(x - 3, y - 3, 1, 1);
        o.fillRect(x + 2, y + 2, 1, 1);
        break;
      case "scout":
        o.fillStyle = "#e0e0e0";
        o.fillRect(x - 3, y, 7, 1);
        o.fillRect(x, y - 2, 1, 5);
        o.fillStyle = col;
        o.fillRect(x, y, 1, 1);
        break;
      case "mortar_mark": {
        const blink = Math.floor(now * 10) % 2;
        o.strokeStyle = blink ? "rgba(255,60,60,0.95)" : "rgba(255,200,60,0.8)";
        o.lineWidth = 1;
        o.beginPath();
        o.arc(x, y, (ob.r ?? 1.5) * TP, 0, Math.PI * 2);
        o.stroke();
        o.fillStyle = o.strokeStyle;
        o.fillRect(x - 2, y, 5, 1);
        o.fillRect(x, y - 2, 1, 5);
        break;
      }
      case "fake_blip":
      case "intel_blip": {
        const r = ((now * 2) % 1) * 6 + 2;
        o.strokeStyle = ob.kind === "intel_blip" ? "rgba(255,220,60,0.9)" : "rgba(255,80,80,0.9)";
        o.beginPath();
        o.arc(x, y, r, 0, Math.PI * 2);
        o.stroke();
        o.fillStyle = o.strokeStyle;
        o.fillRect(x - 1, y - 1, 2, 2);
        break;
      }
    }
  }

  private drawEffect(o: CanvasRenderingContext2D, e: LiveEffect, age: number): void {
    const x = e.x * TP;
    const y = e.y * TP;
    const k = age / 0.45;
    switch (e.kind) {
      case "explosion": {
        const r = (e.r ?? 1) * TP * (0.4 + k * 0.8);
        o.fillStyle = k < 0.3 ? "rgba(255,240,180,0.9)" : `rgba(255,${Math.round(150 - k * 100)},40,${0.8 - k * 0.7})`;
        o.beginPath();
        o.arc(x, y, r, 0, Math.PI * 2);
        o.fill();
        break;
      }
      case "hit":
        if (k < 0.4) {
          o.fillStyle = "#fff";
          o.fillRect(Math.round(x) - 1, Math.round(y), 3, 1);
          o.fillRect(Math.round(x), Math.round(y) - 1, 1, 3);
        }
        break;
      case "laser":
        if (age < 0.06) {
          o.strokeStyle = e.r !== undefined ? PLAYER_COLORS[e.r] : "#f0f";
          o.lineWidth = 2;
          o.beginPath();
          o.moveTo(x, y);
          o.lineTo(e.x2! * TP, e.y2! * TP);
          o.stroke();
          o.strokeStyle = "#fff";
          o.lineWidth = 0.6;
          o.stroke();
        }
        break;
      case "chain":
      case "grapple":
        if (k < 0.5) {
          o.strokeStyle = e.kind === "chain" ? "#a0e0ff" : "#c8c8c8";
          o.lineWidth = 1;
          o.beginPath();
          o.moveTo(x, y);
          o.lineTo(e.x2! * TP, e.y2! * TP);
          o.stroke();
        }
        break;
      case "teleport":
        o.fillStyle = `rgba(190,140,255,${1 - k})`;
        for (let i = 0; i < 6; i++) o.fillRect(x + Math.cos(i + k * 6) * 5 * k, y + Math.sin(i + k * 6) * 5 * k, 1, 1);
        if (e.x2 !== undefined) for (let i = 0; i < 6; i++) o.fillRect(e.x2 * TP + Math.cos(i - k * 6) * 5 * k, e.y2! * TP + Math.sin(i - k * 6) * 5 * k, 1, 1);
        break;
      case "heal":
        o.fillStyle = `rgba(90,255,120,${1 - k})`;
        o.fillRect(x - 1, y - 5 - k * 6, 3, 1);
        o.fillRect(x, y - 6 - k * 6, 1, 3);
        break;
      case "build":
        o.fillStyle = `rgba(200,180,140,${1 - k})`;
        o.fillRect(x - 4, y + 3 - k * 3, 8, 1);
        break;
      case "radar":
        o.strokeStyle = `rgba(80,255,120,${0.8 - k * 0.8})`;
        o.beginPath();
        o.arc(x, y, (e.r ?? 15) * TP * k, 0, Math.PI * 2);
        o.stroke();
        break;
    }
  }
}
