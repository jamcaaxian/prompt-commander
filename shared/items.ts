// 24 种道具的数据定义。效果在 server/game/items.ts 实现。

export type Rarity = "common" | "rare" | "epic" | "legendary";
export type ItemKind = "active" | "passive";
/** 主动道具的目标方式：none=对自己，point=地图上的点，enemy=一个看得见的敌人，front=身前 */
export type Targeting = "none" | "point" | "enemy" | "front";
export type ItemCategory = "weapon" | "survive" | "move" | "vision" | "terrain" | "card";

export interface ItemDef {
  id: string;
  name: string;
  kind: ItemKind;
  rarity: Rarity;
  category: ItemCategory;
  desc: string;
  /** 主动道具：可用次数，0 = 无限次（靠冷却） */
  charges?: number;
  cooldown?: number;
  targeting?: Targeting;
  /** 目标点的最远距离 */
  range?: number;
}

export const RARITY_NAMES: Record<Rarity, string> = { common: "普通", rare: "稀有", epic: "史诗", legendary: "传说" };
export const RARITY_COLORS: Record<Rarity, string> = {
  common: "#b9c3d0",
  rare: "#7cc4f5",
  epic: "#c3a2f7",
  legendary: "#ffc76b",
};
export const CATEGORY_NAMES: Record<ItemCategory, string> = {
  weapon: "武器",
  survive: "生存",
  move: "机动",
  vision: "视野",
  terrain: "地形",
  card: "选卡",
};

const list: ItemDef[] = [
  // 武器（被动）
  { id: "weapon_up", name: "武器强化", kind: "passive", rarity: "common", category: "weapon", desc: "武器升 1 级：更疼、更快（满级后每次 +10% 伤害）。" },
  { id: "twin", name: "双发", kind: "passive", rarity: "rare", category: "weapon", desc: "每次开火多打一发。" },
  { id: "pierce", name: "穿透弹", kind: "passive", rarity: "rare", category: "weapon", desc: "子弹能穿过 1 个人继续飞。" },
  { id: "explosive", name: "爆炸弹", kind: "passive", rarity: "rare", category: "weapon", desc: "子弹命中时小范围爆炸（50% 伤害）。" },
  { id: "reload", name: "快速装填", kind: "passive", rarity: "common", category: "weapon", desc: "射速 +25%。" },
  { id: "lifesteal", name: "吸血弹", kind: "passive", rarity: "epic", category: "weapon", desc: "造成伤害的 10% 变成自己的血。" },
  // 生存
  { id: "shield", name: "护盾", kind: "active", rarity: "common", category: "survive", desc: "3 秒内挡住正面来的所有伤害。", charges: 0, cooldown: 15, targeting: "none" },
  { id: "repair", name: "回血包", kind: "active", rarity: "common", category: "survive", desc: "回复 30% 血量（能用 2 次）。", charges: 2, cooldown: 1, targeting: "none" },
  { id: "armor", name: "加厚外壳", kind: "passive", rarity: "common", category: "survive", desc: "最大血量 +20%。" },
  { id: "totem", name: "不死护符", kind: "passive", rarity: "legendary", category: "survive", desc: "受到致命伤害时留 1 滴血并无敌 1.5 秒，只生效一次。" },
  { id: "berserk", name: "残血狂暴", kind: "passive", rarity: "rare", category: "survive", desc: "血量低于 30% 时伤害 +40%。" },
  // 机动
  { id: "dash", name: "冲刺", kind: "active", rarity: "common", category: "move", desc: "朝一个方向瞬间冲出 4 格。", charges: 0, cooldown: 6, targeting: "point", range: 4 },
  { id: "blink", name: "闪现", kind: "active", rarity: "rare", category: "move", desc: "瞬移到 8 格内看得见的空地。", charges: 0, cooldown: 12, targeting: "point", range: 8 },
  { id: "engine", name: "跑得快", kind: "passive", rarity: "common", category: "move", desc: "移动速度 +15%。" },
  // 视野
  { id: "radar", name: "雷达", kind: "active", rarity: "common", category: "vision", desc: "1.5 秒内看到 15 格内所有敌人（隔着墙也行）。", charges: 0, cooldown: 10, targeting: "none" },
  { id: "eagle", name: "望远镜", kind: "passive", rarity: "common", category: "vision", desc: "视野半径 +2。" },
  { id: "smoke", name: "烟雾弹", kind: "active", rarity: "common", category: "vision", desc: "在目标点放一团烟，5 秒内谁都看不穿。", charges: 0, cooldown: 15, targeting: "point", range: 8 },
  { id: "cloak", name: "隐身", kind: "active", rarity: "rare", category: "vision", desc: "隐身 4 秒，开火会提前现形。", charges: 0, cooldown: 20, targeting: "none" },
  // 地形
  { id: "wall_builder", name: "造墙", kind: "active", rarity: "common", category: "terrain", desc: "在身前立起 3 格软墙（能用 3 次）。", charges: 3, cooldown: 1, targeting: "front" },
  { id: "dynamite", name: "炸药包", kind: "active", rarity: "common", category: "terrain", desc: "扔到目标点，1 秒后爆炸，炸碎附近的墙和箱子，造成 120 伤害（能用 2 次）。", charges: 2, cooldown: 2, targeting: "point", range: 6 },
  { id: "turret", name: "小炮台", kind: "active", rarity: "epic", category: "terrain", desc: "在身前放一座自动开火的小炮台，持续 15 秒。", charges: 0, cooldown: 25, targeting: "front" },
  // 选卡
  { id: "double_pick", name: "双倍选择", kind: "passive", rarity: "rare", category: "card", desc: "下一轮可以拿 2 张。" },
  { id: "more_options", name: "多一张卡", kind: "passive", rarity: "rare", category: "card", desc: "以后每轮从 4 张里选。" },
  { id: "reroll", name: "重抽券", kind: "passive", rarity: "common", category: "card", desc: "下一轮可以重抽一次。" },
];

export const ITEMS: Record<string, ItemDef> = Object.fromEntries(list.map((i) => [i.id, i]));
export const ITEM_LIST = list;
