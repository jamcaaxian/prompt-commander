// 8 种开局武器。行为在 server/game/sim.ts 实现。

export type WeaponId = "cannon" | "mg" | "sniper" | "shotgun" | "bounce" | "mortar" | "laser" | "missile";

export interface WeaponDef {
  id: WeaponId;
  name: string;
  /** 一句话特点（卡片上显示） */
  tagline: string;
  desc: string;
  cooldown: number; // 秒
  damage: number;
  range: number; // 格
  speed: number; // 子弹速度 格/秒（0 = 即时或特殊）
  /** 给智能体看的用法提示 */
  agentHint: string;
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  cannon: {
    id: "cannon", name: "标准弹", tagline: "没有短板",
    desc: "中速单发，伤害和射程都中规中矩。",
    cooldown: 0.6, damage: 20, range: 12, speed: 11,
    agentHint: "普通直线子弹，会被墙和箱子挡住。",
  },
  mg: {
    id: "mg", name: "连发枪", tagline: "贴脸压制",
    desc: "射速很快，单发伤害低，射程短。",
    cooldown: 0.12, damage: 5, range: 7, speed: 13,
    agentHint: "射程只有 7 格，需要贴近敌人。",
  },
  sniper: {
    id: "sniper", name: "狙击枪", tagline: "远处一枪",
    desc: "蓄力 1 秒，射程很远、伤害很高；蓄力时会露出瞄准线。",
    cooldown: 1.2, damage: 55, range: 26, speed: 26,
    agentHint: "开火前要蓄力 1 秒，蓄力时移动变慢；对移动目标要预判。",
  },
  shotgun: {
    id: "shotgun", name: "霰弹枪", tagline: "近身爆发",
    desc: "一次打出一扇 5 发子弹，越近越疼。",
    cooldown: 1.0, damage: 9, range: 6, speed: 12,
    agentHint: "5 发扇形，3 格内全中伤害最高。",
  },
  bounce: {
    id: "bounce", name: "弹弹球", tagline: "拐弯打人",
    desc: "子弹会在墙上反弹 2 次。",
    cooldown: 0.7, damage: 16, range: 20, speed: 10,
    agentHint: "子弹撞墙反弹 2 次，可以朝墙打让子弹拐弯打到墙后的人。",
  },
  mortar: {
    id: "mortar", name: "抛射炮", tagline: "隔墙轰炸",
    desc: "抛物线越过墙，落点有提示，0.8 秒后爆炸。",
    cooldown: 1.6, damage: 30, range: 12, speed: 0,
    agentHint: "落在瞄准点（最远 12 格），无视墙，0.8 秒后爆炸，半径 1.5。可以打迷雾里的人。",
  },
  laser: {
    id: "laser", name: "激光", tagline: "持续照射",
    desc: "一直照着就一直掉血，照久了会过热停 2 秒。",
    cooldown: 0, damage: 30, range: 10, speed: 0,
    agentHint: "按住开火持续造成每秒 30 伤害，连续照射约 3 秒会过热停火 2 秒。",
  },
  missile: {
    id: "missile", name: "追踪弹", tagline: "会拐弯",
    desc: "慢悠悠的导弹，会拐弯追着目标跑，能被子弹打掉。",
    cooldown: 2.0, damage: 28, range: 22, speed: 5,
    agentHint: "导弹会自动转向你的当前目标，很慢但会拐弯。",
  },
};

export const WEAPON_IDS = Object.keys(WEAPONS) as WeaponId[];
export const MAX_WEAPON_LEVEL = 3;
