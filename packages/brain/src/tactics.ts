import { flatDistance, type Vec3 } from "@pc/nav";
import type { CommandContext, TacticId } from "@pc/protocol";
import type { Match } from "@pc/sim";
import type { Places } from "./places";
import { goStep, holdStep, type Plan } from "./plans";

/** 按了战术按钮：要么换一条计划，要么只回一句（做不了的原因）。 */
export type TacticResult = { plan: Plan } | { say: string };

const plan = (say: string, steps: Plan["steps"]): TacticResult => ({
    plan: { say, steps, source: "tactic", text: null }
});

/** 正前方 12 米处（架枪时盯着的方向）。 */
const ahead = (pos: Vec3, yaw: number): Vec3 => ({
    x: pos.x + Math.cos(yaw) * 12,
    y: pos.y,
    z: pos.z + Math.sin(yaw) * 12
});

/**
 * 战术按钮变成计划，不经过大模型。进攻方：去 A、去 B、跟队友、架枪、下包（下包后换成守包）；
 * 防守方：守 A、守 B、回防、架枪、拆包。
 */
export function tacticPlan(match: Match, places: Places, agentId: string, id: TacticId): TacticResult {
    const me = match.agent(agentId);
    if (!me?.alive) return { say: "已阵亡" };
    const m = match;
    const site = (s: "A" | "B") => places.find(`${s}点`);
    switch (id) {
        case "go-a":
        case "go-b": {
            const s = id === "go-a" ? "A" : "B";
            const p = site(s);
            if (!p) return { say: `找不到 ${s} 点` };
            return plan(`去 ${s} 点`, [goStep(p.pos, p.name), holdStep(p.pos, p.name, null, null)]);
        }
        case "follow": {
            let best: { id: string; name: string; d: number } | null = null;
            for (const a of m.agents) {
                if (a.team !== me.team || a.id === me.id || !a.alive) continue;
                const d = flatDistance(a.pos, me.pos) + Math.abs(a.pos.y - me.pos.y) * 4;
                if (!best || d < best.d) best = { id: a.id, name: a.name, d };
            }
            if (!best) return { say: "没有活着的队友" };
            return plan(`跟着 ${best.name}`, [{ kind: "follow", who: best.id, label: `跟着 ${best.name}` }]);
        }
        case "hold":
            return plan("原地架枪", [holdStep(null, null, ahead(me.pos, me.yaw), "正前方")]);
        case "plant":
            if (!me.bomb) return { say: "炸弹不在我身上" };
            return plan("去下包", [{ kind: "plant", site: null, label: "去最近的包点下包" }]);
        case "guard": {
            const b = m.bomb;
            if (b.state !== "planted") return { say: "炸弹还没安放" };
            const at = m.nav.snap(b.pos) ?? b.pos;
            return plan("守包", [goStep(at, places.callout(at)), holdStep(at, places.callout(at), null, null)]);
        }
        case "hold-a":
        case "hold-b": {
            const s = id === "hold-a" ? "A" : "B";
            const hold = m.map.holds.find(h => h.site === s);
            if (!hold) return { say: `找不到 ${s} 点的站位` };
            const at = m.nav.snap(m.nav.at(hold.level, hold.at));
            const watch = m.nav.at(hold.level, hold.watch);
            if (!at) return { say: `找不到 ${s} 点的站位` };
            const name = places.callout(at);
            return plan(`守 ${s} 点`, [goStep(at, name), holdStep(at, name, watch, places.callout(watch))]);
        }
        case "retake": {
            const b = m.bomb;
            if (b.state === "planted") {
                const at = m.nav.snap(b.pos) ?? b.pos;
                return plan("回防，去拆包", [goStep(at, places.callout(at)), { kind: "defuse", label: "拆包" }]);
            }
            // 还没下包：去最近一次看到敌人的那个包点
            let latest: { pos: Vec3; tick: number } | null = null;
            for (const [, s] of m.known(me.team))
                if (!latest || s.tick > latest.tick) latest = { pos: s.pos, tick: s.tick };
            if (!latest) return { say: "还不知道敌人在哪" };
            const to = (["A", "B"] as const)
                .map(s => site(s))
                .filter(p => p !== null)
                .toSorted((x, y) => flatDistance(x.pos, latest.pos) - flatDistance(y.pos, latest.pos))[0];
            if (!to) return { say: "找不到包点" };
            return plan(`回防 ${to.name}`, [goStep(to.pos, to.name), holdStep(to.pos, to.name, null, null)]);
        }
        case "defuse":
            if (m.bomb.state !== "planted") return { say: "炸弹还没安放" };
            return plan("去拆包", [{ kind: "defuse", label: "拆包" }]);
    }
    return { say: "无法执行" };
}

/**
 * 交给大模型的局面：都是本队知道的东西（看到的敌人、炸弹），位置换成报点名。
 */
export function commandContext(
    match: Match,
    places: Places,
    agentId: string,
    current: string | null
): CommandContext | null {
    const m = match;
    const me = m.agent(agentId);
    if (!me) return null;
    const snap = m.snapshot(me.team);
    const enemies: CommandContext["enemies"] = [];
    for (const [id, s] of m.known(me.team)) {
        enemies.push({
            place: places.callout(s.pos),
            secondsAgo: Math.round(((m.tick - s.tick) / 30) * 10) / 10,
            alive: m.agent(id)?.alive ?? false
        });
    }
    const b = snap.bomb;
    const bombPlace = "x" in b ? places.callout({ x: b.x, y: b.y, z: b.z }) : null;
    const carrier = b.state === "carried" ? m.agent(b.carrier) : undefined;
    return {
        side: m.sideOf(me.team),
        phase: m.phase,
        clock: Math.round(snap.clock),
        round: m.round,
        score: [snap.score[me.team], snap.score[me.team === 0 ? 1 : 0]],
        me: {
            name: me.name,
            place: places.callout(me.pos),
            alive: me.alive,
            hp: Math.round(me.hp),
            armor: me.armor,
            weapon: me.weapon,
            bomb: me.bomb,
            kit: me.kit
        },
        teammates: m.agents
            .filter(a => a.team === me.team && a.id !== me.id)
            .map(a => ({
                name: a.name,
                place: a.alive ? places.callout(a.pos) : null,
                alive: a.alive,
                hp: Math.round(a.hp)
            })),
        enemies,
        bomb: {
            state: b.state,
            place: carrier ? places.callout(carrier.pos) : bombPlace,
            site: "site" in b ? b.site : null
        },
        places: places.names(),
        aliases: places.aliases(),
        current
    };
}
