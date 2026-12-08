import { test } from "node:test";
import assert from "node:assert/strict";
import { parseExpr, evalExpr } from "../shared/expr.ts";
import { compileTactic, Tactic } from "../server/agent/tactics.ts";
import { extractJson } from "../server/agent/llm.ts";
import { normalizeCond, phraseToSteps } from "../server/agent/commands.ts";

test("表达式：优先级和逻辑", () => {
  const v = { hp: 0.25, enemy_dist: 5, enemy_visible: 1 };
  assert.equal(evalExpr(parseExpr("hp < 0.3 && enemy_visible"), v), 1);
  assert.equal(evalExpr(parseExpr("hp > 0.3 || enemy_dist <= 5"), v), 1);
  assert.equal(evalExpr(parseExpr("!(enemy_dist < 3) and not (hp > 0.5)"), v), 1);
  assert.equal(evalExpr(parseExpr("1 + 2 * 3 == 7"), v), 1);
  assert.throws(() => parseExpr("hp < "), /不完整/);
  assert.throws(() => parseExpr("foo > 1"), /未知变量/);
});

test("中文条件转换", () => {
  assert.equal(normalizeCond("血量<30%"), "hp<0.3");
  const e = parseExpr(normalizeCond("血量<50% 并且 看到敌人"));
  assert.equal(evalExpr(e, { hp: 0.4, enemy_visible: 1 }), 1);
  assert.deepEqual(phraseToSteps("使用 修理包; 撤退"), [{ use: "修理包", at: "target" }, { retreat: true, for: 2 }]);
});

test("战术脚本：编译、重复、条件、时长", () => {
  const steps = compileTactic([
    { fire: "on" },
    { repeat: 2, steps: [{ strafe: "left", for: 0.5 }, { strafe: "right", for: 0.5 }] },
    { if: "hp < 0.5", then: [{ use: "护盾" }], else: [{ say: "满血" }] },
  ]);
  const t = new Tactic("t", steps, "brain");
  let fired = 0;
  let said = "";
  let ticks = 0;
  while (!t.done && ticks < 1000) {
    const o = t.tick({ dt: 0.05, vars: {}, self: { x: 0, y: 0 }, target: { x: 5, y: 0 }, evalCond: (e) => !!evalExpr(e, { hp: 0.9 }) });
    if (o.fire) fired++;
    if (o.say) said = o.say;
    ticks++;
  }
  assert.ok(t.done);
  assert.ok(ticks >= 38 && ticks <= 45, `总时长应约 2 秒，实际 ${ticks} tick`);
  assert.ok(fired > 30);
  assert.equal(said, "满血");
  assert.throws(() => compileTactic([{ dance: true }]), /不认识/);
  assert.throws(() => compileTactic({}), /数组/);
});

test("从模型输出中提取 JSON", () => {
  assert.deepEqual(extractJson('好的：\n```json\n{"thought":"冲","actions":[{"tool":"hold"}]}\n```'), { thought: "冲", actions: [{ tool: "hold" }] });
  assert.deepEqual(extractJson('{"a":"}{"}'), { a: "}{" });
  assert.throws(() => extractJson('{"a":1'), /不完整/);
});
