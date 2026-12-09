import type { Cover, GameMap } from "./types";

// 第一张图「地下研究所」（暂名）：地面层放 A 点，地下层放 B 点，进攻方三条路。
// 布局 2026-12-08 定稿，俯视原型见 https://claude.ai/artifact/YBMavkSXtiexnH8jDH3uhG
// 防守方在北（控制楼），进攻方在南（货场）。

const surface = 0;
const underground = -1;

const box = (
    level: number,
    kind: Cover["kind"],
    height: number,
    x: number,
    y: number,
    w: number,
    h: number
): Cover => ({ level, kind, height, shape: "box", center: [x, y], size: [w, h] });
const round = (level: number, kind: Cover["kind"], height: number, x: number, y: number, radius: number): Cover => ({
    level,
    kind,
    height,
    shape: "round",
    center: [x, y],
    radius
});

export const researchFacility: GameMap = {
    id: "research-facility",
    name: "地下研究所",
    size: [108, 104],
    wallHeight: 4,
    levels: [
        { id: surface, name: "地面层", height: 0 },
        { id: underground, name: "地下层", height: -6 }
    ],
    areas: [
        { id: "a-site", level: surface, name: "储罐区", rect: [4, 6, 40, 42] },
        { id: "a-long", level: surface, name: "A大道", rect: [6, 40, 18, 96] },
        { id: "dock", level: surface, name: "装卸台", rect: [6, 86, 42, 98] },
        { id: "yard", level: surface, name: "货场", rect: [36, 86, 80, 100] },
        { id: "pipes-1", level: surface, name: "管廊", rect: [52, 74, 64, 88] },
        { id: "pipes-2", level: surface, name: "管廊", rect: [42, 64, 64, 76] },
        { id: "pipes-3", level: surface, name: "管廊", rect: [40, 54, 52, 66] },
        { id: "atrium", level: surface, name: "中庭", rect: [38, 40, 72, 56] },
        { id: "a-short", level: surface, name: "A小道", rect: [32, 26, 44, 44] },
        { id: "control", level: surface, name: "控制楼", rect: [44, 2, 78, 20] },
        { id: "a-door", level: surface, name: "A门", rect: [36, 8, 48, 16] },
        { id: "hall", level: surface, name: "走廊", rect: [54, 18, 62, 42] },
        { id: "freight", level: surface, name: "货运通道", rect: [78, 86, 96, 98] },
        { id: "b-site", level: underground, name: "反应堆实验室", rect: [64, 4, 102, 40] },
        { id: "b-short", level: underground, name: "B小道", rect: [70, 38, 83, 52] },
        { id: "b-tunnel", level: underground, name: "B通道", rect: [84, 38, 98, 72] }
    ],
    links: [
        {
            id: "atrium-stairs",
            name: "中庭楼梯",
            kind: "stairs",
            rect: [66, 44, 80, 52],
            top: [68, 48],
            bottom: [78, 48],
            upper: surface,
            lower: underground
        },
        {
            id: "control-stairs",
            name: "楼梯井",
            kind: "stairs",
            rect: [64, 4, 78, 12],
            top: [66, 8],
            bottom: [76, 8],
            upper: surface,
            lower: underground
        },
        {
            id: "ramp",
            name: "货运坡道",
            kind: "ramp",
            rect: [84, 70, 96, 90],
            top: [90, 88],
            bottom: [90, 72],
            upper: surface,
            lower: underground
        }
    ],
    sites: [
        {
            id: "A",
            level: surface,
            name: "储罐区",
            rect: [10, 12, 34, 38],
            plants: [
                [20, 32],
                [26, 16]
            ],
            entries: { attack: ["a-long-exit", "a-short"], defend: ["a-door", "a-short"] },
            zone: ["储罐区", "A小道", "A门", "A大道", "装卸台"]
        },
        {
            id: "B",
            level: underground,
            name: "反应堆实验室",
            rect: [70, 8, 98, 34],
            plants: [
                [78, 30],
                [92, 24]
            ],
            entries: { attack: ["b-short", "b-tunnel-exit"], defend: ["control-stairs-bottom"] },
            zone: ["反应堆实验室", "B小道", "B通道", "货运坡道", "货运通道", "中庭楼梯"]
        }
    ],
    spawns: [
        { side: "attack", level: surface, rect: [44, 92, 72, 99] },
        { side: "defend", level: surface, rect: [48, 5, 64, 15] }
    ],
    cover: [
        round(surface, "tank", 4.5, 16, 22, 5),
        round(surface, "tank", 3.5, 30, 32, 3),
        box(surface, "crate", 1.1, 34, 24, 3, 3),
        box(surface, "crate", 1.1, 8, 36, 3, 3),
        box(surface, "crate", 1.1, 8, 58, 3, 3),
        box(surface, "crate", 1.1, 24, 90, 4, 2),
        box(surface, "vent", 3.2, 54, 47, 5, 5),
        // 挡住从管廊斜穿中庭、A小道直看到 A点北边的长视线（机器人对打里开局就被远距离点掉）
        box(surface, "container", 2.6, 42.5, 50, 7, 3),
        box(surface, "container", 2.6, 40, 88, 6, 3),
        box(surface, "container", 2.6, 70, 88, 6, 3),
        box(surface, "truck", 2.2, 70, 14, 6, 3),
        // 防守站位前的矮箱子（机器人对打后加的）：守的人躲在后面，正面来的人更难打中
        box(surface, "crate", 1.1, 12, 35.5, 2, 1),
        box(surface, "crate", 1.1, 29.5, 26, 2, 2),
        box(surface, "crate", 1.1, 57.5, 37.5, 2, 1),
        round(underground, "reactor", 5, 84, 20, 5),
        box(underground, "console", 1, 70, 28, 5, 2),
        box(underground, "console", 1, 96, 10, 2, 6),
        // B通道中间的粗柱子：挡住从坡道一眼看穿通道到 B点的长视线
        box(underground, "pillar", 6, 91, 60, 4, 3),
        box(underground, "pillar", 6, 94, 64, 2, 2),
        box(underground, "barrels", 1, 74, 40, 2, 2),
        box(underground, "crate", 1.1, 74.5, 32, 2, 1),
        box(underground, "crate", 1.1, 92.5, 32, 2, 1),
        // 12-08 试玩反馈：三路太开阔、对狙击枪太有利，每条路上加障碍物，中路各段中间加柱子方便架枪
        // A大道：左右交错的掩体，中段的集装箱挡住从 A点一眼望到底的长视线
        box(surface, "pillar", 3.2, 9, 80, 2, 2),
        box(surface, "container", 2.6, 13, 70, 4, 4),
        box(surface, "container", 2.6, 9.5, 61.5, 3, 3),
        box(surface, "crate", 1.1, 15.5, 52, 3, 2),
        // 中路：管廊三段和中庭各加柱子，A小道口一根
        box(surface, "pillar", 3.2, 55, 84, 2, 2),
        box(surface, "pillar", 3.2, 61, 77, 2, 2),
        box(surface, "pillar", 3.2, 53, 70, 2, 2),
        box(surface, "crate", 1.1, 59, 66.5, 2, 2),
        box(surface, "pillar", 3.2, 46, 59, 2, 2),
        box(surface, "pillar", 3.2, 63, 44, 2, 2),
        box(surface, "pillar", 3.2, 46, 44.5, 2, 2),
        box(surface, "pillar", 3.2, 37.5, 34, 2, 2),
        // B：货运通道的矮箱子，B通道里再加两根柱子和一组矮箱子
        box(surface, "crate", 1.1, 82, 95, 2, 2),
        box(underground, "pillar", 6, 87.5, 47, 2, 2),
        box(underground, "crate", 1.1, 95.5, 52, 2, 2),
        box(underground, "pillar", 6, 87, 66, 2, 2)
    ],
    spots: [
        { id: "yard", name: "货场", level: surface, at: [58, 94] },
        { id: "dock", name: "装卸台", level: surface, at: [28, 92] },
        { id: "a-long-south", name: "A大道", level: surface, at: [12, 84] },
        { id: "a-long-exit", name: "A大道出口", level: surface, at: [12, 46] },
        { id: "a-site", name: "A点", level: surface, at: [22, 28] },
        { id: "pipes", name: "管廊", level: surface, at: [58, 80] },
        { id: "pipes-west", name: "管廊西口", level: surface, at: [46, 68] },
        { id: "atrium", name: "中庭", level: surface, at: [48, 50] },
        { id: "a-short", name: "A小道", level: surface, at: [40, 40] },
        { id: "atrium-stairs", name: "中庭楼梯", level: surface, at: [66, 48] },
        { id: "b-short", name: "B小道", level: underground, at: [80, 41] },
        { id: "b-site", name: "B点", level: underground, at: [82, 30] },
        { id: "freight", name: "货运通道", level: surface, at: [86, 93] },
        { id: "ramp-top", name: "货运坡道", level: surface, at: [90, 89] },
        { id: "b-tunnel", name: "B通道", level: underground, at: [91, 56] },
        { id: "b-tunnel-exit", name: "B通道口", level: underground, at: [90, 42] },
        { id: "control", name: "控制楼", level: surface, at: [56, 10] },
        { id: "hall", name: "走廊", level: surface, at: [58, 30] },
        { id: "a-door", name: "A门", level: surface, at: [42, 12] },
        { id: "control-stairs", name: "楼梯井", level: surface, at: [65, 8] },
        { id: "control-stairs-bottom", name: "楼梯井下", level: underground, at: [77, 8] }
    ],
    routes: [
        { id: "a-long", name: "A大道", site: "A", via: ["dock", "a-long-south", "a-long-exit", "a-site"] },
        { id: "a-short", name: "中路走 A小道", site: "A", via: ["pipes", "pipes-west", "atrium", "a-short", "a-site"] },
        {
            id: "mid-b",
            name: "中路下 B",
            site: "B",
            via: ["pipes", "pipes-west", "atrium", "atrium-stairs", "b-short", "b-site"]
        },
        { id: "ramp", name: "坡道", site: "B", via: ["freight", "ramp-top", "b-tunnel", "b-tunnel-exit", "b-site"] }
    ],
    holds: [
        { id: "a-long", name: "守 A大道", site: "A", level: surface, at: [12, 34], watch: [12, 60] },
        { id: "a-short", name: "守 A小道", site: "A", level: surface, at: [28, 24], watch: [40, 40] },
        { id: "a-site", name: "守 A点", site: "A", level: surface, at: [20, 16], watch: [24, 40] },
        { id: "mid", name: "守中路", site: "mid", level: surface, at: [58, 36], watch: [50, 58] },
        { id: "b-short", name: "守 B小道", site: "B", level: underground, at: [74, 30], watch: [77, 44] },
        { id: "b-tunnel", name: "守 B通道", site: "B", level: underground, at: [93, 30], watch: [90, 52] },
        { id: "b-site", name: "守 B点", site: "B", level: underground, at: [80, 14], watch: [86, 36] }
    ],
    // 12-09 真实模型实测：「去中路看看」里的「中路」不是地名，队员回了「好」却没动
    aliases: { 中路: "中庭", 中间: "中庭", A包点: "A点", B包点: "B点" }
};
