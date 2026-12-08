import { cellKind, cellSize, levelHeight, slopeOf, type Grid } from "./grid";

/** 三角网格：positions 每 3 个数一个顶点 (x, 高度, y)，indices 每 3 个数一个三角形，从上往下看是逆时针。 */
export type Mesh = { positions: number[]; indices: number[] };

/**
 * 能走的表面：每层的地面（扣掉掩体和楼梯坡道的斜面），加上楼梯和坡道的斜面。
 * 导航网格从它烘焙；墙不用放进来，地面的边就是边界。
 */
export function walkableMesh(grid: Grid): Mesh {
    const mesh: Mesh = { positions: [], indices: [] };
    for (const level of grid.map.levels) {
        const h = level.height;
        for (const [x0, y0, x1, y1] of mergeCells(grid, level.id)) quad(mesh, x0, y0, x1, y1, [h, h, h, h]);
    }
    for (const link of grid.map.links) {
        const s = slopeOf(link);
        const [x0, y0, x1, y1] = s.rect;
        const top = levelHeight(grid.map, link.upper),
            bottom = levelHeight(grid.map, link.lower);
        // 四个角的高度按 (x0,y0) (x1,y0) (x1,y1) (x0,y1) 的顺序
        const at = (along: number) => (along === s.top ? top : bottom);
        const heights: [number, number, number, number] =
            s.axis === "x" ? [at(x0), at(x1), at(x1), at(x0)] : [at(y0), at(y0), at(y1), at(y1)];
        quad(mesh, x0, y0, x1, y1, heights);
    }
    return mesh;
}

/** 把一层里的地面格子合并成尽量少的矩形（贪心：先向右扩，再整行向下扩）。 */
export function mergeCells(grid: Grid, level: number): [number, number, number, number][] {
    const layer = grid.layer(level);
    const { columns, rows } = grid;
    const used = new Uint8Array(columns * rows);
    const free = (i: number, j: number) => layer[j * columns + i] === cellKind.floor && used[j * columns + i] === 0;
    const rects: [number, number, number, number][] = [];
    for (let j = 0; j < rows; j++) {
        for (let i = 0; i < columns; i++) {
            if (!free(i, j)) continue;
            let w = 1;
            while (i + w < columns && free(i + w, j)) w++;
            let h = 1;
            grow: while (j + h < rows) {
                for (let k = 0; k < w; k++) if (!free(i + k, j + h)) break grow;
                h++;
            }
            for (let dj = 0; dj < h; dj++) used.fill(1, (j + dj) * columns + i, (j + dj) * columns + i + w);
            rects.push([i * cellSize, j * cellSize, (i + w) * cellSize, (j + h) * cellSize]);
        }
    }
    return rects;
}

function quad(mesh: Mesh, x0: number, y0: number, x1: number, y1: number, h: [number, number, number, number]) {
    const base = mesh.positions.length / 3;
    mesh.positions.push(x0, h[0], y0, x1, h[1], y0, x1, h[2], y1, x0, h[3], y1);
    // (x0,y0) → (x0,y1) → (x1,y1) 和 (x0,y0) → (x1,y1) → (x1,y0)：法线朝上
    mesh.indices.push(base, base + 3, base + 2, base, base + 2, base + 1);
}
