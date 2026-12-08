// 内置战术 AI：不需要 Key 的规则脑。它和 LLM 大脑走同一套动作接口，只能用连上的工具。

import { ITEMS, type Rarity } from "../../shared/items.ts";
import { WEAPONS, type WeaponId } from "../../shared/weapons.ts";
import { T } from "../../shared/tiles.ts";
import type { Game } from "../game/sim.ts";
import type { Player, Offer } from "../game/types.ts";
import { applyAction, type ActionHost } from "./actions.ts";

export type BuiltinStyle = "balanced" | "aggressive" | "sneaky";

const RARITY_SCORE: Record<Rarity, number> = { common: 1, rare: 2, epic: 3.2, legendary: 4.5 };
const WEAPON_PREF: Record<BuiltinStyle, WeaponId[]> = {
  balanced: ["bounce", "cannon", "missile", "freeze", "drill", "laser", "mg", "sniper", "mortar", "shotgun", "drone", "flame", "grapple", "mines"],
  aggressive: ["shotgun", "flame", "mg", "laser", "grapple", "cannon", "bounce", "freeze", "drill", "missile", "drone", "mortar", "sniper", "mines"],
  sneaky: ["sniper", "mortar", "mines", "drill", "missile", "drone", "bounce", "cannon", "freeze", "laser", "mg", "shotgun", "flame", "grapple"],
};

export function builtinPick(g: Game, p: Player, o: Offer, style: BuiltinStyle): number {
  if (o.kind === "weapon") {
    const pref = WEAPON_PREF[style];
    let best = 0;
    let bs = Infinity;
    o.options.forEach((id, i) => {
      const r = pref.indexOf(id as WeaponId);
      if (r < bs) {
        bs = r;
        best = i;
      }
    });
    return best;
  }
  if (o.hidden) return Math.floor(g.rnd() * o.options.length);
  let best = 0;
  let bs = -Infinity;
  o.options.forEach((id, i) => {
    const d = ITEMS[id];
    let s = RARITY_SCORE[d.rarity] + g.rnd() * 0.8;
    if (d.category === "A") s += 0.8;
    if (d.category === "B") s += 0.6;
    if (d.category === "F" && d.kind === "passive" && d.id !== "predict_chip") s -= 1.2; // 内置 AI 不吃 Agent 能力卡
    if (d.id === "predict_chip") s += 0.8;
    if (d.id === "weapon_up" && p.weapon.level < 3) s += 1;
    if (d.kind === "active" && p.slots.every((x) => x)) s -= 1.2;
    if (["rush_order", "omniscience", "hacker", "duplicate"].includes(d.id)) s -= 1;
    if (style === "sneaky" && ["cloak", "grass_master", "smoke", "decoy", "thermal"].includes(d.id)) s += 1;
    if (style === "aggressive" && ["berserk", "dash", "lifesteal", "shield"].includes(d.id)) s += 1;
    if (s > bs) {
      bs = s;
      best = i;
    }
  });
  return best;
}

function preferredDistance(w: WeaponId, style: BuiltinStyle): number {
  const base: Partial<Record<WeaponId, number>> = {
    mg: 4, shotgun: 2.5, flame: 2, grapple: 5, sniper: 13, mortar: 8, mines: 3, laser: 6, drone: 4, missile: 9,
  };
  const d = base[w] ?? 6.5;
  return style === "aggressive" ? d * 0.7 : style === "sneaky" ? d * 1.2 : d;
}

/** 一次「思考」：根据局面下达动作。返回想法文字。 */
export function builtinThink(h: ActionHost, style: BuiltinStyle): string {
  const g = h.game;
  const p = h.p;
  const rx = h.rx;
  const act = (a: Record<string, unknown>) => applyAction(h, a);
  const vis = g.visibleEnemies(p);
  const hpPct = p.hp / p.maxHp;
  const retreatAt = style === "aggressive" ? 0.2 : style === "sneaky" ? 0.45 : 0.32;
  const want = preferredDistance(p.weapon.id, style);

  // 道具：先处理
  const useIf = (id: string, extra: Record<string, unknown> = {}) => {
    const slot = p.slots.findIndex((s) => s && s.itemId === id && s.cd <= 0);
    if (slot >= 0) act({ tool: "use_item", item: String(slot + 1), ...extra });
    return slot >= 0;
  };
  const target = vis.length
    ? vis.reduce((a, b) => {
        const sa = a.hp / a.maxHp + Math.hypot(a.x - p.x, a.y - p.y) / 20;
        const sb = b.hp / b.maxHp + Math.hypot(b.x - p.x, b.y - p.y) / 20;
        return sa < sb ? a : b;
      })
    : null;
  const recentHurt = g.t - p.hurtAt < 1.2;

  if (hpPct < 0.5) useIf("repair");
  if (target) {
    const d = Math.hypot(target.x - p.x, target.y - p.y);
    const tp = { x: target.x, y: target.y, target: target.name };
    if (recentHurt) useIf("shield");
    if (d < 9) useIf("turret");
    useIf("slow_field", tp);
    if (d < 6) useIf("dynamite", tp);
    useIf("jammer", { target: target.name });
    useIf("curse", { target: target.name });
    if (d > want + 3) useIf("dash", tp);
    if (style !== "sneaky" && d < 7) useIf("ice_spray", tp);
    if (hpPct < retreatAt) {
      useIf("smoke", { x: p.x, y: p.y });
      useIf("cloak");
      useIf("decoy", { x: target.x, y: target.y });
      useIf("wall_builder");
      useIf("steel_plate");
      useIf("blink", { x: p.x + (p.x - target.x), y: p.y + (p.y - target.y) });
    }
    if (d < 7) useIf("mirror");
    if (d < 5) useIf("grass_seeder", { x: p.x, y: p.y });
  } else {
    useIf("radar");
    useIf("informant");
    const last = [...rx.enemies.values()].sort((a, b) => b.seenAt - a.seenAt)[0];
    if (last) useIf("scout", { x: last.x, y: last.y });
    else useIf("scout", { x: g.map.w / 2, y: g.map.h / 2 });
    if (g.alivePlayers().length <= 3) useIf("flare");
    useIf("tripwire", { x: p.x, y: p.y });
    useIf("fake_signal", { x: g.map.w - p.x, y: g.map.h - p.y });
  }
  useIf("hacker");
  if (p.slots.some((s) => s && s.itemId !== "duplicate" && ITEMS[s.itemId]?.kind === "active")) useIf("duplicate");
  useIf("omniscience");

  // 玩家亲自下的指令优先：只管开火和道具，不改去处/目标
  const order = rx.orderActive(g.t);
  if (order.move || order.target) {
    if (!order.target && target) act({ tool: "set_target", target: target.name });
    act({ tool: "fire_mode", mode: "auto" });
    return `执行玩家指令：${rx.order?.text ?? ""}`;
  }

  // 移动与目标
  if (target) {
    act({ tool: "set_target", target: target.name });
    act({ tool: "fire_mode", mode: "auto" });
    const d = Math.hypot(target.x - p.x, target.y - p.y);
    if (hpPct < retreatAt && target.hp / target.maxHp > hpPct) {
      act({ tool: "find_cover" });
      return `残血了，先找掩体躲开 ${target.name}`;
    }
    if (d > want + 2) {
      if (rx.cfg.kite === null) act({ tool: "follow", target: target.name });
      else act({ tool: "explore" });
      return `锁定 ${target.name}，压上去`;
    }
    if (d < want - 2) {
      act({ tool: "retreat", from: target.name, seconds: 1 });
      return `${target.name} 太近了，拉开距离`;
    }
    if (rx.goal && rx.goal.k !== "follow") rx.goal = null;
    if (rx.cfg.kite === null) act({ tool: "hold" });
    return `和 ${target.name} 对枪`;
  }
  if (rx.goal?.k === "retreat" || rx.goal?.k === "hold") rx.goal = null;
  if (style === "sneaky" && g.tile(p.x, p.y) === T.GRASS && g.t % 20 < 12) {
    act({ tool: "hold" });
    return "在草丛里蹲人";
  }
  if (!rx.goal) {
    const last = [...rx.enemies.values()].filter((e) => g.t - e.seenAt < 12).sort((a, b) => b.seenAt - a.seenAt)[0];
    if (last && style !== "sneaky") {
      act({ tool: "move_to", x: last.x, y: last.y });
      return `去 ${last.name} 最后出现的地方`;
    }
    act({ tool: "explore" });
    return "探索地图、找补给";
  }
  return `继续${rx.describeGoal(g)}，武器 ${WEAPONS[p.weapon.id].name}`;
}
