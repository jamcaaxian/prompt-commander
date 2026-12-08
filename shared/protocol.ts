// 客户端 <-> 服务端 WebSocket 消息格式。

import type { AgentGraph, ModelProfile } from "./nodes.ts";
import type { WeaponId } from "./weapons.ts";
import type { VisionSource } from "./tiles.ts";

// ---------------- 大厅 ----------------

export interface LobbyPlayer {
  id: string;
  name: string;
  color: number;
  agentName: string;
  ready: boolean;
  isBot: boolean;
  isHost: boolean;
  usesLLM: boolean;
  connected: boolean;
  spectator: boolean;
}

export interface RoomSettings {
  regularTime: number; // 秒
  thinkBudget: number; // 每人每局最多 LLM 调用次数，0 = 不限
  mapSeed: number; // 0 = 随机
}

export interface LobbyState {
  players: LobbyPlayer[];
  settings: RoomSettings;
  phase: "lobby" | "game";
  hostId: string | null;
  lanUrls: string[];
}

// ---------------- 对局 ----------------

export interface CardOption {
  id: string; // 道具或武器 id
  hidden?: boolean; // 赌徒卡：背面朝上
}

export interface PickOffer {
  round: number; // 0 = 开局武器
  kind: "weapon" | "item";
  options: CardOption[];
  picksLeft: number;
  rerolls: number;
  deadline: number; // 对局时间（秒）
  agentSuggestion: number | null;
  peek?: { name: string; options: string[]; chosen: string | null };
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
  x: number;
  y: number;
  aim: number;
  hp: number;
  maxHp: number;
  weapon: WeaponId;
  weaponLevel: number;
  alive: boolean;
  flags: string[]; // shield / cloak / frozen / burning / slowed / charging / decoy / overheat / revealed
  thought?: string;
  chargeLine?: number; // 狙击蓄力红线长度
}

export interface SelfView extends PlayerView {
  secondWeapon: WeaponId | null;
  slots: (SlotView | null)[];
  passives: Record<string, number>;
  weaponCooldown: number;
  heat: number;
  forceCooldown: number;
  commandCooldown: number;
  stance: string;
  kills: number;
  rules: string[];
  tactics: string[];
}

export interface BulletView {
  id: number;
  x: number;
  y: number;
  kind: string;
  color: number; // 所属玩家颜色，-1 = 中立
}

export interface ObjectView {
  id: number;
  kind: string; // mine / turret / drone / scout / portal / smoke / slow_field / tripwire / mortar_mark / dynamite / fake_blip / radar_blip
  x: number;
  y: number;
  r?: number;
  color: number;
  ttl?: number;
  hp?: number;
}

export interface EffectView {
  kind: string; // explosion / hit / laser / chain / grapple / teleport / heal / build
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  r?: number;
}

export interface Snapshot {
  t: number; // 对局时间
  phase: "weapon_pick" | "battle" | "overtime" | "ended";
  alive: number;
  self: SelfView | null;
  players: PlayerView[];
  bullets: BulletView[];
  objects: ObjectView[];
  effects: EffectView[];
  vision: VisionSource[];
  tileChanges: [number, number][]; // [index, tile]
  spectating: boolean;
}

export interface GameInit {
  w: number;
  h: number;
  tiles: number[];
  you: string | null;
  roster: { id: string; name: string; color: number; agentName: string; usesLLM: boolean }[];
  regularTime: number;
}

export interface LogEntry {
  t: number;
  kind: "event" | "thought" | "chat" | "system" | "command" | "error" | "action";
  text: string;
  who?: string; // 玩家 id
}

export interface Standing {
  id: string;
  name: string;
  color: number;
  place: number;
  kills: number;
  damage: number;
  llmCalls: number;
  tokensIn: number;
  tokensOut: number;
  survived: number;
}

export type ServerMsg =
  | { t: "welcome"; id: string }
  | { t: "lobby"; state: LobbyState }
  | { t: "error"; message: string }
  | { t: "init"; init: GameInit }
  | { t: "snap"; snap: Snapshot }
  | { t: "log"; entries: LogEntry[] }
  | { t: "offer"; offer: PickOffer | null }
  | { t: "end"; standings: Standing[]; thoughts: Record<string, LogEntry[]> };

export type ClientMsg =
  | { t: "join"; name: string; agent: AgentGraph; profiles: ModelProfile[] }
  | { t: "agent"; agent: AgentGraph; profiles: ModelProfile[] }
  | { t: "ready"; ready: boolean }
  | { t: "addBot"; template: string }
  | { t: "removeBot"; id: string }
  | { t: "settings"; settings: Partial<RoomSettings> }
  | { t: "start" }
  | { t: "spectate" }
  | { t: "cmd"; text: string }
  | { t: "pick"; index: number }
  | { t: "reroll" }
  | { t: "force"; x: number; y: number }
  | { t: "slot"; slot: number; x: number; y: number }
  | { t: "ping"; x: number; y: number }
  | { t: "leaveGame" };
