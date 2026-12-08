// 没有大模型时，按关键词理解玩家说的话；有大模型时也先用它立刻做出反应。

import { ITEMS } from "../../shared/items.ts";
import { TACTIC_MAP, type TacticId } from "../../shared/tactics.ts";

export interface Parsed {
  /** undefined = 没提战术；null = 自由发挥 */
  tactic?: TacticId | null;
  move?: { x: number; y: number; label: string };
  targetName?: string;
  /** 要用的道具 id */
  items: string[];
  understood: boolean;
  reply: string;
}

const TACTIC_WORDS: [TacticId | "free", RegExp][] = [
  ["free", /自由发挥|随便打|你看着办|自己打|自己看着办/],
  ["regroup", /抱团|跟着?队友|集合|一起走|靠拢/],
  ["cover", /掩护|支援|救一?下|帮队友|帮帮/],
  ["focus_weak", /最弱|残血|血最少|补刀|收割|血少的/],
  ["ambush", /草|埋伏|蹲|阴人|偷袭/],
  ["flank", /绕后|绕到|绕过去|包抄|侧面|背后/],
  ["kite", /游击|风筝|打了就跑|边打边退/],
  ["strafe", /走位|横移|躲子弹|闪避|拉扯|横跳/],
  ["crates", /拆箱|打箱|箱子/],
  ["supply", /补给|捡|装备|找道具/],
  ["zone", /进圈|安全区|跑毒|圈里|圈中/],
  ["hold", /守住|守点|别动|站住|原地|待着|蹲这/],
  ["scout", /侦察|巡逻|找人|探索|转一圈|看看/],
  ["steady", /稳|别冲|慢慢|对枪|保持距离/],
  ["survive", /撤|跑|逃|苟|保命|别死|后退|躲/],
  ["charge", /冲|干他|干掉|杀|进攻|攻击|莽|上啊|打他|打死/],
];

const DIRS: [RegExp, number, number, string][] = [
  [/左上|西北/, 0.22, 0.22, "左上"],
  [/右上|东北/, 0.78, 0.22, "右上"],
  [/左下|西南/, 0.22, 0.78, "左下"],
  [/右下|东南/, 0.78, 0.78, "右下"],
  [/中间|中心|中央|正中/, 0.5, 0.5, "中间"],
  [/左边?|西/, 0.2, 0.5, "左边"],
  [/右边?|东/, 0.8, 0.5, "右边"],
  [/上面|上边|上方|北/, 0.5, 0.2, "上面"],
  [/下面|下边|下方|南/, 0.5, 0.8, "下面"],
];

const ITEM_WORDS: [string, RegExp][] = [
  ["shield", /开盾|护盾|举盾|盾/],
  ["repair", /回血包|回血|加血|治疗|修一?下/],
  ["dash", /冲刺/],
  ["blink", /闪现/],
  ["radar", /雷达|扫描/],
  ["smoke", /烟雾|放烟/],
  ["cloak", /隐身/],
  ["wall_builder", /造墙|建墙|砌墙/],
  ["dynamite", /炸药/],
  ["turret", /炮台/],
];

export const HELP_TEXT = "可以说：冲、稳着打、撤、去蹲草、绕后、找补给、打最弱的、去左上、开盾、自由发挥……";

export function parseSpeech(text: string, ctx: { w: number; h: number; enemies: string[] }): Parsed {
  const s = text.replace(/\s+/g, "");
  const out: Parsed = { items: [], understood: false, reply: "" };
  const said: string[] = [];
  // 去哪
  const go = /(去|到|往|跑到|走到|移动到|前往)(地图)?(的)?/.exec(s);
  if (go) {
    const rest = s.slice(go.index + go[0].length);
    for (const [re, fx, fy, label] of DIRS) {
      const m = re.exec(rest);
      if (m && m.index <= 2) {
        out.move = { x: fx * ctx.w, y: fy * ctx.h, label };
        said.push(`去${label}`);
        break;
      }
    }
  }
  // 战术（「去左边草丛蹲着」= 先过去，再蹲草）
  for (const [id, re] of TACTIC_WORDS) {
    if (!re.test(s)) continue;
    if (id === "survive" && out.move && /跑到|跑去/.test(s)) continue;
    out.tactic = id === "free" ? null : id;
    said.push(id === "free" ? "自由发挥" : TACTIC_MAP[id].name);
    break;
  }
  // 打谁
  for (const name of [...ctx.enemies].sort((a, b) => b.length - a.length)) {
    const i = s.indexOf(name);
    if (i < 0) continue;
    if (/(别|不要|先别)打?$/.test(s.slice(Math.max(0, i - 3), i))) continue;
    out.targetName = name;
    said.push(`盯着 ${name} 打`);
    break;
  }
  // 用道具
  for (const [id, re] of ITEM_WORDS) {
    if (re.test(s)) {
      out.items.push(id);
      said.push(`用${ITEMS[id].name}`);
    }
  }
  out.understood = said.length > 0;
  out.reply = out.understood ? `收到：${said.join("，")}` : `没听懂「${text.slice(0, 20)}」。${HELP_TEXT}`;
  return out;
}
