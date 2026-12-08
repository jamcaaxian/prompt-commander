import { test } from "node:test";
import assert from "node:assert/strict";
import { Game } from "../server/game/sim.ts";
import { AgentRuntime } from "../server/agent/runtime.ts";
import { TEMPLATES, validateGraph } from "../shared/nodes.ts";
import { generateMap } from "../server/game/map.ts";
import { findPath } from "../server/game/path.ts";
import { ITEM_LIST } from "../shared/items.ts";
import { WEAPON_IDS } from "../shared/weapons.ts";
import { isSolid } from "../shared/tiles.ts";
import { useActive } from "../server/game/items.ts";

function botGame(n: number, seed = 42, regularTime = 600) {
  const setups = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `Bot${i}`, color: i, agentName: "t", usesLLM: false }));
  const g = new Game(setups, { seed, regularTime });
  const styles = ["balanced", "aggressive", "sneaky"];
  for (const s of setups) {
    const graph = TEMPLATES[0].make();
    for (const node of graph.nodes) if (node.type === "brain_builtin") node.config.style = styles[Number(s.id.slice(1)) % 3];
    const rt = new AgentRuntime(graph, [], { thinkBudget: 0 });
    g.controllers.set(s.id, rt);
    rt.bind(g, g.player(s.id)!);
  }
  return g;
}

test("模板都能通过校验", () => {
  for (const t of TEMPLATES) {
    const v = validateGraph(t.make(), ["我的模型"]);
    const errs = v.errors.filter((e) => !e.includes("模型"));
    assert.deepEqual(errs, [], t.name);
    assert.ok(v.cost <= 100, `${t.name} 超预算 ${v.cost}`);
  }
});

test("地图：每个出生点都能走到中心", () => {
  for (let players = 2; players <= 8; players++) {
    for (const seed of [1, 7, 99, 12345]) {
      const m = generateMap(players, seed);
      const c = m.w / 2;
      for (const s of m.spawns) {
        assert.ok(!isSolid(m.tiles[Math.floor(s.y) * m.w + Math.floor(s.x)]), "出生点在墙里");
        const path = findPath(m, s.x, s.y, c + 0.5, c + 0.5, 20000);
        assert.ok(path, `玩家数 ${players} 种子 ${seed} 出生点不通`);
      }
    }
  }
});

test("8 个内置 AI 能打完一整局并决出名次", () => {
  const g = botGame(8, 2024, 240);
  let ticks = 0;
  while (!g.ended && ticks < 20 * 600) {
    g.step();
    ticks++;
  }
  assert.ok(g.ended, `对局没有结束（${(ticks / 20).toFixed(0)} 秒）`);
  const st = g.standings();
  assert.equal(st.filter((s) => s.place === 1).length, 1);
  const places = st.map((s) => s.place).sort();
  assert.deepEqual(places, [1, 2, 3, 4, 5, 6, 7, 8]);
  const totalDamage = st.reduce((a, s) => a + s.damage, 0);
  assert.ok(totalDamage > 300, `几乎没打架：总伤害 ${totalDamage}`);
  console.log(`  对局用时 ${(g.t).toFixed(0)} 秒，冠军 ${st[0].name}，击杀 ${st.map((s) => s.kills).join("/")}`);
});

test("每把武器都能命中正前方的敌人", () => {
  for (const w of WEAPON_IDS) {
    if (w === "mines") continue;
    const g = botGame(2, 5);
    while (g.phase === "weapon_pick") g.step();
    const [p, e] = g.players;
    // 清出一块空地，两人面对面站着
    const cx = Math.floor(g.map.w / 2);
    for (let y = cx - 6; y <= cx + 6; y++) for (let x = cx - 6; x <= cx + 6; x++) g.setTile(x, y, 0);
    p.x = cx - 1.5; p.y = cx + 0.5; e.x = cx + 2.5; e.y = cx + 0.5;
    p.weapon = { id: w, level: 3, cd: 0, charge: 0, heat: 0, overheatUntil: 0, dmgBonus: 0 };
    g.controllers.set(e.id, { tick(_g, me) { me.intent.mx = 0; me.intent.my = 0; me.intent.fire = false; } });
    g.controllers.set(p.id, { tick(_g, me) { me.intent.aim = Math.atan2(e.y - me.y, e.x - me.x); me.intent.aimX = e.x; me.intent.aimY = e.y; me.intent.fire = true; me.intent.mx = 0; me.intent.my = 0; } });
    const hp0 = e.hp;
    for (let i = 0; i < 100; i++) g.step();
    assert.ok(e.hp < hp0 || !e.alive, `${w} 没打中正前方 4 格的敌人 hp=${e.hp} p=(${p.x.toFixed(1)},${p.y.toFixed(1)}) e=(${e.x.toFixed(1)},${e.y.toFixed(1)}) alive=${p.alive},${e.alive} phase=${g.phase} t=${g.t.toFixed(1)}`);
  }
});

test("每个道具都能拿到并使用，不报错", () => {
  const g = botGame(4, 9);
  while (g.phase === "weapon_pick") g.step();
  const p = g.players[0];
  for (const item of ITEM_LIST) {
    g.grantItem(p, item.id);
    if (item.kind === "active") {
      const slot = p.slots.findIndex((s) => s && s.itemId === item.id);
      assert.ok(slot >= 0, `${item.name} 没进道具槽`);
      useActive(g, p, slot, { x: p.x + 2, y: p.y + 1, targetId: g.players[1].id });
      p.slots[slot] = null;
    }
    for (let i = 0; i < 5; i++) g.step();
  }
  for (let i = 0; i < 400; i++) g.step();
});

test("加时阶段每秒扣 1% 最大血量，最终必然结束", () => {
  const g = botGame(2, 3, 60);
  // 换成什么都不做的控制器：两人不打架，只能靠加时扣血结束
  for (const p of g.players) g.controllers.set(p.id, { tick() {} });
  let ticks = 0;
  let hpAt70 = 0;
  while (!g.ended && ticks < 20 * 400) {
    g.step();
    ticks++;
    if (Math.abs(g.t - 70) < 0.01) hpAt70 = g.players[0].hp / g.players[0].maxHp;
  }
  assert.ok(g.ended);
  assert.ok(g.t >= 159 && g.t <= 161, `满血应在加时 100 秒后结束，实际 ${g.t.toFixed(1)}`);
  assert.ok(Math.abs(hpAt70 - 0.9) < 0.005, `加时 10 秒后应剩 90% 血，实际 ${hpAt70}`);
});

test("玩家的 /go 指令不会被内置大脑马上改掉", () => {
  const g = botGame(2, 7);
  while (g.phase === "weapon_pick") g.step();
  const p = g.players[0];
  const rt = g.controllers.get(p.id) as AgentRuntime;
  const cx = Math.floor(g.map.w / 2) + 0.5;
  rt.onCommand(g, p, "/go 中央", false);
  const goal = rt.rx.goal;
  assert.ok(goal && goal.k === "point", "应设置移动目标");
  // 把另一个人放到眼前，内置大脑想打他也不能改掉玩家的去处
  const o = g.players[1];
  o.x = p.x + 2;
  o.y = p.y;
  for (let i = 0; i < 20 * 4; i++) {
    g.step();
    if (rt.rx.goal !== goal) break;
  }
  const reached = Math.hypot(p.x - cx, p.y - cx) < 2;
  assert.ok(rt.rx.goal === goal || reached, `4 秒内目标被改成了 ${JSON.stringify(rt.rx.goal)}`);
});
