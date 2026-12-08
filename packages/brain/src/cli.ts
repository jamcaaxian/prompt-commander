// 模拟回归：固定种子跑 N 局机器人对打，统计卡住、回合时长和攻守胜率。
// 用法：pnpm --filter @pc/brain bots --matches 100 --seed 1
// 通过标准（第 2 步）：都打完、没人卡住，进攻方胜率 40%–60%，回合时长中位数 20–60 秒；不通过时退出码为 1。
import { parseArgs } from "node:util";
import { runBotMatch, type MatchResult } from "./run";

const { values } = parseArgs({
    options: { matches: { type: "string", default: "100" }, seed: { type: "string", default: "1" } }
});
const count = Number(values.matches);
const firstSeed = Number(values.seed);

const started = performance.now();
const results: MatchResult[] = [];
for (let i = 0; i < count; i++) {
    const result = await runBotMatch(firstSeed + i);
    results.push(result);
    if ((i + 1) % 10 === 0 || i + 1 === count) {
        console.error(`${i + 1}/${count} 局，${((performance.now() - started) / 1000).toFixed(0)} 秒`);
    }
}

const rounds = results.flatMap(r => r.rounds);
const pct = (n: number, of: number) => (of === 0 ? "-" : `${((n / of) * 100).toFixed(1)}%`);
const by = (items: readonly string[]) => {
    const counts = new Map<string, number>();
    for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
    return [...counts].map(([k, v]) => `${k} ${pct(v, items.length)}`).join("，");
};
const seconds = rounds.map(r => r.seconds).toSorted((a, b) => a - b);
const quantile = (q: number) =>
    seconds[Math.min(seconds.length - 1, Math.floor(q * seconds.length))]?.toFixed(1) ?? "-";
const attackWins = rounds.filter(r => r.side === "attack").length;
const planted = rounds.filter(r => r.planted !== null);
const unfinished = results.filter(r => !r.finished);
const stuck = results.reduce((s, r) => s + r.stuck, 0);
const teleports = results.reduce((s, r) => s + r.teleports, 0);
const jams = results.reduce((s, r) => s + r.jams, 0);

console.log(
    [
        `对局 ${results.length}（种子 ${firstSeed}–${firstSeed + count - 1}），没打完 ${unfinished.length}`,
        `回合 ${rounds.length}，平均每局 ${(rounds.length / Math.max(1, results.length)).toFixed(1)} 回合`,
        `进攻方胜率 ${pct(attackWins, rounds.length)}`,
        `回合时长（秒）：中位 ${quantile(0.5)}，10% ${quantile(0.1)}，90% ${quantile(0.9)}`,
        `结束方式：${by(rounds.map(r => r.reason))}`,
        `下包 ${pct(planted.length, rounds.length)}（${by(planted.map(r => r.planted ?? "?"))}），下包后进攻方胜率 ${pct(planted.filter(r => r.side === "attack").length, planted.length)}`,
        `卡住 ${stuck} 次，挪回导航网格 ${teleports} 次；被队友或敌人挡住 ${jams} 次（平均每回合 ${(jams / Math.max(1, rounds.length)).toFixed(2)}）`,
        `耗时 ${((performance.now() - started) / 1000).toFixed(1)} 秒`
    ].join("\n")
);
if (unfinished.length > 0) console.log(`没打完的种子：${unfinished.map(r => r.seed).join(", ")}`);
const worst = results.filter(r => r.stuck > 0).map(r => `${r.seed}(${r.stuck})`);
if (worst.length > 0) console.log(`有人卡住的种子：${worst.join(", ")}`);
const attackRate = attackWins / Math.max(1, rounds.length);
const median = seconds[Math.floor(seconds.length / 2)] ?? 0;
const failures = [
    unfinished.length > 0 && "有没打完的局",
    stuck + teleports > 0 && "有人卡住",
    (attackRate < 0.4 || attackRate > 0.6) && "进攻方胜率不在 40%–60%",
    (median < 20 || median > 60) && "回合时长中位数不在 20–60 秒"
].filter(f => f !== false);
console.log(failures.length === 0 ? "通过" : `不通过：${failures.join("，")}`);
process.exitCode = failures.length === 0 ? 0 : 1;
