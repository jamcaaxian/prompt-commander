import { describe, expect, it } from "vitest";
import { cellKind, Grid, levelAt, mergeCells, researchFacility, slopeHeight, validateMap, walkableMesh } from "../src";

const map = researchFacility;
const grid = new Grid(map);

describe("地下研究所", () => {
    it("点位都在能走的地方，所有地方都连得上", () => {
        expect(validateMap(grid)).toEqual([]);
    });

    it("画错的地图能查出来", () => {
        const broken = {
            ...map,
            spots: [...map.spots, { id: "wall", name: "墙里", level: 0, at: [30, 70] as const }],
            areas: [...map.areas, { id: "island", level: -1, name: "孤岛", rect: [2, 60, 10, 70] as const }]
        };
        const problems = validateMap(new Grid(broken));
        expect(problems).toContain("导航点 wall (30, 70) 不在能走的地方");
        expect(problems.some(p => p.includes("走不到"))).toBe(true);
    });

    it("A 点在地面层，B 点在地下层", () => {
        expect(map.sites.find(s => s.id === "A")?.level).toBe(0);
        expect(map.sites.find(s => s.id === "B")?.level).toBe(-1);
    });

    it("报点：区域名、楼梯名，重叠时报小的那块", () => {
        expect(grid.callout(0, [12, 70])).toBe("A大道");
        expect(grid.callout(0, [72, 48])).toBe("中庭楼梯");
        expect(grid.callout(-1, [72, 48])).toBe("中庭楼梯");
        // A小道和储罐区重叠的地方算 A小道（小的那块）
        expect(grid.callout(0, [38, 30])).toBe("A小道");
        expect(grid.callout(-1, [90, 60])).toBe("B通道");
        expect(grid.callout(0, [90, 60])).toBeNull();
    });

    it("视线：墙和高掩体挡住，矮掩体不挡但算躲在后面", () => {
        // 管廊里看不到 A大道（中间隔着墙）
        expect(grid.sight(0, [46, 70], [12, 70]).clear).toBe(false);
        // A大道中段的集装箱挡住从南头一眼望到出口的长视线，近处还是看得见
        expect(grid.sight(0, [12, 90], [12, 46]).clear).toBe(false);
        expect(grid.sight(0, [12, 90], [12, 76])).toEqual({ clear: true, behindLowCover: false });
        // 储罐挡视线
        expect(grid.sight(0, [16, 12], [16, 32]).clear).toBe(false);
        // 从 A大道出口往南看，人躲在出口南边的矮箱子后面
        expect(grid.sight(0, [15, 42], [15.5, 54.5])).toEqual({ clear: true, behindLowCover: true });
    });

    it("斜面两头的高度接上上下两层", () => {
        const stairs = map.links.find(l => l.id === "atrium-stairs");
        if (!stairs) throw new Error("缺少中庭楼梯");
        expect(slopeHeight(map, stairs, [68, 48])).toBe(0);
        expect(slopeHeight(map, stairs, [78, 48])).toBe(-6);
        expect(slopeHeight(map, stairs, [73, 48])).toBe(-3);
        expect(levelAt(map, -2.9)).toBe(0);
        expect(levelAt(map, -3.1)).toBe(-1);
    });

    it("地面网格：合并后的矩形正好盖住所有地面格子，斜面单独成块", () => {
        for (const level of map.levels) {
            const area = mergeCells(grid, level.id).reduce((sum, [x0, y0, x1, y1]) => sum + (x1 - x0) * (y1 - y0), 0);
            const floor = grid.layer(level.id).filter(k => k === cellKind.floor).length * 0.25 * 0.25;
            expect(area).toBeCloseTo(floor, 6);
        }
        const mesh = walkableMesh(grid);
        expect(mesh.indices.length % 3).toBe(0);
        expect(Math.max(...mesh.indices)).toBe(mesh.positions.length / 3 - 1);
        // 每个三角形的法线都朝上（导航网格只认朝上的面）
        for (let t = 0; t < mesh.indices.length; t += 3) {
            const [a, b, c] = [0, 1, 2].map(k => (mesh.indices[t + k] ?? 0) * 3);
            const p = (i: number | undefined, d: number) => mesh.positions[(i ?? 0) + d] ?? 0;
            const ux = p(b, 0) - p(a, 0),
                uz = p(b, 2) - p(a, 2),
                vx = p(c, 0) - p(a, 0),
                vz = p(c, 2) - p(a, 2);
            expect(uz * vx - ux * vz).toBeGreaterThan(0);
        }
    });
});
