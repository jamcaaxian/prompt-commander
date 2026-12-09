// 地图描述：服务端用它算碰撞、视线和导航，客户端用它建模。
// 平面坐标单位是米：x 向东，y 向南（俯视图里向下），原点在左上角。
// 三维里 x 不变，高度是层的 height，平面的 y 对应三维的 z。

export type Vec2 = readonly [x: number, y: number];
/** 轴对齐矩形：[x0, y0, x1, y1]，x0 < x1，y0 < y1。 */
export type Rect = readonly [x0: number, y0: number, x1: number, y1: number];

export type Side = "attack" | "defend";
export type SiteId = "A" | "B";

export type Level = {
    id: number;
    name: string;
    /** 这一层地面的高度（米）。 */
    height: number;
};

/** 能走的区域。几块矩形可以重叠，合在一起就是这一层的地面；name 是报点用的地名，同名的几块算一个地方。 */
export type Area = { id: string; level: number; name: string; rect: Rect };

/**
 * 楼梯或坡道，连接上下两层。rect 是整个占地（含两头的平台），
 * top 和 bottom 是斜面两端的中点：斜面从 top 所在的边一直降到 bottom 所在的边，沿 x 或 y 方向。
 * 斜面两侧有栏杆（见 grid.ts 的 railsOf），只能从两头上下。
 */
export type Link = {
    id: string;
    name: string;
    kind: "stairs" | "ramp";
    rect: Rect;
    top: Vec2;
    bottom: Vec2;
    upper: number;
    lower: number;
};

/**
 * 包点：rect 里都能下包；plants 是机器人常用的下包位置。
 * entries 是双方进包点的必经导航点（进攻方从哪进、防守方回防从哪来），机器人据此决定盯哪个方向；
 * zone 是“敌人出现在这些地名里就算在打这个包点”，防守方据此决定要不要回防。
 */
export type Site = {
    id: SiteId;
    level: number;
    name: string;
    rect: Rect;
    plants: readonly Vec2[];
    entries: { attack: readonly string[]; defend: readonly string[] };
    zone: readonly string[];
};

export type Spawn = { side: Side; level: number; rect: Rect };

export type CoverKind =
    "crate" | "container" | "truck" | "tank" | "vent" | "reactor" | "console" | "pillar" | "barrels";

/** 掩体：挡路也挡视线。height 给渲染用。 */
export type Cover = { level: number; kind: CoverKind; height: number } & (
    { shape: "box"; center: Vec2; size: Vec2 } | { shape: "round"; center: Vec2; radius: number }
);

/** 有名字的导航点：机器人的路线、大模型说的“目标区域”都落到这些点上。 */
export type Spot = { id: string; name: string; level: number; at: Vec2 };

/** 进攻方从出生点到包点的一条路线，via 按顺序经过的导航点。 */
export type Route = { id: string; name: string; site: SiteId; via: readonly string[] };

/** 防守方的站位：站在 at，盯着 watch 的方向。 */
export type Hold = { id: string; name: string; site: SiteId | "mid"; level: number; at: Vec2; watch: Vec2 };

export type GameMap = {
    id: string;
    name: string;
    /** 平面范围：[宽, 高]，所有坐标都在 0 到这个范围之内。 */
    size: Vec2;
    /** 墙高，给渲染和视线用（米）。 */
    wallHeight: number;
    levels: readonly Level[];
    areas: readonly Area[];
    links: readonly Link[];
    sites: readonly Site[];
    spawns: readonly Spawn[];
    cover: readonly Cover[];
    spots: readonly Spot[];
    routes: readonly Route[];
    holds: readonly Hold[];
    /** 别名：玩家常说、但地图上没有单独标出来的叫法（「中路」），指向一个已有的地名。 */
    aliases: Readonly<Record<string, string>>;
};
