// 60 个道具的效果实现。

import { ITEMS } from "../../shared/items.ts";
import { WEAPONS, WEAPON_IDS, MAX_WEAPON_LEVEL } from "../../shared/weapons.ts";
import { T, isSolid } from "../../shared/tiles.ts";
import type { Game } from "./sim.ts";
import type { Player } from "./types.ts";

export function applyPassive(g: Game, p: Player, id: string): void {
  switch (id) {
    case "weapon_up":
      if (p.weapon.level < MAX_WEAPON_LEVEL) p.weapon.level++;
      else p.weapon.dmgBonus += 0.1;
      break;
    case "sidearm":
    case "fusion": {
      if (!p.second) {
        const pool = WEAPON_IDS.filter((w) => w !== p.weapon.id);
        const w = pool[Math.floor(g.rnd() * pool.length)];
        p.second = { id: w, level: 1, cd: 0, charge: 0, heat: 0, overheatUntil: -1e9, dmgBonus: 0 };
        g.log(`${p.name} 获得副武器 ${WEAPONS[w].name}`, "event", p.id);
      } else if (id === "sidearm" && p.second.level < MAX_WEAPON_LEVEL) p.second.level++;
      break;
    }
    case "element": {
      const els = ["fire", "ice", "elec"] as const;
      p.element = els[Math.floor(g.rnd() * els.length)];
      g.log(`${p.name} 的子弹附魔了：${{ fire: "火", ice: "冰", elec: "电" }[p.element]}`, "event", p.id);
      break;
    }
    case "armor":
      p.hp += Math.round(p.maxHp * 0.2);
      p.maxHp += Math.round(p.maxHp * 0.2);
      break;
    case "hoard":
      p.slots.push(null);
      break;
    case "double_pick":
      p.next.pickCount = 2;
      break;
    case "more_options":
      p.optionCount = 4;
      break;
    case "reroll":
      p.next.rerolls += 1;
      break;
    case "delayed":
      p.next.minRarity = Math.max(p.next.minRarity, 2);
      break;
    case "gambler":
      p.next.blind = true;
      p.next.minRarity = Math.max(p.next.minRarity, 1);
      break;
    case "peek":
      p.next.peek = true;
      break;
    default:
      // 其余被动在使用处通过 hasPassive 读取
      break;
  }
}

interface UseTarget {
  x?: number;
  y?: number;
  targetId?: string;
}

function clampPoint(g: Game, p: Player, t: UseTarget, range: number): { x: number; y: number } {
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

function enemyTarget(g: Game, p: Player, t: UseTarget, range: number): Player | null {
  if (t.targetId) {
    const e = g.player(t.targetId);
    if (e && e.alive && e !== p && g.canSee(p, e) && Math.hypot(e.x - p.x, e.y - p.y) <= range) return e;
  }
  let best: Player | null = null;
  let bd = Infinity;
  for (const e of g.visibleEnemies(p)) {
    const d = Math.hypot(e.x - p.x, e.y - p.y);
    if (d <= range && d < bd) {
      bd = d;
      best = e;
    }
  }
  return best;
}

function placeTiles(g: Game, p: Player, tile: number, count: number): number {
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
    if (isSolid(cur) || cur === T.SUPPLY) continue;
    const occupied = g.players.some((o) => o.alive && Math.abs(o.x - (ix + 0.5)) < 0.9 && Math.abs(o.y - (iy + 0.5)) < 0.9);
    if (occupied) continue;
    g.setTile(ix, iy, tile);
    g.effect({ kind: "build", x: ix + 0.5, y: iy + 0.5 });
    placed++;
  }
  return placed;
}

function paintArea(g: Game, x: number, y: number, r: number, tile: number): void {
  for (let iy = Math.floor(y - r); iy <= Math.floor(y + r); iy++)
    for (let ix = Math.floor(x - r); ix <= Math.floor(x + r); ix++) {
      if (Math.hypot(ix + 0.5 - x, iy + 0.5 - y) > r) continue;
      const cur = g.tile(ix + 0.5, iy + 0.5);
      if (cur === T.EMPTY || (tile === T.ICE && cur === T.GRASS) || (tile === T.GRASS && cur === T.ICE)) g.setTile(ix, iy, tile);
    }
}

/** 使用一个道具槽。返回错误信息或 null。 */
export function useActive(g: Game, p: Player, slotIdx: number, target: UseTarget): string | null {
  const slot = p.slots[slotIdx];
  if (!slot) return "这个道具槽是空的";
  if (slot.cd > 0) return `「${ITEMS[slot.itemId].name}」还在冷却（${slot.cd.toFixed(1)} 秒）`;
  if (g.t < p.frozenUntil || g.t < p.stunUntil) return "被冻住/眩晕时不能用道具";
  const def = ITEMS[slot.itemId];
  const range = def.range ?? 8;
  let ok = true;
  switch (slot.itemId) {
    case "shield":
      p.shieldUntil = g.t + 3;
      break;
    case "dash": {
      const pt = clampPoint(g, p, target, 4);
      const a = Math.atan2(pt.y - p.y, pt.x - p.x);
      for (let d = 0; d < 4; d += 0.1) if (!g.tryMove(p, Math.cos(a) * 0.1, Math.sin(a) * 0.1)) break;
      g.effect({ kind: "teleport", x: p.x, y: p.y });
      break;
    }
    case "blink": {
      const pt = clampPoint(g, p, target, range);
      if (!g.tileVisible(p, pt.x, pt.y)) return "只能传送到视野内的位置";
      const ox = p.x;
      const oy = p.y;
      if (!g.teleport(p, pt.x, pt.y)) return "目标位置没有空地";
      g.effect({ kind: "teleport", x: ox, y: oy, x2: p.x, y2: p.y });
      break;
    }
    case "repair":
      g.heal(p, p.maxHp * 0.3);
      break;
    case "decoy": {
      const pt = clampPoint(g, p, target, range);
      g.addObject({ kind: "decoy", owner: p.id, x: p.x, y: p.y, r: 0.38, until: g.t + 5, hp: 1, cd: 0, data: { tx: pt.x, ty: pt.y } });
      p.cloakUntil = g.t + 2;
      break;
    }
    case "radar":
      p.radarUntil = g.t + 1.5;
      g.effect({ kind: "radar", x: p.x, y: p.y, r: 15 });
      break;
    case "scout": {
      const pt = clampPoint(g, p, target, range);
      g.addObject({ kind: "scout", owner: p.id, x: p.x, y: p.y, r: 0.3, until: g.t + 10, hp: 10, cd: 0, data: { tx: pt.x, ty: pt.y } });
      break;
    }
    case "smoke": {
      const pt = clampPoint(g, p, target, range);
      g.addObject({ kind: "smoke", owner: p.id, x: pt.x, y: pt.y, r: 3, until: g.t + 5, hp: 0, cd: 0, data: {} });
      break;
    }
    case "cloak":
      p.cloakUntil = g.t + 4;
      break;
    case "fake_signal": {
      const pt = clampPoint(g, p, target, range);
      g.sound(pt.x, pt.y, "枪声", "fake");
      g.addObject({ kind: "fake_blip", owner: p.id, x: pt.x, y: pt.y, r: 0.5, until: g.t + 1.5, hp: 0, cd: 0, data: {} });
      break;
    }
    case "informant": {
      const enemies = g.alivePlayers().filter((e) => e !== p);
      if (!enemies.length) return "没有敌人了";
      const weakest = enemies.reduce((a, b) => (a.hp < b.hp ? a : b));
      g.addObject({ kind: "intel_blip", owner: p.id, x: weakest.x, y: weakest.y, r: 0.6, until: g.t + 3, hp: 0, cd: 0, data: {} });
      g.emit(p, { type: "intel", text: `情报：血量最低的是 ${weakest.name}（${Math.round(weakest.hp)} 血），位置 (${weakest.x.toFixed(1)}, ${weakest.y.toFixed(1)})` });
      g.log(`情报：血量最低的是 ${weakest.name}，在 (${weakest.x.toFixed(0)}, ${weakest.y.toFixed(0)})`, "event", p.id);
      break;
    }
    case "flare":
      g.flareUntil = g.t + 2;
      g.log(`${p.name} 点亮了全图照明！`, "event");
      break;
    case "wall_builder":
      if (!placeTiles(g, p, T.BRICK, 3)) return "身前没有空地可以建墙";
      break;
    case "steel_plate":
      if (!placeTiles(g, p, T.STEEL, 1)) return "身前没有空地";
      break;
    case "mirror":
      if (!placeTiles(g, p, T.MIRROR, 1)) return "身前没有空地";
      break;
    case "dynamite": {
      const pt = clampPoint(g, p, target, range);
      g.addObject({ kind: "dynamite", owner: p.id, x: pt.x, y: pt.y, r: 2, until: g.t + 1, hp: 0, cd: 0, data: {} });
      break;
    }
    case "portal": {
      const pt = clampPoint(g, p, target, range);
      if (isSolid(g.tile(pt.x, pt.y))) return "传送门出口不能放在墙里";
      const a = g.addObject({ kind: "portal", owner: p.id, x: p.x, y: p.y, r: 0.5, until: g.t + 30, hp: 0, cd: 0, data: {} });
      const b = g.addObject({ kind: "portal", owner: p.id, x: pt.x, y: pt.y, r: 0.5, until: g.t + 30, hp: 0, cd: 0, data: { pair: a.id } });
      a.data.pair = b.id;
      p.portalCd = 1.2;
      break;
    }
    case "slow_field": {
      const pt = clampPoint(g, p, target, range);
      g.addObject({ kind: "slow_field", owner: p.id, x: pt.x, y: pt.y, r: 2.5, until: g.t + 6, hp: 0, cd: 0, data: {} });
      break;
    }
    case "turret": {
      const x = p.x + Math.cos(p.aim) * 1.2;
      const y = p.y + Math.sin(p.aim) * 1.2;
      const ok2 = !isSolid(g.tile(x, y));
      g.addObject({ kind: "turret", owner: p.id, x: ok2 ? x : p.x, y: ok2 ? y : p.y, r: 0.4, until: g.t + 15, hp: 40, cd: 0.5, data: {} });
      break;
    }
    case "tripwire": {
      const pt = clampPoint(g, p, target, range);
      g.addObject({ kind: "tripwire", owner: p.id, x: pt.x, y: pt.y, r: 0.7, until: Infinity, hp: 1, cd: 0, data: {} });
      break;
    }
    case "grass_seeder": {
      const pt = clampPoint(g, p, target, range);
      paintArea(g, pt.x, pt.y, 2, T.GRASS);
      break;
    }
    case "ice_spray": {
      const pt = clampPoint(g, p, target, range);
      paintArea(g, pt.x, pt.y, 2, T.ICE);
      break;
    }
    case "duplicate": {
      const other = p.slots.find((s, i) => s && i !== slotIdx && s.itemId !== "duplicate");
      if (!other) return "没有其他主动道具可以复制";
      p.slots[slotIdx] = { itemId: other.itemId, charges: ITEMS[other.itemId].charges || -1, cd: 0, gotAt: g.t };
      g.log(`${p.name} 复制了「${ITEMS[other.itemId].name}」`, "event", p.id);
      return null;
    }
    case "curse": {
      const e = enemyTarget(g, p, target, range);
      if (!e) return "视野内没有可以诅咒的敌人";
      e.next.optionCount = 2;
      g.log(`${p.name} 诅咒了 ${e.name}：下一轮只能从 2 张里选`, "event");
      break;
    }
    case "omniscience":
      p.omniNext = true;
      break;
    case "rush_order":
      p.rushNext = true;
      break;
    case "jammer": {
      const e = enemyTarget(g, p, target, range);
      if (!e) return "视野内没有敌人";
      e.jammedUntil = g.t + 10;
      g.log(`${p.name} 干扰了 ${e.name} 的 Agent`, "event");
      break;
    }
    case "hacker": {
      let e = target.targetId ? g.player(target.targetId) : undefined;
      if (!e || !e.alive || e === p) {
        const others = g.alivePlayers().filter((o) => o !== p);
        e = others.sort((a, b) => b.kills - a.kills)[0];
      }
      if (!e) return "没有可以黑的人";
      e.next.hacked = true;
      g.log(`${p.name} 黑进了 ${e.name} 的选卡系统`, "event", p.id);
      break;
    }
    default:
      ok = false;
  }
  if (!ok) return "未知道具";
  g.log(`${p.name} 使用了「${def.name}」`, "action", p.id, p.id);
  slot.cd = def.cooldown ?? 1;
  if (slot.charges > 0) {
    slot.charges--;
    if (slot.charges === 0) p.slots[slotIdx] = null;
  }
  return null;
}
