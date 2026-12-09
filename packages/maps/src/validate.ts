import { cellKind, cellSize, inRect, passable, rectCenter, type Grid } from "./grid";
import type { Vec2 } from "./types";

/** 队员的半径（米），和导航网格烘焙时用的一致。 */
export const agentRadius = 0.4;

/**
 * 检查地图有没有画错：点位落在能走的地方、名字引用得上、半径 0.4 米的队员能从进攻方出生点走到每个地方。
 * 返回问题列表，空数组表示没问题。
 */
export function validateMap(grid: Grid): string[] {
    const { map } = grid;
    const problems: string[] = [];
    const reach = reachable(grid);
    const check = (what: string, level: number, at: Vec2) => {
        if (!grid.walkable(level, at[0], at[1])) problems.push(`${what} (${at.join(", ")}) 不在能走的地方`);
        else if (!reach.has(level, at)) problems.push(`${what} (${at.join(", ")}) 从进攻方出生点走不到`);
    };

    const spotIds = new Set<string>();
    for (const spot of map.spots) {
        if (spotIds.has(spot.id)) problems.push(`导航点 ${spot.id} 重复`);
        spotIds.add(spot.id);
        check(`导航点 ${spot.id}`, spot.level, spot.at);
    }
    for (const route of map.routes) {
        for (const id of route.via) if (!spotIds.has(id)) problems.push(`路线 ${route.id} 引用了不存在的导航点 ${id}`);
        const last = map.spots.find(s => s.id === route.via.at(-1));
        const site = map.sites.find(s => s.id === route.site);
        if (!site) problems.push(`路线 ${route.id} 的包点 ${route.site} 不存在`);
        else if (last && (last.level !== site.level || !inRect(last.at, site.rect)))
            problems.push(`路线 ${route.id} 没有走到 ${route.site} 包点里`);
    }
    const areaNames = new Set([...map.areas.map(a => a.name), ...map.links.map(l => l.name)]);
    for (const site of map.sites) {
        for (const id of [...site.entries.attack, ...site.entries.defend])
            if (!spotIds.has(id)) problems.push(`${site.id} 包点的入口引用了不存在的导航点 ${id}`);
        for (const name of site.zone)
            if (!areaNames.has(name)) problems.push(`${site.id} 包点的范围里有不存在的地名 ${name}`);
        for (const plant of site.plants) {
            if (!inRect(plant, site.rect)) problems.push(`${site.id} 包点的下包位置 (${plant.join(", ")}) 不在包区里`);
            check(`${site.id} 包点的下包位置`, site.level, plant);
        }
    }
    for (const hold of map.holds) check(`站位 ${hold.id}`, hold.level, hold.at);
    const placeNames = new Set([...areaNames, ...map.spots.map(s => s.name)]);
    for (const [alias, name] of Object.entries(map.aliases)) {
        if (!placeNames.has(name)) problems.push(`别名 ${alias} 指向不存在的地名 ${name}`);
        if (placeNames.has(alias)) problems.push(`别名 ${alias} 和已有的地名重名`);
    }
    for (const side of ["attack", "defend"] as const) {
        const spawn = map.spawns.find(s => s.side === side);
        if (!spawn) problems.push(`缺少 ${side} 出生点`);
        else check(`${side} 出生点中心`, spawn.level, rectCenter(spawn.rect));
    }
    if (reach.missed > 0)
        problems.push(`有 ${(reach.missed * cellSize * cellSize).toFixed(1)} 平方米能走的地方从出生点走不到`);
    return problems;
}

/**
 * 从进攻方出生点出发，按队员半径收窄后的可走格子做洪水填充；
 * 楼梯和坡道的斜面格子在上下两层都有，走到这里就能换层。
 */
function reachable(grid: Grid) {
    const { columns, rows, map } = grid;
    const pad = Math.ceil(agentRadius / cellSize);
    const open = new Map<number, Uint8Array>();
    for (const level of map.levels) {
        const layer = grid.layer(level.id);
        const o = new Uint8Array(columns * rows);
        for (let j = pad; j < rows - pad; j++) {
            for (let i = pad; i < columns - pad; i++) {
                let ok = passable(layer[j * columns + i]);
                for (let dj = -pad; ok && dj <= pad; dj++)
                    for (let di = -pad; ok && di <= pad; di++) ok = passable(layer[(j + dj) * columns + i + di]);
                if (ok) o[j * columns + i] = 1;
            }
        }
        open.set(level.id, o);
    }

    const seen = new Map(map.levels.map(l => [l.id, new Uint8Array(columns * rows)]));
    const spawn = map.spawns.find(s => s.side === "attack");
    const queue: [number, number][] = [];
    const visit = (level: number, index: number) => {
        const o = open.get(level),
            s = seen.get(level);
        if (!o || !s || o[index] !== 1 || s[index] === 1) return;
        s[index] = 1;
        queue.push([level, index]);
    };
    if (spawn) {
        const [x, y] = rectCenter(spawn.rect);
        visit(spawn.level, Math.floor(y / cellSize) * columns + Math.floor(x / cellSize));
    }
    while (queue.length > 0) {
        const [level, index] = queue.pop() ?? [0, 0];
        const i = index % columns;
        if (i > 0) visit(level, index - 1);
        if (i < columns - 1) visit(level, index + 1);
        if (index >= columns) visit(level, index - columns);
        if (index < columns * (rows - 1)) visit(level, index + columns);
        if (grid.layer(level)[index] === cellKind.slope)
            for (const link of map.links) {
                if (link.upper === level) visit(link.lower, index);
                if (link.lower === level) visit(link.upper, index);
            }
    }

    let missed = 0;
    for (const [level, o] of open) {
        const s = seen.get(level);
        for (let k = 0; k < o.length; k++) if (o[k] === 1 && s?.[k] !== 1) missed++;
    }
    return {
        missed,
        has: (level: number, [x, y]: Vec2) => {
            const index = Math.floor(y / cellSize) * columns + Math.floor(x / cellSize);
            return seen.get(level)?.[index] === 1;
        }
    };
}
