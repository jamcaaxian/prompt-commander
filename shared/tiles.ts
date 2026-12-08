// 地形定义与视线计算（服务端判定迷雾，客户端用同一份代码画迷雾）。

export const T = {
  EMPTY: 0,
  BRICK: 1,
  STEEL: 2,
  GRASS: 3,
  WATER: 4,
  ICE: 5,
  SUPPLY: 6,
  MIRROR: 7,
} as const;
export type Tile = (typeof T)[keyof typeof T];

export const TILE_NAMES: Record<number, string> = {
  0: "空地",
  1: "砖墙",
  2: "钢墙",
  3: "草丛",
  4: "水域",
  5: "冰面",
  6: "补给点",
  7: "镜面墙",
};

export const BRICK_HP = 3;

export function isSolid(t: number): boolean {
  return t === T.BRICK || t === T.STEEL || t === T.WATER || t === T.MIRROR;
}
export function blocksBullet(t: number): boolean {
  return t === T.BRICK || t === T.STEEL || t === T.MIRROR;
}
export function blocksSight(t: number): boolean {
  return t === T.BRICK || t === T.STEEL || t === T.GRASS || t === T.MIRROR;
}

export interface GridLike {
  w: number;
  h: number;
  tiles: ArrayLike<number>;
}

export function tileAt(g: GridLike, x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  if (ix < 0 || iy < 0 || ix >= g.w || iy >= g.h) return T.STEEL;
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
  /** 无视地形遮挡（雷达、全图照明） */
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
