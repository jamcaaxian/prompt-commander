// 用 Canvas 现画一张地图图块集（平面、圆角、马卡龙色），Phaser 拿它当 Tilemap 的贴图。

import { T } from "../../../shared/tiles.ts";
import type { MapTheme } from "../../../shared/protocol.ts";
import { darken, lighten, PALETTES } from "../look.ts";

export const TS = 64; // 每格像素

/** 图块编号 */
export const TI = {
  FLOOR_A: 0,
  FLOOR_B: 1,
  WALL: 2,
  HARD: 3,
  GRASS: 4,
  WATER: 5,
  ICE: 6,
  CRATE: 7,
  BOUNCE: 8,
  PORTAL: 9,
  BELT_E: 10,
  BELT_S: 11,
  BELT_W: 12,
  BELT_N: 13,
  BRIDGE: 14,
} as const;
const COUNT = 15;

export function tileIndex(t: number, x: number, y: number): number {
  switch (t) {
    case T.WALL: return TI.WALL;
    case T.HARD: return TI.HARD;
    case T.GRASS: return TI.GRASS;
    case T.WATER: return TI.WATER;
    case T.ICE: return TI.ICE;
    case T.CRATE: return TI.CRATE;
    case T.BOUNCE: return TI.BOUNCE;
    case T.PORTAL: return TI.PORTAL;
    case T.BELT_E: return TI.BELT_E;
    case T.BELT_S: return TI.BELT_S;
    case T.BELT_W: return TI.BELT_W;
    case T.BELT_N: return TI.BELT_N;
    case T.BRIDGE: return TI.BRIDGE;
    default: return (x + y) % 2 ? TI.FLOOR_B : TI.FLOOR_A;
  }
}

function rr(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
}

export function buildTileset(theme: MapTheme): HTMLCanvasElement {
  const P = PALETTES[theme];
  const cv = document.createElement("canvas");
  cv.width = TS * COUNT;
  cv.height = TS;
  const c = cv.getContext("2d")!;
  const at = (i: number, draw: () => void) => {
    c.save();
    c.translate(i * TS, 0);
    c.beginPath();
    c.rect(0, 0, TS, TS);
    c.clip();
    draw();
    c.restore();
  };
  const floor = (col: string) => {
    c.fillStyle = col;
    c.fillRect(0, 0, TS, TS);
    if (theme === "factory") {
      c.strokeStyle = darken(P.floor, 0.06);
      c.lineWidth = 2;
      c.strokeRect(1, 1, TS - 2, TS - 2);
    }
  };
  /** 方块：圆角、顶部高光、底部一条深色「厚度」 */
  const block = (col: string, inset: number, radius: number) => {
    floor(P.floor);
    c.fillStyle = darken(col, 0.18);
    rr(c, inset, inset + 5, TS - inset * 2, TS - inset * 2 - 2, radius);
    c.fill();
    c.fillStyle = col;
    rr(c, inset, inset, TS - inset * 2, TS - inset * 2 - 4, radius);
    c.fill();
    c.fillStyle = lighten(col, 0.35);
    rr(c, inset + 8, inset + 6, TS - inset * 2 - 26, 7, 4);
    c.fill();
  };
  at(TI.FLOOR_A, () => floor(P.floor));
  at(TI.FLOOR_B, () => floor(P.floor2));
  at(TI.WALL, () => {
    block(P.wall, 4, 14);
    if (theme === "candy") {
      // 软糖上的糖粒
      for (const [x, y, col] of [[20, 34, "#ffffff"], [40, 26, "#ffe07a"], [34, 44, "#8fcdf5"]] as const) {
        c.fillStyle = col;
        rr(c, x, y, 8, 4, 2);
        c.fill();
      }
    } else if (theme === "factory") {
      c.strokeStyle = darken(P.wall, 0.15);
      c.lineWidth = 3;
      c.beginPath();
      c.moveTo(14, 14);
      c.lineTo(50, 48);
      c.moveTo(50, 14);
      c.lineTo(14, 48);
      c.stroke();
    } else {
      c.fillStyle = darken(P.wall, 0.12);
      for (const [x, y] of [[18, 30], [36, 22], [42, 40]]) {
        c.beginPath();
        c.arc(x, y, 6, 0, Math.PI * 2);
        c.fill();
      }
    }
  });
  at(TI.HARD, () => {
    block(P.hard, 2, 10);
    c.fillStyle = darken(P.hard, 0.1);
    if (theme === "factory") {
      for (const [x, y] of [[12, 12], [48, 12], [12, 46], [48, 46]]) {
        c.beginPath();
        c.arc(x, y, 3.5, 0, Math.PI * 2);
        c.fill();
      }
    } else {
      rr(c, 18, 22, 28, 14, 7);
      c.fill();
    }
  });
  at(TI.GRASS, () => {
    c.fillStyle = P.grass;
    c.fillRect(0, 0, TS, TS);
    c.fillStyle = darken(P.grass, 0.12);
    for (const [x, y] of [[14, 20], [38, 14], [26, 40], [50, 44], [8, 50]]) {
      c.beginPath();
      c.moveTo(x - 5, y + 6);
      c.quadraticCurveTo(x - 3, y - 4, x, y - 8);
      c.quadraticCurveTo(x + 2, y - 2, x + 5, y + 6);
      c.fill();
    }
    c.fillStyle = lighten(P.grass, 0.3);
    for (const [x, y] of [[30, 26], [52, 22], [16, 36]]) {
      c.beginPath();
      c.arc(x, y, 3, 0, Math.PI * 2);
      c.fill();
    }
  });
  at(TI.WATER, () => {
    c.fillStyle = P.water;
    c.fillRect(0, 0, TS, TS);
    c.strokeStyle = lighten(P.water, 0.45);
    c.lineWidth = 3;
    c.lineCap = "round";
    for (const [x, y] of [[10, 20], [34, 42]]) {
      c.beginPath();
      c.moveTo(x, y);
      c.quadraticCurveTo(x + 5, y - 5, x + 10, y);
      c.quadraticCurveTo(x + 15, y + 5, x + 20, y);
      c.stroke();
    }
  });
  at(TI.ICE, () => {
    c.fillStyle = P.ice;
    c.fillRect(0, 0, TS, TS);
    c.strokeStyle = "rgba(255,255,255,0.9)";
    c.lineWidth = 3;
    c.lineCap = "round";
    c.beginPath();
    c.moveTo(12, 50);
    c.lineTo(28, 34);
    c.moveTo(36, 26);
    c.lineTo(44, 18);
    c.stroke();
  });
  at(TI.CRATE, () => {
    floor(P.floor);
    // 礼物盒
    c.fillStyle = darken(P.crate, 0.2);
    rr(c, 9, 14, 46, 44, 9);
    c.fill();
    c.fillStyle = P.crate;
    rr(c, 9, 10, 46, 42, 9);
    c.fill();
    c.fillStyle = P.ribbon;
    c.fillRect(28, 10, 8, 42);
    c.fillRect(9, 26, 46, 8);
    c.beginPath();
    c.ellipse(25, 9, 7, 5, -0.5, 0, Math.PI * 2);
    c.ellipse(39, 9, 7, 5, 0.5, 0, Math.PI * 2);
    c.fill();
  });
  at(TI.BOUNCE, () => {
    floor(P.floor);
    c.fillStyle = darken(P.bounce, 0.2);
    c.beginPath();
    c.ellipse(32, 36, 24, 20, 0, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = P.bounce;
    c.beginPath();
    c.ellipse(32, 32, 24, 20, 0, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = "#ffffff";
    c.lineWidth = 4;
    c.lineCap = "round";
    c.beginPath();
    c.moveTo(22, 36);
    c.lineTo(32, 26);
    c.lineTo(42, 36);
    c.stroke();
  });
  at(TI.PORTAL, () => {
    floor(P.floor);
    c.fillStyle = darken(P.portal, 0.15);
    c.beginPath();
    c.arc(32, 32, 26, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = lighten(P.portal, 0.5);
    c.beginPath();
    c.arc(32, 32, 18, 0, Math.PI * 2);
    c.fill();
  });
  const belt = (i: number, ang: number) =>
    at(i, () => {
      c.fillStyle = P.belt;
      c.fillRect(0, 0, TS, TS);
      c.fillStyle = darken(P.belt, 0.08);
      c.fillRect(0, 0, TS, 5);
      c.fillRect(0, TS - 5, TS, 5);
      c.save();
      c.translate(32, 32);
      c.rotate(ang);
      c.strokeStyle = darken(P.belt, 0.22);
      c.lineWidth = 5;
      c.lineCap = "round";
      c.lineJoin = "round";
      for (const dx of [-12, 8]) {
        c.beginPath();
        c.moveTo(dx - 6, -12);
        c.lineTo(dx + 6, 0);
        c.lineTo(dx - 6, 12);
        c.stroke();
      }
      c.restore();
    });
  belt(TI.BELT_E, 0);
  belt(TI.BELT_S, Math.PI / 2);
  belt(TI.BELT_W, Math.PI);
  belt(TI.BELT_N, -Math.PI / 2);
  at(TI.BRIDGE, () => {
    c.fillStyle = P.water;
    c.fillRect(0, 0, TS, TS);
    c.fillStyle = P.bridge;
    c.fillRect(0, 4, TS, TS - 8);
    c.fillStyle = darken(P.bridge, 0.15);
    for (let x = 10; x < TS; x += 16) c.fillRect(x, 4, 3, TS - 8);
  });
  return cv;
}
