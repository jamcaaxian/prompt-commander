// 首张官方地图：纯平面、四向旋转对称、程序生成（同一个种子生成同一张图）。

import { T, isSolid, BRICK_HP } from "../../shared/tiles.ts";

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
  tiles: Uint8Array;
  hp: Uint8Array; // 砖墙耐久
  spawns: { x: number; y: number }[];
  supplies: { x: number; y: number }[];
}

export function mapSizeFor(players: number): number {
  return Math.max(40, Math.min(64, 32 + players * 4));
}

export function generateMap(players: number, seed: number): GameMap {
  const N = mapSizeFor(players);
  const rnd = mulberry32(seed);
  const ri = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const half = Math.ceil(N / 2);
  // 先生成左上象限
  const q = new Uint8Array(half * half);
  const qset = (x: number, y: number, t: number) => {
    if (x >= 0 && y >= 0 && x < half && y < half) q[y * half + x] = t;
  };
  const blobs = (count: number, t: number, rmin: number, rmax: number) => {
    for (let i = 0; i < count; i++) {
      const cx = ri(2, half - 2);
      const cy = ri(2, half - 2);
      const r = rmin + rnd() * (rmax - rmin);
      for (let y = Math.floor(cy - r); y <= cy + r; y++)
        for (let x = Math.floor(cx - r); x <= cx + r; x++)
          if (Math.hypot(x - cx, y - cy) <= r + (rnd() - 0.5) * 0.8) qset(x, y, t);
    }
  };
  const area = half * half;
  blobs(Math.round(area / 90), T.GRASS, 1.2, 2.8);
  blobs(Math.max(1, Math.round(area / 400)), T.WATER, 1, 2);
  blobs(Math.max(1, Math.round(area / 500)), T.ICE, 1.2, 2.2);
  // 砖墙段
  for (let i = 0; i < Math.round(area / 22); i++) {
    const horiz = rnd() < 0.5;
    const len = ri(2, 5);
    const thick = ri(1, 2);
    const x0 = ri(1, half - 2);
    const y0 = ri(1, half - 2);
    for (let a = 0; a < len; a++)
      for (let b = 0; b < thick; b++) qset(horiz ? x0 + a : x0 + b, horiz ? y0 + b : y0 + a, T.BRICK);
  }
  // 钢块
  for (let i = 0; i < Math.round(area / 110); i++) {
    const x0 = ri(2, half - 3);
    const y0 = ri(2, half - 3);
    const s = ri(1, 2);
    for (let a = 0; a < s; a++) for (let b = 0; b < s; b++) qset(x0 + a, y0 + b, T.STEEL);
  }
  // 拼成整图（四向旋转对称）
  const tiles = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      // 找到 (x,y) 在左上象限对应的点
      let px = x;
      let py = y;
      for (let r = 0; r < 4; r++) {
        if (px < half && py < half) break;
        // 逆时针旋转 90°：(x,y) -> (y, N-1-x)
        const nx = py;
        const ny = N - 1 - px;
        px = nx;
        py = ny;
      }
      tiles[y * N + x] = px < half && py < half ? q[py * half + px] : T.EMPTY;
    }
  }
  // 边框
  for (let i = 0; i < N; i++) {
    tiles[i] = T.STEEL;
    tiles[(N - 1) * N + i] = T.STEEL;
    tiles[i * N] = T.STEEL;
    tiles[i * N + N - 1] = T.STEEL;
  }
  const set = (x: number, y: number, t: number) => {
    if (x > 0 && y > 0 && x < N - 1 && y < N - 1) tiles[y * N + x] = t;
  };
  const clear = (cx: number, cy: number, r: number, t: number = T.EMPTY) => {
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) set(x, y, t);
  };
  // 补给点：中心 1 个 + 四个对称位置
  const c = Math.floor(N / 2);
  const supplies: { x: number; y: number }[] = [];
  const supplyAt = (x: number, y: number) => {
    clear(x, y, 1);
    set(x, y, T.SUPPLY);
    supplies.push({ x, y });
  };
  supplyAt(c, c);
  const off = Math.floor(N * 0.22);
  supplyAt(c - off, c);
  supplyAt(c + off, c);
  supplyAt(c, c - off);
  supplyAt(c, c + off);
  // 出生点：环形均匀分布
  const spawns: { x: number; y: number }[] = [];
  const R = N * 0.38;
  const n = Math.max(2, players);
  const a0 = rnd() * Math.PI * 2;
  for (let i = 0; i < n; i++) {
    const a = a0 + (i / n) * Math.PI * 2;
    const sx = Math.round(c + Math.cos(a) * R);
    const sy = Math.round(c + Math.sin(a) * R);
    clear(sx, sy, 1);
    spawns.push({ x: sx + 0.5, y: sy + 0.5 });
  }
  // 保证每个出生点都能走到中心：不通就挖一条 L 形通道
  for (const s of spawns) {
    if (!reachable(tiles, N, Math.floor(s.x), Math.floor(s.y), c, c)) {
      let x = Math.floor(s.x);
      let y = Math.floor(s.y);
      while (x !== c) {
        if (isSolid(tiles[y * N + x]) && tiles[y * N + x] !== T.SUPPLY) set(x, y, T.EMPTY);
        x += Math.sign(c - x);
      }
      while (y !== c) {
        if (isSolid(tiles[y * N + x])) set(x, y, T.EMPTY);
        y += Math.sign(c - y);
      }
    }
  }
  const hp = new Uint8Array(N * N);
  for (let i = 0; i < tiles.length; i++) if (tiles[i] === T.BRICK) hp[i] = BRICK_HP;
  return { w: N, h: N, tiles, hp, spawns, supplies };
}

function reachable(tiles: Uint8Array, N: number, sx: number, sy: number, tx: number, ty: number): boolean {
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
