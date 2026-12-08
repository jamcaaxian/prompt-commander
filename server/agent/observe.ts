// 把迷雾内的战场整理成给大模型看的文字（只用该玩家看得到的信息）。

import { T } from "../../shared/tiles.ts";
import { ITEMS, RARITY_NAMES } from "../../shared/items.ts";
import { WEAPONS, type WeaponId } from "../../shared/weapons.ts";
import { PLAYER_COLOR_NAMES } from "../../shared/constants.ts";
import type { Game } from "../game/sim.ts";
import type { Player, Offer } from "../game/types.ts";
import type { Reflex } from "./reflex.ts";
import { STANCE_NAMES } from "./reflex.ts";

export function fmtTime(t: number): string {
  const s = Math.max(0, Math.floor(t));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

const DIRS = ["东", "东南", "南", "西南", "西", "西北", "北", "东北"];
export function dirName(dx: number, dy: number): string {
  const a = Math.atan2(dy, dx);
  const i = Math.round(((a + Math.PI * 2) % (Math.PI * 2)) / (Math.PI / 4)) % 8;
  return DIRS[i];
}

function f1(n: number): string {
  return n.toFixed(1);
}

export function slotText(g: Game, p: Player): string {
  const parts = p.slots.map((s, i) => {
    if (!s) return `[${i + 1}]空`;
    const def = ITEMS[s.itemId];
    const ch = s.charges > 0 ? ` 剩${s.charges}次` : "";
    return `[${i + 1}]${def.name}(${s.cd > 0 ? `冷却${s.cd.toFixed(0)}s` : "就绪"}${ch})`;
  });
  return parts.join(" ");
}

export function offerText(g: Game, p: Player, o: Offer): string {
  const lines: string[] = [];
  const left = Math.max(0, o.deadline - g.t);
  if (o.kind === "weapon") {
    lines.push(`【开局武器三选一】还剩 ${left.toFixed(0)} 秒，用 pick_card 选（序号从 1 开始）：`);
    o.options.forEach((id, i) => {
      const w = WEAPONS[id as WeaponId];
      lines.push(`  ${i + 1}. ${w.name}：${w.desc} 伤害${w.damage} 射程${w.range}`);
    });
  } else {
    lines.push(`【第 ${o.round} 轮道具选择】还剩 ${left.toFixed(0)} 秒，可选 ${o.picksLeft} 张，用 pick_card 选：`);
    o.options.forEach((id, i) => {
      if (o.hidden) lines.push(`  ${i + 1}. （背面朝上，盲选）`);
      else {
        const d = ITEMS[id];
        lines.push(`  ${i + 1}. ${d.name}（${RARITY_NAMES[d.rarity]}·${d.kind === "active" ? "主动" : "被动"}）：${d.desc}`);
      }
    });
  }
  if (o.agentSuggestion !== null) lines.push(`  你已建议选第 ${o.agentSuggestion + 1} 张。`);
  return lines.join("\n");
}

export function selfText(g: Game, p: Player, rx: Reflex): string {
  const w = p.weapon;
  const passives = Object.entries(p.passives).map(([k, n]) => `${ITEMS[k]?.name ?? k}${n > 1 ? `×${n}` : ""}`);
  const status: string[] = [];
  if (g.t < p.shieldUntil) status.push("护盾中");
  if (g.t < p.cloakUntil) status.push("隐身中");
  if (g.t < p.frozenUntil) status.push("被冻结");
  if (g.t < p.stunUntil) status.push("被眩晕");
  if (g.t < p.burnUntil) status.push("燃烧中");
  if (g.t < p.revealedUntil) status.push("被暴露");
  if (g.tile(p.x, p.y) === T.GRASS) status.push("在草丛里");
  if (g.t < w.overheatUntil) status.push("激光过热");
  const lines = [
    `你：${p.name}，位置 (${f1(p.x)}, ${f1(p.y)})，血量 ${Math.ceil(p.hp)}/${p.maxHp}，朝向 ${Math.round((p.aim * 180) / Math.PI)}°${status.length ? `，状态：${status.join("、")}` : ""}`,
    `武器：${WEAPONS[w.id].name} Lv${w.level}（${w.cd > 0 ? `冷却 ${w.cd.toFixed(1)}s` : "就绪"}，射程 ${f1(g.weaponRange(p, w))}）${p.second ? `；副武器：${WEAPONS[p.second.id].name} Lv${p.second.level}${g.hasPassive(p, "fusion") ? "（已融合，同时开火）" : ""}` : ""}${p.element ? `；元素：${{ fire: "火", ice: "冰", elec: "电" }[p.element]}` : ""}`,
    `道具槽：${slotText(g, p)}`,
    `被动：${passives.length ? passives.join("、") : "无"}`,
    `反射层当前状态：姿态 ${STANCE_NAMES[rx.stance]}；移动 ${rx.describeGoal(g)}；目标 ${rx.targetId ? g.player(rx.targetId)?.name ?? "无" : rx.targetMode === "weakest" ? "最弱的" : rx.targetMode === "nearest" ? "最近的" : "自动"}；开火模式 ${rx.fireMode}`,
  ];
  if (rx.rules.length) lines.push(`已安装规则：${rx.rules.map((r) => `${r.name}(当 ${r.src})`).join("；")}`);
  if (rx.tactics.length) lines.push(`运行中战术：${rx.tactics.map((t) => `${t.name}: ${t.desc}`).join("；")}`);
  return lines.join("\n");
}

function jitter(g: Game, p: Player, v: number): number {
  return g.t < p.jammedUntil ? v + (g.rnd() - 0.5) * 6 : v;
}

export function visionText(g: Game, p: Player, rx: Reflex): string {
  const lines: string[] = [];
  const jam = g.t < p.jammedUntil;
  if (jam) lines.push("⚠ 你被干扰了，下面的敌人位置和血量可能不准！");
  const vis = g.visibleEnemies(p);
  if (!vis.length) lines.push("视野内没有敌人。");
  for (const e of vis) {
    const d = Math.hypot(e.x - p.x, e.y - p.y);
    const tr = rx.enemies.get(e.id);
    const moving = tr && Math.hypot(tr.vx, tr.vy) > 0.5 ? `，正向${dirName(tr.vx, tr.vy)}移动` : "，静止";
    const flags: string[] = [];
    if (g.t < e.shieldUntil) flags.push("开着护盾");
    if (g.t < e.frozenUntil) flags.push("被冻结");
    if (g.tile(e.x, e.y) === T.GRASS) flags.push("在草丛");
    if (e.weapon.charge > 0) flags.push("正在蓄力狙击！");
    const hpPct = jam ? Math.round(g.rnd() * 100) : Math.round((e.hp / e.maxHp) * 100);
    lines.push(
      `敌人 ${e.name}（${PLAYER_COLOR_NAMES[e.color]}）：(${f1(jitter(g, p, e.x))}, ${f1(jitter(g, p, e.y))})，距离 ${f1(d)}，在你${dirName(e.x - p.x, e.y - p.y)}，血量 ${hpPct}%，武器 ${WEAPONS[e.weapon.id].name}${moving}${flags.length ? `，${flags.join("、")}` : ""}${rx.clearShot(g, p.x, p.y, e.x, e.y) ? "，射线无遮挡" : "，中间有墙"}`,
    );
  }
  // 替身在 Agent 眼里也是真的
  for (const o of g.objects) {
    if (o.kind !== "decoy" || o.owner === p.id) continue;
    if (!g.tileVisible(p, o.x, o.y)) continue;
    const owner = g.player(o.owner);
    if (owner) lines.push(`敌人 ${owner.name}（${PLAYER_COLOR_NAMES[owner.color]}）：(${f1(o.x)}, ${f1(o.y)})，距离 ${f1(Math.hypot(o.x - p.x, o.y - p.y))}`);
  }
  const inc = rx.incoming(g, p).length;
  if (inc) lines.push(`⚠ 有 ${inc} 发子弹正朝你飞来`);
  const objs: string[] = [];
  for (const o of g.objects) {
    const mine = o.owner === p.id;
    if (!mine && !g.tileVisible(p, o.x, o.y)) continue;
    if (!mine && (o.kind === "mine" || o.kind === "tripwire" || o.kind === "intel_blip" || o.kind === "decoy")) continue;
    const names: Record<string, string> = {
      mine: "地雷", turret: "炮台", drone: "无人机", scout: "侦察机", portal: "传送门", smoke: "烟雾", slow_field: "减速力场",
      tripwire: "绊雷", mortar_mark: "迫击炮落点(快炸了!)", dynamite: "炸药包(快炸了!)", fake_blip: "雷达点", intel_blip: "情报标记", decoy: "替身",
    };
    objs.push(`${mine ? "你的" : "敌方"}${names[o.kind] ?? o.kind}@(${f1(o.x)},${f1(o.y)})`);
  }
  if (objs.length) lines.push(`可见物件：${objs.slice(0, 15).join("，")}`);
  if (p.lastHit && g.t - p.lastHit.t < 3) {
    const by = g.player(p.lastHit.by);
    if (g.hasPassive(p, "replay")) lines.push(`【复盘】${f1(g.t - p.lastHit.t)} 秒前 ${by?.name ?? "未知"} 从 (${f1(p.lastHit.x)}, ${f1(p.lastHit.y)}) 打中了你`);
    else lines.push(`${f1(g.t - p.lastHit.t)} 秒前你被击中了（来自${dirName(p.lastHit.x - p.x, p.lastHit.y - p.y)}方向）`);
  }
  if (p.omniNext) {
    p.omniNext = false;
    const all = g.alivePlayers().filter((e) => e !== p);
    lines.push(`【战场全知】所有敌人的真实位置：${all.map((e) => `${e.name}(${f1(e.x)},${f1(e.y)},${Math.round(e.hp)}血)`).join("，")}`);
  }
  return lines.join("\n");
}

export function asciiText(g: Game, p: Player, rx: Reflex, radius: number): string {
  const r = Math.round(radius);
  const cx = Math.floor(p.x);
  const cy = Math.floor(p.y);
  const enemies = g.visibleEnemies(p);
  const mask = g.visibility(p).mask;
  const ex = rx.explored;
  const rows: string[] = [];
  const chars: Record<number, string> = { 0: ".", 1: "#", 2: "X", 3: '"', 4: "~", 5: "_", 6: "+", 7: "|" };
  const legend: string[] = [];
  const enemyAt = new Map<string, string>();
  enemies.forEach((e, i) => {
    const ch = String(i + 1);
    enemyAt.set(`${Math.floor(e.x)},${Math.floor(e.y)}`, ch);
    legend.push(`${ch}=${e.name}`);
  });
  for (let y = cy - r; y <= cy + r; y++) {
    let row = "";
    for (let x = cx - r; x <= cx + r; x++) {
      if (x < 0 || y < 0 || x >= g.map.w || y >= g.map.h) {
        row += " ";
        continue;
      }
      if (x === cx && y === cy) {
        row += "@";
        continue;
      }
      const e = enemyAt.get(`${x},${y}`);
      if (e) {
        row += e;
        continue;
      }
      const i = y * g.map.w + x;
      if (!mask[i] && !(ex && ex[i])) {
        row += "?";
        continue;
      }
      row += chars[g.map.tiles[i]] ?? ".";
    }
    rows.push(row);
  }
  return [
    `小地图（以你 @ 为中心 ${2 * r + 1}×${2 * r + 1}，左上角是 (${cx - r}, ${cy - r})，每字符 1 格）`,
    `图例：@你 数字=敌人 #砖墙(可打碎) X钢墙 "草丛(挡视线) ~水 _冰 +补给点 |镜面 .空地 ?未探索${legend.length ? `；${legend.join(" ")}` : ""}`,
    ...rows,
  ].join("\n");
}

export function soundText(g: Game, p: Player): string {
  const precise = g.hasPassive(p, "listener") > 0;
  const lines: string[] = [];
  for (const s of g.sounds) {
    if (s.owner === p.id || g.t - s.t > 3) continue;
    if (g.tileVisible(p, s.x, s.y)) continue;
    const d = Math.hypot(s.x - p.x, s.y - p.y);
    if (d > 28) continue;
    const ago = (g.t - s.t).toFixed(1);
    if (precise) lines.push(`${ago}s 前 ${dirName(s.x - p.x, s.y - p.y)}方向 ${d.toFixed(1)} 格处（约 (${f1(s.x)}, ${f1(s.y)})）有${s.kind}声`);
    else {
      const approx = Math.round((d * (0.75 + g.rnd() * 0.5)) / 2) * 2;
      lines.push(`${ago}s 前 ${dirName(s.x - p.x, s.y - p.y)}方向约 ${approx} 格有${s.kind === "爆炸" ? "爆炸" : "枪"}声`);
    }
  }
  return lines.length ? `听到的声音：\n${lines.slice(-6).join("\n")}` : "最近没有听到迷雾外的声音。";
}

export function mapText(g: Game, p: Player, rx: Reflex): string {
  const lines = [
    `地图 ${g.map.w}×${g.map.h}（x 向右，y 向下，边缘是钢墙），存活 ${g.alivePlayers().length}/${g.players.length}`,
    `补给点（站上去 3 秒拿一个道具，但会暴露位置）：${g.map.supplies.map((s, i) => `(${s.x + 0.5},${s.y + 0.5})${g.supplyCd[i] > 0 ? `冷却${g.supplyCd[i].toFixed(0)}s` : "可用"}`).join(" ")}`,
  ];
  const tracks = [...rx.enemies.values()].filter((e) => !e.visible);
  if (tracks.length) lines.push(`对手最后出现的位置：${tracks.map((e) => `${e.name}@(${f1(e.x)},${f1(e.y)}) ${f1(g.t - e.seenAt)}s 前`).join("；")}`);
  return lines.join("\n");
}

export function timeText(g: Game): string {
  if (g.phase === "weapon_pick") return `开局准备中（${Math.ceil(-g.t)} 秒后开战）`;
  const next = Math.ceil(g.t / 60) * 60 - g.t;
  if (g.phase === "overtime") return `时间 ${fmtTime(g.t)}，已进入加时：所有人每秒扣 1% 最大血量！下一轮选卡 ${next.toFixed(0)}s 后`;
  return `时间 ${fmtTime(g.t)}（常规时间剩 ${fmtTime(g.regularTime - g.t)}），下一轮选卡 ${next.toFixed(0)}s 后`;
}
