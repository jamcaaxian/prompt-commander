import type { CommandContext, PlanRequest } from "@pc/protocol";
import type { ChatMessage } from "./model";

const weaponText = { pistol: "手枪", smg: "冲锋枪", rifle: "步枪", sniper: "狙击枪" } as const;
const phaseText = {
    buy: "购买阶段",
    live: "回合进行中",
    planted: "炸弹已安放",
    over: "回合结束",
    done: "整局结束"
} as const;
const bombText = {
    unknown: "不知道在哪",
    carried: "在进攻方身上",
    dropped: "掉在地上",
    planted: "已安放",
    defused: "已拆除",
    exploded: "已爆炸"
} as const;

/** 系统提示：游戏规则、计划格式、只能用给定的地名。尽量短，少用 token、回得快。 */
export const systemPrompt = `你是一款 5 对 5 战术射击游戏里的一名队员，听你的指挥官（玩家）用中文下指令。把指令翻译成 1 到 4 步计划，只输出一个 JSON 对象：{"say": "回话", "steps": [步骤]}。

say：你的回话，不超过 20 个字，口语，像队员在语音里回一句。做不了的时候说明原因，steps 给空数组。

每一步是下面之一：
{"do":"go","to":"地点名"}：去某处；加 "quiet":true 是静步走（慢，但没有脚步声）
{"do":"hold","at":"地点名","watch":"地点名","seconds":秒数}：守着。不写 at 就原地守；watch 是盯着哪个方向；不写 seconds 就一直守到下一条指令
{"do":"follow","who":"队友名字"}：跟着一名队友
{"do":"plant","site":"A"}：去包点下包，只有带着炸弹的进攻方能下；site 是 A 或 B，不写就去最近的
{"do":"defuse"}：去拆包，只有防守方、炸弹已安放时能拆
{"do":"auto"}：不再听具体指令，自己判断

规则：
- 地点名只能从「可用地点」里原样照抄，队友名字只能用「队友」里的。玩家说的是「地名别名」里的叫法时，换成对应的正式地名。
- 开枪、换枪、躲子弹由你自己处理，不写进计划。
- 指令跟对局无关，或者听不懂，就在 say 里说一句，steps 给空数组。
- 只输出 JSON，不写解释，不用 Markdown。`;

function describe(c: CommandContext): string {
    const me = c.me;
    const lines = [
        `你在${c.side === "attack" ? "进攻方" : "防守方"}，第 ${c.round + 1} 回合，${phaseText[c.phase]}，还剩 ${c.clock} 秒，比分 ${c.score[0]}:${c.score[1]}`,
        me.alive ?
            `你：${me.name}，在${me.place ?? "未知位置"}，血量 ${me.hp}，${me.armor ? "有护甲" : "无护甲"}，拿着${weaponText[me.weapon]}${me.bomb ? "，带着炸弹" : ""}${me.kit ? "，有拆弹器" : ""}`
        :   `你：${me.name}，已阵亡`,
        `队友：${c.teammates.map(t => (t.alive ? `${t.name}（在${t.place ?? "未知位置"}，血量 ${t.hp}）` : `${t.name}（阵亡）`)).join("；") || "无"}`,
        `敌人：${
            c.enemies
                .map(
                    e =>
                        `${e.secondsAgo < 1 ? "正在" : `${Math.round(e.secondsAgo)} 秒前在`}${e.place ?? "未知位置"}${e.alive ? "" : "（已阵亡）"}`
                )
                .join("；") || "尚无情报"
        }`,
        `炸弹：${bombText[c.bomb.state]}${c.bomb.place ? `，在${c.bomb.place}` : ""}${c.bomb.site ? `（${c.bomb.site} 点）` : ""}`,
        `正在执行：${c.current ?? "无"}`,
        `可用地点：${c.places.join("、")}`
    ];
    const aliases = Object.entries(c.aliases);
    if (aliases.length > 0) lines.push(`地名别名：${aliases.map(([alias, name]) => `${alias}=${name}`).join("、")}`);
    return lines.join("\n");
}

export function planMessages(request: PlanRequest): ChatMessage[] {
    let user = `${describe(request.context)}\n\n指令：${request.text}`;
    if (request.previous) {
        user += `\n\n这条指令的上一段计划（${request.previous}）已经走完。按这条指令接着给下一段；指令已经完成了，就回一句并给空数组。`;
    }
    return [
        { role: "system", content: systemPrompt },
        { role: "user", content: user }
    ];
}
