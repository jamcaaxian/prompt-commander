// A* 寻路（8 方向，不切墙角），结果做直线平滑。

import { isSolid } from "../../shared/tiles.ts";

export interface Grid {
  w: number;
  h: number;
  tiles: Uint8Array;
}

function walkable(g: Grid, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= g.w || y >= g.h) return false;
  return !isSolid(g.tiles[y * g.w + x]);
}

/** 两点之间能否直线走过去（按半径加宽采样）。 */
export function walkLine(g: Grid, x0: number, y0: number, x1: number, y1: number, r = 0.4): boolean {
  const d = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.ceil(d * 4);
  for (let i = 0; i <= steps; i++) {
    const px = x0 + ((x1 - x0) * i) / steps;
    const py = y0 + ((y1 - y0) * i) / steps;
    for (const [ox, oy] of [[-r, -r], [r, -r], [-r, r], [r, r]]) {
      if (!walkable(g, Math.floor(px + ox), Math.floor(py + oy))) return false;
    }
  }
  return true;
}

export function findPath(g: Grid, sx: number, sy: number, tx: number, ty: number, maxExpand = 6000): { x: number; y: number }[] | null {
  const W = g.w;
  const start = Math.floor(sy) * W + Math.floor(sx);
  let gx = Math.floor(tx);
  let gy = Math.floor(ty);
  // 目标点在墙里：找附近最近的可走格
  if (!walkable(g, gx, gy)) {
    let best: [number, number] | null = null;
    let bd = Infinity;
    for (let r = 1; r <= 4 && !best; r++)
      for (let y = gy - r; y <= gy + r; y++)
        for (let x = gx - r; x <= gx + r; x++)
          if (walkable(g, x, y)) {
            const d = Math.hypot(x - gx, y - gy);
            if (d < bd) {
              bd = d;
              best = [x, y];
            }
          }
    if (!best) return null;
    [gx, gy] = best;
    tx = gx + 0.5;
    ty = gy + 0.5;
  }
  const goal = gy * W + gx;
  if (start === goal) return [{ x: tx, y: ty }];
  const gScore = new Map<number, number>();
  const came = new Map<number, number>();
  const open: [number, number][] = []; // [f, idx] 二叉堆
  const push = (f: number, i: number) => {
    open.push([f, i]);
    let c = open.length - 1;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (open[p][0] <= open[c][0]) break;
      [open[p], open[c]] = [open[c], open[p]];
      c = p;
    }
  };
  const pop = (): [number, number] => {
    const top = open[0];
    const last = open.pop()!;
    if (open.length) {
      open[0] = last;
      let c = 0;
      for (;;) {
        const l = c * 2 + 1;
        const r = l + 1;
        let m = c;
        if (l < open.length && open[l][0] < open[m][0]) m = l;
        if (r < open.length && open[r][0] < open[m][0]) m = r;
        if (m === c) break;
        [open[m], open[c]] = [open[c], open[m]];
        c = m;
      }
    }
    return top;
  };
  const h = (i: number) => {
    const dx = Math.abs((i % W) - gx);
    const dy = Math.abs(((i / W) | 0) - gy);
    return Math.max(dx, dy) + 0.414 * Math.min(dx, dy);
  };
  gScore.set(start, 0);
  push(h(start), start);
  let expanded = 0;
  let found = false;
  while (open.length && expanded < maxExpand) {
    const [, cur] = pop();
    if (cur === goal) {
      found = true;
      break;
    }
    expanded++;
    const cx = cur % W;
    const cy = (cur / W) | 0;
    const cg = gScore.get(cur)!;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = cx + dx;
        const ny = cy + dy;
        if (!walkable(g, nx, ny)) continue;
        if (dx && dy && (!walkable(g, cx + dx, cy) || !walkable(g, cx, cy + dy))) continue;
        const ni = ny * W + nx;
        const ng = cg + (dx && dy ? 1.414 : 1);
        if (ng < (gScore.get(ni) ?? Infinity)) {
          gScore.set(ni, ng);
          came.set(ni, cur);
          push(ng + h(ni), ni);
        }
      }
    }
  }
  if (!found) return null;
  const cells: number[] = [];
  let c = goal;
  while (c !== start) {
    cells.push(c);
    const p = came.get(c);
    if (p === undefined) break;
    c = p;
  }
  cells.reverse();
  const pts = cells.map((i) => ({ x: (i % W) + 0.5, y: ((i / W) | 0) + 0.5 }));
  pts[pts.length - 1] = { x: tx, y: ty };
  // 平滑：能直线走到的点跳过中间点
  const out: { x: number; y: number }[] = [];
  let ax = sx;
  let ay = sy;
  let k = 0;
  while (k < pts.length) {
    let far = k;
    for (let j = Math.min(pts.length - 1, k + 12); j > k; j--) {
      if (walkLine(g, ax, ay, pts[j].x, pts[j].y, 0.36)) {
        far = j;
        break;
      }
    }
    out.push(pts[far]);
    ax = pts[far].x;
    ay = pts[far].y;
    k = far + 1;
  }
  return out;
}
