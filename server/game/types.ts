// 服务端对局内部数据结构。

import type { WeaponId } from "../../shared/weapons.ts";
import type { PersonalityId } from "../../shared/tactics.ts";

export interface WeaponState {
  id: WeaponId;
  level: number;
  cd: number; // 剩余冷却
  charge: number; // 狙击蓄力进度
  heat: number; // 激光热量 0–100
  overheatUntil: number;
  dmgBonus: number; // 满级后的额外伤害
}

export interface Slot {
  itemId: string;
  charges: number; // -1 = 无限
  cd: number;
  gotAt: number;
}

export interface ItemUse {
  slot: number;
  x?: number;
  y?: number;
  targetId?: string;
}

export interface Intent {
  mx: number;
  my: number;
  aim: number;
  aimX: number;
  aimY: number;
  fire: boolean;
  uses: ItemUse[];
}

export interface NextPickMods {
  pickCount: number;
  rerolls: number;
}

export interface Offer {
  round: number;
  kind: "weapon" | "item";
  options: string[];
  picksLeft: number;
  rerolls: number;
  deadline: number;
  agentSuggestion: number | null;
  chosen: string[];
}

export interface PlayerSetup {
  id: string;
  name: string;
  color: number;
  face: string;
  /** 混战为 -1 */
  team: number;
  personality: PersonalityId;
  isBot: boolean;
}

export interface Player extends PlayerSetup {
  x: number;
  y: number;
  vx: number;
  vy: number;
  aim: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  diedAt: number;
  place: number;
  weapon: WeaponState;
  passives: Record<string, number>;
  slots: (Slot | null)[];
  intent: Intent;
  // 状态
  shieldUntil: number;
  cloakUntil: number;
  invulnUntil: number;
  revealedUntil: number;
  radarUntil: number;
  totemUsed: boolean;
  /** 被弹射板弹飞 / 冲刺中 */
  launch: { x: number; y: number; speed: number } | null;
  portalCd: number;
  bounceCd: number;
  // 选卡
  offer: Offer | null;
  next: NextPickMods;
  optionCount: number;
  // 统计
  kills: number;
  damage: number;
  crates: number;
  /** 最远击杀距离 */
  longestKill: number;
  hurtAt: number;
  lastHit: { by: string; x: number; y: number; t: number } | null;
  /** 智能体当前想法（自己和队友可见） */
  thought: string;
  /** 智能体喊出来的话（所有人可见） */
  say: string;
  sayUntil: number;
  lastFireSoundAt: number;
  /** 进入缩圈阶段时还活着 */
  aliveAtZone: boolean;
}

export interface Bullet {
  id: number;
  owner: string;
  team: number;
  color: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  dmg: number;
  range: number;
  bounces: number;
  pierce: number;
  hit: Set<string>;
  kind: "shell" | "missile" | "turret";
  splash: boolean;
  targetId: string | null;
  lifesteal: boolean;
}

export interface GameObject {
  id: number;
  kind: "turret" | "smoke" | "mortar_mark" | "dynamite" | "pickup";
  owner: string;
  x: number;
  y: number;
  r: number;
  until: number;
  hp: number;
  cd: number;
  data: Record<string, unknown>;
}

export interface Sound {
  x: number;
  y: number;
  t: number;
  kind: string;
  owner: string;
}

export type AgentEvent =
  | { type: "hurt"; amount: number; by: string | null; x: number; y: number }
  | { type: "enemy_seen"; id: string }
  | { type: "enemy_lost"; id: string }
  | { type: "kill"; victim: string }
  | { type: "item_got"; itemId: string }
  | { type: "pick_start"; kind: "weapon" | "item" }
  | { type: "low_hp" }
  | { type: "zone" }
  | { type: "ally_hurt"; id: string; by: string | null }
  | { type: "intel"; text: string };
