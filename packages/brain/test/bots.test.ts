import { describe, expect, it } from "vitest";
import { runBotMatch } from "../src";

describe("机器人对打", () => {
    it("一局能打完，比分合规，没有人卡住", async () => {
        const result = await runBotMatch(1);
        expect(result.finished).toBe(true);
        expect(Math.max(...result.score)).toBe(7);
        expect(result.rounds.length).toBe(result.score[0] + result.score[1]);
        expect(result.stuck).toBe(0);
        expect(result.teleports).toBe(0);
    });

    it("同一个种子打出来的每一回合都一样", async () => {
        const [a, b] = await Promise.all([runBotMatch(7), runBotMatch(7)]);
        expect(a.rounds).toEqual(b.rounds);
        expect(a.seconds).toBe(b.seconds);
    });

    // 完整的 100 局回归用 pnpm --filter @pc/brain bots；这里跑 20 局兜底，范围放宽一些
    it("20 局：都打完、没人卡住，攻守胜率不过分一边倒", { timeout: 60_000 }, async () => {
        const results = [];
        for (let seed = 101; seed <= 120; seed++) results.push(await runBotMatch(seed));
        const rounds = results.flatMap(r => r.rounds);
        const attackWins = rounds.filter(r => r.side === "attack").length / rounds.length;
        expect(results.every(r => r.finished)).toBe(true);
        expect(results.reduce((s, r) => s + r.stuck + r.teleports, 0)).toBe(0);
        expect(attackWins).toBeGreaterThan(0.3);
        expect(attackWins).toBeLessThan(0.7);
    });
});
