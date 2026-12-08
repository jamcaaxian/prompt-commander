// 头像（圆脸）、成就和积分规则：服务端（判定、存储）和客户端（显示）共用。

export interface FaceDef {
  id: string;
  name: string;
  /** 需要先解锁这个成就 */
  unlock?: string;
}

export const FACES: FaceDef[] = [
  { id: "round", name: "圆圆眼" },
  { id: "dot", name: "豆豆眼" },
  { id: "happy", name: "眯眯笑" },
  { id: "sleepy", name: "困困眼" },
  { id: "wink", name: "眨眨眼" },
  { id: "star", name: "星星眼", unlock: "first_win" },
  { id: "shades", name: "墨镜", unlock: "five_kills" },
  { id: "heart", name: "爱心眼", unlock: "chatty" },
  { id: "angry", name: "怒目", unlock: "streak3" },
  { id: "spiral", name: "晕晕眼", unlock: "comeback" },
  { id: "cyclops", name: "独眼", unlock: "sharpshooter" },
];
export const FACE_MAP = Object.fromEntries(FACES.map((f) => [f.id, f]));

export interface AchievementDef {
  id: string;
  /** 也是称号 */
  name: string;
  desc: string;
}

export const ACHIEVEMENTS: AchievementDef[] = [
  { id: "debut", name: "初次登场", desc: "打完第一局" },
  { id: "first_win", name: "首胜", desc: "第一次拿到第 1 名" },
  { id: "streak3", name: "三连冠", desc: "连续 3 局拿到第 1 名" },
  { id: "five_kills", name: "五杀", desc: "一局里击败 5 个敌人" },
  { id: "hundred_kills", name: "百人斩", desc: "累计击败 100 个敌人" },
  { id: "comeback", name: "残血翻盘", desc: "血量不到 10% 时赢下一局" },
  { id: "pacifist", name: "不战而胜", desc: "一个人都没打倒就赢了" },
  { id: "zone_survivor", name: "圈中之王", desc: "缩圈后仍然活到最后" },
  { id: "chatty", name: "话痨", desc: "一局里对智能体说 20 句话" },
  { id: "tactician", name: "战术大师", desc: "一局里用遍带进场的 4 个战术" },
  { id: "demolisher", name: "拆迁队", desc: "累计打碎 50 个补给箱" },
  { id: "sharpshooter", name: "神枪手", desc: "在 15 格外击败敌人" },
  { id: "team_star", name: "团队之星", desc: "组队获胜且全队伤害最高" },
  { id: "veteran", name: "老兵", desc: "累计打满 50 局" },
];
export const ACHIEVEMENT_MAP = Object.fromEntries(ACHIEVEMENTS.map((a) => [a.id, a]));

/** 按名次给的积分（第 1 名起）；更靠后的名次都给最后一个数 */
export const PLACE_POINTS = [10, 7, 5, 3, 1];
export const KILL_POINTS = 2;

export function placePoints(place: number): number {
  return PLACE_POINTS[Math.min(PLACE_POINTS.length, Math.max(1, place)) - 1];
}
