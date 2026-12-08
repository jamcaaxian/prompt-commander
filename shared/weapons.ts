// 14 把开局武器的数据定义。行为在 server/game/weapons.ts 实现。

export type WeaponId =
  | "cannon"
  | "mg"
  | "sniper"
  | "shotgun"
  | "bounce"
  | "mortar"
  | "laser"
  | "missile"
  | "mines"
  | "flame"
  | "drill"
  | "freeze"
  | "grapple"
  | "drone";

export interface WeaponDef {
  id: WeaponId;
  code: string; // 设计文档编号
  name: string;
  desc: string;
  style: string;
  cooldown: number; // 秒
  damage: number;
  range: number; // 格
  speed: number; // 子弹速度 格/秒（0 = 即时或特殊）
  /** 给 Agent 看的用法提示 */
  agentHint: string;
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  cannon: {
    id: "cannon", code: "W1", name: "标准炮", style: "新手 / 通用",
    desc: "中速单发，中等伤害，没有短板。",
    cooldown: 0.6, damage: 20, range: 12, speed: 11,
    agentHint: "普通直线子弹，被砖墙/钢墙挡住。",
  },
  mg: {
    id: "mg", code: "W2", name: "连射机枪", style: "贴脸压制",
    desc: "高射速、低单发伤害、射程短。",
    cooldown: 0.12, damage: 5, range: 7, speed: 13,
    agentHint: "射程只有 7 格，需要贴近敌人。",
  },
  sniper: {
    id: "sniper", code: "W3", name: "狙击炮", style: "预判、蹲点",
    desc: "蓄力 1 秒，超远射程、高伤害，蓄力时会暴露红线。",
    cooldown: 1.2, damage: 55, range: 26, speed: 26,
    agentHint: "开火前要蓄力 1 秒且要停住不动最好；对移动目标需要预判。",
  },
  shotgun: {
    id: "shotgun", code: "W4", name: "散弹炮", style: "草丛伏击",
    desc: "扇形 5 发，近距离爆发。",
    cooldown: 1.0, damage: 9, range: 6, speed: 12,
    agentHint: "5 发扇形，3 格内全中伤害最高。",
  },
  bounce: {
    id: "bounce", code: "W5", name: "弹跳弹", style: "会算几何的 Agent",
    desc: "子弹可在墙上反弹 2 次。",
    cooldown: 0.7, damage: 16, range: 20, speed: 10,
    agentHint: "子弹撞墙反弹 2 次，可以用 aim_at 朝墙打让子弹拐弯打到墙后的人。",
  },
  mortar: {
    id: "mortar", code: "W6", name: "迫击炮", style: "隔墙打击、迷雾盲射",
    desc: "抛物线越过墙体，落点有 0.8 秒预警。",
    cooldown: 1.6, damage: 30, range: 12, speed: 0,
    agentHint: "落在瞄准点（最远 12 格），无视墙体，0.8 秒后爆炸，半径 1.5。可以打迷雾里听到声音的位置。",
  },
  laser: {
    id: "laser", code: "W7", name: "激光", style: "追踪瞄准",
    desc: "持续照射，命中即伤害，但会过热。",
    cooldown: 0, damage: 30, range: 10, speed: 0,
    agentHint: "按住开火持续造成每秒 30 伤害，连续照射约 3 秒会过热停火 2 秒。",
  },
  missile: {
    id: "missile", code: "W8", name: "追踪导弹", style: "信息战 + 远程骚扰",
    desc: "慢速、会转弯，可被打爆。",
    cooldown: 2.0, damage: 28, range: 22, speed: 5,
    agentHint: "导弹会自动转向你当前的目标（set_target），很慢但会拐弯。",
  },
  mines: {
    id: "mines", code: "W9", name: "地雷布设器", style: "陷阱流、心理战",
    desc: "不射击，在附近布置隐形地雷（最多 5 个）。",
    cooldown: 1.5, damage: 35, range: 4, speed: 0,
    agentHint: "开火 = 在瞄准点（4 格内）放一颗隐形地雷，敌人踩到爆炸。最多同时存在 5 颗。你没有子弹。",
  },
  flame: {
    id: "flame", code: "W10", name: "火焰喷射器", style: "清草、逼位",
    desc: "短距离持续伤害，可点燃草丛。",
    cooldown: 0.08, damage: 3, range: 3.5, speed: 7,
    agentHint: "射程 3.5 格，命中附加燃烧，会把草丛烧掉。",
  },
  drill: {
    id: "drill", code: "W11", name: "钻墙弹", style: "打迷雾里的人",
    desc: "可以穿过 1 层砖墙，伤害降低。",
    cooldown: 0.8, damage: 16, range: 14, speed: 11,
    agentHint: "子弹能穿过 1 格砖墙（穿过后伤害减半），钢墙仍会挡住。",
  },
  freeze: {
    id: "freeze", code: "W12", name: "冰冻炮", style: "控制流",
    desc: "伤害低，命中减速，叠满 4 层冻结 1 秒。",
    cooldown: 0.5, damage: 7, range: 11, speed: 11,
    agentHint: "每次命中减速 15%，4 层冻结敌人 1 秒（冻结时对方无法移动和开火）。",
  },
  grapple: {
    id: "grapple", code: "W13", name: "钩爪", style: "机动、离谱位移",
    desc: "把自己拉到墙边，或把敌人拉过来。",
    cooldown: 2.5, damage: 14, range: 9, speed: 20,
    agentHint: "钩中墙 = 把自己拉过去；钩中敌人 = 造成伤害、眩晕 0.5 秒并把它拉到你身边。",
  },
  drone: {
    id: "drone", code: "W14", name: "无人机舱", style: "指挥官带子机",
    desc: "放出一架小无人机自动跟随射击，本体不能开火。",
    cooldown: 8, damage: 8, range: 7, speed: 12,
    agentHint: "你本体不能开火；无人机跟随你并自动攻击 7 格内可见的敌人，被打掉 8 秒后重造。用 drone 工具可以命令它攻击指定目标或去某个点。",
  },
};

export const WEAPON_IDS = Object.keys(WEAPONS) as WeaponId[];
export const MAX_WEAPON_LEVEL = 3;
