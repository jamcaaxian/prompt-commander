// 大脑可以调用的动作：文档（写进提示词）+ 执行（校验后交给反射层）。

import { PLAYER_COLOR_NAMES } from "../../shared/constants.ts";
import { EXPR_VARS } from "../../shared/expr.ts";
import type { Game } from "../game/sim.ts";
import type { Player } from "../game/types.ts";
import type { Reflex, Stance } from "./reflex.ts";
import { TACTIC_DOC } from "./tactics.ts";

export const ACTION_DOCS: Record<string, string> = {
  move_to: `{"tool":"move_to","x":12,"y":30}  走到坐标（自动寻路绕墙）`,
  follow: `{"tool":"follow","target":"敌人名"}  追踪一个敌人（看不见时去它最后出现的位置）`,
  retreat: `{"tool":"retreat","from":"敌人名(可省略)","seconds":3}  远离敌人，优先往有掩体的方向`,
  hold: `{"tool":"hold"}  原地防守`,
  patrol: `{"tool":"patrol","points":[[10,10],[20,10]]}  在几个点之间巡逻`,
  explore: `{"tool":"explore"}  自动探索（去没去过的地方、补给点、最近听到的敌人）`,
  set_stance: `{"tool":"set_stance","stance":"aggressive|defensive|stealth|guerrilla|balanced"}  切换姿态（影响保持距离等反射）`,
  set_target: `{"tool":"set_target","target":"敌人名|nearest|weakest|none"}  设置攻击目标（反射层会自动瞄准它）`,
  fire_mode: `{"tool":"fire_mode","mode":"auto|hold|always"}  auto=目标在射程且无遮挡时开火；hold=停火；always=一直开火`,
  aim_at: `{"tool":"aim_at","x":20,"y":15,"seconds":2}  朝某个点瞄准一段时间（打墙反弹、迫击炮盲射、预判时有用）`,
  use_item: `{"tool":"use_item","item":"道具名或槽位号","x":20,"y":15,"target":"敌人名"}  使用主动道具；x/y 是目标点，target 是目标敌人（都可省略）`,
  switch_weapon: `{"tool":"switch_weapon"}  切换主副武器`,
  drone: `{"tool":"drone","target":"敌人名"} 或 {"tool":"drone","x":20,"y":15} 或 {"tool":"drone","follow":true}  指挥无人机`,
  add_rule: `{"tool":"add_rule","name":"保命","when":"hp < 0.3 && enemy_visible","do":[{"use":"护盾"},{"retreat":true,"for":2}],"cooldown":5}  安装反射规则：条件满足时立刻执行 do（战术脚本语法），每 tick 检查`,
  remove_rule: `{"tool":"remove_rule","name":"保命"}  删除规则`,
  run_tactic: `{"tool":"run_tactic","name":"绕后","steps":[...]}  立刻运行一段战术脚本`,
  stop_tactics: `{"tool":"stop_tactics"}  停止所有正在运行的战术`,
  find_cover: `{"tool":"find_cover"}  走到附近能挡住最近敌人子弹的位置`,
  flank: `{"tool":"flank","target":"敌人名"}  绕到目标侧面`,
  pick_card: `{"tool":"pick_card","index":2}  选卡（序号从 1 开始）；玩家没在时限内选时采用你的选择`,
  say: `{"tool":"say","text":"你在草丛里我看见了"}  在公共频道说话，其他 Agent 能读到（可以骗人）`,
  note: `{"tool":"note","text":"红色玩家喜欢躲在中央草丛"}  写笔记，之后每次思考都能看到（最多 10 条）`,
};

export function exprVarsDoc(): string {
  return Object.entries(EXPR_VARS)
    .map(([k, v]) => `${k}（${v}）`)
    .join("，");
}

export function actionsPrompt(allowed: Set<string>): string {
  const lines = [...allowed].filter((a) => ACTION_DOCS[a]).map((a) => `- ${ACTION_DOCS[a]}`);
  if (allowed.has("add_rule") || allowed.has("run_tactic")) {
    lines.push("", TACTIC_DOC, "", `条件表达式可用变量：${exprVarsDoc()}；运算符 < > <= >= == != && || ! ( )`);
  }
  return lines.join("\n");
}

export function resolvePlayer(g: Game, self: Player, name: unknown): Player | null {
  const s = String(name ?? "").trim();
  if (!s) return null;
  const others = g.alivePlayers().filter((p) => p !== self);
  const lower = s.toLowerCase();
  if (["nearest", "最近", "最近的", "最近的敌人"].includes(lower)) {
    const vis = g.visibleEnemies(self);
    return vis.sort((a, b) => Math.hypot(a.x - self.x, a.y - self.y) - Math.hypot(b.x - self.x, b.y - self.y))[0] ?? null;
  }
  if (["weakest", "最弱", "最弱的", "血最少的"].includes(lower)) {
    const vis = g.visibleEnemies(self);
    return vis.sort((a, b) => a.hp - b.hp)[0] ?? null;
  }
  return (
    others.find((p) => p.name.toLowerCase() === lower) ??
    others.find((p) => PLAYER_COLOR_NAMES[p.color] === s.replace(/^@/, "").replace(/色$/, "")) ??
    others.find((p) => p.name.toLowerCase().includes(lower.replace(/^@/, ""))) ??
    null
  );
}

export interface ActionHost {
  game: Game;
  p: Player;
  rx: Reflex;
  allowed: Set<string>;
  notes: string[];
  setPickSuggestion(index: number): string | null;
  say(text: string): void;
  queueUse(u: { slot: number; x?: number; y?: number; targetId?: string }): void;
  queueSwitch(): void;
}

function n(v: unknown): number | null {
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
}

/** 执行一个动作，返回结果文字（给模型下次思考时看）。 */
export function applyAction(h: ActionHost, a: Record<string, unknown>): string {
  const g = h.game;
  const p = h.p;
  const rx = h.rx;
  const tool = String(a.tool ?? a.action ?? a.name ?? "");
  if (!h.allowed.has(tool)) return `✗ ${tool || "?"}：你的 Agent 没有连接提供这个动作的工具节点`;
  const clampX = (x: number) => Math.max(1, Math.min(g.map.w - 1.5, x));
  const clampY = (y: number) => Math.max(1, Math.min(g.map.h - 1.5, y));
  switch (tool) {
    case "move_to": {
      const x = n(a.x);
      const y = n(a.y);
      if (x === null || y === null) return "✗ move_to 需要 x 和 y";
      rx.goal = { k: "point", x: clampX(x), y: clampY(y) };
      return `✓ 前往 (${x}, ${y})`;
    }
    case "follow": {
      const t = resolvePlayer(g, p, a.target);
      if (!t) return `✗ 找不到敌人「${a.target}」`;
      rx.goal = { k: "follow", id: t.id };
      rx.targetId = t.id;
      return `✓ 追踪 ${t.name}`;
    }
    case "retreat": {
      const t = a.from ? resolvePlayer(g, p, a.from) : null;
      rx.goal = { k: "retreat", fromId: t?.id ?? null, until: g.t + (n(a.seconds) ?? 3) };
      return "✓ 撤退";
    }
    case "hold":
      rx.goal = { k: "hold" };
      return "✓ 原地防守";
    case "patrol": {
      const pts = Array.isArray(a.points) ? (a.points as unknown[]).map((q) => (Array.isArray(q) ? [n(q[0]), n(q[1])] : [null, null])).filter((q): q is [number, number] => q[0] !== null && q[1] !== null) : [];
      if (pts.length < 2) return "✗ patrol 至少需要 2 个点";
      rx.goal = { k: "patrol", points: pts.slice(0, 8).map(([x, y]) => [clampX(x), clampY(y)]), i: 0 };
      return `✓ 巡逻 ${pts.length} 个点`;
    }
    case "explore":
      rx.goal = { k: "explore" };
      return "✓ 自动探索";
    case "set_stance": {
      const s = String(a.stance ?? "");
      const map: Record<string, Stance> = { aggressive: "aggressive", 激进: "aggressive", defensive: "defensive", 保守: "defensive", stealth: "stealth", 潜行: "stealth", guerrilla: "guerrilla", 游击: "guerrilla", balanced: "balanced", 均衡: "balanced" };
      if (!map[s]) return `✗ 未知姿态 ${s}`;
      rx.stance = map[s];
      return `✓ 姿态 ${s}`;
    }
    case "set_target": {
      const s = String(a.target ?? "");
      if (["none", "null", "无", ""].includes(s.toLowerCase())) {
        rx.targetId = null;
        rx.targetMode = null;
        return "✓ 取消目标";
      }
      if (["nearest", "最近"].includes(s)) {
        rx.targetId = null;
        rx.targetMode = "nearest";
        return "✓ 目标：最近的敌人";
      }
      if (["weakest", "最弱"].includes(s)) {
        rx.targetId = null;
        rx.targetMode = "weakest";
        return "✓ 目标：最弱的敌人";
      }
      const t = resolvePlayer(g, p, s);
      if (!t) return `✗ 找不到敌人「${s}」`;
      rx.targetId = t.id;
      return `✓ 目标：${t.name}`;
    }
    case "fire_mode": {
      const m = String(a.mode ?? "");
      if (m !== "auto" && m !== "hold" && m !== "always") return "✗ mode 只能是 auto/hold/always";
      rx.fireMode = m;
      return `✓ 开火模式 ${m}`;
    }
    case "aim_at": {
      const x = n(a.x);
      const y = n(a.y);
      if (x === null || y === null) return "✗ aim_at 需要 x 和 y";
      rx.aimOverride = { x, y, until: g.t + Math.min(10, n(a.seconds) ?? 2) };
      return `✓ 瞄准 (${x}, ${y})`;
    }
    case "use_item": {
      const slot = rx.itemSlotByName(p, String(a.item ?? a.slot ?? ""));
      if (slot < 0) return `✗ 没有道具「${a.item ?? a.slot}」`;
      const t = a.target ? resolvePlayer(g, p, a.target) : null;
      const x = n(a.x);
      const y = n(a.y);
      h.queueUse({ slot, x: x ?? t?.x, y: y ?? t?.y, targetId: t?.id });
      return `✓ 使用 ${p.slots[slot]?.itemId}`;
    }
    case "switch_weapon":
      if (!p.second) return "✗ 你没有副武器";
      h.queueSwitch();
      return "✓ 切换武器";
    case "drone": {
      const drones = g.objects.filter((o) => o.kind === "drone" && o.owner === p.id);
      if (!drones.length) return "✗ 你现在没有无人机";
      const t = a.target ? resolvePlayer(g, p, a.target) : null;
      const x = n(a.x);
      const y = n(a.y);
      for (const d of drones) {
        d.data.cmdTarget = t?.id ?? null;
        d.data.cmdPoint = !t && x !== null && y !== null ? { x: clampX(x), y: clampY(y) } : null;
      }
      return t ? `✓ 无人机攻击 ${t.name}` : x !== null ? `✓ 无人机前往 (${x}, ${y})` : "✓ 无人机跟随";
    }
    case "add_rule": {
      const name = String(a.name ?? `规则${rx.rules.length + 1}`).slice(0, 20);
      const err = rx.addRule(name, String(a.when ?? ""), a.do ?? a.steps ?? [], n(a.cooldown) ?? 4, g.t);
      return err ? `✗ add_rule：${err}` : `✓ 安装规则「${name}」`;
    }
    case "remove_rule": {
      const before = rx.rules.length;
      rx.rules = rx.rules.filter((r) => r.name !== String(a.name));
      return before === rx.rules.length ? `✗ 没有规则「${a.name}」` : `✓ 删除规则「${a.name}」`;
    }
    case "run_tactic": {
      const name = String(a.name ?? "战术").slice(0, 20);
      const err = rx.runTactic(g, p, name, a.steps ?? a.do, "brain");
      return err ? `✗ run_tactic：${err}` : `✓ 运行战术「${name}」`;
    }
    case "stop_tactics":
      rx.tactics = [];
      return "✓ 停止所有战术";
    case "find_cover": {
      const from = rx.targetId ? rx.enemies.get(rx.targetId) : [...rx.enemies.values()].sort((x, y) => y.seenAt - x.seenAt)[0];
      const pt = rx.coverPoint(g, p, from ?? null);
      if (!pt) return "✗ 附近找不到掩体";
      rx.goal = { k: "point", x: pt.x, y: pt.y, label: "掩体" };
      return `✓ 去掩体 (${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`;
    }
    case "flank": {
      const t = resolvePlayer(g, p, a.target) ?? (rx.targetId ? g.player(rx.targetId) ?? null : null);
      const tr = t ? rx.enemies.get(t.id) : null;
      if (!t || !tr) return "✗ 不知道目标在哪";
      const a0 = Math.atan2(p.y - tr.y, p.x - tr.x);
      const side = Math.sin(g.t) > 0 ? 1 : -1;
      const fx = tr.x + Math.cos(a0 + side * Math.PI * 0.5) * 5;
      const fy = tr.y + Math.sin(a0 + side * Math.PI * 0.5) * 5;
      rx.goal = { k: "point", x: clampX(fx), y: clampY(fy), label: "包抄位" };
      rx.targetId = t.id;
      return `✓ 包抄 ${t.name}，先去 (${fx.toFixed(1)}, ${fy.toFixed(1)})`;
    }
    case "pick_card": {
      const idx = n(a.index);
      if (idx === null) return "✗ pick_card 需要 index";
      const err = h.setPickSuggestion(Math.round(idx) - 1);
      return err ? `✗ ${err}` : `✓ 选第 ${idx} 张`;
    }
    case "say": {
      const text = String(a.text ?? "").slice(0, 80);
      if (!text) return "✗ 没有内容";
      h.say(text);
      return "✓ 已发言";
    }
    case "note": {
      const text = String(a.text ?? "").slice(0, 120);
      if (!text) return "✗ 没有内容";
      h.notes.push(text);
      while (h.notes.length > 10) h.notes.shift();
      return "✓ 已记下";
    }
  }
  return `✗ 未知动作 ${tool}`;
}
