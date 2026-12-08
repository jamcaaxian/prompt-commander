// 战术按钮、智能体性格：服务端（执行）和客户端（显示）共用。

export type TacticId =
  | "charge"
  | "steady"
  | "kite"
  | "flank"
  | "ambush"
  | "supply"
  | "survive"
  | "focus_weak"
  | "hold"
  | "scout"
  | "strafe"
  | "zone"
  | "crates"
  | "regroup"
  | "cover";

export interface TacticDef {
  id: TacticId;
  name: string;
  desc: string;
  /** 只有组队模式能用 */
  teamOnly?: boolean;
}

export const TACTICS: TacticDef[] = [
  { id: "charge", name: "冲锋", desc: "冲向最近的敌人猛攻" },
  { id: "steady", name: "稳打", desc: "保持在射程边缘对枪，利用掩体" },
  { id: "kite", name: "游击", desc: "打了就跑，始终保持最远距离" },
  { id: "flank", name: "绕后", desc: "绕到目标侧后方再开火" },
  { id: "ambush", name: "蹲草埋伏", desc: "找最近的草丛蹲着，敌人靠近才开火" },
  { id: "supply", name: "找补给", desc: "去最近的补给箱或掉落的道具" },
  { id: "survive", name: "撤退保命", desc: "远离敌人、找掩体、能回血就回血" },
  { id: "focus_weak", name: "集火最弱", desc: "盯着血最少的敌人打" },
  { id: "hold", name: "守点", desc: "原地防守，谁靠近打谁" },
  { id: "scout", name: "巡逻侦察", desc: "在地图上转一圈找敌人" },
  { id: "strafe", name: "拉扯走位", desc: "边打边不停横移躲子弹" },
  { id: "zone", name: "进圈", desc: "提前往安全区中心走" },
  { id: "crates", name: "拆箱子", desc: "打碎附近的补给箱拿道具" },
  { id: "regroup", name: "抱团", desc: "跟紧队友一起行动", teamOnly: true },
  { id: "cover", name: "掩护队友", desc: "去帮正在挨打的队友", teamOnly: true },
];
export const TACTIC_MAP = Object.fromEntries(TACTICS.map((t) => [t.id, t])) as Record<TacticId, TacticDef>;
export const DEFAULT_LOADOUT: TacticId[] = ["charge", "steady", "supply", "survive"];

export function isTacticId(s: unknown): s is TacticId {
  return typeof s === "string" && s in TACTIC_MAP;
}

export type PersonalityId = "brute" | "sneaky" | "strategist" | "survivor";

export interface PersonalityDef {
  id: PersonalityId;
  name: string;
  desc: string;
  /** 没有玩家指挥时的默认打法 */
  defaultTactic: TacticId;
  /** 血量低于这个比例就想撤 */
  retreatAt: number;
  /** 喜欢的武器（选卡建议用） */
  likes: string[];
  /** 给大模型的人设 */
  persona: string;
  /** 内置台词：开局、击杀、残血、受伤、胜利 */
  lines: Record<"start" | "kill" | "low" | "hurt" | "win", string[]>;
}

export const PERSONALITIES: PersonalityDef[] = [
  {
    id: "brute", name: "莽夫", desc: "见人就冲，残血才撤，嗓门大",
    defaultTactic: "charge", retreatAt: 0.15, likes: ["shotgun", "mg", "cannon"],
    persona: "你是一个热血莽撞的战士，喜欢正面硬刚，说话短、嗓门大、爱用感叹号。",
    lines: {
      start: ["冲就完事了！", "谁先来挨揍？", "今天手很热！"],
      kill: ["就这？", "下一个！", "爽！"],
      low: ["还能打！还能打！", "疼死了但不服！"],
      hurt: ["谁打我！", "有种别跑！"],
      win: ["莽就是王道！"],
    },
  },
  {
    id: "sneaky", name: "老六", desc: "爱蹲草、绕后、偷袭，阴阳怪气",
    defaultTactic: "ambush", retreatAt: 0.4, likes: ["sniper", "mortar", "bounce"],
    persona: "你是一个狡猾的老六，喜欢蹲草、绕后、打冷枪，说话阴阳怪气、爱嘲讽对手。",
    lines: {
      start: ["我先找个草丛……", "嘘，别出声。"],
      kill: ["没想到吧~", "草丛里有人哦。", "谢谢你送的人头~"],
      low: ["战略性撤退，懂？", "先溜了先溜了。"],
      hurt: ["哎哟，被发现了？", "偷袭可耻！（我除外）"],
      win: ["老六永不为奴。"],
    },
  },
  {
    id: "strategist", name: "军师", desc: "稳扎稳打，集火最弱，道具用得精",
    defaultTactic: "steady", retreatAt: 0.3, likes: ["bounce", "laser", "missile"],
    persona: "你是一个冷静的军师，讲究阵型、集火和时机，说话文绉绉、爱分析局势。",
    lines: {
      start: ["敌情未明，先稳住阵脚。", "知己知彼，百战不殆。"],
      kill: ["一切尽在计算之中。", "此人已不足为虑。"],
      low: ["暂避锋芒，以图后计。", "撤，保存实力。"],
      hurt: ["此乃诱敌之计……大概。", "失策了。"],
      win: ["运筹帷幄，决胜千里。"],
    },
  },
  {
    id: "survivor", name: "苟王", desc: "能不打就不打，往安全区靠，最后收割",
    defaultTactic: "kite", retreatAt: 0.5, likes: ["missile", "sniper", "mortar"],
    persona: "你是一个怕死但嘴硬的苟王，能不打就不打，专挑别人打完残血的时候收割，说话怂但嘴硬。",
    lines: {
      start: ["大家打，我看着。", "活着才有输出。"],
      kill: ["我只是路过……顺手。", "捡个漏，不客气。"],
      low: ["别打我别打我！", "我认输……骗你的！"],
      hurt: ["打错人了吧？", "我就是个路人啊！"],
      win: ["苟到最后就是赢！"],
    },
  },
];
export const PERSONALITY_MAP = Object.fromEntries(PERSONALITIES.map((p) => [p.id, p])) as Record<PersonalityId, PersonalityDef>;

export function isPersonalityId(s: unknown): s is PersonalityId {
  return typeof s === "string" && s in PERSONALITY_MAP;
}
