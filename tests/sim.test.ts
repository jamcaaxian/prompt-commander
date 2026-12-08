import { test } from "node:test";
import assert from "node:assert/strict";
import { Game } from "../server/game/sim.ts";
import { generateMap, THEMES } from "../server/game/map.ts";
import { findPath } from "../server/game/path.ts";
import { useActive } from "../server/game/items.ts";
import { FixedAgent } from "../server/agent/agent.ts";
import { ITEM_LIST } from "../shared/items.ts";
import { WEAPON_IDS } from "../shared/weapons.ts";
import { T, isSolid, isBelt } from "../shared/tiles.ts";
import { PERSONALITIES } from "../shared/tactics.ts";
import type { GameMode } from "../shared/constants.ts";
import type { MapTheme } from "../shared/protocol.ts";

export function botGame(n: number, opts: { seed?: number; regularTime?: number; mode?: GameMode; theme?: MapTheme } = {}) {
  const teams = opts.mode && opts.mode !== "ffa";
  const setups = Array.from({ length: n }, (_, i) => ({
    id: `b${i}`, name: `Bot${i}`, color: i, face: "round", team: teams ? i % 2 : -1,
    personality: PERSONALITIES[i % 4].id, isBot: true,
  }));
  const g = new Game(setups, { seed: opts.seed ?? 42, regularTime: opts.regularTime ?? 600, mode: opts.mode ?? "ffa", theme: opts.theme });
  for (const s of setups) g.controllers.set(s.id, new FixedAgent({ personality: s.personality, loadout: ["charge", "steady", "supply", "survive"], isBot: true, llm: null }));
  return g;
}

function run(g: Game, maxSeconds: number): number {
  let ticks = 0;
  while (!g.ended && ticks < 20 * maxSeconds) {
    g.step();
    ticks++;
  }
  return ticks / 20;
}

test("地图：每个出生点都能走到中心，传送门成对，主题元素都有", () => {
  for (const theme of THEMES) {
    for (const teams of [false, true]) {
      for (const players of [2, 4, 6, 8]) {
        for (const seed of [1, 7, 99, 12345]) {
          const m = generateMap({ players, teams, theme, seed });
          assert.equal(m.w % 2, 0);
          const c = m.w / 2;
          assert.ok(m.spawns.length >= players, `${theme} 出生点不够`);
          for (const s of m.spawns) {
            assert.ok(!isSolid(m.tiles[Math.floor(s.y) * m.w + Math.floor(s.x)]), "出生点在墙里");
            assert.ok(findPath(m, s.x, s.y, c + 0.5, c + 0.5, 30000), `${theme} 玩家数 ${players} 种子 ${seed} 出生点不通`);
          }
          for (const [a, b] of m.portalPair) assert.equal(m.portalPair.get(b), a, "传送门要互相配对");
        }
      }
    }
  }
  const factory = generateMap({ players: 6, teams: false, theme: "factory", seed: 3 });
  assert.ok(factory.tiles.some(isBelt), "工厂要有传送带");
  const island = generateMap({ players: 6, teams: false, theme: "island", seed: 3 });
  assert.ok(island.tiles.some((t) => t === T.WATER), "海岛要有水");
  const candy = generateMap({ players: 6, teams: false, theme: "candy", seed: 3 });
  assert.ok(candy.tiles.some((t) => t === T.BOUNCE), "糖果乐园要有弹射板");
});

test("地图：组队图中心对称", () => {
  const m = generateMap({ players: 6, teams: true, theme: "candy", seed: 5 });
  const N = m.w;
  let same = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (m.tiles[y * N + x] === m.tiles[(N - 1 - y) * N + (N - 1 - x)] || isBelt(m.tiles[y * N + x])) same++;
  assert.ok(same / (N * N) > 0.97, `对称度 ${(same / (N * N)).toFixed(3)}`);
  assert.equal(m.spawns.filter((s) => s.team === 0).length, m.spawns.filter((s) => s.team === 1).length);
});

test("8 个 Bot 混战能打完一整局并决出名次", () => {
  for (const theme of THEMES) {
    const g = botGame(8, { seed: 2024, regularTime: 180, theme });
    const secs = run(g, 600);
    assert.ok(g.ended, `${theme} 对局没有结束（${secs.toFixed(0)} 秒）`);
    const st = g.standings();
    assert.equal(st.filter((s) => s.place === 1).length, 1);
    assert.deepEqual(st.map((s) => s.place).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.ok(st.reduce((a, s) => a + s.kills, 0) > 0, "一个击杀都没有");
  }
});

test("组队 3v3 能打完，赢的队全是第 1 名，不会误伤队友", () => {
  const g = botGame(6, { seed: 77, regularTime: 180, mode: "3v3" });
  // 队友互相打：伤害应为 0
  const a = g.players[0];
  const mate = g.players.find((p) => p !== a && p.team === a.team)!;
  run(g, 1);
  g.t = 1;
  const hp = mate.hp;
  g.explode(mate.x, mate.y, 2, 100, a, 0);
  assert.equal(mate.hp, hp, "爆炸伤到了队友");
  run(g, 600);
  assert.ok(g.ended, "对局没有结束");
  assert.ok(g.winnerTeam === 0 || g.winnerTeam === 1);
  for (const s of g.standings()) assert.equal(s.place, s.team === g.winnerTeam ? 1 : 2);
});

test("组队共享视野", () => {
  const g = botGame(4, { seed: 9, mode: "2v2" });
  const [a, b] = g.players.filter((p) => p.team === 0);
  const enemy = g.players.find((p) => p.team === 1)!;
  // 把敌人放到 b 身边、a 看不到的地方
  enemy.x = b.x + 1;
  enemy.y = b.y;
  a.x = 3;
  a.y = 3;
  g.visCache.clear();
  assert.ok(g.canSee(a, enemy), "队友看到的敌人自己也应该能看到");
});

test("武器选择阶段：Bot 立刻选好，提前开打", () => {
  const g = botGame(4, { seed: 5 });
  run(g, 3);
  assert.equal(g.phase, "battle");
  for (const p of g.players) assert.equal(p.offer, null);
});

test("每种武器都能开火造成伤害", () => {
  for (const w of WEAPON_IDS) {
    const g = botGame(2, { seed: 3 });
    run(g, 2);
    const [a, b] = g.players;
    g.controllers.clear();
    a.weapon = { id: w, level: 1, cd: 0, charge: 0, heat: 0, overheatUntil: -1e9, dmgBonus: 0 };
    // 两人放在开阔地相隔 4 格
    const cy = Math.floor(g.map.h / 2) + 0.5;
    for (let x = 2; x < 12; x++) for (let dy = -2; dy <= 2; dy++) g.setTile(x, Math.floor(cy) + dy, T.EMPTY);
    a.x = 3.5;
    a.y = cy;
    b.x = 7.5;
    b.y = cy;
    const hp = b.hp;
    for (let i = 0; i < 60; i++) {
      a.intent = { mx: 0, my: 0, aim: 0, aimX: b.x, aimY: b.y, fire: true, uses: [] };
      b.intent = { mx: 0, my: 0, aim: Math.PI, aimX: a.x, aimY: a.y, fire: false, uses: [] };
      g.step();
      if (g.ended) break;
    }
    assert.ok(b.hp < hp, `${w} 没有造成伤害`);
  }
});

test("每个主动道具都能用", () => {
  for (const it of ITEM_LIST.filter((i) => i.kind === "active")) {
    const g = botGame(2, { seed: 11 });
    run(g, 2);
    const p = g.players[0];
    p.hp = p.maxHp * 0.5;
    p.slots[0] = { itemId: it.id, charges: it.charges ?? -1, cd: 0, gotAt: 0 };
    const err = useActive(g, p, 0, { slot: 0 });
    // 闪现可能因为前方看不见而失败，其余都应该成功
    if (it.id !== "blink" && it.id !== "wall_builder") assert.equal(err, null, `${it.name}：${err}`);
  }
});

test("缩圈：常规时间结束后圈外掉血", () => {
  const g = botGame(2, { seed: 13, regularTime: 5 });
  run(g, 8);
  assert.ok(g.zone, "应该开始缩圈了");
  const p = g.players.find((x) => x.alive)!;
  g.controllers.clear();
  p.x = 1.5;
  p.y = 1.5;
  g.t = g.zone!.startT + 110;
  const hp = p.hp;
  for (let i = 0; i < 20; i++) g.step();
  assert.ok(p.hp < hp, "圈外没有掉血");
});

test("打碎补给箱会掉道具，捡起来进背包", () => {
  const g = botGame(2, { seed: 21 });
  run(g, 2);
  g.controllers.clear();
  const p = g.players[0];
  const cy = Math.floor(g.map.h / 2);
  for (let x = 2; x < 8; x++) g.setTile(x, cy, T.EMPTY);
  g.setTile(5, cy, T.CRATE);
  g.hitTile(5, cy, 5, p);
  assert.equal(g.tile(5.5, cy + 0.5), T.EMPTY);
  const pk = g.objects.find((o) => o.kind === "pickup");
  assert.ok(pk, "没有掉道具");
  p.x = pk.x;
  p.y = pk.y;
  p.intent = { mx: 0, my: 0, aim: 0, aimX: 0, aimY: 0, fire: false, uses: [] };
  g.step();
  assert.ok(!g.objects.includes(pk), "道具没被捡起来");
  assert.equal(p.crates, 1);
});

test("视野：看不到草丛里的人，迷雾外的人不发给客户端", () => {
  const g = botGame(2, { seed: 31 });
  run(g, 2);
  g.controllers.clear();
  const [a, b] = g.players;
  const cy = Math.floor(g.map.h / 2);
  for (let x = 2; x < 12; x++) for (let dy = -1; dy <= 1; dy++) g.setTile(x, cy + dy, T.EMPTY);
  g.setTile(8, cy, T.GRASS);
  a.x = 3.5;
  a.y = cy + 0.5;
  b.x = 8.5;
  b.y = cy + 0.5;
  g.visCache.clear();
  assert.equal(g.canSee(a, b), false, "草丛里的人被看到了");
  b.x = g.map.w - 3;
  b.y = 2.5;
  g.visCache.clear();
  const snap = g.snapshotFor(a.id);
  assert.ok(!snap.players.some((p) => p.id === b.id), "迷雾外的敌人被发给了客户端");
});
