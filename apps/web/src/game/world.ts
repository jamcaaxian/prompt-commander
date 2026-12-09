// 从地图数据和栅格生成整张图的几何：地面、墙体、楼梯坡道、栏杆、掩体、包点地标和灯。
// 墙不是手摆的：栅格里实心的格子合并成矩形当屋顶，实心和空地的分界线拉成墙面。
import {
    cellKind,
    cellSize,
    levelHeight,
    railsOf,
    slopeOf,
    type Cover,
    type GameMap,
    type Grid,
    type Link,
    type Rect
} from "@pc/maps";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { patch, patchLine, type Patch } from "./shading";
import * as tex from "./textures";
import type { Vision } from "./vision";

/** 一层的墙从多低开始：地面层的墙一直伸到地下层墙顶，楼梯井的井壁才是连着的。 */
const wallBottom = (map: GameMap, level: number) => {
    const lower = map.levels.filter(l => l.height < levelHeight(map, level));
    const below = lower.reduce((h, l) => Math.max(h, l.height + map.wallHeight), -Infinity);
    return Number.isFinite(below) ? below : levelHeight(map, level) - 0.3;
};

class Builder {
    positions: number[] = [];
    normals: number[] = [];
    uvs: number[] = [];
    colors: number[] = [];

    quad(p: number[][], n: number[], uv: number[][], shade: number[] = [1, 1, 1, 1]) {
        const order = [0, 1, 2, 0, 2, 3];
        for (const k of order) {
            const v = p[k],
                t = uv[k],
                c = shade[k];
            if (!v || !t || c === undefined) continue;
            this.positions.push(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0);
            this.normals.push(n[0] ?? 0, n[1] ?? 0, n[2] ?? 0);
            this.uvs.push(t[0] ?? 0, t[1] ?? 0);
            this.colors.push(c, c, c);
        }
    }

    geometry(): THREE.BufferGeometry {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
        g.setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3));
        g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uvs, 2));
        g.setAttribute("color", new THREE.Float32BufferAttribute(this.colors, 3));
        g.computeBoundingSphere();
        return g;
    }
}

/** 栅格里满足条件的格子贪心合并成矩形（米）。 */
function merge(grid: Grid, level: number, keep: (k: number) => boolean): Rect[] {
    const layer = grid.layer(level);
    const { columns, rows } = grid;
    const used = new Uint8Array(columns * rows);
    const free = (i: number, j: number) => keep(layer[j * columns + i] ?? 0) && used[j * columns + i] === 0;
    const rects: Rect[] = [];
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

export type World = {
    group: THREE.Group;
    /** 每层的东西分开放，剖开时要找地面层的掩体和墙 */
    levels: Map<number, THREE.Group>;
    lights: THREE.PointLight[];
    /** 反应堆的发光环，动画用 */
    reactor: THREE.Mesh[];
};

export function buildWorld(map: GameMap, grid: Grid, vision: Vision): World {
    const group = new THREE.Group();
    const levels = new Map<number, THREE.Group>();
    const top = Math.max(...map.levels.map(l => l.id));
    const textures = {
        concrete: tex.concrete(),
        tiles: tex.tiles(),
        wall: tex.wall(),
        roof: tex.roof(),
        corrugated: tex.corrugated()
    };
    const reactor: THREE.Mesh[] = [];

    for (const level of map.levels) {
        const g = new THREE.Group();
        g.name = level.name;
        levels.set(level.id, g);
        group.add(g);
        const h = level.height;
        const upper = level.id === top && map.levels.length > 1;
        const p: Patch = { level: vision.textures(level.id), upper };

        // 地面
        const floor = new Builder();
        const tile = upper ? 8 : 4;
        for (const [x0, z0, x1, z1] of merge(grid, level.id, k => k !== cellKind.solid && k !== cellKind.slope)) {
            floor.quad(
                [
                    [x0, h, z0],
                    [x0, h, z1],
                    [x1, h, z1],
                    [x1, h, z0]
                ],
                [0, 1, 0],
                [
                    [x0 / tile, z0 / tile],
                    [x0 / tile, z1 / tile],
                    [x1 / tile, z1 / tile],
                    [x1 / tile, z0 / tile]
                ]
            );
        }
        const floorMat = patch(
            new THREE.MeshStandardMaterial({
                map: upper ? textures.concrete : textures.tiles,
                roughness: upper ? 0.78 : 0.55,
                metalness: upper ? 0.04 : 0.1,
                color: upper ? 0xffffff : 0xe6ecf5
            }),
            { ...p, ao: true }
        );
        const floorMesh = new THREE.Mesh(floor.geometry(), floorMat);
        floorMesh.receiveShadow = true;
        floorMesh.userData.floor = level.id;
        g.add(floorMesh);

        // 屋顶：实心格子合并的矩形
        const wallTop = h + map.wallHeight;
        const bottom = wallBottom(map, level.id);
        const roof = new Builder();
        for (const [x0, z0, x1, z1] of merge(grid, level.id, k => k === cellKind.solid)) {
            roof.quad(
                [
                    [x0, wallTop, z0],
                    [x0, wallTop, z1],
                    [x1, wallTop, z1],
                    [x1, wallTop, z0]
                ],
                [0, 1, 0],
                [
                    [x0 / 4, z0 / 4],
                    [x0 / 4, z1 / 4],
                    [x1 / 4, z1 / 4],
                    [x1 / 4, z0 / 4]
                ]
            );
        }
        const roofMesh = new THREE.Mesh(
            roof.geometry(),
            patch(
                new THREE.MeshStandardMaterial({
                    map: textures.roof,
                    color: 0x8c919a,
                    roughness: 0.9,
                    metalness: 0.02
                }),
                { ...p, always: true }
            )
        );
        roofMesh.castShadow = true;
        roofMesh.receiveShadow = true;
        g.add(roofMesh);

        // 墙面和墙顶的描边：沿实心和空地的分界线
        const sides = new Builder();
        const edges: number[] = [];
        const layer = grid.layer(level.id);
        const { columns, rows } = grid;
        const solid = (i: number, j: number) =>
            i >= 0 && j >= 0 && i < columns && j < rows && layer[j * columns + i] === cellKind.solid;
        const span = wallTop - bottom;
        // 墙面贴图按 4 米平铺；底下暗一点
        const shade = [0.55, 1, 1, 0.55];
        const wallFace = (a: [number, number], b: [number, number], n: [number, number]) => {
            const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
            const u0 = (a[0] + a[1]) / 4,
                u1 = u0 + len / 4;
            sides.quad(
                [
                    [a[0], bottom, a[1]],
                    [a[0], wallTop, a[1]],
                    [b[0], wallTop, b[1]],
                    [b[0], bottom, b[1]]
                ],
                [n[0], 0, n[1]],
                [
                    [u0, 0],
                    [u0, span / 3.6],
                    [u1, span / 3.6],
                    [u1, 0]
                ],
                shade
            );
            edges.push(a[0], wallTop + 0.01, a[1], b[0], wallTop + 0.01, b[1]);
        };
        const cs = cellSize;
        for (let j = 0; j <= rows; j++) {
            // 北面（法线 -z）：这一格实心、上一格不是
            let run = -1;
            for (let i = 0; i <= columns; i++) {
                const on = i < columns && solid(i, j) && !solid(i, j - 1);
                if (on && run < 0) run = i;
                if (!on && run >= 0) {
                    wallFace([run * cs, j * cs], [i * cs, j * cs], [0, -1]);
                    run = -1;
                }
            }
            // 南面（法线 +z）：这一格实心、下一格不是；从东往西拉，保证正面朝外
            run = -1;
            for (let i = columns; i >= -1; i--) {
                const on = i >= 0 && i < columns && solid(i, j) && !solid(i, j + 1);
                if (on && run < 0) run = i + 1;
                if (!on && run >= 0) {
                    wallFace([run * cs, (j + 1) * cs], [(i + 1) * cs, (j + 1) * cs], [0, 1]);
                    run = -1;
                }
            }
        }
        for (let i = 0; i <= columns; i++) {
            // 西面（法线 -x）：从南往北拉
            let run = -1;
            for (let j = rows; j >= -1; j--) {
                const on = j >= 0 && j < rows && solid(i, j) && !solid(i - 1, j);
                if (on && run < 0) run = j + 1;
                if (!on && run >= 0) {
                    wallFace([i * cs, run * cs], [i * cs, (j + 1) * cs], [-1, 0]);
                    run = -1;
                }
            }
            // 东面（法线 +x）：从北往南拉
            run = -1;
            for (let j = 0; j <= rows; j++) {
                const on = j < rows && solid(i, j) && !solid(i + 1, j);
                if (on && run < 0) run = j;
                if (!on && run >= 0) {
                    wallFace([(i + 1) * cs, run * cs], [(i + 1) * cs, j * cs], [1, 0]);
                    run = -1;
                }
            }
        }
        const sideMesh = new THREE.Mesh(
            sides.geometry(),
            patch(
                new THREE.MeshStandardMaterial({
                    map: textures.wall,
                    roughness: 0.82,
                    metalness: 0.02,
                    vertexColors: true
                }),
                p
            )
        );
        sideMesh.castShadow = true;
        sideMesh.receiveShadow = true;
        g.add(sideMesh);
        const edgeGeo = new THREE.BufferGeometry();
        edgeGeo.setAttribute("position", new THREE.Float32BufferAttribute(edges, 3));
        const edgeMat = new THREE.LineBasicMaterial({ color: 0xa3acbb, transparent: true, opacity: 0.32 });
        const edgeLines = new THREE.LineSegments(edgeGeo, upper ? patchLine(edgeMat) : edgeMat);
        edgeLines.userData.edges = true;
        g.add(edgeLines);

        // 掩体
        for (const cover of map.cover.filter(c => c.level === level.id))
            g.add(coverMesh(cover, h, p, textures, reactor));

        // 包点地标
        for (const site of map.sites.filter(s => s.level === level.id)) {
            const [x0, z0, x1, z1] = site.rect;
            const decal = new THREE.Mesh(
                new THREE.PlaneGeometry(x1 - x0, z1 - z0),
                patch(
                    new THREE.MeshStandardMaterial({
                        map: tex.siteDecal(site.id, x1 - x0, z1 - z0),
                        transparent: true,
                        depthWrite: false,
                        roughness: 0.9,
                        polygonOffset: true,
                        polygonOffsetFactor: -2
                    }),
                    p
                )
            );
            decal.rotation.x = -Math.PI / 2;
            decal.position.set((x0 + x1) / 2, h + 0.02, (z0 + z1) / 2);
            decal.receiveShadow = true;
            g.add(decal);
        }
    }

    // 楼梯和坡道：两层都算，不参与剖开
    for (const link of map.links) {
        const p: Patch = { level: vision.textures(link.upper), other: vision.textures(link.lower) };
        group.add(linkMesh(map, link, p, textures));
    }

    // 灯：地面层冷白，A点暖一点；地下层靠灯和反应堆照亮（地面挡住了月光）
    const lamps: [number, number, number, number, number, number][] = [
        [22, 7, 24, 0xffe2c4, 70, 34],
        [55, 7, 48, 0xd6e3ff, 55, 30],
        [58, 7, 93, 0xd6e3ff, 55, 30],
        [12, 6, 66, 0xd6e3ff, 35, 26],
        [60, 6, 10, 0xd6e3ff, 35, 24],
        [84, -2.5, 31, 0x8fe3ff, 70, 34],
        [76, -2.6, 45, 0xd6e3ff, 45, 22],
        [91, -2.6, 50, 0xd6e3ff, 50, 26],
        [72, -2.6, 9, 0xd6e3ff, 40, 20]
    ];
    const lights = lamps.map(([x, y, z, c, i, d]) => {
        const l = new THREE.PointLight(c, i, d, 1.6);
        l.position.set(x, y, z);
        group.add(l);
        return l;
    });
    return { group, levels, lights, reactor };
}

type Textures = Record<"concrete" | "tiles" | "wall" | "roof" | "corrugated", THREE.Texture>;

/** 沿楼梯坡道斜面的一块：顶面跟着斜面高度走（加 topOffset），底面要么平放在下层、要么也跟着斜面。 */
function sloped(map: GameMap, link: Link, rect: Rect, topOffset: number, bottomOffset: number | null) {
    const [x0, z0, x1, z1] = rect;
    const s = slopeOf(link);
    const topH = levelHeight(map, link.upper),
        lowH = levelHeight(map, link.lower);
    const heightAt = (along: number) => {
        const f = Math.min(1, Math.max(0, (along - s.top) / (s.bottom - s.top)));
        return topH + (lowH - topH) * f;
    };
    const geo = new THREE.BoxGeometry(x1 - x0, 1, z1 - z0);
    geo.translate((x0 + x1) / 2, 0.5, (z0 + z1) / 2);
    const pos = geo.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
        const along = s.axis === "x" ? pos.getX(i) : pos.getZ(i);
        const h = heightAt(along);
        pos.setY(
            i,
            pos.getY(i) > 0.5 ? h + topOffset
            : bottomOffset === null ? lowH - 0.3
            : h + bottomOffset
        );
    }
    geo.computeVertexNormals();
    return geo;
}

function linkMesh(map: GameMap, link: Link, p: Patch, t: Textures): THREE.Group {
    const g = new THREE.Group();
    const s = slopeOf(link);
    const [x0, z0, x1, z1] = s.rect;
    const topH = levelHeight(map, link.upper),
        lowH = levelHeight(map, link.lower);
    let body: THREE.BufferGeometry;
    if (link.kind === "stairs") {
        const n = 24;
        const parts: THREE.BufferGeometry[] = [];
        for (let k = 0; k < n; k++) {
            const a = s.top + ((s.bottom - s.top) * k) / n,
                b = s.top + ((s.bottom - s.top) * (k + 1)) / n;
            // 每一级的台面在斜面中点的高度上，人的脚和台阶最多差半级
            const stepTop = topH + ((lowH - topH) * (k + 0.5)) / n;
            const lo = Math.min(a, b),
                hi = Math.max(a, b);
            const [bx0, bz0, bx1, bz1] = s.axis === "x" ? [lo, z0, hi, z1] : [x0, lo, x1, hi];
            const geo = new THREE.BoxGeometry(bx1 - bx0, stepTop - (lowH - 0.3), bz1 - bz0);
            geo.translate((bx0 + bx1) / 2, (stepTop + lowH - 0.3) / 2, (bz0 + bz1) / 2);
            parts.push(geo);
        }
        body = mergeGeometries(parts) ?? new THREE.BufferGeometry();
    } else body = sloped(map, link, s.rect, 0, null);
    const stairs = new THREE.Mesh(
        body,
        patch(new THREE.MeshStandardMaterial({ map: t.concrete, color: 0xc9ced8, roughness: 0.8 }), p)
    );
    stairs.castShadow = stairs.receiveShadow = true;
    g.add(stairs);

    for (const rail of railsOf(link)) {
        const wall = new THREE.Mesh(
            sloped(map, link, rail, 1.0, null),
            patch(new THREE.MeshStandardMaterial({ color: 0x353a42, roughness: 0.55, metalness: 0.35 }), p)
        );
        wall.castShadow = wall.receiveShadow = true;
        g.add(wall);
        const cap = new THREE.Mesh(
            sloped(map, link, rail, 1.06, 1.0),
            patch(
                new THREE.MeshStandardMaterial({
                    color: 0xb8902e,
                    roughness: 0.5,
                    metalness: 0.3,
                    emissive: 0x3a2a00,
                    emissiveIntensity: 0.4
                }),
                p
            )
        );
        g.add(cap);
    }
    return g;
}

function coverMesh(c: Cover, h: number, p: Patch, t: Textures, reactor: THREE.Mesh[]): THREE.Object3D {
    const g = new THREE.Group();
    const add = (geo: THREE.BufferGeometry, mat: THREE.MeshStandardMaterial, x = 0, y = 0, z = 0) => {
        const m = new THREE.Mesh(geo, patch(mat, p));
        m.position.set(x, y, z);
        m.castShadow = m.receiveShadow = true;
        g.add(m);
        return m;
    };
    const [cx, cz] = c.center;
    g.position.set(cx, h, cz);
    const outline = (geo: THREE.BufferGeometry, y: number, color = 0x9aa3b2, opacity = 0.25, x = 0, z = 0) => {
        const lineMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity });
        const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), p.upper ? patchLine(lineMat) : lineMat);
        e.position.set(x, y, z);
        g.add(e);
    };

    if (c.shape === "round") {
        const r = c.radius;
        if (c.kind === "reactor") {
            add(
                new THREE.CylinderGeometry(r, r * 1.05, c.height, 48),
                new THREE.MeshStandardMaterial({ color: 0x3a4452, roughness: 0.42, metalness: 0.6 }),
                0,
                c.height / 2
            );
            for (let k = 0; k < 3; k++) {
                const ring = add(
                    new THREE.TorusGeometry(r + 0.06, 0.07, 8, 64),
                    new THREE.MeshStandardMaterial({
                        color: 0x0b2a33,
                        emissive: 0x5fe0ff,
                        emissiveIntensity: 2.4,
                        roughness: 0.4
                    }),
                    0,
                    1.1 + k * 1.5
                );
                ring.rotation.x = Math.PI / 2;
                reactor.push(ring);
            }
            const cap = add(
                new THREE.CylinderGeometry(r * 0.55, r * 0.62, 0.6, 40),
                new THREE.MeshStandardMaterial({ color: 0x2a313b, roughness: 0.5, metalness: 0.6 }),
                0,
                c.height + 0.3
            );
            cap.castShadow = false;
            const core = add(
                new THREE.TorusGeometry(r * 0.38, 0.09, 8, 48),
                new THREE.MeshStandardMaterial({
                    color: 0x0b2a33,
                    emissive: 0x5fe0ff,
                    emissiveIntensity: 2.4,
                    roughness: 0.4
                }),
                0,
                c.height + 0.62
            );
            core.rotation.x = Math.PI / 2;
            reactor.push(core);
            return g;
        }
        // 储罐
        const mat = new THREE.MeshStandardMaterial({ color: 0x5d6572, roughness: 0.38, metalness: 0.65 });
        add(new THREE.CylinderGeometry(r, r, c.height, 48), mat, 0, c.height / 2);
        const dome = add(
            new THREE.SphereGeometry(r, 48, 12, 0, Math.PI * 2, 0, Math.PI / 2),
            new THREE.MeshStandardMaterial({ color: 0x6b7482, roughness: 0.35, metalness: 0.65 }),
            0,
            c.height
        );
        dome.scale.y = 0.25;
        for (const y of [0.6, c.height - 0.5]) {
            const band = add(
                new THREE.TorusGeometry(r + 0.04, 0.06, 6, 64),
                new THREE.MeshStandardMaterial({ color: 0x2a2e35, roughness: 0.5, metalness: 0.6 }),
                0,
                y
            );
            band.rotation.x = Math.PI / 2;
        }
        return g;
    }

    const [w, d] = c.size;
    const hh = c.height;
    switch (c.kind) {
        case "container": {
            const colors = [0x6a3c33, 0x34506a, 0x46553d];
            const color = colors[Math.abs(Math.round(cx + cz)) % colors.length] ?? 0x6a3c33;
            const tx = t.corrugated.clone();
            tx.repeat.set(Math.max(w, d) / 2, 1);
            tx.needsUpdate = true;
            const geo = new THREE.BoxGeometry(w, hh, d);
            add(geo, new THREE.MeshStandardMaterial({ color, map: tx, roughness: 0.6, metalness: 0.35 }), 0, hh / 2);
            outline(geo, hh / 2);
            break;
        }
        case "truck": {
            const long = w >= d;
            const L = long ? w : d,
                W = long ? d : w;
            const box = (l: number, ww: number, hgt: number, off: number, y: number, color: number) => {
                const geo = long ? new THREE.BoxGeometry(l, hgt, ww) : new THREE.BoxGeometry(ww, hgt, l);
                add(
                    geo,
                    new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.3 }),
                    long ? off : 0,
                    y,
                    long ? 0 : off
                );
                outline(geo, y, 0x9aa3b2, 0.25, long ? off : 0, long ? 0 : off);
            };
            box(L * 0.68, W, hh - 0.3, -L * 0.16, 0.3 + (hh - 0.3) / 2, 0xb9bec7);
            box(L * 0.26, W * 0.94, hh * 0.72, L * 0.37, 0.3 + (hh * 0.72) / 2, 0x3b4452);
            break;
        }
        case "vent": {
            const geo = new THREE.BoxGeometry(w, hh, d);
            add(geo, new THREE.MeshStandardMaterial({ color: 0x4a515c, roughness: 0.45, metalness: 0.55 }), 0, hh / 2);
            outline(geo, hh / 2);
            const fan = add(
                new THREE.CylinderGeometry(Math.min(w, d) * 0.36, Math.min(w, d) * 0.36, 0.1, 32),
                new THREE.MeshStandardMaterial({ color: 0x15181c, roughness: 0.6 }),
                0,
                hh + 0.02
            );
            fan.userData.fan = true;
            break;
        }
        case "console": {
            const geo = new THREE.BoxGeometry(w, hh, d);
            add(geo, new THREE.MeshStandardMaterial({ color: 0x2f3742, roughness: 0.45, metalness: 0.4 }), 0, hh / 2);
            outline(geo, hh / 2);
            const screen = add(
                new THREE.BoxGeometry(w * 0.86, 0.03, d * 0.5),
                new THREE.MeshStandardMaterial({
                    color: 0x0a1822,
                    emissive: 0x58b8ff,
                    emissiveIntensity: 1.1,
                    roughness: 0.3
                }),
                0,
                hh + 0.02
            );
            screen.castShadow = false;
            break;
        }
        case "pillar": {
            const geo = new THREE.BoxGeometry(w, hh, d);
            const tx = t.wall.clone();
            tx.repeat.set(w / 4, hh / 3.6);
            tx.needsUpdate = true;
            add(geo, new THREE.MeshStandardMaterial({ map: tx, roughness: 0.85 }), 0, hh / 2);
            outline(geo, hh / 2);
            break;
        }
        case "barrels": {
            const r = Math.min(w, d) / 4.4;
            const mat = new THREE.MeshStandardMaterial({ color: 0x8a7434, roughness: 0.5, metalness: 0.4 });
            for (const [ox, oz] of [
                [-1, -1],
                [1, -1],
                [-1, 1],
                [1, 1]
            ] as const) {
                add(new THREE.CylinderGeometry(r, r, hh, 20), mat, (ox * w) / 4, hh / 2, (oz * d) / 4);
            }
            break;
        }
        default: {
            // 板条箱
            const geo = new THREE.BoxGeometry(w, hh, d);
            add(geo, new THREE.MeshStandardMaterial({ color: 0x545a47, roughness: 0.75, metalness: 0.05 }), 0, hh / 2);
            outline(geo, hh / 2, 0xc8d0b0, 0.3);
        }
    }
    return g;
}
