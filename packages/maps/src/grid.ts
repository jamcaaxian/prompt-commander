import type { GameMap, Link, Rect, Vec2 } from "./types";

/** 栅格边长（米）。地图里的坐标都是 0.25 的整数倍，栅格和几何严丝合缝。 */
export const cellSize = 0.25;

/** 每一层的每个格子是什么。 */
export const cellKind = {
    /** 墙或者实心：不能走，挡视线 */
    solid: 0,
    floor: 1,
    /** 楼梯或坡道的斜面：上下两层都标，能走、不挡视线 */
    slope: 2,
    /** 矮掩体：不能走，但站着能看过去，躲在后面的人更难被打中 */
    low: 3,
    /** 高掩体：不能走，挡视线 */
    tall: 4
} as const;
export type CellKind = (typeof cellKind)[keyof typeof cellKind];

/** 比这个矮的掩体挡路不挡视线（站立时眼睛约 1.6 米高）。 */
export const lowCoverHeight = 1.4;
/** 矮掩体只在离目标这么近时才算“躲在后面”（米）。 */
const lowCoverReach = 2.5;

export type Sight = { clear: boolean; behindLowCover: boolean };

/** 楼梯或坡道的斜面范围和方向：沿 axis 从 top 坐标降到 bottom 坐标。 */
export function slopeOf(link: Link): { rect: Rect; axis: "x" | "y"; top: number; bottom: number } {
    const [x0, y0, x1, y1] = link.rect;
    if (link.top[1] === link.bottom[1]) {
        const [top, bottom] = [link.top[0], link.bottom[0]];
        return { rect: [Math.min(top, bottom), y0, Math.max(top, bottom), y1], axis: "x", top, bottom };
    }
    const [top, bottom] = [link.top[1], link.bottom[1]];
    return { rect: [x0, Math.min(top, bottom), x1, Math.max(top, bottom)], axis: "y", top, bottom };
}

/** 楼梯和坡道两侧的栏杆宽度（米）：挡路不挡视线，免得人从斜面侧边直接跨到另一层的地面上。 */
export const railWidth = 0.5;

/** 斜面两侧栏杆的范围，紧贴斜面外侧、和斜面一样长。 */
export function railsOf(link: Link): Rect[] {
    const { rect, axis } = slopeOf(link);
    const [x0, y0, x1, y1] = rect;
    return axis === "x" ?
            [
                [x0, y0 - railWidth, x1, y0],
                [x0, y1, x1, y1 + railWidth]
            ]
        :   [
                [x0 - railWidth, y0, x0, y1],
                [x1, y0, x1 + railWidth, y1]
            ];
}

export const passable = (kind: number | undefined) => kind === cellKind.floor || kind === cellKind.slope;

export const inRect = ([x, y]: Vec2, [x0, y0, x1, y1]: Rect) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
export const rectCenter = ([x0, y0, x1, y1]: Rect): Vec2 => [(x0 + x1) / 2, (y0 + y1) / 2];
const rectArea = ([x0, y0, x1, y1]: Rect) => (x1 - x0) * (y1 - y0);

export function levelHeight(map: GameMap, level: number): number {
    const found = map.levels.find(l => l.id === level);
    if (!found) throw new Error(`地图 ${map.id} 没有第 ${level} 层`);
    return found.height;
}

/** 按高度判断在哪一层：取地面高度最接近的那层，正好在中间时算上面那层。 */
export function levelAt(map: GameMap, height: number): number {
    let best = map.levels[0];
    if (!best) throw new Error(`地图 ${map.id} 没有层`);
    for (const level of map.levels) {
        const d = Math.abs(level.height - height),
            bestD = Math.abs(best.height - height);
        if (d < bestD || (d === bestD && level.height > best.height)) best = level;
    }
    return best.id;
}

/** 斜面上某一点的高度。 */
export function slopeHeight(map: GameMap, link: Link, [x, y]: Vec2): number {
    const s = slopeOf(link);
    const along = s.axis === "x" ? x : y;
    const f = Math.min(1, Math.max(0, (along - s.top) / (s.bottom - s.top)));
    const top = levelHeight(map, link.upper),
        bottom = levelHeight(map, link.lower);
    return top + (bottom - top) * f;
}

/**
 * 地图的栅格：每层一张，记录每个格子能不能走、挡不挡视线。
 * 服务端用它判断视线、报点和校验地图；导航网格用的地面也从它生成。
 */
export class Grid {
    readonly map: GameMap;
    readonly columns: number;
    readonly rows: number;
    private readonly layers = new Map<number, Uint8Array>();

    constructor(map: GameMap) {
        this.map = map;
        this.columns = Math.round(map.size[0] / cellSize);
        this.rows = Math.round(map.size[1] / cellSize);
        for (const level of map.levels) this.layers.set(level.id, new Uint8Array(this.columns * this.rows));
        for (const area of map.areas) this.fillRect(area.level, area.rect, cellKind.floor);
        for (const link of map.links) {
            const { rect } = slopeOf(link);
            this.fillRect(link.upper, rect, cellKind.slope);
            this.fillRect(link.lower, rect, cellKind.slope);
        }
        // 栏杆只占原来的地面，墙还是墙
        for (const link of map.links) {
            for (const rail of railsOf(link)) {
                this.fillRect(link.upper, rail, cellKind.low, cellKind.floor);
                this.fillRect(link.lower, rail, cellKind.low, cellKind.floor);
            }
        }
        for (const c of map.cover) {
            const kind = c.height < lowCoverHeight ? cellKind.low : cellKind.tall;
            if (c.shape === "box") {
                const [cx, cy] = c.center,
                    [w, h] = c.size;
                this.fillRect(c.level, [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2], kind);
            } else this.fillCircle(c.level, c.center, c.radius, kind);
        }
    }

    layer(level: number): Uint8Array {
        const layer = this.layers.get(level);
        if (!layer) throw new Error(`地图 ${this.map.id} 没有第 ${level} 层`);
        return layer;
    }

    /** 格子的中心坐标。 */
    center(i: number, j: number): Vec2 {
        return [(i + 0.5) * cellSize, (j + 0.5) * cellSize];
    }

    /** 这个位置的格子类型（cellKind 里的值），出了地图算实心。 */
    kind(level: number, x: number, y: number): number {
        const i = Math.floor(x / cellSize),
            j = Math.floor(y / cellSize);
        if (i < 0 || j < 0 || i >= this.columns || j >= this.rows) return cellKind.solid;
        return this.layer(level)[j * this.columns + i] ?? cellKind.solid;
    }

    walkable(level: number, x: number, y: number): boolean {
        return passable(this.kind(level, x, y));
    }

    /**
     * 同一层上从 a 看 b：中间有墙或高掩体就看不见；
     * b 附近有矮掩体时算“躲在矮掩体后面”。不同层之间的视线由调用方先按层判断。
     */
    sight(level: number, a: Vec2, b: Vec2): Sight {
        const dx = b[0] - a[0],
            dy = b[1] - a[1];
        const length = Math.hypot(dx, dy);
        const steps = Math.max(1, Math.ceil(length / (cellSize / 2)));
        let behindLowCover = false;
        for (let s = 1; s < steps; s++) {
            const t = s / steps;
            const k = this.kind(level, a[0] + dx * t, a[1] + dy * t);
            if (k === cellKind.solid || k === cellKind.tall) return { clear: false, behindLowCover: false };
            if (k === cellKind.low && (1 - t) * length <= lowCoverReach) behindLowCover = true;
        }
        return { clear: true, behindLowCover };
    }

    /** 报点用的地名：在楼梯或坡道上报它的名字，否则报包含这个点的最小区域。 */
    callout(level: number, [x, y]: Vec2): string | null {
        for (const link of this.map.links) {
            if ((link.upper === level || link.lower === level) && inRect([x, y], slopeOf(link).rect)) return link.name;
        }
        let best: { name: string; size: number } | null = null;
        for (const area of this.map.areas) {
            if (area.level !== level || !inRect([x, y], area.rect)) continue;
            const size = rectArea(area.rect);
            if (!best || size < best.size) best = { name: area.name, size };
        }
        return best?.name ?? null;
    }

    /** 填一个矩形；给了 only 时只改原来是 only 的格子。 */
    private fillRect(level: number, [x0, y0, x1, y1]: Rect, kind: CellKind, only?: CellKind) {
        const layer = this.layer(level);
        const i0 = Math.max(0, Math.ceil(x0 / cellSize - 0.5)),
            i1 = Math.min(this.columns, Math.ceil(x1 / cellSize - 0.5));
        const j0 = Math.max(0, Math.ceil(y0 / cellSize - 0.5)),
            j1 = Math.min(this.rows, Math.ceil(y1 / cellSize - 0.5));
        for (let j = j0; j < j1; j++) {
            if (only === undefined) {
                layer.fill(kind, j * this.columns + i0, j * this.columns + i1);
                continue;
            }
            for (let i = i0; i < i1; i++) if (layer[j * this.columns + i] === only) layer[j * this.columns + i] = kind;
        }
    }

    private fillCircle(level: number, [cx, cy]: Vec2, radius: number, kind: CellKind) {
        const layer = this.layer(level);
        const i0 = Math.max(0, Math.floor((cx - radius) / cellSize)),
            i1 = Math.min(this.columns, Math.ceil((cx + radius) / cellSize));
        const j0 = Math.max(0, Math.floor((cy - radius) / cellSize)),
            j1 = Math.min(this.rows, Math.ceil((cy + radius) / cellSize));
        for (let j = j0; j < j1; j++) {
            for (let i = i0; i < i1; i++) {
                const [x, y] = this.center(i, j);
                if (Math.hypot(x - cx, y - cy) < radius) layer[j * this.columns + i] = kind;
            }
        }
    }
}
