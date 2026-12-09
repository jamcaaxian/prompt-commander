// 本方视野贴图：每层一张 4 像素/米的灰度图，白的是本方此刻看得见的地方。
// 用地图栅格做射线：墙和高掩体挡视线，矮掩体不挡；视野和模拟一致（远近、宽窄跟着各自的武器，3.5 米内四周都能察觉）。
// 边缘做柔：视野尽头 5 米渐隐、扇形两边 6 度渐隐，再整体模糊半米，迷雾边上没有锯齿。
// 另外每层一张环境光遮蔽图（墙脚压暗），只算一次。
import { cellKind, cellSize, type Grid } from "@pc/maps";
import { tuning } from "@pc/sim/rules";
import * as THREE from "three";
import type { LevelTextures } from "./shading";

export type Viewer = { x: number; z: number; yaw: number; level: number; sight: number; fovHalf: number };

const scale = 4;
const aoScale = 4;
/** 相邻两条射线隔多少弧度 */
const rayGap = (0.7 * Math.PI) / 180;
/** 扇形两边、视野尽头的渐隐宽度 */
const edgeFade = (6 * Math.PI) / 180;
const endFade = 5;

type Layer = { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; textures: LevelTextures };

export class Vision {
    readonly grid: Grid;
    readonly layers = new Map<number, Layer>();
    private readonly blur: boolean;
    /** 每个队员的视野先画在这里，再取最大值叠到这一层上 */
    private readonly scratch: HTMLCanvasElement;
    private readonly sctx: CanvasRenderingContext2D;

    constructor(grid: Grid) {
        this.grid = grid;
        const [w, h] = grid.map.size;
        const probe = document.createElement("canvas").getContext("2d");
        this.blur = probe !== null && "filter" in probe;
        this.scratch = document.createElement("canvas");
        this.scratch.width = w * scale;
        this.scratch.height = h * scale;
        const sctx = this.scratch.getContext("2d");
        if (!sctx) throw new Error("没有 2D canvas");
        this.sctx = sctx;
        for (const level of grid.map.levels) {
            const canvas = document.createElement("canvas");
            canvas.width = w * scale;
            canvas.height = h * scale;
            const ctx = canvas.getContext("2d", { willReadFrequently: false });
            if (!ctx) throw new Error("没有 2D canvas");
            const vis = new THREE.CanvasTexture(canvas);
            vis.flipY = false;
            vis.colorSpace = THREE.NoColorSpace;
            vis.minFilter = vis.magFilter = THREE.LinearFilter;
            vis.generateMipmaps = false;
            this.layers.set(level.id, {
                canvas,
                ctx,
                textures: { vis: { value: vis }, ao: { value: this.bakeAo(level.id) } }
            });
        }
    }

    textures(level: number): LevelTextures {
        const l = this.layers.get(level);
        if (!l) throw new Error(`没有第 ${level} 层`);
        return l.textures;
    }

    canvas(level: number): HTMLCanvasElement {
        const l = this.layers.get(level);
        if (!l) throw new Error(`没有第 ${level} 层`);
        return l.canvas;
    }

    /** 按本方活着的队员重画视野。 */
    update(viewers: readonly Viewer[]) {
        for (const [, l] of this.layers) {
            l.ctx.globalCompositeOperation = "source-over";
            l.ctx.filter = "none";
            l.ctx.fillStyle = "#000";
            l.ctx.fillRect(0, 0, l.canvas.width, l.canvas.height);
        }
        const g = this.sctx;
        for (const v of viewers) {
            const l = this.layers.get(v.level);
            if (!l) continue;
            const cx = v.x * scale,
                cy = v.z * scale;
            g.globalCompositeOperation = "source-over";
            g.clearRect(0, 0, this.scratch.width, this.scratch.height);
            // 扇形：射线打到墙为止，越到视野尽头越淡
            const reach = g.createRadialGradient(cx, cy, 0, cx, cy, v.sight * scale);
            reach.addColorStop(0, "#fff");
            reach.addColorStop(Math.max(0, 1 - endFade / v.sight), "#fff");
            reach.addColorStop(1, "rgba(255,255,255,0)");
            g.fillStyle = reach;
            g.beginPath();
            g.moveTo(cx, cy);
            const rays = Math.ceil((2 * v.fovHalf) / rayGap);
            for (let r = 0; r <= rays; r++) {
                const a = v.yaw - v.fovHalf + (2 * v.fovHalf * r) / rays;
                const d = this.cast(v.level, v.x, v.z, a, v.sight);
                g.lineTo((v.x + Math.cos(a) * d) * scale, (v.z + Math.sin(a) * d) * scale);
            }
            g.closePath();
            g.fill();
            // 扇形两边往里渐隐
            if ("createConicGradient" in g) {
                const span = 2 * v.fovHalf;
                const turn = Math.PI * 2;
                const side = g.createConicGradient(v.yaw - v.fovHalf, cx, cy);
                side.addColorStop(0, "rgba(255,255,255,0)");
                side.addColorStop(edgeFade / turn, "#fff");
                side.addColorStop((span - edgeFade) / turn, "#fff");
                side.addColorStop(span / turn, "rgba(255,255,255,0)");
                side.addColorStop(1, "rgba(255,255,255,0)");
                g.globalCompositeOperation = "destination-in";
                g.fillStyle = side;
                g.fillRect(0, 0, this.scratch.width, this.scratch.height);
            }
            // 身边一圈四周都能察觉
            g.globalCompositeOperation = "lighten";
            const near = g.createRadialGradient(cx, cy, 0, cx, cy, (tuning.nearSense + 1) * scale);
            near.addColorStop(0, "#fff");
            near.addColorStop(tuning.nearSense / (tuning.nearSense + 1) - 0.15, "#fff");
            near.addColorStop(1, "rgba(255,255,255,0)");
            g.fillStyle = near;
            g.beginPath();
            g.arc(cx, cy, (tuning.nearSense + 1) * scale, 0, Math.PI * 2);
            g.fill();
            // 叠到这一层上：几个人的视野取最亮的，整体再模糊半米
            l.ctx.globalCompositeOperation = "lighten";
            if (this.blur) l.ctx.filter = "blur(2px)";
            l.ctx.drawImage(this.scratch, 0, 0);
            l.ctx.filter = "none";
        }
        for (const [, l] of this.layers) {
            l.ctx.globalCompositeOperation = "source-over";
            l.textures.vis.value.needsUpdate = true;
        }
    }

    /** 沿一条射线走到第一面墙（或高掩体），多走半米把墙面也照亮。 */
    private cast(level: number, x: number, y: number, angle: number, max: number): number {
        const layer = this.grid.layer(level);
        const { columns, rows } = this.grid;
        const dx = Math.cos(angle),
            dy = Math.sin(angle);
        for (let d = 0.125; d < max; d += 0.125) {
            const i = Math.floor((x + dx * d) / cellSize),
                j = Math.floor((y + dy * d) / cellSize);
            if (i < 0 || j < 0 || i >= columns || j >= rows) return d;
            const k = layer[j * columns + i];
            if (k === cellKind.solid || k === cellKind.tall) return d + 0.5;
        }
        return max;
    }

    /** 墙脚和高掩体脚下的环境光遮蔽：实心格子画黑，模糊开，地面采样它压暗。 */
    private bakeAo(level: number): THREE.Texture {
        const [w, h] = this.grid.map.size;
        const canvas = document.createElement("canvas");
        canvas.width = w * aoScale;
        canvas.height = h * aoScale;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("没有 2D canvas");
        const solid = document.createElement("canvas");
        solid.width = canvas.width;
        solid.height = canvas.height;
        const sctx = solid.getContext("2d");
        if (!sctx) throw new Error("没有 2D canvas");
        sctx.fillStyle = "#fff";
        sctx.fillRect(0, 0, solid.width, solid.height);
        sctx.fillStyle = "#000";
        const layer = this.grid.layer(level);
        const { columns, rows } = this.grid;
        const px = cellSize * aoScale;
        for (let j = 0; j < rows; j++) {
            let start = -1;
            for (let i = 0; i <= columns; i++) {
                const k = i < columns ? layer[j * columns + i] : -1;
                const dark = k === cellKind.solid || k === cellKind.tall || k === cellKind.low;
                if (dark && start < 0) start = i;
                if (!dark && start >= 0) {
                    sctx.fillRect(start * px, j * px, (i - start) * px, px);
                    start = -1;
                }
            }
        }
        ctx.filter = "blur(4px)";
        ctx.drawImage(solid, 0, 0);
        ctx.filter = "none";
        // 墙本身不该被压暗：把实心格子补回白色，只留地面上的阴影
        ctx.globalCompositeOperation = "lighten";
        ctx.filter = "invert(1)";
        ctx.drawImage(solid, 0, 0);
        ctx.filter = "none";
        ctx.globalCompositeOperation = "source-over";
        const t = new THREE.CanvasTexture(canvas);
        t.flipY = false;
        t.colorSpace = THREE.NoColorSpace;
        t.minFilter = THREE.LinearFilter;
        t.generateMipmaps = false;
        return t;
    }
}
