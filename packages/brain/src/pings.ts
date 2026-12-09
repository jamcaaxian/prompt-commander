import { flatDistance, type Vec3 } from "@pc/nav";
import type { TeamId } from "@pc/protocol";
import type { Intent, Match } from "@pc/sim";

/** 标点对机器人队友管多久（秒）、多远（米）。 */
const pingSeconds = 4;
const pingReach = 30;

type Ping = { team: TeamId; at: Vec3; until: number };

/**
 * 玩家标的点，对机器人队友来说是听到的情报：附近（同一层、30 米内）没在开火的机器人看向那里、提前瞄好，
 * 但不改变要去的地方。每帧在 Bots.think() 之后调用 apply；有玩家指挥的队员由 Players 自己处理。
 */
export class Pings {
    private readonly match: Match;
    private pings: Ping[] = [];
    /** 被标点带着看过去的机器人；标点过期后把它们的“看向”清掉，交还给机器人自己 */
    private readonly looking = new Set<string>();

    constructor(match: Match) {
        this.match = match;
    }

    add(team: TeamId, at: Vec3) {
        this.pings.push({ team, at, until: this.match.tick + pingSeconds * 30 });
    }

    apply(intents: Map<string, Intent>, skip: (id: string) => boolean) {
        const m = this.match;
        this.pings = this.pings.filter(p => p.until >= m.tick);
        const now = new Set<string>();
        for (const a of m.agents) {
            if (!a.alive || skip(a.id)) continue;
            const intent = intents.get(a.id);
            if (intent?.shoot) continue;
            let best: { at: Vec3; d: number } | null = null;
            for (const p of this.pings) {
                if (p.team !== a.team || Math.abs(p.at.y - a.pos.y) > 3) continue;
                const d = flatDistance(p.at, a.pos);
                if (d <= pingReach && (!best || d < best.d)) best = { at: p.at, d };
            }
            if (!best) continue;
            intents.set(a.id, { ...intent, look: best.at });
            now.add(a.id);
        }
        for (const id of this.looking) {
            if (now.has(id)) continue;
            const intent = intents.get(id);
            if (intent?.look === undefined) intents.set(id, { ...intent, look: null });
        }
        this.looking.clear();
        for (const id of now) this.looking.add(id);
    }
}
