import { agentRadius, Grid, levelHeight, walkableMesh, type GameMap, type Vec2 } from "@pc/maps";
import { Crowd, init, NavMeshQuery, type CrowdAgent, type NavMesh } from "recast-navigation";
import { generateSoloNavMesh } from "recast-navigation/generators";

/** 三维坐标：x 向东，y 是高度，z 向南（等于地图平面坐标的 y）。 */
export type Vec3 = { x: number; y: number; z: number };

/** 体素边长（米）。下面以 vx 结尾的数都按体素算。 */
const voxel = 0.2;

/** 队员的身体：烘焙导航网格和群体避让用同一套尺寸。 */
export const body = { radius: agentRadius, height: 1.8, climb: 0.4 } as const;

export const navConfig = {
    cs: voxel,
    ch: voxel,
    walkableSlopeAngle: 45,
    walkableHeight: Math.ceil(body.height / voxel),
    walkableClimb: Math.floor(body.climb / voxel),
    walkableRadius: Math.ceil(body.radius / voxel),
    maxEdgeLen: 12 / voxel,
    maxSimplificationError: 1.1,
    minRegionArea: 8,
    mergeRegionArea: 20,
    maxVertsPerPoly: 6,
    detailSampleDist: 6,
    detailSampleMaxError: 1
} as const;

let ready: Promise<void> | null = null;
/** recast 是 WASM，用之前要初始化一次；重复调用直接返回同一个 Promise。 */
export const initNav = () => (ready ??= init());

/** 一张地图的导航数据：栅格（视线、报点）和导航网格（寻路、群体移动）。同一进程里所有对局共用。 */
export type Nav = {
    map: GameMap;
    grid: Grid;
    navMesh: NavMesh;
    query: NavMeshQuery;
    /** 平面坐标加层号换成三维坐标。 */
    at(level: number, point: Vec2): Vec3;
    /** 离这个点最近的导航网格上的点；附近 2 米内没有网格时返回 null。 */
    snap(point: Vec3): Vec3 | null;
    /** 两点之间沿导航网格的拐点（含起点和终点）；走不通返回 null。 */
    path(from: Vec3, to: Vec3): Vec3[] | null;
    destroy(): void;
};

const baked = new Map<string, Promise<Nav>>();

/** 按地图取导航数据：第一次调用时从地图几何烘焙导航网格（几十毫秒），以后直接复用。 */
export function loadNav(map: GameMap): Promise<Nav> {
    let nav = baked.get(map.id);
    if (!nav) {
        nav = bakeNav(map);
        baked.set(map.id, nav);
    }
    return nav;
}

export async function bakeNav(map: GameMap): Promise<Nav> {
    await initNav();
    const grid = new Grid(map);
    const mesh = walkableMesh(grid);
    const result = generateSoloNavMesh(mesh.positions, mesh.indices, navConfig);
    if (!result.success) throw new Error(`地图 ${map.id} 的导航网格烘焙失败：${result.error}`);
    const navMesh = result.navMesh;
    const query = new NavMeshQuery(navMesh);
    const halfExtents = { x: 2, y: 4, z: 2 };
    return {
        map,
        grid,
        navMesh,
        query,
        at: (level, [x, y]) => ({ x, y: levelHeight(map, level), z: y }),
        snap: point => {
            const found = query.findClosestPoint(point, { halfExtents });
            return found.success && found.polyRef !== 0 ? { ...found.point } : null;
        },
        path: (from, to) => {
            const found = query.computePath(from, to, { halfExtents, maxPathPolys: 512 });
            const last = found.path.at(-1);
            if (!found.success || !last) return null;
            // 终点不在网格上时 detour 会停在最近的地方，离目标超过 1 米算走不通
            if (Math.hypot(last.x - to.x, last.z - to.z) > 1 || Math.abs(last.y - to.y) > 1) return null;
            return found.path.map(p => ({ ...p }));
        },
        destroy: () => {
            query.destroy();
            navMesh.destroy();
        }
    };
}

/** 平面距离（忽略高度）。 */
export const flatDistance = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.z - b.z);

/** 一条拐点路径的总长度。 */
export const pathLength = (path: readonly Vec3[]) =>
    path.reduce((sum, p, i) => {
        const prev = path[i - 1];
        return prev ? sum + Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z) : sum;
    }, 0);

export type Mover = { crowd: Crowd; add(position: Vec3, maxSpeed: number): CrowdAgent; destroy(): void };

/** 一局里所有队员的群体移动：沿导航网格走，互相避让，不挤成一团。每局一个，局结束要 destroy。 */
export function createMover(nav: Nav, maxAgents: number): Mover {
    const crowd = new Crowd(nav.navMesh, { maxAgents, maxAgentRadius: body.radius });
    return {
        crowd,
        add: (position, maxSpeed) =>
            crowd.addAgent(position, {
                radius: body.radius,
                height: body.height,
                maxAcceleration: 24,
                maxSpeed,
                collisionQueryRange: body.radius * 10,
                pathOptimizationRange: body.radius * 30,
                separationWeight: 1.5
            }),
        destroy: () => crowd.destroy()
    };
}
