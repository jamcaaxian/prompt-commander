// 地图生成：3 个主题，程序生成（同一个种子生成同一张图）。
// 混战用四向旋转对称，组队用中心对称（两队各占一边），保证公平。

import { T, isSolid, isBelt, WALL_HP, CRATE_HP } from "../../shared/tiles.ts";
import type { MapTheme } from "../../shared/protocol.ts";

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface GameMap {
  w: number;
  h: number;
  theme: MapTheme;
  tiles: Uint8Array;
  hp: Uint8Array; // 软墙、箱子的耐久
  spawns: { x: number; y: number; team: number }[];
  /** 传送门两两配对：pairs[i] = 配对格子的下标 */
  portalPair: Map<number, number>;
  /** 补给箱的位置（被打碎后会重新长出来） */
  crateSites: number[];
}

export const THEMES: MapTheme[] = ["candy", "island", "factory"];

interface ThemeParams {
  grass: number;
  water: number;
  ice: number;
  walls: number;
  hard: number;
  crates: number;
  bounce: number;
  portals: number;
  belts: number;
}

/** 每种主题的元素密度（每 1000 格多少个） */
const PARAMS: Record<MapTheme, ThemeParams> = {
  candy: { grass: 14, water: 0, ice: 3, walls: 46, hard: 4, crates: 9, bounce: 6, portals: 0, belts: 0 },
  island: { grass: 18, water: 5, ice: 0, walls: 22, hard: 8, crates: 13, bounce: 2, portals: 0, belts: 0 },
  factory: { grass: 5, water: 0, ice: 5, walls: 30, hard: 16, crates: 9, bounce: 0, portals: 1, belts: 5 },
};

export function mapSizeFor(players: number): number {
  const n = Math.max(36, Math.min(56, 28 + players * 3.5)) | 0;
  return n - (n % 2); // 偶数边长，对称时没有歧义的中线
}

export function generateMap(opts: { players: number; teams: boolean; theme: MapTheme; seed: number }): GameMap {
  const N = mapSizeFor(opts.players);
  const rnd = mulberry32(opts.seed);
  const ri = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const P = PARAMS[opts.theme];
  // 生成「基本块」：混战是左上 1/4，组队是左半边
  const bw = Math.ceil(N / 2);
  const bh = opts.teams ? N : Math.ceil(N / 2);
  const q = new Uint8Array(bw * bh);
  const qget = (x: number, y: number) => (x >= 0 && y >= 0 && x < bw && y < bh ? q[y * bw + x] : T.HARD);
  const qset = (x: number, y: number, t: number) => {
    if (x >= 1 && y >= 1 && x < bw && y < bh - (opts.teams ? 1 : 0)) q[y * bw + x] = t;
  };
  const per = (density: number) => Math.round((density * bw * bh) / 1000);
  const blob = (t: number, rmin: number, rmax: number) => {
    const cx = ri(2, bw - 2);
    const cy = ri(2, bh - 2);
    const r = rmin + rnd() * (rmax - rmin);
    for (let y = Math.floor(cy - r); y <= cy + r; y++)
      for (let x = Math.floor(cx - r); x <= cx + r; x++)
        if (Math.hypot(x - cx, y - cy) <= r + (rnd() - 0.5) * 0.8) qset(x, y, t);
  };
  for (let i = 0; i < per(P.water); i++) blob(T.WATER, 1.5, 3.2);
  for (let i = 0; i < per(P.grass); i++) blob(T.GRASS, 1.1, 2.6);
  for (let i = 0; i < per(P.ice); i++) blob(T.ICE, 1.0, 2.0);
  // 软墙段
  for (let i = 0; i < per(P.walls); i++) {
    const horiz = rnd() < 0.5;
    const len = ri(2, 5);
    const thick = ri(1, 2);
    const x0 = ri(1, bw - 2);
    const y0 = ri(1, bh - 2);
    for (let a = 0; a < len; a++) for (let b = 0; b < thick; b++) qset(horiz ? x0 + a : x0 + b, horiz ? y0 + b : y0 + a, T.WALL);
  }
  // 硬墙块
  for (let i = 0; i < per(P.hard); i++) {
    const x0 = ri(2, bw - 3);
    const y0 = ri(2, bh - 3);
    const s = ri(1, 2);
    for (let a = 0; a < s; a++) for (let b = 0; b < s; b++) qset(x0 + a, y0 + b, T.HARD);
  }
  // 传送带：一段直线
  for (let i = 0; i < per(P.belts); i++) {
    const dir = ri(0, 3);
    const len = ri(4, 7);
    let x = ri(2, bw - 3);
    let y = ri(2, bh - 3);
    const d = [[1, 0], [0, 1], [-1, 0], [0, -1]][dir];
    for (let a = 0; a < len; a++) {
      if (qget(x, y) === T.EMPTY || qget(x, y) === T.WALL) qset(x, y, T.BELT_E + dir);
      x += d[0];
      y += d[1];
    }
  }
  // 单格元素：放在空地上，周围留出空间
  const placeSingle = (t: number, count: number) => {
    let guard = 0;
    let placed = 0;
    while (placed < count && guard++ < 400) {
      const x = ri(2, bw - 2);
      const y = ri(2, bh - 2);
      if (qget(x, y) !== T.EMPTY) continue;
      let crowded = false;
      for (let dy = -1; dy <= 1 && !crowded; dy++) for (let dx = -1; dx <= 1; dx++) if (isSolid(qget(x + dx, y + dy)) && t !== T.CRATE) crowded = true;
      if (crowded) continue;
      qset(x, y, t);
      placed++;
    }
  };
  placeSingle(T.BOUNCE, per(P.bounce));
  placeSingle(T.PORTAL, Math.max(P.portals ? 1 : 0, per(P.portals)));
  placeSingle(T.CRATE, per(P.crates));

  // 拼成整图
  const tiles = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let px = x;
      let py = y;
      let k = 0;
      if (opts.teams) {
        // 中心对称
        if (px >= bw) {
          px = N - 1 - px;
          py = N - 1 - py;
          k = 2;
        }
      } else {
        for (; k < 4; k++) {
          if (px < bw && py < bh) break;
          const nx = py;
          const ny = N - 1 - px;
          px = nx;
          py = ny;
        }
      }
      let t = px < bw && py < bh ? q[py * bw + px] : T.EMPTY;
      if (isBelt(t)) t = T.BELT_E + ((t - T.BELT_E + k) % 4);
      tiles[y * N + x] = t;
    }
  }
  // 边框
  for (let i = 0; i < N; i++) {
    tiles[i] = T.HARD;
    tiles[(N - 1) * N + i] = T.HARD;
    tiles[i * N] = T.HARD;
    tiles[i * N + N - 1] = T.HARD;
  }
  const set = (x: number, y: number, t: number) => {
    if (x > 0 && y > 0 && x < N - 1 && y < N - 1) tiles[y * N + x] = t;
  };
  const clear = (cx: number, cy: number, r: number) => {
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) set(x, y, T.EMPTY);
  };
  const c = Math.floor(N / 2);
  // 中心留一块空地，放一个补给箱
  clear(c, c, 1);
  set(c, c, T.CRATE);

  // 出生点
  const spawns: GameMap["spawns"] = [];
  if (opts.teams) {
    const per = Math.max(1, Math.ceil(opts.players / 2));
    for (let i = 0; i < per; i++) {
      const sx = Math.round(N * 0.12);
      const sy = Math.round(c + (i - (per - 1) / 2) * 3);
      clear(sx, sy, 1);
      clear(N - 1 - sx, N - 1 - sy, 1);
      spawns.push({ x: sx + 0.5, y: sy + 0.5, team: 0 });
      spawns.push({ x: N - 1 - sx + 0.5, y: N - 1 - sy + 0.5, team: 1 });
    }
  } else {
    const R = N * 0.38;
    const n = Math.max(2, opts.players);
    const a0 = rnd() * Math.PI * 2;
    for (let i = 0; i < n; i++) {
      const a = a0 + (i / n) * Math.PI * 2;
      const sx = Math.round(c + Math.cos(a) * R);
      const sy = Math.round(c + Math.sin(a) * R);
      clear(sx, sy, 1);
      spawns.push({ x: sx + 0.5, y: sy + 0.5, team: -1 });
    }
  }
  // 保证每个出生点都能走到中心：不通就挖一条 L 形通道（水上搭桥）
  const dig = (x: number, y: number) => {
    const t = tiles[y * N + x];
    if (t === T.WATER) set(x, y, T.BRIDGE);
    else if (isSolid(t)) set(x, y, T.EMPTY);
  };
  for (const s of spawns) {
    if (reachable(tiles, N, Math.floor(s.x), Math.floor(s.y), c + 1, c)) continue;
    let x = Math.floor(s.x);
    let y = Math.floor(s.y);
    while (x !== c + 1) {
      dig(x, y);
      x += Math.sign(c + 1 - x);
    }
    while (y !== c) {
      dig(x, y);
      y += Math.sign(c - y);
    }
  }
  // 传送门配对：和中心对称位置的那一扇配对
  const portalPair = new Map<number, number>();
  for (let i = 0; i < tiles.length; i++) {
    if (tiles[i] !== T.PORTAL) continue;
    const x = i % N;
    const y = (i / N) | 0;
    const j = (N - 1 - y) * N + (N - 1 - x);
    if (tiles[j] === T.PORTAL && j !== i) portalPair.set(i, j);
    else tiles[i] = T.EMPTY;
  }
  const hp = new Uint8Array(N * N);
  const crateSites: number[] = [];
  for (let i = 0; i < tiles.length; i++) {
    if (tiles[i] === T.WALL) hp[i] = WALL_HP;
    if (tiles[i] === T.CRATE) {
      hp[i] = CRATE_HP;
      crateSites.push(i);
    }
  }
  return { w: N, h: N, theme: opts.theme, tiles, hp, spawns, portalPair, crateSites };
}

export function reachable(tiles: ArrayLike<number>, N: number, sx: number, sy: number, tx: number, ty: number): boolean {
  const seen = new Uint8Array(N * N);
  const stack = [sy * N + sx];
  seen[sy * N + sx] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    if (i === ty * N + tx) return true;
    const x = i % N;
    const y = (i / N) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
      const j = ny * N + nx;
      if (seen[j] || isSolid(tiles[j])) continue;
      seen[j] = 1;
      stack.push(j);
    }
  }
  return false;
}
