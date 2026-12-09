// 程序生成的贴图：不用任何外部图片。每张都是 canvas 画的，按米平铺。
import * as THREE from "three";

type Paint = (g: CanvasRenderingContext2D, size: number) => void;

function canvasTexture(size: number, paint: Paint, color = true): THREE.CanvasTexture {
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const g = c.getContext("2d");
    if (!g) throw new Error("没有 2D canvas");
    paint(g, size);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = 8;
    return t;
}

/** 可复现的伪随机：同一张贴图每次生成都一样。 */
function rand(seed: number) {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function speckle(g: CanvasRenderingContext2D, size: number, base: number, spread: number, n: number, seed: number) {
    const r = rand(seed);
    for (let i = 0; i < n; i++) {
        const v = base + (r() - 0.5) * spread;
        g.fillStyle = `rgba(${v},${v + 1},${v + 4},${0.25 + r() * 0.35})`;
        const s = 1 + r() * 2.5;
        g.fillRect(r() * size, r() * size, s, s);
    }
}

/** 地面层的混凝土：8 米一张，2 米一道伸缩缝，偶尔有污渍。 */
export const concrete = () =>
    canvasTexture(1024, (g, s) => {
        g.fillStyle = "#454a52";
        g.fillRect(0, 0, s, s);
        const r = rand(7);
        for (let i = 0; i < 26; i++) {
            const x = r() * s,
                y = r() * s,
                rad = 40 + r() * 160;
            const grad = g.createRadialGradient(x, y, 0, x, y, rad);
            grad.addColorStop(0, `rgba(0,0,0,${0.05 + r() * 0.08})`);
            grad.addColorStop(1, "rgba(0,0,0,0)");
            g.fillStyle = grad;
            g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
        }
        speckle(g, s, 64, 26, 26000, 3);
        g.strokeStyle = "rgba(0,0,0,.26)";
        g.lineWidth = 2;
        for (let i = 0; i <= 4; i++) {
            const p = (i * s) / 4;
            g.beginPath();
            g.moveTo(p, 0);
            g.lineTo(p, s);
            g.moveTo(0, p);
            g.lineTo(s, p);
            g.stroke();
        }
        g.strokeStyle = "rgba(255,255,255,.035)";
        g.lineWidth = 1;
        for (let i = 0; i <= 4; i++) {
            const p = (i * s) / 4 + 2;
            g.beginPath();
            g.moveTo(p, 0);
            g.lineTo(p, s);
            g.moveTo(0, p);
            g.lineTo(s, p);
            g.stroke();
        }
    });

/** 地下层的实验室地砖：4 米一张，1 米一块。 */
export const tiles = () =>
    canvasTexture(512, (g, s) => {
        const r = rand(11);
        const n = 4,
            cell = s / n;
        for (let j = 0; j < n; j++) {
            for (let i = 0; i < n; i++) {
                const v = 44 + Math.floor(r() * 7);
                g.fillStyle = `rgb(${v},${v + 4},${v + 10})`;
                g.fillRect(i * cell, j * cell, cell, cell);
            }
        }
        speckle(g, s, 56, 18, 9000, 5);
        g.strokeStyle = "rgba(0,0,0,.55)";
        g.lineWidth = 3;
        for (let i = 0; i <= n; i++) {
            g.beginPath();
            g.moveTo(i * cell, 0);
            g.lineTo(i * cell, s);
            g.moveTo(0, i * cell);
            g.lineTo(s, i * cell);
            g.stroke();
        }
    });

/** 墙面：浇筑混凝土，1.2 米一道模板缝，加螺栓孔。横向 4 米一张。 */
export const wall = () =>
    canvasTexture(512, (g, s) => {
        g.fillStyle = "#3a3e46";
        g.fillRect(0, 0, s, s);
        speckle(g, s, 64, 30, 12000, 9);
        g.strokeStyle = "rgba(0,0,0,.35)";
        g.lineWidth = 2;
        for (let i = 0; i <= 3; i++) {
            const y = (i * s) / 3;
            g.beginPath();
            g.moveTo(0, y);
            g.lineTo(s, y);
            g.stroke();
        }
        g.fillStyle = "rgba(0,0,0,.4)";
        for (let i = 0; i < 4; i++)
            for (let j = 0; j < 3; j++) g.fillRect(i * (s / 4) + s / 8 - 2, j * (s / 3) + s / 6 - 2, 4, 4);
    });

/** 墙顶：深色屋面板，4 米一块。 */
export const roof = () =>
    canvasTexture(256, (g, s) => {
        g.fillStyle = "#202329";
        g.fillRect(0, 0, s, s);
        speckle(g, s, 38, 12, 4000, 13);
        g.strokeStyle = "rgba(255,255,255,.03)";
        g.lineWidth = 2;
        g.strokeRect(1, 1, s - 2, s - 2);
    });

/** 集装箱的瓦楞面。 */
export const corrugated = () =>
    canvasTexture(256, (g, s) => {
        g.fillStyle = "#888";
        g.fillRect(0, 0, s, s);
        for (let i = 0; i < 16; i++) {
            const x = (i * s) / 16;
            const grad = g.createLinearGradient(x, 0, x + s / 16, 0);
            grad.addColorStop(0, "rgba(0,0,0,.28)");
            grad.addColorStop(0.5, "rgba(255,255,255,.12)");
            grad.addColorStop(1, "rgba(0,0,0,.28)");
            g.fillStyle = grad;
            g.fillRect(x, 0, s / 16, s);
        }
        speckle(g, s, 128, 50, 1500, 17);
    });

/** 圆形的柔光点：枪口火光、光晕用。 */
export const glow = () =>
    canvasTexture(
        128,
        (g, s) => {
            const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
            grad.addColorStop(0, "rgba(255,255,255,1)");
            grad.addColorStop(0.25, "rgba(255,240,210,.85)");
            grad.addColorStop(1, "rgba(255,200,120,0)");
            g.fillStyle = grad;
            g.fillRect(0, 0, s, s);
        },
        true
    );

/** 包点地上的大字和边框。 */
export function siteDecal(letter: string, w: number, h: number): THREE.CanvasTexture {
    const px = 24;
    const c = document.createElement("canvas");
    c.width = Math.round(w * px);
    c.height = Math.round(h * px);
    const g = c.getContext("2d");
    if (!g) throw new Error("没有 2D canvas");
    // 四个角的折角线，比整圈虚线安静
    g.strokeStyle = "rgba(255,255,255,.34)";
    g.lineWidth = 4;
    const k = px * 3,
        m = 8;
    for (const [x, y, dx, dy] of [
        [m, m, 1, 1],
        [c.width - m, m, -1, 1],
        [m, c.height - m, 1, -1],
        [c.width - m, c.height - m, -1, -1]
    ] as const) {
        g.beginPath();
        g.moveTo(x + dx * k, y);
        g.lineTo(x, y);
        g.lineTo(x, y + dy * k);
        g.stroke();
    }
    const size = Math.min(c.width, c.height) * 0.42;
    g.font = `700 ${size}px "Geist Variable", "Noto Sans SC Variable", sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.lineWidth = 5;
    g.strokeStyle = "rgba(255,255,255,.3)";
    g.strokeText(letter, c.width / 2, c.height / 2);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
}
