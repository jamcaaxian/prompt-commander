import { rectCenter, researchFacility, type SiteId } from "@pc/maps";
import { describe, expect, it } from "vitest";
import { createMover, flatDistance, loadNav, pathLength, type Vec3 } from "../src";

const map = researchFacility;
const nav = await loadNav(map);

const spawn = (side: "attack" | "defend") => {
    const s = map.spawns.find(x => x.side === side);
    if (!s) throw new Error(`缺少 ${side} 出生点`);
    return nav.at(s.level, rectCenter(s.rect));
};
const plant = (id: SiteId) => {
    const site = map.sites.find(s => s.id === id);
    const p = site?.plants[0];
    if (!site || !p) throw new Error(`缺少 ${id} 包点`);
    return nav.at(site.level, p);
};

const lowest = (path: Vec3[] | null) => (path ? Math.min(...path.map(p => p.y)) : null);
const length = (from: Vec3, to: Vec3) => pathLength(nav.path(from, to) ?? []);

describe("导航网格", () => {
    it("同一张地图只烘焙一次", async () => {
        expect(await loadNav(map)).toBe(nav);
    });

    it("所有导航点、站位、下包位置都在网格上", () => {
        const points: [string, Vec3][] = [
            ...map.spots.map(s => [`导航点 ${s.id}`, nav.at(s.level, s.at)] as [string, Vec3]),
            ...map.holds.map(h => [`站位 ${h.id}`, nav.at(h.level, h.at)] as [string, Vec3]),
            ...map.sites.flatMap(s => s.plants.map(p => [`${s.id} 下包位置`, nav.at(s.level, p)] as [string, Vec3]))
        ];
        const off = points.filter(([, p]) => {
            const snapped = nav.snap(p);
            return !snapped || flatDistance(p, snapped) >= 0.5;
        });
        expect(off.map(([name]) => name)).toEqual([]);
    });

    it("双方出生点都能走到两个包点，去 B 要下到地下层", () => {
        for (const side of ["attack", "defend"] as const) {
            expect(lowest(nav.path(spawn(side), plant("A")))).toBeGreaterThan(-0.5);
            expect(lowest(nav.path(spawn(side), plant("B")))).toBeLessThan(-5);
        }
    });

    it("路程和布局原型对得上", () => {
        // 原型里按折线量：进攻方到 A 点 70–100 米，防守方到 A 点（包区最里面的下包位置）30–50 米
        expect(length(spawn("attack"), plant("A"))).toBeGreaterThan(70);
        expect(length(spawn("attack"), plant("A"))).toBeLessThan(100);
        expect(length(spawn("defend"), plant("A"))).toBeGreaterThan(30);
        expect(length(spawn("defend"), plant("A"))).toBeLessThan(50);
    });

    it("走不通的地方返回 null", () => {
        // 管廊和 A大道之间是实心的
        expect(nav.path(spawn("attack"), { x: 30, y: 0, z: 70 })).toBeNull();
    });

    it("群体移动：五个人从进攻方出生点一起走到 B 点，不卡住", () => {
        const mover = createMover(nav, 10);
        try {
            const start = spawn("attack");
            const target = plant("B");
            const agents = [-6, -3, 0, 3, 6].map(dx => {
                const p = nav.snap({ ...start, x: start.x + dx });
                if (!p) throw new Error("出生点不在网格上");
                const agent = mover.add(p, 4.5);
                agent.requestMoveTarget(target);
                return agent;
            });
            let t = 0;
            const arrived = () => agents.every(a => flatDistance(a.position(), target) < 3);
            while (t < 60 && !arrived()) {
                mover.crowd.update(1 / 30);
                t += 1 / 30;
            }
            expect(arrived()).toBe(true);
            // 最短路走坡道约 90 米，4.5 米/秒加上避让和拐弯，40 秒内应该到
            expect(t).toBeLessThan(40);
        } finally {
            mover.destroy();
        }
    });
});
