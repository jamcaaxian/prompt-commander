import type { Vec3 } from "@pc/nav";
import type { ModelPlan, PlanView } from "@pc/protocol";
import type { SiteId } from "@pc/maps";
import type { Match } from "@pc/sim";
import type { Places } from "./places";

/** 计划里的一步，地点已经换成导航网格上的点。label 是给玩家看的说明。 */
export type Step =
    | { kind: "go"; to: Vec3; place: string | null; quiet: boolean; label: string }
    /** at 为 null 是守在这一步开始时站的地方；seconds 为 null 是一直守到下一条指令 */
    | { kind: "hold"; at: Vec3 | null; watch: Vec3 | null; seconds: number | null; label: string }
    | { kind: "follow"; who: string; label: string }
    | { kind: "plant"; site: SiteId | null; label: string }
    | { kind: "defuse"; label: string }
    | { kind: "auto"; label: string };

export type PlanSource = PlanView["source"];

/** 一条计划：回话、几步、从哪来。text 是玩家打的那句话（打字下的指令才有）。 */
export type Plan = { say: string | null; steps: Step[]; source: PlanSource; text: string | null };

export const goStep = (to: Vec3, place: string | null, quiet = false): Step => ({
    kind: "go",
    to,
    place,
    quiet,
    label: `${quiet ? "静步前往" : "前往"} ${place ?? "该位置"}`
});

export const holdStep = (
    at: Vec3 | null,
    atName: string | null,
    watch: Vec3 | null,
    watchName: string | null,
    seconds: number | null = null
): Step => {
    let label = at ? `守在 ${atName ?? "该位置"}` : "原地守住";
    if (watch) label += `，盯着 ${watchName ?? "那个方向"}`;
    if (seconds) label += `（${Math.round(seconds)} 秒）`;
    return { kind: "hold", at, watch, seconds, label };
};

/**
 * 把大模型给的计划换成能执行的几步：地点名找不到的那一步跳过，队友名字找不到的也跳过。
 * 一步都没剩下时返回空数组（只回话，不改原来的计划）。
 */
export function resolvePlan(match: Match, places: Places, agentId: string, plan: ModelPlan): Step[] {
    const me = match.agent(agentId);
    if (!me) return [];
    const steps: Step[] = [];
    for (const s of plan.steps) {
        switch (s.do) {
            case "go": {
                const p = places.find(s.to);
                if (p) steps.push(goStep(p.pos, p.name, s.quiet ?? false));
                break;
            }
            case "hold": {
                const at = s.at ? places.find(s.at) : null;
                const watch = s.watch ? places.find(s.watch) : null;
                steps.push(
                    holdStep(
                        at?.pos ?? null,
                        at?.name ?? null,
                        watch?.pos ?? null,
                        watch?.name ?? null,
                        s.seconds ?? null
                    )
                );
                break;
            }
            case "follow": {
                const who = match.agents.find(a => a.team === me.team && a.id !== me.id && a.name === s.who.trim());
                if (who) steps.push({ kind: "follow", who: who.id, label: `跟着 ${who.name}` });
                break;
            }
            case "plant":
                steps.push({
                    kind: "plant",
                    site: s.site ?? null,
                    label: s.site ? `去 ${s.site} 点下包` : "去最近的包点下包"
                });
                break;
            case "defuse":
                steps.push({ kind: "defuse", label: "拆包" });
                break;
            case "auto":
                steps.push({ kind: "auto", label: "自主行动" });
                break;
        }
    }
    return steps;
}
