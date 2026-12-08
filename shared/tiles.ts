// 地形定义与视线计算（服务端判定迷雾，客户端用同一份代码画迷雾）。

export const T = {
  EMPTY: 0,
  WALL: 1, // 软墙：能打碎
  HARD: 2, // 硬墙：打不碎
  GRASS: 3,
  WATER: 4, // 人过不去，子弹能过
  ICE: 5, // 会滑
  CRATE: 6, // 补给箱：打碎掉道具
  BOUNCE: 7, // 弹射板：顺着移动方向把人弹出几格
  PORTAL: 8, // 传送门：成对出现
  BELT_E: 9, // 传送带：推着人往一个方向走
  BELT_S: 10,
  BELT_W: 11,
  BELT_N: 12,
  BRIDGE: 13, // 桥：水上能走的地方
} as const;
export type Tile = (typeof T)[keyof typeof T];

export const TILE_NAMES: Record<number, string> = {
  0: "空地",
  1: "软墙",
  2: "硬墙",
  3: "草丛",
  4: "水",
  5: "冰面",
  6: "补给箱",
  7: "弹射板",
  8: "传送门",
  9: "传送带（向东）",
  10: "传送带（向南）",
  11: "传送带（向西）",
  12: "传送带（向北）",
  13: "桥",
};

/** 打几下碎 */
export const WALL_HP = 3;
export const CRATE_HP = 2;

export function isSolid(t: number): boolean {
  return t === T.WALL || t === T.HARD || t === T.WATER || t === T.CRATE;
}
export function blocksBullet(t: number): boolean {
  return t === T.WALL || t === T.HARD || t === T.CRATE;
}
export function blocksSight(t: number): boolean {
  return t === T.WALL || t === T.HARD || t === T.GRASS || t === T.CRATE;
}
export function isBelt(t: number): boolean {
  return t >= T.BELT_E && t <= T.BELT_N;
}
/** 传送带方向 */
export function beltDir(t: number): { x: number; y: number } {
  return [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }][t - T.BELT_E] ?? { x: 0, y: 0 };
}

export interface GridLike {
  w: number;
  h: number;
  tiles: ArrayLike<number>;
}

export function tileAt(g: GridLike, x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  if (ix < 0 || iy < 0 || ix >= g.w || iy >= g.h) return T.HARD;
  return g.tiles[iy * g.w + ix];
}

/**
 * 视线判定：从 (x0,y0) 到 (x1,y1) 是否没有被阻挡。
 * 起点和终点所在格子不算阻挡（站在草里的人能往外看，也能被贴身的人看到）。
 * extraBlock 用于烟雾等动态遮挡。
 */
export function hasLineOfSight(
  g: GridLike,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  extraBlock?: (x: number, y: number) => boolean,
): boolean {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const steps = Math.ceil(dist * 3);
  const sx = Math.floor(x0);
  const sy = Math.floor(y0);
  const ex = Math.floor(x1);
  const ey = Math.floor(y1);
  for (let i = 1; i < steps; i++) {
    const px = x0 + (dx * i) / steps;
    const py = y0 + (dy * i) / steps;
    const ix = Math.floor(px);
    const iy = Math.floor(py);
    if ((ix === sx && iy === sy) || (ix === ex && iy === ey)) continue;
    if (blocksSight(tileAt(g, px, py))) return false;
    if (extraBlock && extraBlock(px, py)) return false;
  }
  return true;
}

export interface VisionSource {
  x: number;
  y: number;
  r: number;
  /** 无视地形遮挡（雷达） */
  xray?: boolean;
}

/** 计算一组视野来源下每个格子是否可见（用于客户端画迷雾）。 */
export function computeVisibleTiles(
  g: GridLike,
  sources: VisionSource[],
  extraBlock?: (x: number, y: number) => boolean,
): Uint8Array {
  const vis = new Uint8Array(g.w * g.h);
  for (const s of sources) {
    const r = Math.ceil(s.r);
    for (let y = Math.floor(s.y) - r; y <= Math.floor(s.y) + r; y++) {
      for (let x = Math.floor(s.x) - r; x <= Math.floor(s.x) + r; x++) {
        if (x < 0 || y < 0 || x >= g.w || y >= g.h) continue;
        const cx = x + 0.5;
        const cy = y + 0.5;
        if (Math.hypot(cx - s.x, cy - s.y) > s.r) continue;
        if (s.xray || hasLineOfSight(g, s.x, s.y, cx, cy, extraBlock)) vis[y * g.w + x] = 1;
      }
    }
  }
  return vis;
}
