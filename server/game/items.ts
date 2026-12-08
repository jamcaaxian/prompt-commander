// 24 种道具的效果实现。

import { ITEMS } from "../../shared/items.ts";
import { MAX_WEAPON_LEVEL } from "../../shared/weapons.ts";
import { T, isSolid } from "../../shared/tiles.ts";
import type { Game } from "./sim.ts";
import type { ItemUse, Player } from "./types.ts";

export function applyPassive(g: Game, p: Player, id: string): void {
  switch (id) {
    case "weapon_up":
      if (p.weapon.level < MAX_WEAPON_LEVEL) p.weapon.level++;
      else p.weapon.dmgBonus += 0.1;
      break;
    case "armor": {
      const add = Math.round(p.maxHp * 0.2);
      p.maxHp += add;
      p.hp += add;
      break;
    }
    case "double_pick":
      p.next.pickCount = 2;
      break;
    case "more_options":
      p.optionCount = 4;
      break;
    case "reroll":
      p.next.rerolls += 1;
      break;
    default:
      // 其余被动在使用处通过 hasPassive 读取
      break;
  }
}

/** 把目标点限制在射程内、地图内；没给目标就取身前 */
export function clampPoint(g: Game, p: Player, t: ItemUse, range: number): { x: number; y: number } {
  let x = t.x ?? p.x + Math.cos(p.aim) * Math.min(4, range);
  let y = t.y ?? p.y + Math.sin(p.aim) * Math.min(4, range);
  const d = Math.hypot(x - p.x, y - p.y);
  if (d > range) {
    x = p.x + ((x - p.x) / d) * range;
    y = p.y + ((y - p.y) / d) * range;
  }
  x = Math.max(1, Math.min(g.map.w - 1, x));
  y = Math.max(1, Math.min(g.map.h - 1, y));
  return { x, y };
}

function placeWalls(g: Game, p: Player, count: number): number {
  const fx = Math.cos(p.aim);
  const fy = Math.sin(p.aim);
  const cx = p.x + fx * 1.4;
  const cy = p.y + fy * 1.4;
  let placed = 0;
  const half = (count - 1) / 2;
  for (let i = 0; i < count; i++) {
    const off = i - half;
    const x = cx - fy * off;
    const y = cy + fx * off;
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const cur = g.tile(x, y);
    if (cur !== T.EMPTY && cur !== T.GRASS && cur !== T.ICE) continue;
    const occupied = g.players.some((o) => o.alive && Math.abs(o.x - (ix + 0.5)) < 0.95 && Math.abs(o.y - (iy + 0.5)) < 0.95);
    if (occupied) continue;
    g.setTile(ix, iy, T.WALL);
    placed++;
  }
  return placed;
}

/** 使用一个道具槽。返回错误信息或 null。 */
export function useActive(g: Game, p: Player, slotIdx: number, target: ItemUse): string | null {
  const slot = p.slots[slotIdx];
  if (!slot) return "这个道具槽是空的";
  if (slot.cd > 0) return `「${ITEMS[slot.itemId].name}」还在冷却（${slot.cd.toFixed(1)} 秒）`;
  const def = ITEMS[slot.itemId];
  const range = def.range ?? 8;
  switch (slot.itemId) {
    case "shield":
      p.shieldUntil = g.t + 3;
      break;
    case "dash": {
      const pt = clampPoint(g, p, target, 4);
      const a = Math.atan2(pt.y - p.y, pt.x - p.x);
      p.launch = { x: p.x + Math.cos(a) * 4, y: p.y + Math.sin(a) * 4, speed: 18 };
      g.effect({ kind: "bounce", x: p.x, y: p.y, color: p.color });
      break;
    }
    case "blink": {
      const pt = clampPoint(g, p, target, range);
      if (!g.tileVisible(p, pt.x, pt.y)) return "只能闪现到看得见的位置";
      const ox = p.x;
      const oy = p.y;
      if (!g.teleport(p, pt.x, pt.y)) return "目标位置没有空地";
      g.effect({ kind: "teleport", x: ox, y: oy, x2: p.x, y2: p.y, color: p.color });
      break;
    }
    case "repair":
      if (p.hp >= p.maxHp) return "血是满的，不用回";
      g.heal(p, p.maxHp * 0.3);
      break;
    case "radar":
      p.radarUntil = g.t + 1.5;
      break;
    case "smoke": {
      const pt = clampPoint(g, p, target, range);
      g.addObject({ kind: "smoke", owner: p.id, x: pt.x, y: pt.y, r: 3, until: g.t + 5, hp: 0, cd: 0, data: {} });
      break;
    }
    case "cloak":
      p.cloakUntil = g.t + 4;
      break;
    case "wall_builder":
      if (!placeWalls(g, p, 3)) return "身前没有空地可以造墙";
      break;
    case "dynamite": {
      const pt = clampPoint(g, p, target, range);
      g.addObject({ kind: "dynamite", owner: p.id, x: pt.x, y: pt.y, r: 2, until: g.t + 1, hp: 0, cd: 0, data: {} });
      break;
    }
    case "turret": {
      const x = p.x + Math.cos(p.aim) * 1.2;
      const y = p.y + Math.sin(p.aim) * 1.2;
      const ok = !isSolid(g.tile(x, y));
      g.addObject({ kind: "turret", owner: p.id, x: ok ? x : p.x, y: ok ? y : p.y, r: 0.4, until: g.t + 15, hp: 60, cd: 0.5, data: {} });
      break;
    }
    default:
      return `「${def?.name ?? slot.itemId}」不是能主动使用的道具`;
  }
  slot.cd = def.cooldown ?? 1;
  if (slot.charges > 0) {
    slot.charges--;
    if (slot.charges === 0) p.slots[slotIdx] = null;
  }
  g.log(`${p.name} 使用了「${def.name}」`, "action", p.id, p.id);
  return null;
}
