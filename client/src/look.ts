// 画风：马卡龙配色、地图主题色、图标字、圆脸（HTML 头像和 Phaser 战场共用同一套画法）。

import { AVATAR_COLORS, TEAM_COLORS } from "../../shared/constants.ts";
import { ITEMS, type ItemCategory } from "../../shared/items.ts";
import type { MapTheme } from "../../shared/protocol.ts";
import type { TacticId } from "../../shared/tactics.ts";
import type { WeaponId } from "../../shared/weapons.ts";

export const hexNum = (hex: string): number => parseInt(hex.replace("#", ""), 16);

export function mix(hex: string, other: string, k: number): string {
  const a = hexNum(hex);
  const b = hexNum(other);
  const ch = (s: number) => Math.round(((a >> s) & 255) * (1 - k) + ((b >> s) & 255) * k);
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, "0")}`;
}
export const darken = (hex: string, k: number) => mix(hex, "#3a3350", k);
export const lighten = (hex: string, k: number) => mix(hex, "#ffffff", k);

export const INK = "#3a3350";
export const avatarColor = (i: number) => AVATAR_COLORS[((i % AVATAR_COLORS.length) + AVATAR_COLORS.length) % AVATAR_COLORS.length];
export const teamColor = (t: number) => TEAM_COLORS[t] ?? "#c9c4dc";

export interface ThemePalette {
  bg: string;
  floor: string;
  floor2: string;
  wall: string;
  hard: string;
  grass: string;
  water: string;
  ice: string;
  crate: string;
  ribbon: string;
  bounce: string;
  portal: string;
  belt: string;
  bridge: string;
  fog: string;
}

export const PALETTES: Record<MapTheme, ThemePalette> = {
  candy: {
    bg: "#f6dfe8", floor: "#fff4f7", floor2: "#ffeaf1", wall: "#ffb0c6", hard: "#bfaef5", grass: "#bfe6a2", water: "#a9e1f5", ice: "#d8f3ff",
    crate: "#ffd49a", ribbon: "#ff8fb0", bounce: "#ffe07a", portal: "#e7a8f0", belt: "#dcd5f2", bridge: "#f0d3a8", fog: "#6c5f8f",
  },
  island: {
    bg: "#bfe8f2", floor: "#fff3d8", floor2: "#fdebc6", wall: "#b4dd88", hard: "#d4c0a2", grass: "#94d68a", water: "#93dcf3", ice: "#d8f3ff",
    crate: "#ffcd94", ribbon: "#ff9e8a", bounce: "#ffe07a", portal: "#e7a8f0", belt: "#dcd5f2", bridge: "#e6c393", fog: "#4f6b8c",
  },
  factory: {
    bg: "#d9dfea", floor: "#f1f4f9", floor2: "#e8edf5", wall: "#ffd6a0", hard: "#9fb0c9", grass: "#bfe3ad", water: "#a9e1f5", ice: "#d9f3ff",
    crate: "#ffcd94", ribbon: "#8fcdf5", bounce: "#ffe07a", portal: "#c3a8f5", belt: "#cdd6e4", bridge: "#e6c393", fog: "#4d5878",
  },
};

// ---------------- 图标：一个字 + 一块马卡龙色圆角方块 ----------------

export const TACTIC_GLYPH: Record<TacticId, [string, string]> = {
  charge: ["冲", "#ff8fa8"],
  steady: ["稳", "#8fcdf5"],
  kite: ["游", "#7fdde6"],
  flank: ["绕", "#b8a8f5"],
  ambush: ["伏", "#9fd98a"],
  supply: ["补", "#ffcd94"],
  survive: ["撤", "#ffe07a"],
  focus_weak: ["弱", "#ff9e8a"],
  hold: ["守", "#c5b8e8"],
  scout: ["巡", "#9be5c4"],
  strafe: ["闪", "#e7a8f0"],
  zone: ["圈", "#d995bd"],
  crates: ["箱", "#ffb38a"],
  regroup: ["团", "#8fcdf5"],
  cover: ["援", "#ff9eb5"],
};

const ITEM_CHAR: Record<string, string> = {
  weapon_up: "强", twin: "双", pierce: "穿", explosive: "爆", reload: "速", lifesteal: "吸",
  shield: "盾", repair: "血", armor: "甲", totem: "符", berserk: "狂",
  dash: "冲", blink: "闪", engine: "跑",
  radar: "雷", eagle: "望", smoke: "烟", cloak: "隐",
  wall_builder: "墙", dynamite: "炸", turret: "炮",
  double_pick: "选", more_options: "卡", reroll: "抽",
};
export const CATEGORY_COLOR: Record<ItemCategory, string> = {
  weapon: "#ff9eb5", survive: "#9be5c4", move: "#8fcdf5", vision: "#b8a8f5", terrain: "#ffcd94", card: "#ffe07a",
};
export function itemGlyph(id: string): [string, string] {
  const def = ITEMS[id];
  return [ITEM_CHAR[id] ?? "?", def ? CATEGORY_COLOR[def.category] : "#ddd"];
}

export const WEAPON_GLYPH: Record<WeaponId, [string, string]> = {
  cannon: ["弹", "#ffb38a"],
  mg: ["连", "#ff9eb5"],
  sniper: ["狙", "#8fcdf5"],
  shotgun: ["霰", "#ffcd94"],
  bounce: ["弹", "#9be5c4"],
  mortar: ["抛", "#d995bd"],
  laser: ["光", "#e7a8f0"],
  missile: ["追", "#b8a8f5"],
};

// ---------------- 圆脸 ----------------

/** 画笔：单位坐标里身体是半径 1 的圆，圆心在 (0,0) */
export interface Pen {
  circle(x: number, y: number, r: number, fill: string, alpha?: number): void;
  ellipse(x: number, y: number, rx: number, ry: number, fill: string): void;
  poly(pts: [number, number][], fill: string): void;
  line(pts: [number, number][], stroke: string, width: number): void;
  rrect(x: number, y: number, w: number, h: number, r: number, fill: string): void;
}

export interface FaceState {
  /** 视线方向（单位向量，长度 0–1） */
  lookX: number;
  lookY: number;
  /** 挨打时眯眼 */
  blink: boolean;
  color: string;
}

function star(cx: number, cy: number, r: number): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * 0.45 : r;
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
  }
  return pts;
}

function arcPts(cx: number, cy: number, r: number, a0: number, a1: number, n = 10): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return pts;
}

/** 在身体上画脸（不含身体本身） */
export function drawFace(pen: Pen, face: string, s: FaceState): void {
  const lx = s.lookX * 0.16;
  const ly = s.lookY * 0.12;
  const ex = 0.36;
  const ey = -0.1 + ly * 0.5;
  const ink = INK;
  const blush = "#ff8fa8";
  if (s.blink) {
    // > < 眯眼
    pen.line([[-ex - 0.14 + lx, ey - 0.1], [-ex + 0.08 + lx, ey], [-ex - 0.14 + lx, ey + 0.1]], ink, 0.09);
    pen.line([[ex + 0.14 + lx, ey - 0.1], [ex - 0.08 + lx, ey], [ex + 0.14 + lx, ey + 0.1]], ink, 0.09);
    pen.ellipse(lx, 0.35, 0.12, 0.08, ink);
    return;
  }
  const eyes = (white: number, pupil: number, pupilColor = ink) => {
    for (const sx of [-ex, ex]) {
      if (white) pen.circle(sx + lx * 0.5, ey, white, "#ffffff");
      pen.circle(sx + lx, ey + ly * 0.4, pupil, pupilColor);
      if (white) pen.circle(sx + lx + pupil * 0.35, ey + ly * 0.4 - pupil * 0.35, pupil * 0.32, "#ffffff");
    }
  };
  switch (face) {
    case "dot":
      eyes(0, 0.12);
      pen.circle(-0.55, 0.22, 0.12, blush, 0.45);
      pen.circle(0.55, 0.22, 0.12, blush, 0.45);
      break;
    case "happy":
      for (const sx of [-ex, ex]) pen.line(arcPts(sx + lx, ey + 0.06, 0.15, Math.PI * 1.1, Math.PI * 1.9), ink, 0.09);
      pen.line(arcPts(lx, 0.22, 0.18, Math.PI * 0.15, Math.PI * 0.85), ink, 0.08);
      pen.circle(-0.58, 0.2, 0.12, blush, 0.5);
      pen.circle(0.58, 0.2, 0.12, blush, 0.5);
      break;
    case "sleepy":
      eyes(0.22, 0.11);
      for (const sx of [-ex, ex]) pen.rrect(sx - 0.26 + lx * 0.5, ey - 0.26, 0.52, 0.24, 0.04, s.color);
      for (const sx of [-ex, ex]) pen.line([[sx - 0.22 + lx * 0.5, ey - 0.02], [sx + 0.22 + lx * 0.5, ey - 0.02]], ink, 0.06);
      break;
    case "wink":
      pen.circle(-ex + lx * 0.5, ey, 0.25, "#ffffff");
      pen.circle(-ex + lx, ey + ly * 0.4, 0.13, ink);
      pen.line(arcPts(ex + lx, ey + 0.05, 0.14, Math.PI * 1.1, Math.PI * 1.9), ink, 0.09);
      pen.circle(0.58, 0.22, 0.12, blush, 0.5);
      break;
    case "star":
      for (const sx of [-ex, ex]) {
        pen.circle(sx + lx * 0.5, ey, 0.27, "#ffffff");
        pen.poly(star(sx + lx, ey + ly * 0.4, 0.2), "#ffc93d");
      }
      break;
    case "shades":
      pen.rrect(-0.68 + lx * 0.4, ey - 0.16, 0.6, 0.32, 0.12, ink);
      pen.rrect(0.08 + lx * 0.4, ey - 0.16, 0.6, 0.32, 0.12, ink);
      pen.line([[-0.1 + lx * 0.4, ey - 0.06], [0.1 + lx * 0.4, ey - 0.06]], ink, 0.07);
      pen.line([[-0.55 + lx * 0.4, ey - 0.06], [-0.38 + lx * 0.4, ey - 0.06]], "#ffffff", 0.05);
      break;
    case "heart":
      for (const sx of [-ex, ex]) {
        const hx = sx + lx;
        const hy = ey + ly * 0.4;
        pen.circle(hx - 0.09, hy - 0.05, 0.1, "#ff5f8a");
        pen.circle(hx + 0.09, hy - 0.05, 0.1, "#ff5f8a");
        pen.poly([[hx - 0.19, hy - 0.02], [hx + 0.19, hy - 0.02], [hx, hy + 0.2]], "#ff5f8a");
      }
      break;
    case "angry":
      eyes(0.25, 0.13);
      pen.line([[-0.62 + lx, ey - 0.3], [-0.2 + lx, ey - 0.16]], ink, 0.09);
      pen.line([[0.62 + lx, ey - 0.3], [0.2 + lx, ey - 0.16]], ink, 0.09);
      break;
    case "spiral":
      for (const sx of [-ex, ex]) {
        const pts: [number, number][] = [];
        for (let i = 0; i <= 24; i++) {
          const a = i * 0.55;
          const r = 0.02 + i * 0.009;
          pts.push([sx + lx + Math.cos(a) * r, ey + Math.sin(a) * r]);
        }
        pen.circle(sx + lx * 0.5, ey, 0.25, "#ffffff");
        pen.line(pts, ink, 0.05);
      }
      break;
    case "cyclops":
      pen.circle(lx * 0.5, ey - 0.02, 0.36, "#ffffff");
      pen.circle(lx * 1.3, ey - 0.02 + ly * 0.5, 0.17, ink);
      pen.circle(lx * 1.3 + 0.06, ey - 0.08 + ly * 0.5, 0.06, "#ffffff");
      break;
    default:
      eyes(0.25, 0.13);
  }
}

/** 头像（SVG 字符串） */
export function faceSvg(face: string, colorIdx: number, size = 40, ring?: string): string {
  const color = avatarColor(colorIdx);
  const parts: string[] = [];
  const f = (n: number) => (n * 50 + 50).toFixed(2);
  const pen: Pen = {
    circle: (x, y, r, fill, a = 1) => parts.push(`<circle cx="${f(x)}" cy="${f(y)}" r="${(r * 50).toFixed(2)}" fill="${fill}" fill-opacity="${a}"/>`),
    ellipse: (x, y, rx, ry, fill) => parts.push(`<ellipse cx="${f(x)}" cy="${f(y)}" rx="${(rx * 50).toFixed(2)}" ry="${(ry * 50).toFixed(2)}" fill="${fill}"/>`),
    poly: (pts, fill) => parts.push(`<polygon points="${pts.map(([x, y]) => `${f(x)},${f(y)}`).join(" ")}" fill="${fill}"/>`),
    line: (pts, stroke, w) =>
      parts.push(`<polyline points="${pts.map(([x, y]) => `${f(x)},${f(y)}`).join(" ")}" fill="none" stroke="${stroke}" stroke-width="${(w * 50).toFixed(2)}" stroke-linecap="round" stroke-linejoin="round"/>`),
    rrect: (x, y, w, h, r, fill) => parts.push(`<rect x="${f(x)}" y="${f(y)}" width="${(w * 50).toFixed(2)}" height="${(h * 50).toFixed(2)}" rx="${(r * 50).toFixed(2)}" fill="${fill}"/>`),
  };
  drawFace(pen, face, { lookX: 0, lookY: 0.3, blink: false, color });
  const r = ring ? `<circle cx="50" cy="50" r="47" fill="none" stroke="${ring}" stroke-width="6"/>` : "";
  return `<svg class="face" width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="${ring ? 42 : 48}" fill="${color}"/><ellipse cx="38" cy="30" rx="16" ry="9" fill="#ffffff" fill-opacity="0.35"/>${parts.join("")}${r}</svg>`;
}
