import { levelAt, rectCenter, slopeOf, type GameMap } from "@pc/maps";
import type { Nav, Vec3 } from "@pc/nav";

/** 一个能说出名字的地点：报点名和它在导航网格上的位置。 */
export type Place = { name: string; pos: Vec3 };

const normalize = (name: string) => name.replace(/\s+/g, "").toUpperCase();

/**
 * 地图上的地名：区域、楼梯和坡道、导航点。指挥时用名字说地点（「去 A小道」），这里把名字换成导航网格上的点，
 * 也把位置换回报点名。同名的以导航点为准（导航点是专门挑过的站位），其次是区域中心，最后是楼梯坡道中间。
 */
export class Places {
    private readonly byName = new Map<string, Place>();
    private readonly map: GameMap;
    private readonly nav: Nav;

    constructor(nav: Nav) {
        this.nav = nav;
        this.map = nav.map;
        const put = (name: string, level: number, at: readonly [number, number]) => {
            const key = normalize(name);
            if (this.byName.has(key)) return;
            const pos = nav.snap(nav.at(level, at));
            if (pos) this.byName.set(key, { name, pos });
        };
        for (const s of this.map.spots) put(s.name, s.level, s.at);
        for (const a of this.map.areas) put(a.name, a.level, rectCenter(a.rect));
        for (const l of this.map.links) put(l.name, l.upper, rectCenter(slopeOf(l).rect));
        // 包点也能只说字母
        for (const site of this.map.sites) {
            const named = this.byName.get(normalize(`${site.id}点`)) ?? this.byName.get(normalize(site.name));
            if (named) this.byName.set(site.id, named);
        }
        // 别名指向已有的地点，计划里显示的仍是正式地名；不列进给大模型的地名表
        for (const [alias, name] of Object.entries(this.map.aliases)) {
            const named = this.byName.get(normalize(name));
            if (named && !this.byName.has(normalize(alias))) this.byName.set(normalize(alias), named);
        }
    }

    /** 地图上的别名 → 正式地名（给大模型看的）。 */
    aliases(): Record<string, string> {
        const out: Record<string, string> = {};
        for (const [alias, name] of Object.entries(this.map.aliases)) {
            const named = this.find(alias);
            if (named?.name === name) out[alias] = name;
        }
        return out;
    }

    /** 所有能用的地名（给大模型看的）。 */
    names(): string[] {
        return [...new Set([...this.byName.values()].map(p => p.name))];
    }

    /** 按名字找地点：先找一模一样的（不管空格和大小写），再找名字互相包含的里面最长的那个。 */
    find(name: string): Place | null {
        const key = normalize(name);
        if (!key) return null;
        const exact = this.byName.get(key);
        if (exact) return exact;
        let best: { place: Place; length: number } | null = null;
        for (const [k, place] of this.byName) {
            if (k.length < 2 || !(key.includes(k) || k.includes(key))) continue;
            if (!best || k.length > best.length) best = { place, length: k.length };
        }
        return best?.place ?? null;
    }

    /** 这个位置的报点名。 */
    callout(pos: Vec3): string | null {
        return this.nav.grid.callout(levelAt(this.map, pos.y), [pos.x, pos.z]);
    }
}
