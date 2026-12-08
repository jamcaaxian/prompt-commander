// 全局常量：服务端与客户端共用。

export const TICK_RATE = 20; // 模拟频率（次/秒）
export const DT = 1 / TICK_RATE;

export const REGULAR_TIME = 600; // 常规时间（秒），之后开始缩圈
export const ZONE_SHRINK_TIME = 120; // 安全区从全图缩到最小用的秒数
export const ZONE_MIN_RADIUS = 2.5;
export const ZONE_DPS_BASE = 0.02; // 圈外每秒扣最大血量的比例
export const ZONE_DPS_STEP = 0.01; // 之后每 30 秒再多扣的比例
export const PICK_INTERVAL = 60; // 道具抽取间隔（秒）
export const PICK_WINDOW = 20; // 道具选择窗口（秒）
export const WEAPON_PICK_WINDOW = 25; // 开局武器选择窗口（秒）
export const SAY_COOLDOWN = 1.5; // 玩家对智能体说话的最短间隔（秒）
export const TACTIC_COOLDOWN = 0.8; // 战术按钮最短间隔（秒）
export const ORDER_LOCK = 20; // 玩家亲自下的战术 / 移动，智能体在这段时间内不会自己改掉（秒）

export const PLAYER_RADIUS = 0.42;
export const PLAYER_SPEED = 3.6; // 格/秒
export const PLAYER_MAX_HP = 800;
export const VISION_RADIUS = 7.5;
export const GRASS_REVEAL_DIST = 1.6; // 草丛里的人在此距离内才会被看到
export const BASE_ACTIVE_SLOTS = 3;
export const LOADOUT_SIZE = 4; // 每人带进场的战术按钮数

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 8;

/** 马卡龙配色：头像和角色颜色 */
export const AVATAR_COLORS = [
  "#ff9eb5", // 草莓
  "#ffb38a", // 蜜桃
  "#ffe07a", // 柠檬
  "#9be5c4", // 薄荷
  "#8fcdf5", // 天空
  "#b8a8f5", // 薰衣草
  "#e7a8f0", // 丁香
  "#ff8f8f", // 西柚
  "#b9e08c", // 抹茶
  "#7fdde6", // 汽水
  "#ffcd94", // 杏子
  "#d995bd", // 莓果
];
export const AVATAR_COLOR_NAMES = ["草莓", "蜜桃", "柠檬", "薄荷", "天空", "薰衣草", "丁香", "西柚", "抹茶", "汽水", "杏子", "莓果"];

/** 组队模式的两支队伍 */
export const TEAM_COLORS = ["#ff7fa3", "#62b8f0"];
export const TEAM_NAMES = ["粉队", "蓝队"];

export type GameMode = "ffa" | "2v2" | "3v3" | "4v4";
export const MODE_NAMES: Record<GameMode, string> = { ffa: "混战", "2v2": "2v2", "3v3": "3v3", "4v4": "4v4" };
export function teamSize(mode: GameMode): number {
  return mode === "ffa" ? 1 : Number(mode[0]);
}

export const DEFAULT_PORT = 8787;
