// 全局常量：服务端与客户端共用。

export const TICK_RATE = 20; // 模拟频率（次/秒）
export const DT = 1 / TICK_RATE;
export const SNAPSHOT_EVERY = 1; // 每几个 tick 推送一次快照

export const REGULAR_TIME = 600; // 常规时间（秒）
export const OVERTIME_DRAIN = 0.01; // 加时每秒扣最大血量的比例
export const PICK_INTERVAL = 60; // 道具抽取间隔（秒）
export const PICK_WINDOW = 20; // 道具选择窗口（秒）
export const WEAPON_PICK_WINDOW = 25; // 开局武器选择窗口（秒）
export const COMMAND_COOLDOWN = 2; // 玩家命令最短间隔（秒）
export const FORCE_MOVE_COOLDOWN = 3; // 强制移动冷却（秒）

export const PLAYER_RADIUS = 0.38;
export const PLAYER_SPEED = 3.6; // 格/秒
export const PLAYER_MAX_HP = 800;
export const VISION_RADIUS = 7;
export const GRASS_REVEAL_DIST = 1.6; // 草丛里的人在此距离内才会被看到
export const BASE_ACTIVE_SLOTS = 3;
export const CHIP_BUDGET = 100; // Agent 芯片点数上限

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 8;

export const PLAYER_COLORS = [
  "#e04848", // 红
  "#3c8ce0", // 蓝
  "#3cc060", // 绿
  "#e0b030", // 黄
  "#b050e0", // 紫
  "#30c8c8", // 青
  "#e07830", // 橙
  "#e060a8", // 粉
];
export const PLAYER_COLOR_NAMES = ["红", "蓝", "绿", "黄", "紫", "青", "橙", "粉"];

export const DEFAULT_PORT = 8787;
