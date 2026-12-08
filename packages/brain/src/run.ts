import { researchFacility, type GameMap } from "@pc/maps";
import { loadNav } from "@pc/nav";
import { Match, tickRate, type AgentSetup, type RoundSummary } from "@pc/sim";
import { Bots } from "./bots";

const names = ["灰隼", "铁砧", "白桦", "夜枭", "青石", "赤狐", "寒鸦", "北辰", "野狼", "磐石"];

/** 两队各 5 名机器人队员。 */
export const botRoster = (): AgentSetup[] =>
    names.map((name, i) => ({ id: `bot-${i + 1}`, name, team: i < 5 ? 0 : 1 }));

export type MatchResult = {
    seed: number;
    finished: boolean;
    score: [number, number];
    rounds: RoundSummary[];
    stuck: number;
    teleports: number;
    jams: number;
    /** 模拟时间（秒） */
    seconds: number;
};

/** 跑一局机器人对打，直到分出胜负（或者超过 maxMinutes 模拟分钟，算异常）。 */
export async function runBotMatch(
    seed: number,
    map: GameMap = researchFacility,
    maxMinutes = 45
): Promise<MatchResult> {
    const nav = await loadNav(map);
    const match = new Match({ map, nav, seed, agents: botRoster() });
    try {
        const bots = new Bots(match, seed ^ 0x5eed);
        const maxTicks = maxMinutes * 60 * tickRate;
        while (match.phase !== "done" && match.tick < maxTicks) match.step(bots.think());
        return {
            seed,
            finished: match.phase === "done",
            score: [match.score[0], match.score[1]],
            rounds: [...match.rounds],
            stuck: match.stats.stuck,
            teleports: match.stats.teleports,
            jams: match.stats.jams,
            seconds: match.tick / tickRate
        };
    } finally {
        match.destroy();
    }
}
