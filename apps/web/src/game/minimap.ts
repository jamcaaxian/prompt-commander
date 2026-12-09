// 右下角的小地图：只画镜头所在的那一层，本方看得见的地方亮。
// 本方是圆点（带朝向），看得见的敌人是菱形，刚消失的敌人是空心菱形；另一层的队友画成空心三角（▲在上层、▼在下层）。
import { cellKind, cellSize, type GameMap, type Grid } from "@pc/maps";
import type { AgentSnapshot, MatchSnapshot } from "@pc/protocol";
import { markSeconds } from "./fx";

const px = 2; // 每米几像素（画布按 2 倍分辨率画）

export type Mark = { x: number; z: number; level: number };

export class Minimap {
    private readonly canvas: HTMLCanvasElement;
    private readonly ctx: CanvasRenderingContext2D;
    private readonly bases = new Map<number, HTMLCanvasElement>();
    private readonly map: GameMap;

    constructor(canvas: HTMLCanvasElement, map: GameMap, grid: Grid) {
        this.canvas = canvas;
        this.map = map;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("没有 2D canvas");
        this.ctx = ctx;
        const [w, h] = map.size;
        canvas.width = w * px * 2;
        canvas.height = h * px * 2;
        for (const level of map.levels) this.bases.set(level.id, this.bake(grid, level.id));
    }

    private bake(grid: Grid, level: number): HTMLCanvasElement {
        const [w, h] = this.map.size;
        const c = document.createElement("canvas");
        c.width = w * px * 2;
        c.height = h * px * 2;
        const g = c.getContext("2d");
        if (!g) throw new Error("没有 2D canvas");
        const s = px * 2;
        const layer = grid.layer(level);
        const { columns, rows } = grid;
        const colors: Record<number, string> = {
            [cellKind.floor]: "#3b4049",
            [cellKind.slope]: "#4c525d",
            [cellKind.low]: "#2b2f36",
            [cellKind.tall]: "#1b1e23"
        };
        for (let j = 0; j < rows; j++) {
            for (let i = 0; i < columns; i++) {
                const k = layer[j * columns + i] ?? 0;
                const col = colors[k];
                if (!col) continue;
                g.fillStyle = col;
                g.fillRect(i * cellSize * s, j * cellSize * s, cellSize * s + 0.5, cellSize * s + 0.5);
            }
        }
        g.font = `700 ${s * 7}px "Geist Variable", sans-serif`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        for (const site of this.map.sites.filter(x => x.level === level)) {
            const [x0, y0, x1, y1] = site.rect;
            g.strokeStyle = "rgba(255,255,255,.28)";
            g.setLineDash([s * 2, s * 1.4]);
            g.lineWidth = 2;
            g.strokeRect(x0 * s, y0 * s, (x1 - x0) * s, (y1 - y0) * s);
            g.setLineDash([]);
            g.fillStyle = "rgba(255,255,255,.4)";
            g.fillText(site.id, ((x0 + x1) / 2) * s, ((y0 + y1) / 2) * s);
        }
        return c;
    }

    draw(o: {
        level: number;
        vis: HTMLCanvasElement;
        snapshot: MatchSnapshot;
        levelOf: (y: number) => number;
        me: string;
        watching: string | null;
        colorOf: (a: AgentSnapshot) => string;
        ghosts: Iterable<Mark & { color: string; age: number }>;
        bomb: Mark | null;
        view: { x: number; z: number; w: number; h: number };
        order: Mark | null;
        /** 标点（age 是标了多少秒） */
        marks: Iterable<Mark & { color: string; age: number }>;
        /** 正在画的路线 */
        draft: readonly Mark[] | null;
        time: number;
    }) {
        const g = this.ctx;
        const s = px * 2;
        const { width, height } = this.canvas;
        g.clearRect(0, 0, width, height);
        const base = this.bases.get(o.level);
        if (base) g.drawImage(base, 0, 0);
        // 看不见的地方压暗：视野图（白的是看得见）压成 0.6 到 1 的亮度，正片叠底
        if ("filter" in g) {
            g.globalCompositeOperation = "multiply";
            g.filter = "contrast(0.25) brightness(1.6)";
            g.drawImage(o.vis, 0, 0, width, height);
            g.filter = "none";
            // 正片叠底会把视野图画到地图外的空白处，用底图的形状再裁一次
            if (base) {
                g.globalCompositeOperation = "destination-in";
                g.drawImage(base, 0, 0);
            }
            g.globalCompositeOperation = "source-over";
        }

        // 镜头看着的范围
        g.strokeStyle = "rgba(255,255,255,.35)";
        g.lineWidth = 2;
        g.strokeRect((o.view.x - o.view.w / 2) * s, (o.view.z - o.view.h / 2) * s, o.view.w * s, o.view.h * s);

        if (o.order && o.order.level === o.level) {
            g.strokeStyle = "#fff";
            g.lineWidth = 2;
            g.beginPath();
            g.arc(o.order.x * s, o.order.z * s, s * 1.6, 0, Math.PI * 2);
            g.stroke();
        }

        for (const m of o.marks) {
            if (m.level !== o.level) continue;
            const fade = Math.max(0, Math.min(1, markSeconds - m.age));
            const pulse = m.age < 1 ? (m.age * 2) % 1 : 1;
            g.globalAlpha = fade;
            g.strokeStyle = m.color;
            g.lineWidth = 2.5;
            g.beginPath();
            g.arc(m.x * s, m.z * s, s * (1.6 + pulse * 2.4), 0, Math.PI * 2);
            g.stroke();
            g.fillStyle = m.color;
            g.beginPath();
            g.arc(m.x * s, m.z * s, s * 0.9, 0, Math.PI * 2);
            g.fill();
            g.globalAlpha = 1;
        }

        const draft = o.draft?.filter(p => p.level === o.level);
        if (draft && draft.length >= 2) {
            g.strokeStyle = "#fff";
            g.lineWidth = 2.5;
            g.lineJoin = "round";
            g.beginPath();
            draft.forEach((p, i) => (i === 0 ? g.moveTo(p.x * s, p.z * s) : g.lineTo(p.x * s, p.z * s)));
            g.stroke();
        }

        for (const gh of o.ghosts) {
            if (gh.level !== o.level) continue;
            g.globalAlpha = Math.max(0, 1 - gh.age / 4) * 0.8;
            this.diamond(gh.x * s, gh.z * s, s * 2.2, gh.color, false);
            g.globalAlpha = 1;
        }

        if (o.bomb && o.bomb.level === o.level && Math.floor(o.time * 2) % 2 === 0) {
            g.fillStyle = "#ff4d4d";
            g.fillRect(o.bomb.x * s - s * 1.4, o.bomb.z * s - s * 1.4, s * 2.8, s * 2.8);
        }

        for (const a of o.snapshot.agents) {
            const level = o.levelOf(a.y);
            const color = o.colorOf(a);
            const x = a.x * s,
                y = a.z * s;
            const mine = a.team === o.snapshot.agents.find(b => b.id === o.me)?.team;
            if (!a.alive) {
                if (level !== o.level) continue;
                g.strokeStyle = "rgba(200,200,210,.45)";
                g.lineWidth = 2;
                const r = s * 1.1;
                g.beginPath();
                g.moveTo(x - r, y - r);
                g.lineTo(x + r, y + r);
                g.moveTo(x + r, y - r);
                g.lineTo(x - r, y + r);
                g.stroke();
                continue;
            }
            if (!mine) {
                if (level === o.level) this.diamond(x, y, s * 2.4, color, true);
                continue;
            }
            if (level !== o.level) {
                // 另一层的队友
                const upper = level > o.level;
                g.strokeStyle = color;
                g.lineWidth = 2.5;
                g.beginPath();
                const r = s * 2;
                if (upper) {
                    g.moveTo(x, y - r);
                    g.lineTo(x + r, y + r * 0.8);
                    g.lineTo(x - r, y + r * 0.8);
                } else {
                    g.moveTo(x, y + r);
                    g.lineTo(x + r, y - r * 0.8);
                    g.lineTo(x - r, y - r * 0.8);
                }
                g.closePath();
                g.stroke();
                continue;
            }
            const big = a.id === o.me || a.id === o.watching;
            g.fillStyle = color;
            g.beginPath();
            g.arc(x, y, big ? s * 2.1 : s * 1.6, 0, Math.PI * 2);
            g.fill();
            g.strokeStyle = color;
            g.lineWidth = 3;
            g.beginPath();
            g.moveTo(x, y);
            g.lineTo(x + Math.cos(a.yaw) * s * 4.5, y + Math.sin(a.yaw) * s * 4.5);
            g.stroke();
            if (a.id === o.me) {
                g.strokeStyle = "#fff";
                g.lineWidth = 2;
                g.beginPath();
                g.arc(x, y, s * 2.1, 0, Math.PI * 2);
                g.stroke();
            }
        }
    }

    private diamond(x: number, y: number, r: number, color: string, fill: boolean) {
        const g = this.ctx;
        g.beginPath();
        g.moveTo(x, y - r);
        g.lineTo(x + r, y);
        g.lineTo(x, y + r);
        g.lineTo(x - r, y);
        g.closePath();
        if (fill) {
            g.fillStyle = color;
            g.fill();
        } else {
            g.strokeStyle = color;
            g.lineWidth = 2;
            g.stroke();
        }
    }

    /** 小地图上的点击换成地图坐标（米）。 */
    toMap(event: MouseEvent): { x: number; z: number } {
        const r = this.canvas.getBoundingClientRect();
        return {
            x: ((event.clientX - r.left) / r.width) * this.map.size[0],
            z: ((event.clientY - r.top) / r.height) * this.map.size[1]
        };
    }
}
