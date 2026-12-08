import { levelAt, railsOf, slopeOf, type GameMap, type Rect } from "@pc/maps";
import { snapshotRate, type AgentSnapshot, type MatchSnapshot } from "@pc/protocol";
import { useEffect, useRef, type RefObject } from "react";
import type { Live } from "../lib/watch";

// 第 2 步的调试观战：两层地图并排画成俯视平面图，队员按快照插值移动。
// 第 3 步换成 Three.js 场景以后，这个视图留着给调机器人用。

const gap = 16;
const header = 22;
const shotFade = 140;

type Palette = Record<
    "wall" | "floor" | "low" | "tall" | "slope" | "line" | "text" | "muted" | "attack" | "defend" | "bomb",
    string
>;

function readPalette(el: Element): Palette {
    const css = getComputedStyle(el);
    const v = (name: string) => css.getPropertyValue(name).trim();
    return {
        wall: v("--background"),
        floor: v("--ink-850"),
        low: v("--ink-600"),
        tall: v("--ink-400"),
        slope: v("--ink-800"),
        line: v("--ink-600"),
        text: v("--foreground"),
        muted: v("--muted-foreground"),
        attack: v("--attack"),
        defend: v("--defend"),
        bomb: v("--destructive")
    };
}

/** 每层每个地名只标一次，标在同名区域里最大的那块中间。 */
function labels(map: GameMap) {
    const best = new Map<string, { level: number; name: string; rect: Rect; size: number }>();
    for (const a of map.areas) {
        const [x0, y0, x1, y1] = a.rect;
        const size = (x1 - x0) * (y1 - y0);
        const key = `${a.level}:${a.name}`;
        const prev = best.get(key);
        if (!prev || size > prev.size) best.set(key, { level: a.level, name: a.name, rect: a.rect, size });
    }
    return [...best.values()];
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpAngle = (a: number, b: number, t: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

/** 把最近两张快照按到达时间插值：画面比服务器晚一张快照（50 毫秒），换来平滑移动。 */
function interpolate(live: Live, now: number): { snapshot: MatchSnapshot; agents: AgentSnapshot[] } | null {
    const b = live.frames.at(-1);
    if (!b) return null;
    const a = live.frames.at(-2);
    if (!a) return { snapshot: b.snapshot, agents: b.snapshot.agents };
    const t = Math.min(1, Math.max(0, (now - b.at) / (1000 / snapshotRate)));
    const before = new Map(a.snapshot.agents.map(x => [x.id, x]));
    const agents = b.snapshot.agents.map(x => {
        const p = before.get(x.id);
        if (!p || !x.alive) return x;
        return {
            ...x,
            x: lerp(p.x, x.x, t),
            y: lerp(p.y, x.y, t),
            z: lerp(p.z, x.z, t),
            yaw: lerpAngle(p.yaw, x.yaw, t)
        };
    });
    return { snapshot: b.snapshot, agents };
}

export function MatchMap({ map, live }: { map: GameMap; live: RefObject<Live> }) {
    const canvas = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const el = canvas.current;
        const ctx = el?.getContext("2d");
        if (!el || !ctx) return undefined;
        const levels = map.levels.toSorted((a, b) => b.height - a.height);
        const names = labels(map);
        let palette = readPalette(el);
        let width = 0;
        let frame = 0;

        const resize = () => {
            width = el.clientWidth;
            const panel = (width - gap) / 2;
            const height = header + (panel * map.size[1]) / map.size[0];
            const dpr = window.devicePixelRatio || 1;
            el.width = Math.round(width * dpr);
            el.height = Math.round(height * dpr);
            el.style.height = `${height}px`;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            palette = readPalette(el);
        };
        const observer = new ResizeObserver(resize);
        observer.observe(el);
        resize();

        const draw = (now: number) => {
            frame = requestAnimationFrame(draw);
            const panel = (width - gap) / 2;
            const s = panel / map.size[0];
            const state = interpolate(live.current, now);
            ctx.clearRect(0, 0, width, el.height);

            levels.forEach((level, index) => {
                const ox = index * (panel + gap);
                const px = (x: number) => ox + x * s;
                const py = (y: number) => header + y * s;
                const rect = ([x0, y0, x1, y1]: Rect) => ctx.fillRect(px(x0), py(y0), (x1 - x0) * s, (y1 - y0) * s);

                ctx.fillStyle = palette.muted;
                ctx.font = "500 12px var(--font-sans, sans-serif)";
                ctx.textBaseline = "top";
                ctx.textAlign = "left";
                ctx.fillText(level.name, ox, 2);

                ctx.fillStyle = palette.wall;
                ctx.fillRect(ox, header, panel, map.size[1] * s);

                ctx.fillStyle = palette.floor;
                for (const a of map.areas) if (a.level === level.id) rect(a.rect);
                for (const spawn of map.spawns) {
                    if (spawn.level !== level.id) continue;
                    ctx.globalAlpha = 0.12;
                    ctx.fillStyle = spawn.side === "attack" ? palette.attack : palette.defend;
                    rect(spawn.rect);
                    ctx.globalAlpha = 1;
                }

                // 楼梯和坡道：斜面画横纹，两侧栏杆
                for (const link of map.links) {
                    if (link.upper !== level.id && link.lower !== level.id) continue;
                    const slope = slopeOf(link);
                    ctx.fillStyle = palette.slope;
                    rect(slope.rect);
                    ctx.strokeStyle = palette.line;
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    const [x0, y0, x1, y1] = slope.rect;
                    for (let i = 1; i < 10; i++) {
                        if (slope.axis === "x") {
                            const x = px(lerp(x0, x1, i / 10));
                            ctx.moveTo(x, py(y0));
                            ctx.lineTo(x, py(y1));
                        } else {
                            const y = py(lerp(y0, y1, i / 10));
                            ctx.moveTo(px(x0), y);
                            ctx.lineTo(px(x1), y);
                        }
                    }
                    ctx.stroke();
                    ctx.fillStyle = palette.low;
                    for (const rail of railsOf(link)) rect(rail);
                }

                for (const c of map.cover) {
                    if (c.level !== level.id) continue;
                    ctx.fillStyle = c.height < 1.4 ? palette.low : palette.tall;
                    if (c.shape === "box") {
                        const [cx, cy] = c.center,
                            [w, h] = c.size;
                        rect([cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2]);
                    } else {
                        ctx.beginPath();
                        ctx.arc(px(c.center[0]), py(c.center[1]), c.radius * s, 0, Math.PI * 2);
                        ctx.fill();
                    }
                }

                for (const site of map.sites) {
                    if (site.level !== level.id) continue;
                    const [x0, y0, x1, y1] = site.rect;
                    ctx.setLineDash([6, 4]);
                    ctx.strokeStyle = palette.muted;
                    ctx.lineWidth = 1.5;
                    ctx.strokeRect(px(x0), py(y0), (x1 - x0) * s, (y1 - y0) * s);
                    ctx.setLineDash([]);
                    ctx.fillStyle = palette.text;
                    ctx.globalAlpha = 0.18;
                    ctx.font = `700 ${Math.round(14 * s)}px var(--font-sans, sans-serif)`;
                    ctx.textAlign = "center";
                    ctx.textBaseline = "middle";
                    ctx.fillText(site.id, px((x0 + x1) / 2), py((y0 + y1) / 2));
                    ctx.globalAlpha = 1;
                }

                ctx.fillStyle = palette.muted;
                ctx.font = "11px var(--font-sans, sans-serif)";
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                for (const l of names) {
                    if (l.level !== level.id) continue;
                    const [x0, y0, x1, y1] = l.rect;
                    ctx.fillText(l.name, px((x0 + x1) / 2), py((y0 + y1) / 2));
                }

                if (!state) return;
                const { snapshot, agents } = state;
                const onLevel = (y: number) => levelAt(map, y) === level.id;
                const color = (team: number) => (team === snapshot.attackTeam ? palette.attack : palette.defend);
                const byId = new Map(agents.map(a => [a.id, a]));

                // 炸弹：掉在地上画菱形，安放后画爆炸范围
                const bomb = snapshot.bomb;
                if (bomb.state !== "unknown" && bomb.state !== "carried" && onLevel(bomb.y)) {
                    const bx = px(bomb.x),
                        by = py(bomb.z);
                    if (bomb.state === "planted") {
                        ctx.globalAlpha = 0.08 + 0.06 * Math.sin(now / 150);
                        ctx.fillStyle = palette.bomb;
                        ctx.beginPath();
                        ctx.arc(bx, by, 18 * s, 0, Math.PI * 2);
                        ctx.fill();
                        ctx.globalAlpha = 1;
                    }
                    ctx.fillStyle = bomb.state === "defused" ? palette.muted : palette.bomb;
                    ctx.beginPath();
                    ctx.moveTo(bx, by - 6);
                    ctx.lineTo(bx + 6, by);
                    ctx.lineTo(bx, by + 6);
                    ctx.lineTo(bx - 6, by);
                    ctx.closePath();
                    ctx.fill();
                }

                // 枪线：最近 140 毫秒的，打中的亮一些
                const shots = live.current.shots;
                for (let i = shots.length - 1; i >= 0; i--) {
                    const shot = shots[i];
                    if (!shot || now - shot.at > shotFade) break;
                    const from = byId.get(shot.from),
                        to = byId.get(shot.to);
                    if (!from || !to || !onLevel(from.y)) continue;
                    ctx.globalAlpha = (1 - (now - shot.at) / shotFade) * (shot.hit ? 0.9 : 0.35);
                    ctx.strokeStyle = color(from.team);
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    ctx.moveTo(px(from.x), py(from.z));
                    ctx.lineTo(px(to.x), py(to.z));
                    ctx.stroke();
                    ctx.globalAlpha = 1;
                }

                const r = Math.max(4, 0.5 * s);
                for (const a of agents) {
                    if (!onLevel(a.y)) continue;
                    const x = px(a.x),
                        y = py(a.z);
                    if (!a.alive) {
                        ctx.strokeStyle = palette.muted;
                        ctx.lineWidth = 1.5;
                        ctx.beginPath();
                        ctx.moveTo(x - 3, y - 3);
                        ctx.lineTo(x + 3, y + 3);
                        ctx.moveTo(x + 3, y - 3);
                        ctx.lineTo(x - 3, y + 3);
                        ctx.stroke();
                        continue;
                    }
                    const c = color(a.team);
                    ctx.strokeStyle = c;
                    ctx.lineWidth = 2;
                    ctx.beginPath();
                    ctx.moveTo(x, y);
                    ctx.lineTo(x + Math.cos(a.yaw) * r * 2.4, y + Math.sin(a.yaw) * r * 2.4);
                    ctx.stroke();
                    ctx.fillStyle = c;
                    ctx.beginPath();
                    ctx.arc(x, y, r, 0, Math.PI * 2);
                    ctx.fill();
                    // 血量：外圈
                    ctx.strokeStyle = palette.text;
                    ctx.globalAlpha = 0.7;
                    ctx.lineWidth = 1.5;
                    ctx.beginPath();
                    ctx.arc(x, y, r + 2.5, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * a.hp) / 100);
                    ctx.stroke();
                    ctx.globalAlpha = 1;
                    if (a.bomb || a.action) {
                        ctx.fillStyle = palette.bomb;
                        ctx.beginPath();
                        ctx.arc(x, y, r * 0.45, 0, Math.PI * 2);
                        ctx.fill();
                    }
                    ctx.fillStyle = palette.text;
                    ctx.font = "11px var(--font-sans, sans-serif)";
                    ctx.textAlign = "center";
                    ctx.textBaseline = "bottom";
                    ctx.fillText(a.name, x, y - r - 4);
                }
            });
        };
        frame = requestAnimationFrame(draw);

        return () => {
            cancelAnimationFrame(frame);
            observer.disconnect();
        };
    }, [map, live]);

    return <canvas ref={canvas} className="block w-full" />;
}
