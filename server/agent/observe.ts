// 给大模型看的战场情况（文字版，尽量短）。

import { ITEMS } from "../../shared/items.ts";
import { MAP_NAMES } from "../../shared/protocol.ts";
import { T } from "../../shared/tiles.ts";
import { TACTICS, TACTIC_MAP, type TacticId } from "../../shared/tactics.ts";
import { WEAPONS } from "../../shared/weapons.ts";
import type { Game } from "../game/sim.ts";
import type { Player } from "../game/types.ts";
import type { Motor } from "./motor.ts";
import { COMBO_DOC } from "./script.ts";

const f1 = (n: number) => n.toFixed(1);

export function fmtTime(t: number): string {
  const s = Math.max(0, Math.floor(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function systemPrompt(g: Game, p: Player, persona: string): string {
  const tactics = TACTICS.filter((t) => g.teams || !t.teamOnly)
    .map((t) => `  ${t.id}：${t.name}，${t.desc}`)
    .join("\n");
  return `你在一个俯视角多人对战游戏里扮演一个圆滚滚的战斗角色，名字叫「${p.name}」。${persona}
战斗是自动的：战术层每一刻都会按你选的战术走位、瞄准、开火、躲子弹、用道具。你像教练一样做决定，每隔几秒被问一次。
坐标：(0,0) 是地图左上角，x 向右，y 向下，单位是格子。

可选战术（tactic 填 id；填 "free" 表示让战术层按局势自己判断）：
${tactics}

只输出一个 JSON 对象，不要别的文字。字段都可以省略：
{"thought":"此刻的想法，20 字以内（你自己和队友能看到）",
 "say":"喊出来的话，15 字以内，要有你的性格，所有人都能听到；不用每次都喊",
 "tactic":"战术 id",
 "target":"要集火的敌人名字",
 "move":[x,y],
 "use":[道具槽位号],
 "pick":选卡时推荐第几张（从 1 开始）,
 "combo":[连招步骤]}

规则：
- 玩家（你的主人）对你说话时，最优先照他说的做；做不到就在 thought 里说明。
- 玩家亲自选的战术和去处，除非他又说了新的话，否则不要改。
- 想做战术层做不到的花哨操作时才写 combo。${"\n"}${COMBO_DOC}`;
}

export function observation(g: Game, p: Player, m: Motor, extra: { tactic: TacticId | null; auto: TacticId; byPlayer: boolean; lockLeft: number; moveTarget: { x: number; y: number } | null; speech: string[] }): string {
  const L: string[] = [];
  const phase = g.phase === "zone" ? `缩圈中：安全区中心 (${f1(g.zone!.x)},${f1(g.zone!.y)}) 半径 ${f1(g.zoneRadius())}，你${g.inZone(p.x, p.y) ? "在圈里" : "在圈外，正在掉血！"}` : `常规时间还剩 ${fmtTime(g.regularTime - g.t)}，之后开始缩圈`;
  L.push(`时间 ${fmtTime(g.t)}，${phase}。地图「${MAP_NAMES[g.map.theme]}」${g.map.w}×${g.map.h}，场上还剩 ${g.alivePlayers().length} 人。`);
  const slots = p.slots
    .map((s, i) => (s ? `${i + 1}号 ${ITEMS[s.itemId].name}${s.cd > 0 ? `（冷却 ${Math.ceil(s.cd)} 秒）` : "（可用）"}${s.charges > 0 ? `剩 ${s.charges} 次` : ""}` : `${i + 1}号 空`))
    .join("，");
  const passives = Object.entries(p.passives)
    .map(([id, n]) => `${ITEMS[id]?.name ?? id}${n > 1 ? `×${n}` : ""}`)
    .join("、");
  L.push(`你：位置 (${f1(p.x)},${f1(p.y)})，血 ${Math.round(p.hp)}/${p.maxHp}，武器 ${WEAPONS[p.weapon.id].name} Lv${p.weapon.level}（射程 ${g.weaponRange(p, p.weapon)}），击杀 ${p.kills}。`);
  L.push(`道具槽：${slots}。${passives ? `被动：${passives}。` : ""}`);
  const cur = extra.tactic ? TACTIC_MAP[extra.tactic].name : `自由发挥（现在在${TACTIC_MAP[extra.auto].name}）`;
  L.push(`当前战术：${cur}${extra.byPlayer && extra.lockLeft > 0 ? `，玩家亲自选的（还要保持 ${Math.ceil(extra.lockLeft)} 秒）` : ""}。${extra.moveTarget ? `正在去 (${f1(extra.moveTarget.x)},${f1(extra.moveTarget.y)})。` : ""}`);
  if (g.teams) {
    const mates = g.teammates(p);
    if (mates.length)
      L.push(`队友：${mates.map((o) => (o.alive ? `${o.name} (${f1(o.x)},${f1(o.y)}) 血 ${Math.round((o.hp / o.maxHp) * 100)}%${g.t - o.hurtAt < 2 ? " 正在挨打" : ""}` : `${o.name}（已阵亡）`)).join("；")}。`);
  }
  const vis = g.visibleEnemies(p);
  if (vis.length)
    L.push(`看得见的敌人：${vis.map((e) => `${e.name} (${f1(e.x)},${f1(e.y)}) 距离 ${f1(Math.hypot(e.x - p.x, e.y - p.y))} 血 ${Math.round((e.hp / e.maxHp) * 100)}% 武器 ${WEAPONS[e.weapon.id].name}`).join("；")}。`);
  else L.push("眼前没有敌人。");
  const old = m.recent(g, 20).filter((e) => !e.visible);
  if (old.length) L.push(`之前见过：${old.map((e) => `${e.name} ${Math.round(g.t - e.seenAt)} 秒前在 (${f1(e.x)},${f1(e.y)})`).join("；")}。`);
  const crate = m.nearestTile(g, p, (t) => t === T.CRATE, 15);
  const grass = m.nearestTile(g, p, (t) => t === T.GRASS, 10);
  const pickups = g.objects.filter((o) => o.kind === "pickup" && g.tileVisible(p, o.x, o.y));
  const near: string[] = [];
  if (crate) near.push(`最近的补给箱 (${f1(crate.x)},${f1(crate.y)})`);
  if (grass) near.push(`最近的草丛 (${f1(grass.x)},${f1(grass.y)})`);
  for (const o of pickups.slice(0, 3)) near.push(`地上的道具「${ITEMS[String(o.data.itemId)]?.name}」(${f1(o.x)},${f1(o.y)})`);
  if (near.length) L.push(`附近：${near.join("，")}。`);
  if (p.offer && p.offer.kind === "item")
    L.push(`正在选道具卡（玩家会自己选，你给个推荐）：${p.offer.options.map((id, i) => `${i + 1}. ${ITEMS[id].name}：${ITEMS[id].desc}`).join("；")}。`);
  if (extra.speech.length) L.push(`\n玩家刚才对你说：${extra.speech.map((s) => `「${s}」`).join("")}`);
  return L.join("\n");
}
