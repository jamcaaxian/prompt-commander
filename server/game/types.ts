// 服务端对局内部数据结构。

import type { WeaponId } from "../../shared/weapons.ts";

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

export interface Intent {
  mx: number;
  my: number;
  aim: number;
  aimX: number;
  aimY: number;
  fire: boolean;
  uses: { slot: number; x?: number; y?: number; targetId?: string }[];
  switchWeapon: boolean;
}

export interface NextPickMods {
  pickCount: number;
  rerolls: number;
  minRarity: number; // 0 普通 1 稀有 2 史诗 3 传说
  blind: boolean;
  peek: boolean;
  optionCount: number | null; // 诅咒：只给 2 张
  hacked: boolean;
}

export interface Offer {
  round: number;
  kind: "weapon" | "item";
  options: string[];
  hidden: boolean;
  picksLeft: number;
  rerolls: number;
  deadline: number;
  agentSuggestion: number | null;
  hacked: boolean;
  peek?: { targetId: string };
  chosen: string[];
}

export interface Player {
  id: string;
  name: string;
  color: number;
  agentName: string;
  usesLLM: boolean;
  /** Bot：Agent 的选卡建议直接生效，不等倒计时 */
  autoPick?: boolean;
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
  second: WeaponState | null;
  passives: Record<string, number>;
  slots: (Slot | null)[];
  element: "fire" | "ice" | "elec" | null;
  intent: Intent;
  // 状态
  shieldUntil: number;
  cloakUntil: number;
  frozenUntil: number;
  stunUntil: number;
  slowUntil: number;
  slowMul: number;
  chill: number;
  chillUntil: number;
  burnUntil: number;
  invulnUntil: number;
  revealedUntil: number;
  radarUntil: number;
  jammedUntil: number;
  omniNext: boolean;
  rushNext: boolean;
  totemUsed: boolean;
  pull: { x: number; y: number; speed: number } | null;
  portalCd: number;
  // 选卡
  offer: Offer | null;
  next: NextPickMods;
  optionCount: number;
  // 补给点
  supplyIdx: number;
  supplyProgress: number;
  // 直接操控
  forceMove: { x: number; y: number; until: number } | null;
  forceCd: number;
  cmdCd: number;
  // 统计
  kills: number;
  damage: number;
  hurtAt: number;
  lastHit: { by: string; x: number; y: number; t: number } | null;
  droneRespawnAt: number;
  thought: string;
  lastFireSoundAt: number;
}

export interface Bullet {
  id: number;
  owner: string;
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
  kind: "shell" | "flame" | "missile" | "grapple" | "drill" | "freeze" | "turret" | "drone";
  drilled: number;
  elem: "fire" | "ice" | "elec" | null;
  splash: boolean;
  targetId: string | null;
  lifesteal: boolean;
}

export interface GameObject {
  id: number;
  kind:
    | "mine"
    | "turret"
    | "drone"
    | "scout"
    | "portal"
    | "smoke"
    | "slow_field"
    | "tripwire"
    | "mortar_mark"
    | "dynamite"
    | "decoy"
    | "fake_blip"
    | "intel_blip";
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
  | { type: "chat"; from: string; text: string }
  | { type: "intel"; text: string }
  | { type: "forced"; x: number; y: number };
