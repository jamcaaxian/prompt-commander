// 60 个道具的数据定义（设计文档第 7.1 节）。效果在 server/game/items.ts 实现。

export type Rarity = "common" | "rare" | "epic" | "legendary";
export type ItemKind = "active" | "passive";
/** 主动道具的目标方式：none=对自己，point=地图上的点，enemy=一个看得见的敌人，front=身前 */
export type Targeting = "none" | "point" | "enemy" | "front";

export interface ItemDef {
  id: string;
  code: string;
  name: string;
  kind: ItemKind;
  rarity: Rarity;
  category: "A" | "B" | "C" | "D" | "E" | "F";
  desc: string;
  /** 主动道具：可用次数，0 = 无限次（靠冷却） */
  charges?: number;
  cooldown?: number;
  targeting?: Targeting;
  /** 目标点的最远距离 */
  range?: number;
}

export const RARITY_NAMES: Record<Rarity, string> = {
  common: "普通",
  rare: "稀有",
  epic: "史诗",
  legendary: "传说",
};
export const RARITY_COLORS: Record<Rarity, string> = {
  common: "#c8c8c8",
  rare: "#4aa8ff",
  epic: "#c070ff",
  legendary: "#ffb030",
};
export const CATEGORY_NAMES = {
  A: "武器升级",
  B: "生存与机动",
  C: "信息与迷雾",
  D: "地形与陷阱",
  E: "规则 / 元卡",
  F: "Agent 能力",
} as const;

const list: ItemDef[] = [
  // A. 武器升级
  { id: "weapon_up", code: "A1", name: "武器强化", kind: "passive", rarity: "common", category: "A", desc: "当前武器等级 +1（满级后改为伤害 +10%）。" },
  { id: "twin", code: "A2", name: "双联装", kind: "passive", rarity: "rare", category: "A", desc: "每次开火多射一发平行子弹。" },
  { id: "pierce", code: "A3", name: "穿甲弹芯", kind: "passive", rarity: "rare", category: "A", desc: "子弹可以穿透 1 个目标。" },
  { id: "explosive", code: "A4", name: "高爆弹头", kind: "passive", rarity: "rare", category: "A", desc: "命中后产生小范围溅射（50% 伤害）。" },
  { id: "reload", code: "A5", name: "快速装填", kind: "passive", rarity: "common", category: "A", desc: "射速 +25%。" },
  { id: "barrel", code: "A6", name: "延长枪管", kind: "passive", rarity: "common", category: "A", desc: "射程 +30%。" },
  { id: "sidearm", code: "A7", name: "副武器", kind: "passive", rarity: "rare", category: "A", desc: "获得第二把随机武器，Agent 可以切换。" },
  { id: "fusion", code: "A8", name: "武器融合", kind: "passive", rarity: "legendary", category: "A", desc: "主副武器融合：开火时两把武器同时发射（没有副武器会先送你一把）。" },
  { id: "element", code: "A9", name: "元素附魔", kind: "passive", rarity: "epic", category: "A", desc: "子弹附加随机元素：火（燃烧）/ 冰（减速）/ 电（连锁到附近敌人）。" },
  { id: "lifesteal", code: "A10", name: "吸血弹", kind: "passive", rarity: "epic", category: "A", desc: "造成伤害的 10% 回复自身。" },
  // B. 生存与机动
  { id: "shield", code: "B1", name: "能量护盾", kind: "active", rarity: "common", category: "B", desc: "3 秒内免疫正面伤害。", charges: 0, cooldown: 15, targeting: "none" },
  { id: "dash", code: "B2", name: "冲刺", kind: "active", rarity: "common", category: "B", desc: "朝目标方向瞬间冲刺 4 格。", charges: 0, cooldown: 6, targeting: "point", range: 4 },
  { id: "blink", code: "B3", name: "短距传送", kind: "active", rarity: "rare", category: "B", desc: "传送到视野内 8 格内任意空地。", charges: 0, cooldown: 12, targeting: "point", range: 8 },
  { id: "repair", code: "B4", name: "修理包", kind: "active", rarity: "common", category: "B", desc: "回复 30% 血量（2 次）。", charges: 2, cooldown: 1, targeting: "none" },
  { id: "armor", code: "B5", name: "装甲板", kind: "passive", rarity: "common", category: "B", desc: "最大血量 +20%。" },
  { id: "engine", code: "B6", name: "引擎超频", kind: "passive", rarity: "common", category: "B", desc: "移速 +15%。" },
  { id: "grass_master", code: "B7", name: "草丛专精", kind: "passive", rarity: "rare", category: "B", desc: "在草丛中只有贴身才会被发现，并且每秒回 2 血。" },
  { id: "berserk", code: "B8", name: "残血狂暴", kind: "passive", rarity: "rare", category: "B", desc: "血量低于 30% 时伤害 +40%。" },
  { id: "decoy", code: "B9", name: "替身", kind: "active", rarity: "epic", category: "B", desc: "原地留下一个会动的假身，真身隐身 2 秒。", charges: 0, cooldown: 18, targeting: "point", range: 10 },
  { id: "totem", code: "B10", name: "不死图腾", kind: "passive", rarity: "legendary", category: "B", desc: "受到致命伤害时保留 1 血并无敌 1.5 秒，一次性。" },
  // C. 信息与迷雾
  { id: "radar", code: "C1", name: "雷达脉冲", kind: "active", rarity: "common", category: "C", desc: "显示 15 格内所有敌人位置 1.5 秒。", charges: 0, cooldown: 10, targeting: "none" },
  { id: "scout", code: "C2", name: "侦察无人机", kind: "active", rarity: "rare", category: "C", desc: "放出一架飞向目标点的无人机，提供额外视野 10 秒。", charges: 0, cooldown: 20, targeting: "point", range: 20 },
  { id: "eagle", code: "C3", name: "鹰眼", kind: "passive", rarity: "common", category: "C", desc: "视野半径 +2。" },
  { id: "thermal", code: "C4", name: "热成像", kind: "passive", rarity: "rare", category: "C", desc: "能看见草丛里和隐身中的敌人（视野内）。" },
  { id: "listener", code: "C5", name: "监听器", kind: "passive", rarity: "common", category: "C", desc: "声音线索更精确（方向 + 距离）。" },
  { id: "smoke", code: "C6", name: "烟雾弹", kind: "active", rarity: "common", category: "C", desc: "在目标点释放半径 3 的烟雾，阻挡所有人视线 5 秒。", charges: 0, cooldown: 15, targeting: "point", range: 8 },
  { id: "cloak", code: "C7", name: "光学迷彩", kind: "active", rarity: "rare", category: "C", desc: "隐身 4 秒，开火会提前解除。", charges: 0, cooldown: 20, targeting: "none" },
  { id: "fake_signal", code: "C8", name: "假信号", kind: "active", rarity: "rare", category: "C", desc: "在目标点制造假的枪声和假的雷达点。", charges: 0, cooldown: 15, targeting: "point", range: 30 },
  { id: "informant", code: "C9", name: "情报贩子", kind: "active", rarity: "rare", category: "C", desc: "立刻知道当前血量最低的敌人位置。", charges: 0, cooldown: 20, targeting: "none" },
  { id: "flare", code: "C10", name: "全图照明", kind: "active", rarity: "legendary", category: "C", desc: "所有人的迷雾消失 2 秒（你也会被看见）。", charges: 1, cooldown: 1, targeting: "none" },
  // D. 地形与陷阱
  { id: "wall_builder", code: "D1", name: "建墙器", kind: "active", rarity: "common", category: "D", desc: "在身前放置 3 格砖墙（3 次）。", charges: 3, cooldown: 1, targeting: "front" },
  { id: "steel_plate", code: "D2", name: "钢板", kind: "active", rarity: "rare", category: "D", desc: "在身前放置 1 格钢墙（2 次）。", charges: 2, cooldown: 1, targeting: "front" },
  { id: "dynamite", code: "D3", name: "炸药包", kind: "active", rarity: "common", category: "D", desc: "扔到目标点，1 秒后爆炸，炸毁半径 2 内的砖墙并造成 120 伤害（2 次）。", charges: 2, cooldown: 2, targeting: "point", range: 6 },
  { id: "portal", code: "D4", name: "传送门", kind: "active", rarity: "epic", category: "D", desc: "在脚下和目标点各放一个传送门，所有人都能用，持续 30 秒。", charges: 0, cooldown: 30, targeting: "point", range: 14 },
  { id: "slow_field", code: "D5", name: "减速力场", kind: "active", rarity: "rare", category: "D", desc: "目标点半径 2.5 内的敌人减速 50%，持续 6 秒。", charges: 0, cooldown: 15, targeting: "point", range: 10 },
  { id: "turret", code: "D6", name: "炮台", kind: "active", rarity: "epic", category: "D", desc: "放置一座自动炮台，持续 15 秒。", charges: 0, cooldown: 25, targeting: "front" },
  { id: "tripwire", code: "D7", name: "绊雷", kind: "active", rarity: "common", category: "D", desc: "在目标点放置隐形绊线，触发时暴露敌人 3 秒并减速 2 秒（3 次）。", charges: 3, cooldown: 1, targeting: "point", range: 6 },
  { id: "grass_seeder", code: "D8", name: "种草机", kind: "active", rarity: "common", category: "D", desc: "在目标点周围种出一片草丛（2 次）。", charges: 2, cooldown: 1, targeting: "point", range: 6 },
  { id: "ice_spray", code: "D9", name: "冰面喷雾", kind: "active", rarity: "common", category: "D", desc: "把目标点周围变成冰面（2 次）。", charges: 2, cooldown: 1, targeting: "point", range: 8 },
  { id: "mirror", code: "D10", name: "镜面墙", kind: "active", rarity: "rare", category: "D", desc: "在身前放置一面会反弹子弹的墙（2 次）。", charges: 2, cooldown: 1, targeting: "front" },
  // E. 规则 / 元卡
  { id: "double_pick", code: "E1", name: "双倍选择", kind: "passive", rarity: "rare", category: "E", desc: "下一轮可以选 2 张。" },
  { id: "more_options", code: "E2", name: "更多选项", kind: "passive", rarity: "rare", category: "E", desc: "之后每轮从 4 张里选。" },
  { id: "reroll", code: "E3", name: "重抽券", kind: "passive", rarity: "common", category: "E", desc: "下一轮可以重抽一次。" },
  { id: "delayed", code: "E4", name: "延迟满足", kind: "passive", rarity: "rare", category: "E", desc: "本轮不拿别的，下一轮稀有度至少为史诗。" },
  { id: "gambler", code: "E5", name: "赌徒", kind: "passive", rarity: "common", category: "E", desc: "下一轮的卡全部背面朝上盲选，但必出稀有以上。" },
  { id: "peek", code: "E6", name: "偷窥", kind: "passive", rarity: "rare", category: "E", desc: "下一轮能看到一个随机对手的选项和他的选择。" },
  { id: "plunder", code: "E7", name: "掠夺", kind: "passive", rarity: "epic", category: "E", desc: "击杀敌人时，随机获得对方一个道具。" },
  { id: "hoard", code: "E8", name: "囤积", kind: "passive", rarity: "rare", category: "E", desc: "主动道具槽 +1。" },
  { id: "duplicate", code: "E9", name: "复制", kind: "active", rarity: "epic", category: "E", desc: "复制你已有的另一个主动道具，放进这个槽位。", charges: 1, cooldown: 1, targeting: "none" },
  { id: "curse", code: "E10", name: "诅咒卡", kind: "active", rarity: "rare", category: "E", desc: "让一个看得见的敌人下一轮只能从 2 张里选。", charges: 1, cooldown: 1, targeting: "enemy", range: 20 },
  // F. Agent 能力
  { id: "overclock", code: "F1", name: "超频思考", kind: "passive", rarity: "rare", category: "F", desc: "大脑的最短思考间隔缩短 40%。" },
  { id: "memory_up", code: "F2", name: "扩容记忆", kind: "passive", rarity: "common", category: "F", desc: "Agent 记忆节点容量 +50%。" },
  { id: "tactic_core", code: "F3", name: "战术核心", kind: "passive", rarity: "rare", category: "F", desc: "可同时运行的战术脚本数 +1。" },
  { id: "second_opinion", code: "F4", name: "第二意见", kind: "passive", rarity: "epic", category: "F", desc: "大脑每次思考后会再复核一轮（看到动作结果后可以修正）。" },
  { id: "omniscience", code: "F5", name: "战场全知 1 秒", kind: "active", rarity: "epic", category: "F", desc: "把一次无迷雾的完整敌人位置交给 Agent（只给 Agent，不给玩家画面）（2 次）。", charges: 2, cooldown: 5, targeting: "none" },
  { id: "rush_order", code: "F6", name: "指令加急", kind: "active", rarity: "common", category: "F", desc: "玩家下一条命令会打断 Agent 当前思考并立即执行（3 次）。", charges: 3, cooldown: 1, targeting: "none" },
  { id: "predict_chip", code: "F7", name: "预判芯片", kind: "passive", rarity: "rare", category: "F", desc: "反射层瞄准自动计算敌人移动预判。" },
  { id: "replay", code: "F8", name: "复盘", kind: "passive", rarity: "common", category: "F", desc: "受到伤害时，Agent 立即得到「谁从哪打的我」的精确信息。" },
  { id: "jammer", code: "F9", name: "干扰器", kind: "active", rarity: "rare", category: "F", desc: "让一个看得见的敌人 Agent 接下来 10 秒的观察数据有大量噪声。", charges: 0, cooldown: 25, targeting: "enemy", range: 20 },
  { id: "hacker", code: "F10", name: "黑客", kind: "active", rarity: "legendary", category: "F", desc: "篡改一个敌人下一轮的自动选卡：如果他没自己选，就只能拿到最差的那张。", charges: 1, cooldown: 1, targeting: "enemy", range: 30 },
];

export const ITEMS: Record<string, ItemDef> = Object.fromEntries(list.map((i) => [i.id, i]));
export const ITEM_LIST = list;
