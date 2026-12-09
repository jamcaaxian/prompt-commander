import type { MatchEvent, TeamId } from "@pc/protocol";
import type { Match } from "@pc/sim";

/**
 * 刚发生的一个事件能不能发给 team 队（在这一帧模拟走完时判断，“看得见”按这一刻本队的视野）。
 * 敌人开的枪只发看得见开枪的人的；子弹打中了谁，只发本方打的、打中本方的、打中看得见的敌人的；
 * 炸弹掉了、被捡起来只发给进攻方；卡住只发本队的。击杀、下包、拆包、回合这些人人都知道，都发。
 */
export function visibleTo(match: Match, team: TeamId, e: MatchEvent): boolean {
    const ours = (id: string) => match.agent(id)?.team === team;
    const seen = (id: string) => match.known(team).get(id)?.visible === true;
    switch (e.type) {
        case "shot":
            return ours(e.from) || seen(e.from);
        case "impact":
            return ours(e.by) || (e.victim !== null && (ours(e.victim) || seen(e.victim)));
        case "bomb-dropped":
        case "bomb-picked":
            return match.sideOf(team) === "attack";
        case "stuck":
            return ours(e.agent);
        default:
            return true;
    }
}
