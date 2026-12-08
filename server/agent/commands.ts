// 玩家命令：结构化命令由反射层立刻执行（同时告诉大脑），自由提示词只交给大脑。

import type { Game } from "../game/sim.ts";
import type { Player } from "../game/types.ts";
import type { Reflex } from "./reflex.ts";
import { resolvePlayer } from "./actions.ts";

export const COMMAND_HELP = [
  ["/go <地点>", "去某处：坐标 12,30 / 补给 / 中央 / 北 南 东 西 / 敌人名"],
  ["/attack <目标>", "优先攻击：敌人名、颜色（红）、最近、最弱"],
  ["/avoid <目标>", "回避某个敌人或地点"],
  ["/use <道具> [目标] [时机]", "用道具：/use 护盾、/use 冲刺 敌人、/use 护盾 受到攻击时"],
  ["/stance <姿态>", "激进 / 保守 / 潜行 / 游击 / 均衡"],
  ["/hold", "原地防守"],
  ["/retreat", "立刻撤退"],
  ["/plan <文本>", "给大脑一个长期计划（需要 LLM 大脑）"],
  ["/rule <条件> -> <动作>", "安装反射规则：/rule 血量<30% -> 使用 修理包; 撤退"],
  ["/pick <1/2/3>", "选卡"],
  ["/ask <问题>", "问大脑在想什么（不改变行为）"],
  ["/cancel", "取消当前移动目标、战术和指定目标"],
  ["/ping <x,y>", "在地图上标记一个点（也可以左键点地图）"],
];

export interface ParsedCommand {
  actions: Record<string, unknown>[];
  /** 交给大脑的文字（null = 不需要大脑） */
  brainText: string | null;
  /** 只能由大脑处理（没有大脑时提示玩家） */
  brainOnly: boolean;
  reply: string | null;
  error: string | null;
  rule?: { name: string; when: string; steps: unknown[] };
  cancel?: boolean;
  pick?: number;
}

function coords(s: string): [number, number] | null {
  const m = s.match(/(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)/);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

function place(g: Game, p: Player, rx: Reflex, s: string): { x: number; y: number; label: string } | { follow: string } | null {
  const c = coords(s);
  if (c) return { x: c[0], y: c[1], label: "" };
  const t = s.trim();
  if (/补给/.test(t)) {
    const sup = g.map.supplies
      .map((q, i) => ({ x: q.x + 0.5, y: q.y + 0.5, i }))
      .sort((a, b) => (g.supplyCd[a.i] > 0 ? 1 : 0) - (g.supplyCd[b.i] > 0 ? 1 : 0) || Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y))[0];
    return { x: sup.x, y: sup.y, label: "补给点" };
  }
  if (/中央|中心|center|middle/i.test(t)) return { x: g.map.w / 2, y: g.map.h / 2, label: "中央" };
  const dirs: Record<string, [number, number]> = { 北: [0, -1], 南: [0, 1], 东: [1, 0], 西: [-1, 0] };
  if (dirs[t[0]] && t.length <= 3) {
    let dx = 0;
    let dy = 0;
    for (const ch of t) if (dirs[ch]) {
      dx += dirs[ch][0];
      dy += dirs[ch][1];
    }
    return { x: Math.max(1.5, Math.min(g.map.w - 1.5, p.x + dx * 12)), y: Math.max(1.5, Math.min(g.map.h - 1.5, p.y + dy * 12)), label: t };
  }
  const e = resolvePlayer(g, p, t.replace(/的?位置|最后出现的?地方/g, ""));
  if (e) {
    const tr = rx.enemies.get(e.id);
    if (g.canSee(p, e)) return { follow: e.id };
    if (tr) return { x: tr.x, y: tr.y, label: `${e.name} 最后出现的位置` };
    return null;
  }
  return null;
}

/** 中文条件 → 表达式：血量<30% → hp < 0.3 */
export function normalizeCond(s: string): string {
  return s
    .replace(/(\d+(?:\.\d+)?)\s*%/g, (_, n) => String(Number(n) / 100))
    .replace(/血量|生命|血/g, "hp")
    .replace(/敌人距离|距离/g, "enemy_dist")
    .replace(/(看到|看见|发现)敌人/g, "enemy_visible")
    .replace(/(受到攻击|被打|挨打|受伤)/g, "hurt_recently")
    .replace(/有子弹飞来|子弹来了/g, "bullets_incoming > 0")
    .replace(/在草丛/g, "in_grass")
    .replace(/加时/g, "overtime")
    .replace(/并且|而且|且/g, " && ")
    .replace(/或者|或/g, " || ")
    .replace(/[＜]/g, "<")
    .replace(/[＞]/g, ">")
    .replace(/[＝]/g, "=")
    .replace(/时$/, "")
    .trim();
}

export function phraseToSteps(s: string): unknown[] {
  const steps: unknown[] = [];
  for (const raw of s.split(/[;；,，、]|然后|并/)) {
    const t = raw.trim();
    if (!t) continue;
    let m: RegExpMatchArray | null;
    if ((m = t.match(/^(?:use|使用|用|开|放)\s*(.+)$/i))) steps.push({ use: m[1].trim(), at: "target" });
    else if (/撤退|后撤|retreat|逃/i.test(t)) steps.push({ retreat: true, for: 2 });
    else if (/冲锋|冲上去|charge/i.test(t)) steps.push({ charge: true, for: 2 });
    else if (/开火|射击|fire/i.test(t)) steps.push({ fire: "burst", for: 1.5 });
    else if (/掩体|草丛|cover/i.test(t)) steps.push({ move_to: "cover", for: 3 });
    else if (/绕圈|转圈|orbit/i.test(t)) steps.push({ orbit: { radius: 4, dir: "cw" }, for: 3 });
    else if (/左移|向左/.test(t)) steps.push({ strafe: "left", for: 1 });
    else if (/右移|向右/.test(t)) steps.push({ strafe: "right", for: 1 });
    else if (/停|hold|别动/i.test(t)) steps.push({ hold: true, for: 1 });
    else steps.push({ use: t, at: "target" });
  }
  return steps;
}

export function parseCommand(g: Game, p: Player, rx: Reflex, text: string): ParsedCommand {
  const out: ParsedCommand = { actions: [], brainText: null, brainOnly: false, reply: null, error: null };
  const t = text.trim();
  if (!t.startsWith("/")) {
    out.brainText = t;
    out.brainOnly = true;
    return out;
  }
  const m = t.match(/^\/(\S+)\s*(.*)$/s);
  const cmd = (m?.[1] ?? "").toLowerCase();
  const arg = (m?.[2] ?? "").trim();
  out.brainText = t;
  switch (cmd) {
    case "go":
    case "去": {
      const pl = place(g, p, rx, arg);
      if (!pl) return { ...out, error: `看不懂地点「${arg}」` };
      if ("follow" in pl) out.actions.push({ tool: "follow", target: g.player(pl.follow)!.name });
      else out.actions.push({ tool: "move_to", x: pl.x, y: pl.y });
      out.reply = `收到，前往 ${arg}`;
      return out;
    }
    case "attack":
    case "打": {
      const target = arg || "nearest";
      if (/最近/.test(target)) out.actions.push({ tool: "set_target", target: "nearest" });
      else if (/最弱|血最少/.test(target)) out.actions.push({ tool: "set_target", target: "weakest" });
      else {
        const e = resolvePlayer(g, p, target);
        if (!e) return { ...out, error: `找不到敌人「${target}」` };
        out.actions.push({ tool: "set_target", target: e.name }, { tool: "follow", target: e.name });
      }
      out.actions.push({ tool: "fire_mode", mode: "auto" });
      out.reply = `收到，攻击 ${target}`;
      return out;
    }
    case "avoid": {
      const e = resolvePlayer(g, p, arg);
      if (e) out.actions.push({ tool: "retreat", from: e.name, seconds: 5 });
      else {
        const pl = place(g, p, rx, arg);
        if (!pl || "follow" in pl) return { ...out, error: `看不懂「${arg}」` };
        const a = Math.atan2(p.y - pl.y, p.x - pl.x);
        out.actions.push({ tool: "move_to", x: p.x + Math.cos(a) * 10, y: p.y + Math.sin(a) * 10 });
      }
      out.reply = `收到，回避 ${arg}`;
      return out;
    }
    case "use":
    case "用": {
      const parts = arg.split(/\s+/).filter(Boolean);
      if (!parts.length) return { ...out, error: "要用哪个道具？" };
      const item = parts[0];
      const rest = parts.slice(1).join(" ");
      if (/时|when|if|[<>=≤≥]|低于|高于|少于|多于/i.test(rest)) {
        const when = normalizeCond(rest.replace(/^(当|在|when|if)/i, ""));
        out.rule = { name: `用${item}`, when, steps: [{ use: item, at: "target" }] };
        out.reply = `收到，${rest}自动使用 ${item}`;
        return out;
      }
      const c = coords(rest);
      const act: Record<string, unknown> = { tool: "use_item", item };
      if (c) {
        act.x = c[0];
        act.y = c[1];
      } else if (rest) {
        const e = resolvePlayer(g, p, rest);
        if (e) act.target = e.name;
      } else {
        const tr = rx.targetId ? rx.enemies.get(rx.targetId) : null;
        if (tr) {
          act.x = tr.x;
          act.y = tr.y;
        }
      }
      out.actions.push(act);
      out.reply = `收到，使用 ${item}`;
      return out;
    }
    case "stance": {
      out.actions.push({ tool: "set_stance", stance: arg });
      out.reply = `收到，姿态：${arg}`;
      return out;
    }
    case "hold":
      out.actions.push({ tool: "hold" });
      out.reply = "收到，原地防守";
      return out;
    case "retreat":
      out.actions.push({ tool: "retreat", seconds: 4 });
      out.reply = "收到，撤退！";
      return out;
    case "plan":
      out.brainOnly = true;
      out.brainText = `【长期计划】${arg}`;
      return out;
    case "ask":
      out.brainOnly = true;
      out.brainText = `【玩家提问，请在 thought 里回答，不需要改变行为】${arg}`;
      return out;
    case "rule": {
      const [c, act] = arg.split(/->|→|=>|：|:/);
      if (!c || !act) return { ...out, error: "格式：/rule 条件 -> 动作，例如 /rule 血量<30% -> 使用 修理包; 撤退" };
      out.rule = { name: `指令规则${rx.rules.length + 1}`, when: normalizeCond(c), steps: phraseToSteps(act) };
      out.reply = `收到，安装规则：当 ${c.trim()} 时 ${act.trim()}`;
      return out;
    }
    case "pick": {
      const n = Number(arg);
      if (!Number.isInteger(n)) return { ...out, error: "用法：/pick 1" };
      out.pick = n - 1;
      out.brainText = null;
      return out;
    }
    case "cancel":
      out.cancel = true;
      out.reply = "已取消当前目标和战术";
      return out;
    case "ping": {
      const c = coords(arg);
      if (!c) return { ...out, error: "用法：/ping 20,30" };
      out.brainText = `【玩家在地图上标记了 (${c[0]}, ${c[1]})】`;
      out.actions.push({ tool: "move_to", x: c[0], y: c[1], fallbackOnly: true });
      return out;
    }
    default:
      return { ...out, error: `未知命令 /${cmd}，输入 /help 查看命令` };
  }
}
