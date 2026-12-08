import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Game } from "../server/game/sim.ts";
import { FixedAgent, type LlmLink } from "../server/agent/agent.ts";
import { parseSpeech } from "../server/agent/keywords.ts";
import { ORDER_LOCK } from "../shared/constants.ts";
import type { PersonalityId } from "../shared/tactics.ts";

function duel(llm: LlmLink | null = null) {
  const setups = [
    { id: "u1", name: "小明", color: 0, face: "round", team: -1, personality: "strategist" as PersonalityId, isBot: false },
    { id: "b1", name: "Bot·莽夫", color: 1, face: "dot", team: -1, personality: "brute" as PersonalityId, isBot: true },
  ];
  const g = new Game(setups, { seed: 5, regularTime: 600 });
  const me = new FixedAgent({ personality: "strategist", loadout: ["charge", "steady", "supply", "survive"], isBot: false, llm });
  g.controllers.set("u1", me);
  g.controllers.set("b1", new FixedAgent({ personality: "brute", loadout: ["charge", "steady", "supply", "survive"], isBot: true, llm: null }));
  g.step();
  g.pick(g.player("u1")!, 0, "player");
  const step = (secs: number) => {
    for (let i = 0; i < secs * 20 && !g.ended; i++) g.step();
  };
  return { g, me, p: g.player("u1")!, step };
}

test("关键词：常见说法都能听懂", () => {
  const ctx = { w: 40, h: 40, enemies: ["小红", "Bot·老六"] };
  assert.equal(parseSpeech("冲！", ctx).tactic, "charge");
  assert.equal(parseSpeech("别冲，稳着打", ctx).tactic, "steady");
  assert.equal(parseSpeech("快撤", ctx).tactic, "survive");
  assert.equal(parseSpeech("去草丛蹲着", ctx).tactic, "ambush");
  assert.equal(parseSpeech("打血最少的", ctx).tactic, "focus_weak");
  assert.equal(parseSpeech("你自由发挥吧", ctx).tactic, null);
  const go = parseSpeech("去右上角", ctx);
  assert.ok(go.move && go.move.x > 20 && go.move.y < 20);
  assert.equal(parseSpeech("打小红", ctx).targetName, "小红");
  assert.equal(parseSpeech("先别打小红", ctx).targetName, undefined);
  assert.deepEqual(parseSpeech("开盾！", ctx).items, ["shield"]);
  assert.equal(parseSpeech("今天天气不错", ctx).understood, false);
});

test("玩家点的战术在保护期内不会被智能体改掉", () => {
  const { g, me, p, step } = duel();
  g.controllers.delete("b1"); // 让对手站着不动，免得把残血的我打死
  step(3);
  me.playerTactic(g, p, "supply");
  p.hp = p.maxHp * 0.1; // 残血本来会自动撤退
  step(2);
  assert.equal(me.tactic, "supply");
  assert.equal(me.selfInfo().byPlayer, true);
  step(ORDER_LOCK);
  assert.equal(me.selfInfo().byPlayer, false, "保护期过了应该解除");
});

test("点地图：角色会走过去", () => {
  const { g, me, p, step } = duel();
  step(3);
  const from = { x: p.x, y: p.y };
  const tx = g.map.w / 2 + 0.5;
  const ty = g.map.h / 2 + 0.5;
  me.playerMove(g, p, tx, ty);
  step(3);
  assert.ok(Math.hypot(p.x - tx, p.y - ty) < Math.hypot(from.x - tx, from.y - ty) - 2, "没有朝目标走");
});

test("说话：没配模型时按关键词执行，并回复玩家", () => {
  const { g, me, p, step } = duel();
  step(3);
  g.logs = [];
  me.playerSay(g, p, "去蹲草");
  assert.equal(me.tactic, "ambush");
  assert.ok(g.logs.some((l) => l.entry.kind === "thought" && l.entry.text.includes("收到")));
  me.playerSay(g, p, "啊啊啊啊");
  assert.ok(g.logs.some((l) => l.entry.text.includes("没听懂")));
});

test("大模型：按平台配置调用，关掉深度思考，执行返回的战术和想法", async () => {
  let body: Record<string, unknown> = {};
  let auth = "";
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      body = JSON.parse(raw);
      auth = String(req.headers.authorization);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: '```json\n{"thought":"先去拆箱子","tactic":"crates","say":"开箱咯"}\n```' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const link: LlmLink = { config: () => ({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "test-key", model: "m", disableThinking: true, maxCallsPerMatch: 0, thinkInterval: 5 }) };
  const { g, me, p, step } = duel(link);
  me.playerSay(g, p, "随便找点道具");
  step(1.5);
  await new Promise((r) => setTimeout(r, 300));
  server.close();
  assert.equal(body.model, "m");
  assert.deepEqual(body.thinking, { type: "disabled" });
  assert.equal(auth, "Bearer test-key");
  assert.ok(String((body.messages as { content: string }[])[1].content).includes("随便找点道具"));
  assert.equal(me.tactic, "crates");
  assert.equal(p.thought, "先去拆箱子");
  assert.equal(me.stats().llmCalls, 1);
});

test("大模型：每局调用次数用完后不再调用", () => {
  const link: LlmLink = { config: () => ({ baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m", disableThinking: true, maxCallsPerMatch: 1, thinkInterval: 2 }) };
  const { g, me, step } = duel(link);
  me.llmCalls = 1;
  g.logs = [];
  step(3);
  assert.equal(me.llmCalls, 1);
  assert.ok(g.logs.some((l) => l.entry.text.includes("次数用完")));
});
