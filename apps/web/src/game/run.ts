// 对局画面：连上对局服务，3D 场景、界面、声音都在这里。模拟在服务器上跑，这里只画快照、发指令。
// 页面（pages/game.tsx）先把界面的骨架画出来，再调用 runGame；离开页面时调用它返回的函数收拾干净。
import { Grid, levelAt, levelHeight, maps, type GameMap } from "@pc/maps";
import type { AgentSnapshot, MatchEvent, MatchSnapshot, TeamId } from "@pc/protocol";
import { playErrorText } from "@pc/ui/lib/error-text";
import { rules, weapons, type WeaponId } from "@pc/sim/rules";
import * as THREE from "three";
import { Sound } from "./audio";
import { CameraRig } from "./camera";
import { CommandBar, planHtml } from "./command";
import { Effects, markSeconds } from "./fx";
import { esc, Hud, reasonText } from "./hud";
import { Minimap } from "./minimap";
import { NetMatch, PlayError, type Entry } from "./net";
import { createView } from "./render";
import { shared } from "./shading";
import { Soldier } from "./soldier";
import { Vision } from "./vision";
import { buildWorld } from "./world";

const ATK = 0xffb547,
    DEF = 0x3ec8ff;
const ATK_CSS = "#ffb547",
    DEF_CSS = "#3ec8ff";

const el = (id: string): HTMLElement => {
    const e = document.getElementById(id);
    if (!e) throw new Error(`页面上缺少 #${id}`);
    return e;
};
const canvasEl = (id: string): HTMLCanvasElement => {
    const e = el(id);
    if (!(e instanceof HTMLCanvasElement)) throw new Error(`#${id} 不是画布`);
    return e;
};
const vec = (p: { x: number; y: number; z: number }) => new THREE.Vector3(p.x, p.y, p.z);
const loadText = (t: string) => {
    el("loadText").textContent = t;
};

type Pose = { x: number; y: number; z: number; yaw: number; speed: number; alive: boolean; level: number };

export type GameOptions = {
    entry: Entry;
    /** 进局以后报房间号（页面把它写进网址，刷新时凭它回到同一局） */
    entered: (room: string, team: TeamId) => void;
    /** 整局结束后点“再来一局” */
    again: () => void;
    /** 进局前问一次能不能打字指挥；不能时给原因（比如没有会员） */
    typingLock: () => Promise<string | null>;
};

/** 连上对局、搭好场景、开始画。返回收拾的函数（关连接、停声音、释放显卡资源、解绑事件）。 */
export function runGame(options: GameOptions): () => void {
    const cleanups: (() => void)[] = [];
    let stopped = false;
    const stop = () => {
        stopped = true;
        for (const fn of cleanups.splice(0).toReversed()) fn();
    };
    // 已经离开了页面（还在连接、加载时就走了）的话，刚建好的东西马上收拾掉
    const defer = (fn: () => void) => {
        if (stopped) fn();
        else cleanups.push(fn);
    };
    boot(options, defer, () => stopped).catch((err: unknown) => {
        if (stopped) return;
        console.error(err);
        loadText(
            err instanceof PlayError ?
                playErrorText(err.code)
            :   `加载失败：${err instanceof Error ? err.message : String(err)}`
        );
        el("loading").classList.add("failed");
    });
    return stop;
}

async function boot(options: GameOptions, defer: (fn: () => void) => void, stopped: () => boolean) {
    loadText("连接对局服务…");
    let hud: Hud | null = null;
    let lockTyping: ((reason: string) => void) | null = null;
    const net = await NetMatch.connect(options.entry, {
        error: code => {
            hud?.toast(playErrorText(code));
            if (code === "membership_required" || code === "quota_exhausted") lockTyping?.(playErrorText(code));
        },
        closed: reason => {
            if (stopped()) return;
            el("offlineText").textContent = reason;
            el("offline").hidden = false;
        }
    });
    defer(() => net.close());
    if (stopped()) return;
    options.entered(net.room, net.team);
    const found = maps[net.map];
    if (!found) throw new Error(`没有地图 ${net.map}`);
    const map: GameMap = found;
    const grid = new Grid(map);
    const myId = net.you;
    const myTeam = net.team;
    el("room").textContent = net.room;

    // —— 场景、渲染底层（WebGPU 或 WebGL，自动选） ——
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x090a0c);
    scene.fog = new THREE.FogExp2(0x090a0c, 0.0065);
    const rig = new CameraRig(innerWidth / innerHeight);
    loadText("启动渲染…");
    const view = await createView(canvasEl("scene"), scene, rig.camera);
    defer(() => view.dispose());
    if (stopped()) return;
    const canvas = view.canvas;
    el("gpu").textContent = view.backend === "webgpu" ? "WebGPU" : "WebGL";
    el("gpu").title = view.reason;

    shared.pcMapSize.value.set(map.size[0], map.size[1]);
    loadText("生成地图…");
    const vision = new Vision(grid);
    const world = buildWorld(map, grid, vision);
    scene.add(world.group);
    scene.add(new THREE.HemisphereLight(0xa7b9da, 0x0c0d10, 0.7));
    const key = new THREE.DirectionalLight(0xe3ecff, 2.3);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, { left: -55, right: 55, top: 55, bottom: -55, near: 1, far: 160 });
    key.shadow.bias = -0.0005;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 3;
    scene.add(key, key.target);
    defer(() =>
        scene.traverse(o => {
            if (o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.Points) {
                o.geometry.dispose();
                const mats: THREE.Material[] = Array.isArray(o.material) ? o.material : [o.material];
                for (const m of mats) m.dispose();
            }
        })
    );

    const fx = new Effects();
    scene.add(fx.group);
    const soldiers = new Map<string, Soldier>();
    const teamOf = (id: string): TeamId => net.roster.find(a => a.id === id)?.team ?? 0;
    const nameOf = (id: string) => net.roster.find(a => a.id === id)?.name ?? id;
    for (const a of net.roster) {
        const s = new Soldier(a.team === net.curr.attackTeam ? ATK : DEF, a.id === myId);
        soldiers.set(a.id, s);
        scene.add(s.root);
    }

    let quality: "high" | "low" = "high";
    const resize = () => {
        const dpr = quality === "high" ? Math.min(devicePixelRatio, 2) : Math.min(devicePixelRatio, 1);
        view.resize(innerWidth, innerHeight, dpr);
        rig.camera.aspect = innerWidth / innerHeight;
        rig.camera.updateProjectionMatrix();
    };
    const setQuality = (q: "high" | "low") => {
        quality = q;
        view.setShadows(q === "high");
        scene.traverse(o => {
            if (o instanceof THREE.Mesh) {
                const mats: THREE.Material[] = Array.isArray(o.material) ? o.material : [o.material];
                for (const m of mats) m.needsUpdate = true;
            }
        });
        el("qHigh").classList.toggle("on", q === "high");
        el("qLow").classList.toggle("on", q === "low");
        resize();
    };
    addEventListener("resize", resize);
    defer(() => removeEventListener("resize", resize));
    resize();

    const minimap = new Minimap(canvasEl("minimap"), map, grid);
    const sound = new Sound();
    defer(() => sound.close());

    // —— 状态 ——
    const poses = new Map<string, Pose>();
    let prevById = new Map<string, AgentSnapshot>();
    let seenTick = -1;
    let watching: string | null = null;
    let diedAt = -1;
    let lastPath = 0;
    let lastVision = 0;
    let lastHud = 0;
    let nextBeep = 0;
    let nextStep = 0;
    let lastHp = 100;
    let fpsFrames = 0;
    let fpsTime = 0;
    let slowSeconds = 0;
    let askedLow = false;
    let time = 0;
    const lastSeen = new Map<
        string,
        { x: number; y: number; z: number; level: number; at: number; visible: boolean }
    >();
    /** 队员的回话（头顶气泡），到 until 为止 */
    const said = new Map<string, { text: string; until: number }>();
    /** 本队的标点 */
    let marks: { x: number; y: number; z: number; level: number; color: string; at: number }[] = [];
    /** 正在画的路线（地图坐标） */
    let draft: THREE.Vector3[] | null = null;

    const levelOf = (y: number) => levelAt(map, y);
    const sideColorCss = (team: TeamId) => (net.curr.attackTeam === team ? ATK_CSS : DEF_CSS);
    const sideColor = (team: TeamId) => (net.curr.attackTeam === team ? ATK : DEF);
    const agentColorCss = (a: AgentSnapshot) => sideColorCss(a.team);
    const followId = () => watching ?? myId;
    const where = (p: { x: number; y: number; z: number }) => ({
        dx: p.x - rig.focus.x,
        distance: Math.hypot(p.x - rig.focus.x, p.z - rig.focus.z),
        otherLevel: levelOf(p.y) !== rig.viewLevel
    });

    const release = () => {
        net.release();
        fx.setOrder(null, null, 0xffffff);
    };
    hud = new Hud({
        buy: wish => {
            net.buy(wish);
            sound.ui();
        },
        release,
        watch: id => {
            watching = id;
            rig.recenter();
        }
    });
    const ui = hud;
    defer(() => ui.dispose());
    const alive = () => net.curr.agents.find(a => a.id === myId)?.alive ?? false;
    const bar = new CommandBar({
        tactic: id => {
            if (!alive()) return ui.toast("队员已阵亡，下回合恢复指挥");
            net.tactic(id);
            lastPath = 0;
            sound.ui();
        },
        say: text => {
            if (!alive()) return ui.toast("队员已阵亡，下回合恢复指挥");
            net.say(text);
            sound.ui();
        }
    });
    lockTyping = reason => bar.lockTyping(reason);
    void options.typingLock().then(reason => reason && bar.lockTyping(reason));
    defer(() => bar.dispose());

    // —— 事件 ——
    net.onEvents((events: MatchEvent[], s: MatchSnapshot) => {
        for (const e of events) {
            switch (e.type) {
                case "shot": {
                    const shooter = poses.get(e.from);
                    const sa = s.agents.find(a => a.id === e.from);
                    const from = soldiers.get(e.from);
                    const own = teamOf(e.from) === myTeam;
                    const weapon: WeaponId = e.weapon;
                    if (shooter) sound.shot(weapon, where(shooter));
                    // 只画得出本方或者看得见的人开的枪（子弹本身在快照里，看得见的才有）
                    if (!shooter || !from || !(own || sa?.seen) || !from.root.visible) break;
                    from.shoot();
                    fx.muzzle(from.muzzle.getWorldPosition(new THREE.Vector3()), weapon === "sniper");
                    break;
                }
                case "impact": {
                    const at = new THREE.Vector3(e.x, e.y, e.z);
                    const victim = e.victim ? soldiers.get(e.victim) : undefined;
                    if (victim?.root.visible) victim.hit();
                    fx.impact(at, e.victim !== null);
                    if (e.victim && e.by === myId) sound.hitMarker();
                    break;
                }
                case "kill": {
                    const mine = e.killer === myId || e.victim === myId;
                    ui.kill(
                        nameOf(e.killer),
                        sideColorCss(teamOf(e.killer)),
                        nameOf(e.victim),
                        sideColorCss(teamOf(e.victim)),
                        e.weapon,
                        e.headshot,
                        mine
                    );
                    if (e.killer === myId) sound.kill(true);
                    else if (teamOf(e.killer) === myTeam) sound.kill(false);
                    if (e.victim === myId || e.victim === watching) diedAt = time;
                    lastSeen.delete(e.victim);
                    fx.clearGhost(e.victim);
                    break;
                }
                case "planted":
                    ui.banner(`炸弹已安放在 ${e.site} 点`, `${rules.bombSeconds} 秒后爆炸`, "#ff6b6b");
                    nextBeep = 0;
                    break;
                case "defused":
                    ui.banner("炸弹已拆除", `${nameOf(e.by)} 拆除了炸弹`, DEF_CSS);
                    break;
                case "exploded": {
                    const b = net.prev.bomb;
                    const at = "x" in b ? new THREE.Vector3(b.x, b.y, b.z) : rig.focus.clone();
                    fx.explode(at);
                    sound.explosion(where(at));
                    break;
                }
                case "said":
                    said.set(e.agent, { text: e.text, until: time + 4 });
                    break;
                case "mark": {
                    const at = new THREE.Vector3(e.x, e.y, e.z);
                    const color = e.by === myId ? "#ffffff" : sideColorCss(myTeam);
                    marks.push({ x: e.x, y: e.y, z: e.z, level: levelOf(e.y), color, at: time });
                    fx.mark(at, color);
                    if (e.by !== myId) {
                        ui.toast(`${nameOf(e.by)} 标记了 ${e.place ?? "一个位置"}`);
                        sound.ui();
                    }
                    break;
                }
                case "bomb-dropped":
                    if (s.attackTeam === myTeam) ui.toast(`${nameOf(e.by)} 掉落了炸弹`);
                    break;
                case "round-start": {
                    watching = null;
                    diedAt = -1;
                    rig.recenter();
                    fx.clearAll();
                    lastSeen.clear();
                    said.clear();
                    marks = [];
                    const attack = e.attackTeam === myTeam;
                    ui.banner(
                        `第 ${e.round} 回合`,
                        `我方${attack ? "进攻：将炸弹安放到 A 点或 B 点" : "防守：守住两个包点"} · 先购买装备`,
                        attack ? ATK_CSS : DEF_CSS
                    );
                    sound.roundStart();
                    for (const [id, sol] of soldiers) sol.setColor(teamOf(id) === e.attackTeam ? ATK : DEF);
                    break;
                }
                case "live":
                    ui.toast("回合开始");
                    break;
                case "round-end": {
                    const won = e.winner === myTeam;
                    ui.banner(
                        won ? "我方赢得本回合" : "敌方赢得本回合",
                        reasonText[e.reason],
                        won ? "#5be3a1" : "#ff6b6b",
                        3200
                    );
                    sound.roundEnd(won);
                    break;
                }
                case "half-time":
                    ui.banner("换边", "攻守互换，资金和装备重置", "var(--ink)", 3200);
                    break;
                case "match-end": {
                    const won = e.winner === myTeam;
                    el("endScore").textContent = `${s.score[myTeam]} : ${s.score[myTeam === 0 ? 1 : 0]}`;
                    el("endTitle").textContent = won ? "我方获胜" : "敌方获胜";
                    el("endTitle").style.color = won ? "#5be3a1" : "#ff6b6b";
                    el("end").hidden = false;
                    break;
                }
                default:
                    break;
            }
        }
    });

    // —— 输入 ——
    // 场景里：左键点地面移动，左键拖动平移镜头，Shift 加左键拖动画路线，右键点一下标点，滚轮缩放。
    const ndc = new THREE.Vector2();
    let down: { x: number; y: number; button: number; moved: boolean; route: boolean } | null = null;
    let soundOffByUser = false;
    const enableSound = () => {
        if (!sound.enabled && !soundOffByUser && sound.enable()) {
            el("sound").textContent = "声音 开";
            el("sound").setAttribute("aria-pressed", "true");
        }
    };
    const listen = <K extends keyof HTMLElementEventMap>(
        target: HTMLElement,
        type: K,
        fn: (e: HTMLElementEventMap[K]) => void,
        opts?: AddEventListenerOptions
    ) => {
        target.addEventListener(type, fn, opts);
        defer(() => target.removeEventListener(type, fn, opts));
    };
    /** 屏幕上这一点落在镜头所在那一层地面上的位置 */
    const groundAt = (e: MouseEvent): THREE.Vector3 | null => {
        ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
        const h = levelHeight(map, rig.viewLevel);
        const p = rig.pick(ndc, h);
        return p ? new THREE.Vector3(p.x, h, p.z) : null;
    };
    /** 画路线：离上一个点 1.5 米以上才加一个点 */
    const extendDraft = (p: THREE.Vector3 | null) => {
        if (!p || !draft) return;
        const lastPoint = draft.at(-1);
        if (lastPoint && lastPoint.distanceTo(p) < 1.5) return;
        draft.push(p);
        fx.setDraft(draft, sideColor(myTeam));
    };
    /** 画完路线：两个点以上发出去（最多 16 个，均匀挑），只有一个点就当点了一下地面 */
    const finishDraft = () => {
        const points = draft;
        draft = null;
        if (!points || points.length === 0) return;
        if (points.length === 1) {
            fx.setDraft(null, 0xffffff);
            const only = points[0];
            if (only) moveTo(only);
            return;
        }
        if (!alive()) {
            fx.setDraft(null, 0xffffff);
            ui.toast("队员已阵亡，下回合恢复指挥");
            return;
        }
        const n = Math.min(16, points.length);
        const picked = Array.from(
            { length: n },
            (_, i) => points[Math.round((i * (points.length - 1)) / (n - 1))]
        ).filter(p => p !== undefined);
        fx.setDraft(points, sideColor(myTeam), true);
        net.route(picked);
        lastPath = 0;
        sound.ui();
    };
    const markAt = (p: THREE.Vector3 | null) => {
        if (!p) return;
        if (!alive()) return ui.toast("队员已阵亡，下回合恢复指挥");
        net.mark(p);
        sound.ui();
    };
    listen(canvas, "contextmenu", e => e.preventDefault());
    listen(canvas, "pointerdown", e => {
        enableSound();
        canvas.setPointerCapture(e.pointerId);
        const route = e.button === 0 && e.shiftKey;
        down = { x: e.clientX, y: e.clientY, button: e.button, moved: false, route };
        if (route) {
            draft = [];
            extendDraft(groundAt(e));
        }
    });
    listen(canvas, "pointermove", e => {
        if (!down) return;
        if (down.route) return extendDraft(groundAt(e));
        const dx = e.clientX - down.x,
            dy = e.clientY - down.y;
        if (!down.moved && Math.hypot(dx, dy) < 6) return;
        if (!down.moved) {
            down.moved = true;
            canvas.classList.add("drag");
        }
        rig.pan(e.movementX, e.movementY, innerHeight);
    });
    listen(canvas, "pointerup", e => {
        const d = down;
        down = null;
        canvas.classList.remove("drag");
        if (!d) return;
        if (d.route) return finishDraft();
        if (d.moved) return;
        if (d.button === 0) {
            const p = groundAt(e);
            if (p) moveTo(p);
        } else if (d.button === 2) markAt(groundAt(e));
    });
    listen(
        canvas,
        "wheel",
        e => {
            e.preventDefault();
            rig.zoom(e.deltaY);
        },
        { passive: false }
    );
    const onKey = (e: KeyboardEvent) => {
        if (e.target instanceof HTMLInputElement) return;
        if (bar.handleKey(e)) return;
        if (e.code === "Space") {
            e.preventDefault();
            rig.recenter();
        } else if (e.code === "Tab") {
            e.preventDefault();
            const other = map.levels.find(l => l.id !== rig.viewLevel);
            if (other) rig.jump(rig.focus.x, rig.focus.z, other.id);
        } else if (e.code === "KeyG") release();
    };
    addEventListener("keydown", onKey);
    defer(() => removeEventListener("keydown", onKey));

    function moveTo(p: THREE.Vector3) {
        if (!alive()) {
            ui.toast("队员已阵亡，下回合恢复指挥");
            return;
        }
        net.command(p);
        lastPath = 0;
        sound.ui();
        if (net.curr.phase === "buy") ui.toast("回合开始后出发");
    }

    listen(el("qHigh"), "click", () => setQuality("high"));
    listen(el("qLow"), "click", () => setQuality("low"));
    listen(el("sound"), "click", () => {
        if (sound.enabled) {
            sound.disable();
            soundOffByUser = true;
            el("sound").textContent = "声音 关";
            el("sound").setAttribute("aria-pressed", "false");
        } else {
            soundOffByUser = false;
            enableSound();
        }
    });
    listen(el("again"), "click", () => options.again());
    listen(el("roomTag"), "click", () => {
        // 剪贴板只在 https 和 localhost 下能用；局域网地址打开时就只提示房间号
        const copied =
            window.isSecureContext ?
                navigator.clipboard.writeText(net.room)
            :   Promise.reject(new Error("不是安全上下文"));
        copied.then(
            () => ui.toast(`已复制房间号 ${net.room}`),
            () => ui.toast(`房间号 ${net.room}`)
        );
    });
    // 小地图：左键镜头跳过去（按住拖动跟着走），右键标点，Shift 加左键拖动画路线；都在小地图正显示的那一层
    const mini = canvasEl("minimap");
    let miniDown: { button: number; route: boolean } | null = null;
    const miniAt = (e: MouseEvent) => {
        const p = minimap.toMap(e);
        return new THREE.Vector3(p.x, levelHeight(map, rig.viewLevel), p.z);
    };
    listen(mini, "contextmenu", e => e.preventDefault());
    listen(mini, "pointerdown", e => {
        enableSound();
        mini.setPointerCapture(e.pointerId);
        const route = e.button === 0 && e.shiftKey;
        miniDown = { button: e.button, route };
        if (route) {
            draft = [];
            extendDraft(miniAt(e));
        } else if (e.button === 0) {
            const p = miniAt(e);
            rig.jump(p.x, p.z, rig.viewLevel);
        }
    });
    listen(mini, "pointermove", e => {
        if (!miniDown) return;
        if (miniDown.route) extendDraft(miniAt(e));
        else if (miniDown.button === 0) {
            const p = miniAt(e);
            rig.jump(p.x, p.z, rig.viewLevel);
        }
    });
    listen(mini, "pointerup", e => {
        const d = miniDown;
        miniDown = null;
        if (d?.route) finishDraft();
        else if (d?.button === 2) markAt(miniAt(e));
    });
    const tabs = [el("lv0"), el("lv1")];
    tabs.forEach((t, i) =>
        listen(t, "click", () => {
            const level = map.levels[i]?.id ?? 0;
            rig.jump(rig.focus.x, rig.focus.z, level);
        })
    );

    // —— 每帧 ——
    const updatePoses = (alpha: number) => {
        const s = net.curr;
        if (s.tick !== seenTick) {
            prevById = new Map(net.prev.agents.map(a => [a.id, a]));
            seenTick = s.tick;
            // 敌人：看得见就记下位置；从快照里消失了就在最后的位置留个记号
            const present = new Set<string>();
            for (const a of s.agents) {
                if (a.team === myTeam || !a.alive) continue;
                present.add(a.id);
                const was = lastSeen.get(a.id);
                if (was && !was.visible) fx.clearGhost(a.id);
                lastSeen.set(a.id, { x: a.x, y: a.y, z: a.z, level: levelOf(a.y), at: time, visible: true });
            }
            for (const [id, seen] of lastSeen) {
                if (present.has(id) || !seen.visible) continue;
                seen.visible = false;
                seen.at = time;
                fx.ghost(id, new THREE.Vector3(seen.x, seen.y, seen.z), sideColor(teamOf(id)));
            }
        }
        for (const a of s.agents) {
            const p = prevById.get(a.id);
            let { x, y, z, yaw } = a;
            const jump = p ? Math.hypot(a.x - p.x, a.z - p.z) : 0;
            if (p && p.alive && a.alive && jump < 3) {
                x = p.x + (a.x - p.x) * alpha;
                y = p.y + (a.y - p.y) * alpha;
                z = p.z + (a.z - p.z) * alpha;
                const dy = Math.atan2(Math.sin(a.yaw - p.yaw), Math.cos(a.yaw - p.yaw));
                yaw = p.yaw + dy * alpha;
            }
            const old = poses.get(a.id);
            const inst = jump < 3 ? jump / net.gap : 0;
            const speed = old ? old.speed + (inst - old.speed) * 0.12 : inst;
            poses.set(a.id, { x, y, z, yaw, speed, alive: a.alive, level: levelOf(y) });
        }
        for (const id of poses.keys()) if (!s.agents.some(a => a.id === id)) poses.delete(id);
    };

    let last = performance.now();
    let raf = 0;
    defer(() => cancelAnimationFrame(raf));
    const frame = (now: number) => {
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        time += dt;
        const s = net.curr;
        const alpha = net.alpha;
        updatePoses(alpha);

        // 死后 2 秒跟最近的活着的队友
        const followed = poses.get(followId());
        if ((followed && !followed.alive && diedAt >= 0 && time - diedAt > 2) || (watching && !poses.get(watching))) {
            const from = followed ?? poses.get(myId);
            let best: string | null = null,
                bestD = Infinity;
            for (const a of s.agents) {
                if (a.team !== myTeam || !a.alive || a.id === myId) continue;
                const p = poses.get(a.id);
                const d = p && from ? Math.hypot(p.x - from.x, p.z - from.z) : 0;
                if (d < bestD) {
                    bestD = d;
                    best = a.id;
                }
            }
            if (best) {
                watching = best;
                rig.recenter();
            }
            diedAt = -1;
        }

        // 镜头
        const f = poses.get(followId());
        if (!rig.free && f) rig.viewLevel = f.level;
        const fa = s.agents.find(a => a.id === followId());
        if (fa) rig.fitSight(weapons[fa.weapon].sight);
        rig.update(dt, f ? new THREE.Vector3(f.x, f.y, f.z) : null, f?.yaw ?? 0, levelHeight(map, rig.viewLevel));
        // 镜头拉远时雾淡一点、阴影范围大一点
        if (scene.fog instanceof THREE.FogExp2) scene.fog.density = 0.0065 * (46 / rig.distance);
        const shadowHalf = Math.max(55, rig.distance * 0.8);
        if (key.shadow.camera.right !== shadowHalf) {
            Object.assign(key.shadow.camera, {
                left: -shadowHalf,
                right: shadowHalf,
                top: shadowHalf,
                bottom: -shadowHalf
            });
            key.shadow.camera.updateProjectionMatrix();
        }
        shared.pcCut.value.set(rig.focus.x, rig.focus.z, rig.cutRadius, rig.cut);
        key.position.set(rig.focus.x - 22, rig.focus.y + 48, rig.focus.z - 14);
        key.target.position.copy(rig.focus);
        sound.setUnderground(rig.viewLevel < 0);
        tabs.forEach((t, i) => t.classList.toggle("on", (map.levels[i]?.id ?? 0) === rig.viewLevel));

        // 视野：每秒 15 次
        if (time - lastVision > 1 / 15) {
            lastVision = time;
            const viewers = [];
            for (const a of s.agents) {
                const p = poses.get(a.id);
                if (a.team === myTeam && a.alive && p) {
                    const w = weapons[a.weapon];
                    viewers.push({ x: p.x, z: p.z, yaw: p.yaw, level: p.level, sight: w.sight, fovHalf: w.fovHalf });
                }
            }
            vision.update(viewers);
        }

        // 士兵
        const cutting = rig.cut > 0.05;
        for (const [id, sol] of soldiers) {
            const p = poses.get(id);
            const a = s.agents.find(b => b.id === id);
            let visible = p !== undefined && a !== undefined;
            // 剖开时，剖口里地面层的人先藏起来
            if (visible && p && cutting && p.level === 0 && rig.viewLevel < 0) {
                visible = Math.hypot(p.x - rig.focus.x, p.z - rig.focus.z) > rig.cutRadius;
            }
            sol.root.visible = visible;
            if (!p || !a) continue;
            sol.setWeapon(a.weapon);
            sol.update(dt, p, time);
        }

        // 炸弹
        const b = s.bomb;
        if (b.state === "dropped" || b.state === "planted" || b.state === "defused") {
            fx.setBomb(
                new THREE.Vector3(b.x, b.y, b.z),
                b.state === "planted",
                b.state === "planted" ? b.left : 0,
                time
            );
            if (b.state === "planted" && time >= nextBeep) {
                sound.beep(where(b));
                nextBeep = time + Math.max(0.12, (b.left / rules.bombSeconds) * 1.1);
            }
        } else fx.setBomb(null, false, 0, time);

        // 你的队员：指令路线、脚步、中弹
        const me = s.agents.find(a => a.id === myId);
        const order = net.order;
        if (order && me?.alive) {
            if (time - lastPath > 0.4) {
                lastPath = time;
                const path = order.arrived || order.path.length < 2 ? null : order.path.map(vec);
                fx.setOrder(vec(order), path, sideColor(myTeam));
            }
        } else fx.setOrder(null, null, 0xffffff);
        const followedPose = poses.get(followId());
        if (followedPose && followedPose.alive && followedPose.speed > 2 && time > nextStep) {
            sound.step(where(followedPose));
            nextStep = time + 1.5 / Math.max(2, followedPose.speed);
        }
        if (me) {
            if (me.alive && me.hp < lastHp) {
                ui.hit((lastHp - me.hp) / 100);
                sound.hurt();
            }
            lastHp = me.alive ? me.hp : 100;
        }

        // 飞行中的子弹：画面比最新快照晚 (1 - alpha) 个快照间隔，沿飞行方向往回退
        fx.bullets(
            s.bullets.map(bl => ({ ...bl, heavy: bl.weapon === "sniper", color: sideColor(bl.team) })),
            (1 - alpha) * net.gap,
            bl =>
                rig.cut > 0.05
                && rig.viewLevel < 0
                && levelOf(bl.y) === 0
                && Math.hypot(bl.x - rig.focus.x, bl.z - rig.focus.z) < rig.cutRadius
        );
        fx.update(dt, time);
        // 反应堆的光一明一暗（WebGPU 下材质换成了节点材质，按属性名改）
        const pulse = 1.8 + Math.sin(time * 2.2) * 0.5;
        for (const r of world.reactor) {
            for (const m of [r.material].flat()) if ("emissiveIntensity" in m) m.emissiveIntensity = pulse;
        }

        // 界面：每秒 10 次
        if (time - lastHud > 0.1) {
            lastHud = time;
            ui.top(s, myTeam, myId, watching, sideColorCss);
            const plan = net.plan;
            let orderText = "自主行动：执行队伍计划";
            if (!me?.alive) orderText = "已阵亡 · 等待下一回合";
            else if (net.thinking) orderText = "<b>思考中…</b>";
            else if (plan) orderText = planHtml(plan, esc);
            if (me?.alive && me.action) orderText = me.action === "plant" ? "<b>正在下包…</b>" : "<b>正在拆包…</b>";
            const reply = said.get(myId);
            if (me?.alive && reply && reply.until > time)
                orderText = `<span>${orderText}<span class="said">“${esc(reply.text)}”</span></span>`;
            ui.me(me, orderText, plan !== null && (me?.alive ?? false), sideColorCss(myTeam));
            bar.update({
                side: s.attackTeam === myTeam ? "attack" : "defend",
                phase: s.phase,
                alive: me?.alive ?? false,
                bomb: me?.bomb ?? false,
                thinking: net.thinking
            });
            ui.buy(s, me?.alive ? me : undefined, net.touched, s.attackTeam !== myTeam, net.carried);
            const watchedName = watching ? nameOf(watching) : "";
            ui.camera(
                watching ? `已阵亡 · 正在观看 <b>${watchedName}</b> · 点击顶部头像切换`
                : rig.free ? "自由镜头 · <kbd>空格</kbd> 返回队员 · <kbd>Tab</kbd> 切换楼层"
                : ""
            );
            const ghosts = [];
            for (const [id, g] of lastSeen) {
                if (!g.visible && time - g.at < 4) {
                    ghosts.push({ x: g.x, z: g.z, level: g.level, color: sideColorCss(teamOf(id)), age: time - g.at });
                }
            }
            const fovY = THREE.MathUtils.degToRad(rig.camera.fov);
            const viewH = (2 * rig.distance * Math.tan(fovY / 2)) / Math.sin(rig.pitch);
            minimap.draw({
                level: rig.viewLevel,
                vis: vision.canvas(rig.viewLevel),
                snapshot: s,
                levelOf,
                me: myId,
                watching,
                colorOf: agentColorCss,
                ghosts,
                bomb: "x" in b ? { x: b.x, z: b.z, level: levelOf(b.y) } : null,
                view: { x: rig.focus.x, z: rig.focus.z, w: viewH * rig.camera.aspect * Math.sin(rig.pitch), h: viewH },
                order: order ? { x: order.x, z: order.z, level: levelOf(order.y) } : null,
                marks: marks.map(m => ({ ...m, age: time - m.at })),
                draft: draft?.map(p => ({ x: p.x, z: p.z, level: levelOf(p.y) })) ?? null,
                time
            });
            marks = marks.filter(m => time - m.at < markSeconds);
        }

        // 头顶名字：本方活着的人
        const tags = [];
        const v = new THREE.Vector3();
        for (const a of s.agents) {
            if (a.team !== myTeam || !a.alive) continue;
            const sol = soldiers.get(a.id);
            const p = poses.get(a.id);
            if (!sol?.root.visible || !p) continue;
            v.set(p.x, p.y + 2.15, p.z).project(rig.camera);
            if (v.z > 1) continue;
            const note =
                a.id === myId && net.thinking ? "思考中"
                : a.action === "plant" ? "下包中"
                : a.action === "defuse" ? "拆包中"
                : a.bomb ? "持包"
                : "";
            const bubble = said.get(a.id);
            tags.push({
                id: a.id,
                said: bubble && bubble.until > time ? bubble.text : "",
                name: a.id === myId ? `${a.name} · 你` : a.name,
                x: ((v.x + 1) / 2) * innerWidth,
                y: ((1 - v.y) / 2) * innerHeight,
                color: sideColorCss(a.team),
                me: a.id === myId,
                note
            });
        }
        ui.tagsUpdate(tags);

        view.render(quality === "high");

        // 帧率；高画质下持续卡就问一句要不要换省电
        fpsFrames++;
        fpsTime += dt;
        if (fpsTime >= 1) {
            const fps = fpsFrames / fpsTime;
            el("fps").textContent = `${Math.round(fps)} fps`;
            slowSeconds = quality === "high" && fps < 38 ? slowSeconds + 1 : 0;
            if (slowSeconds >= 6 && !askedLow) {
                askedLow = true;
                ui.ask("画面卡顿，是否切换到省电画质？", "切换", () => setQuality("low"));
            }
            fpsFrames = 0;
            fpsTime = 0;
        }
        raf = requestAnimationFrame(frame);
    };

    loadText("准备对局…");
    // 第一帧把所有材质编译好再撤掉加载页，免得开局卡一下
    // 最多等 3 秒：个别环境（比如关了垂直同步的无头浏览器）里 WebGPU 的预编译不返回，不能因此卡在加载页
    await Promise.race([view.compile(), new Promise(resolve => setTimeout(resolve, 3000))]);
    if (stopped()) return;
    el("loading").classList.add("done");
    raf = requestAnimationFrame(t => {
        last = t;
        frame(t);
    });
    // 调试和自动化验证用
    Object.assign(window, { pc: { net, rig, view, backend: view.backend } });
}
