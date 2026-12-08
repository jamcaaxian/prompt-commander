// 客户端 <-> 服务端的数据格式：HTTP 接口（账号、资料、排行榜、管理）和 WebSocket 消息（大厅、房间、对局）。

import type { GameMode } from "./constants.ts";
import type { WeaponId } from "./weapons.ts";
import type { VisionSource } from "./tiles.ts";
import type { PersonalityId, TacticId } from "./tactics.ts";

// ---------------- 账号 ----------------

export interface UserStats {
  matches: number;
  wins: number;
  kills: number;
  points: number;
  crates: number;
}

export interface UserPublic {
  id: number;
  username: string;
  face: string;
  color: number;
  title: string; // 成就 id，空 = 不显示称号
  isAdmin: boolean;
  stats: UserStats;
  achievements: string[];
}

export interface UserSelf extends UserPublic {
  loadout: TacticId[];
  personality: PersonalityId;
}

export interface MatchSummary {
  id: number;
  endedAt: number; // 毫秒时间戳
  mode: GameMode;
  map: string;
  place: number;
  players: number;
  kills: number;
  points: number;
}

export interface LeaderRow {
  rank: number;
  username: string;
  face: string;
  color: number;
  title: string;
  points: number;
  wins: number;
  matches: number;
  kills: number;
}

export interface LlmSettings {
  baseUrl: string;
  apiKey: string; // 读取时只给打码后的样子
  model: string;
  /** 关掉深度思考（DeepSeek / 火山方舟），让智能体反应更快 */
  disableThinking: boolean;
  /** 每人每局最多调用次数，0 = 不限 */
  maxCallsPerMatch: number;
  /** 两次思考的最短间隔（秒） */
  thinkInterval: number;
}

export interface AdminSettings {
  llm: LlmSettings;
  /** Key 已经设置过（读取时 apiKey 为打码值） */
  hasKey: boolean;
}

// ---------------- 大厅与房间 ----------------

export type MapChoice = "random" | MapTheme;
export type MapTheme = "candy" | "island" | "factory";
export const MAP_NAMES: Record<MapTheme, string> = { candy: "糖果乐园", island: "海岛", factory: "工厂" };

export interface RoomSummary {
  id: string;
  name: string;
  mode: GameMode;
  players: number;
  max: number;
  phase: "lobby" | "game";
  host: string;
}

export interface RoomMember {
  id: string; // 真人：u<用户 id>；Bot：b<序号>
  name: string;
  face: string;
  color: number;
  title: string;
  team: number; // 混战时无意义
  ready: boolean;
  isBot: boolean;
  isHost: boolean;
  spectator: boolean;
  connected: boolean;
  personality: PersonalityId;
}

export interface RoomSettings {
  name: string;
  mode: GameMode;
  map: MapChoice;
  regularTime: number; // 秒
}

export interface RoomState {
  id: string;
  hostId: string;
  settings: RoomSettings;
  phase: "lobby" | "game";
  members: RoomMember[];
  /** 管理员配好了大模型 */
  llmReady: boolean;
}

export interface ChatLine {
  from: string;
  text: string;
  at: number;
}

// ---------------- 对局 ----------------

export interface CardOption {
  id: string; // 道具或武器 id
}

export interface PickOffer {
  round: number; // 0 = 开局武器
  kind: "weapon" | "item";
  options: CardOption[];
  picksLeft: number;
  rerolls: number;
  deadline: number; // 对局时间（秒）
  agentSuggestion: number | null;
}

export interface SlotView {
  itemId: string;
  charges: number; // -1 = 无限
  cooldown: number; // 剩余冷却秒
}

export interface PlayerView {
  id: string;
  name: string;
  color: number;
  face: string;
  team: number; // 混战为 -1
  x: number;
  y: number;
  aim: number;
  hp: number;
  maxHp: number;
  weapon: WeaponId;
  weaponLevel: number;
  alive: boolean;
  flags: string[]; // shield / cloak / charging / overheat / revealed / invuln / hurt
  /** 智能体的想法（只有自己、队友、观战者能看到） */
  thought?: string;
  /** 智能体喊出来的话（所有看得见的人都能看到） */
  say?: string;
  chargeLine?: number; // 狙击蓄力瞄准线长度
}

export interface SelfView extends PlayerView {
  slots: (SlotView | null)[];
  passives: Record<string, number>;
  weaponCooldown: number;
  heat: number;
  kills: number;
  /** 当前在执行的战术（null = 智能体自由发挥） */
  tactic: TacticId | null;
  /** 战术是玩家亲自点的 */
  tacticByPlayer: boolean;
  /** 正在去的点（玩家点地图） */
  moveTarget: { x: number; y: number } | null;
}

export interface BulletView {
  id: number;
  x: number;
  y: number;
  kind: string;
  color: number;
}

export interface ObjectView {
  id: number;
  kind: string; // turret / smoke / mortar_mark / dynamite / pickup
  x: number;
  y: number;
  r?: number;
  color: number;
  ttl?: number;
  hp?: number;
  itemId?: string;
}

export interface EffectView {
  kind: "hit" | "explosion" | "heal" | "teleport" | "laser" | "bounce" | "crate" | "muzzle" | "death" | "pickup";
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  r?: number;
  color?: number;
}

export interface ZoneView {
  x: number;
  y: number;
  r: number;
  /** 正在缩 */
  shrinking: boolean;
}

export interface Snapshot {
  t: number; // 对局时间（秒），开局选武器期间为负
  phase: "weapon_pick" | "battle" | "zone" | "ended";
  alive: number;
  self: SelfView | null;
  players: PlayerView[];
  bullets: BulletView[];
  objects: ObjectView[];
  effects: EffectView[];
  vision: VisionSource[];
  tileChanges: [number, number][];
  zone: ZoneView | null;
  spectating: boolean;
  /** 已经倒下的人（大家都知道） */
  dead: string[];
}

export interface RosterEntry {
  id: string;
  name: string;
  color: number;
  face: string;
  team: number;
  personality: PersonalityId;
  isBot: boolean;
}

export interface GameInit {
  w: number;
  h: number;
  tiles: number[];
  theme: MapTheme;
  you: string | null;
  mode: GameMode;
  roster: RosterEntry[];
  regularTime: number;
  loadout: TacticId[];
}

export interface LogEntry {
  t: number;
  kind: "system" | "event" | "thought" | "say" | "player" | "error" | "action";
  text: string;
  who?: string; // 相关玩家 id
}

export interface Standing {
  id: string;
  name: string;
  color: number;
  face: string;
  team: number;
  place: number;
  kills: number;
  damage: number;
  survived: number; // 秒
  llmCalls: number;
  points: number;
}

export interface EndResult {
  standings: Standing[];
  winnerTeam: number | null;
  thoughts: Record<string, LogEntry[]>;
  /** 本局新解锁的成就：玩家 id -> 成就 id 列表 */
  unlocked: Record<string, string[]>;
}

// ---------------- WebSocket 消息 ----------------

export type ServerMsg =
  | { t: "welcome"; user: UserSelf }
  | { t: "error"; message: string }
  | { t: "lobby"; rooms: RoomSummary[]; online: number }
  | { t: "room"; room: RoomState | null }
  | { t: "chat"; line: ChatLine }
  | { t: "init"; init: GameInit }
  | { t: "snap"; snap: Snapshot }
  | { t: "log"; entries: LogEntry[] }
  | { t: "offer"; offer: PickOffer | null }
  | { t: "end"; result: EndResult }
  | { t: "user"; user: UserSelf };

export type ClientMsg =
  | { t: "hello"; token: string }
  | { t: "createRoom"; name: string; mode: GameMode }
  | { t: "joinRoom"; roomId: string }
  | { t: "leaveRoom" }
  | { t: "chat"; text: string }
  | { t: "setTeam"; team: number }
  | { t: "setPersonality"; personality: PersonalityId }
  | { t: "ready"; ready: boolean }
  | { t: "spectate"; on: boolean }
  | { t: "roomSettings"; settings: Partial<RoomSettings> }
  | { t: "addBot" }
  | { t: "removeBot"; id: string }
  | { t: "balanceTeams" }
  | { t: "start" }
  | { t: "say"; text: string }
  | { t: "tactic"; id: TacticId | null }
  | { t: "moveTo"; x: number; y: number }
  | { t: "useItem"; slot: number }
  | { t: "pick"; index: number }
  | { t: "reroll" }
  | { t: "leaveGame" };
