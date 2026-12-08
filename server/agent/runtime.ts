// Agent 运行时：把玩家搭的节点图编译成「大脑 + 触发 + 反射」，并实现对局控制器接口。

import { NODE_DEF_MAP, nodeConfig, type AgentGraph, type GraphNode, type ModelProfile } from "../../shared/nodes.ts";
import { parseExpr, evalExpr, type Expr } from "../../shared/expr.ts";
import { ITEMS } from "../../shared/items.ts";
import { WEAPONS, type WeaponId } from "../../shared/weapons.ts";
import type { LogEntry } from "../../shared/protocol.ts";
import type { Controller, Game } from "../game/sim.ts";
import type { AgentEvent, Offer, Player } from "../game/types.ts";
import { Reflex, STANCE_NAMES } from "./reflex.ts";
import { ACTION_DOCS, actionsPrompt, applyAction, type ActionHost } from "./actions.ts";
import { builtinPick, builtinThink, type BuiltinStyle } from "./builtin.ts";
import { parseCommand } from "./commands.ts";
import { callLLM, extractJson } from "./llm.ts";
import { asciiText, fmtTime, mapText, offerText, selfText, soundText, timeText, visionText } from "./observe.ts";

/** 玩家指令保护期（秒）：内置大脑不会在这段时间里改掉玩家指定的去处/目标 */
const ORDER_LOCK = 25;

interface TriggerPath {
  brain: number;
  conds: { expr: Expr; want: boolean }[];
}

interface Brain {
  node: GraphNode;
  kind: "llm" | "builtin";
  cfg: Record<string, unknown>;
  allowed: Set<string>;
  obs: GraphNode[];
  mem: GraphNode[];
  hasCmd: boolean;
  busy: boolean;
  pending: string[];
  commands: string[];
  lastStart: number;
  lastResults: string[];
  lastThought: string;
  history: string[];
  abort: AbortController | null;
  errorStreak: number;
}

const EVENT_NAMES: Record<string, string> = {
  hurt: "受到伤害", enemy_seen: "发现新敌人", enemy_lost: "敌人消失", command: "收到玩家指令", item_got: "拿到道具",
  pick_start: "选卡开始", kill: "击杀敌人", low_hp: "血量低于 30%",
};

export interface RuntimeOptions {
  thinkBudget: number;
}

export class AgentRuntime implements Controller {
  graph: AgentGraph;
  profiles: Map<string, ModelProfile>;
  rx: Reflex;
  brains: Brain[] = [];
  timers: { interval: number; next: number; paths: TriggerPath[] }[] = [];
  eventNodes: { events: Set<string>; paths: TriggerPath[] }[] = [];
  memory: { t: number; text: string }[] = [];
  notes: string[] = [];
  kbText = "";
  thoughtLog: LogEntry[] = [];
  queuedUses: { slot: number; x?: number; y?: number; targetId?: string }[] = [];
  queuedSwitch = false;
  llmCalls = 0;
  tokensIn = 0;
  tokensOut = 0;
  opts: RuntimeOptions;
  game: Game | null = null;
  player: Player | null = null;
  disposed = false;
  lastThought = "";
  lastThoughtAt = -99;
  private lastVars: Record<string, number> = {};
  private budgetWarned = false;

  constructor(graph: AgentGraph, profiles: ModelProfile[], opts: RuntimeOptions) {
    this.graph = graph;
    this.profiles = new Map(profiles.map((p) => [p.name, p]));
    this.opts = opts;
    const has = (t: string) => graph.nodes.find((n) => n.type === t);
    const lowhp = has("rx_lowhp");
    const kite = has("rx_kite");
    this.rx = new Reflex({
      autofire: !!has("rx_autofire"),
      dodge: !!has("rx_dodge"),
      lowhp: lowhp ? Number(nodeConfig(lowhp).threshold) : null,
      kite: kite ? Number(nodeConfig(kite).distance) : null,
      explore: !!has("rx_explore"),
    });
    this.compile();
  }

  get usesLLM(): boolean {
    return this.brains.some((b) => b.kind === "llm");
  }

  private compile(): void {
    const g = this.graph;
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    const outEdges = (id: string, port?: string) => g.edges.filter((e) => e.from === id && (!port || e.fromPort === port));
    const inEdges = (id: string, port?: string) => g.edges.filter((e) => e.to === id && (!port || e.toPort === port));
    for (const n of g.nodes) {
      if (n.type !== "brain_llm" && n.type !== "brain_builtin") continue;
      const allowed = new Set<string>();
      for (const e of outEdges(n.id, "tools")) {
        const tn = byId.get(e.to);
        for (const a of (tn && NODE_DEF_MAP[tn.type]?.actions) ?? []) allowed.add(a);
      }
      this.brains.push({
        node: n,
        kind: n.type === "brain_llm" ? "llm" : "builtin",
        cfg: nodeConfig(n),
        allowed,
        obs: inEdges(n.id, "obs").map((e) => byId.get(e.from)!).filter(Boolean),
        mem: inEdges(n.id, "mem").map((e) => byId.get(e.from)!).filter(Boolean),
        hasCmd: inEdges(n.id, "cmd").length > 0,
        busy: false, pending: [], commands: [], lastStart: -99, lastResults: [], lastThought: "", history: [], abort: null, errorStreak: 0,
      });
    }
    const brainIndex = new Map(this.brains.map((b, i) => [b.node.id, i]));
    const walk = (nodeId: string, port: string, conds: TriggerPath["conds"], depth: number, out: TriggerPath[]) => {
      if (depth > 8) return;
      for (const e of outEdges(nodeId, port)) {
        const target = byId.get(e.to);
        if (!target) continue;
        const bi = brainIndex.get(target.id);
        if (bi !== undefined && e.toPort === "trigger") out.push({ brain: bi, conds });
        if (target.type === "logic_switch") {
          let expr: Expr;
          try {
            expr = parseExpr(String(nodeConfig(target).cond));
          } catch {
            expr = { k: "num", v: 0 };
          }
          walk(target.id, "yes", [...conds, { expr, want: true }], depth + 1, out);
          walk(target.id, "no", [...conds, { expr, want: false }], depth + 1, out);
        }
      }
    };
    for (const n of g.nodes) {
      const paths: TriggerPath[] = [];
      if (n.type === "trig_timer" || n.type === "trig_event") walk(n.id, "out", [], 0, paths);
      if (!paths.length) continue;
      const cfg = nodeConfig(n);
      if (n.type === "trig_timer") this.timers.push({ interval: Math.max(0.5, Number(cfg.interval) || 3), next: 0, paths });
      else this.eventNodes.push({ events: new Set(cfg.events as string[]), paths });
    }
    const kb = g.nodes.find((n) => n.type === "mem_kb");
    if (kb) this.kbText = String(nodeConfig(kb).text ?? "");
  }

  bind(game: Game, p: Player): void {
    this.game = game;
    this.player = p;
  }

  // ---------------- 控制器接口 ----------------

  tick(g: Game, p: Player): void {
    this.game = g;
    this.player = p;
    const vis = g.visibleEnemies(p);
    this.lastVars = this.rx.vars(g, p, vis, null);
    for (const tm of this.timers) {
      if (g.t >= tm.next) {
        tm.next = g.t + tm.interval;
        this.fire(tm.paths, "定时思考");
      }
    }
    for (const b of this.brains) this.maybeThink(b);
    this.rx.control(g, p, (name) => this.rx.itemSlotByName(p, name));
    if (this.queuedUses.length) {
      p.intent.uses.push(...this.queuedUses);
      this.queuedUses = [];
    }
    if (this.queuedSwitch) {
      p.intent.switchWeapon = true;
      this.queuedSwitch = false;
    }
    if (this.rx.sayText) {
      this.setThought(this.rx.sayText, false);
      this.rx.sayText = null;
    }
    p.thought = g.t - this.lastThoughtAt < 8 ? this.lastThought : "";
  }

  onEvent(g: Game, p: Player, ev: AgentEvent): void {
    const name = (id: string | null) => (id ? g.player(id)?.name ?? "?" : "未知来源");
    let text = "";
    let kind: string = ev.type;
    switch (ev.type) {
      case "hurt":
        text = `受到 ${ev.amount} 伤害（${name(ev.by)}）`;
        break;
      case "enemy_seen":
        text = `发现 ${name(ev.id)}`;
        break;
      case "enemy_lost":
        text = `${name(ev.id)} 从视野中消失`;
        break;
      case "kill":
        text = `击败了 ${name(ev.victim)}`;
        break;
      case "item_got":
        text = `获得 ${ITEMS[ev.itemId]?.name ?? WEAPONS[ev.itemId as WeaponId]?.name ?? ev.itemId}`;
        break;
      case "pick_start":
        text = ev.kind === "weapon" ? "开局选武器" : "道具选择开始";
        break;
      case "low_hp":
        text = "血量低于 30%！";
        break;
      case "chat":
        text = `${ev.from} 在公共频道说：「${ev.text}」`;
        kind = "chat";
        break;
      case "intel":
        text = ev.text;
        kind = "intel";
        break;
      case "forced":
        text = `玩家直接把你拉向 (${ev.x.toFixed(1)}, ${ev.y.toFixed(1)})`;
        kind = "command";
        break;
    }
    this.remember(g, text);
    for (const en of this.eventNodes) if (en.events.has(kind)) this.fire(en.paths, `事件：${EVENT_NAMES[kind] ?? kind}`);
  }

  onOffer(g: Game, p: Player, offer: Offer): void {
    this.game = g;
    this.player = p;
    const pickers = this.brains.filter((b) => b.allowed.has("pick_card"));
    for (const b of pickers) {
      if (b.kind === "builtin") {
        const idx = builtinPick(g, p, offer, (b.cfg.style as BuiltinStyle) ?? "balanced");
        this.setPickSuggestion(idx);
        break;
      } else {
        this.requestThink(b, offer.kind === "weapon" ? "开局选武器" : "选卡开始", true);
      }
    }
  }

  onCommand(g: Game, p: Player, text: string, rush: boolean): void {
    this.game = g;
    this.player = p;
    const parsed = parseCommand(g, p, this.rx, text);
    if (parsed.error) {
      g.log(parsed.error, "error", p.id);
      return;
    }
    const cmdBrains = this.brains.filter((b) => b.hasCmd);
    if (parsed.brainOnly && !cmdBrains.length) {
      g.log("你的 Agent 没有大脑连接「玩家指令」节点，提示词没人听。结构化命令（/go /attack /use …）仍然有效。", "error", p.id);
      return;
    }
    const host = this.host(new Set(Object.keys(ACTION_DOCS)));
    const goalBefore = this.rx.goal;
    const targetBefore = this.rx.targetId;
    let failed = 0;
    for (const a of parsed.actions) {
      if (a.fallbackOnly && cmdBrains.length) continue;
      const r = applyAction(host, a);
      if (r.startsWith("✗")) {
        failed++;
        g.log(r, "error", p.id);
      }
    }
    // 记住玩家亲自下的移动/目标指令，内置大脑在 ORDER_LOCK 秒内不会覆盖它
    const newGoal = this.rx.goal !== goalBefore ? this.rx.goal : null;
    const newTarget = this.rx.targetId !== targetBefore || parsed.actions.some((a) => a.tool === "set_target") ? this.rx.targetId : null;
    if (newGoal || newTarget) this.rx.order = { goal: newGoal, targetId: newTarget, until: g.t + ORDER_LOCK, text };
    if (parsed.rule) {
      const err = this.rx.addRule(parsed.rule.name, parsed.rule.when, parsed.rule.steps, 3, g.t);
      if (err) {
        g.log(err, "error", p.id);
        return;
      }
    }
    if (parsed.cancel) {
      this.rx.order = null;
      this.rx.goal = null;
      this.rx.tactics = [];
      this.rx.targetId = null;
      this.rx.targetMode = null;
      this.rx.aimOverride = null;
      for (const b of this.brains) b.commands = [];
    }
    if (parsed.reply && !(failed && failed === parsed.actions.length && !parsed.rule)) g.log(parsed.reply, "command", p.id);
    if (parsed.brainText) {
      this.remember(g, `玩家指令：${parsed.brainText}`);
      for (const b of cmdBrains) {
        b.commands.push(parsed.brainText + (parsed.actions.length || parsed.rule ? "（反射层已先执行）" : ""));
        if (b.commands.length > 5) b.commands.shift();
        if (rush && b.abort) {
          b.abort.abort();
          b.busy = false;
          g.log("指令加急：打断当前思考", "event", p.id);
        }
        this.requestThink(b, "收到玩家指令", true);
      }
      for (const en of this.eventNodes) if (en.events.has("command")) this.fire(en.paths, "事件：收到玩家指令");
    }
  }

  stats() {
    return { llmCalls: this.llmCalls, tokensIn: this.tokensIn, tokensOut: this.tokensOut };
  }
  thoughts(): LogEntry[] {
    return this.thoughtLog;
  }
  currentTarget(): string | null {
    return this.rx.targetId;
  }
  selfInfo() {
    return {
      stance: STANCE_NAMES[this.rx.stance],
      rules: this.rx.rules.map((r) => `${r.name}：当 ${r.src}`),
      tactics: this.rx.tactics.map((t) => `${t.name}：${t.desc}`),
    };
  }
  dispose(): void {
    this.disposed = true;
    for (const b of this.brains) b.abort?.abort();
  }

  // ---------------- 思考调度 ----------------

  private fire(paths: TriggerPath[], reason: string): void {
    for (const path of paths) {
      if (path.conds.every((c) => !!evalExpr(c.expr, this.lastVars) === c.want)) this.requestThink(this.brains[path.brain], reason, false);
    }
  }

  private minInterval(b: Brain): number {
    const p = this.player;
    const base = b.kind === "llm" ? Number(b.cfg.minInterval) || 1.5 : 0.5;
    const mul = p && this.game && this.game.hasPassive(p, "overclock") ? Math.pow(0.6, this.game.hasPassive(p, "overclock")) : 1;
    return base * mul;
  }

  private requestThink(b: Brain, reason: string, urgent: boolean): void {
    if (!b.pending.includes(reason)) b.pending.push(reason);
    if (b.pending.length > 4) b.pending.shift();
    if (urgent) this.maybeThink(b, true);
  }

  private maybeThink(b: Brain, urgent = false): void {
    const g = this.game;
    const p = this.player;
    if (!g || !p || !b.pending.length || b.busy || this.disposed || g.ended) return;
    if (!p.alive) return;
    const wait = urgent ? Math.min(0.5, this.minInterval(b)) : this.minInterval(b);
    if (g.t - b.lastStart < wait) return;
    const reasons = b.pending;
    b.pending = [];
    b.lastStart = g.t;
    if (b.kind === "builtin") {
      if (g.phase === "weapon_pick") return;
      const thought = builtinThink(this.host(b.allowed), (b.cfg.style as BuiltinStyle) ?? "balanced");
      // 内置 AI 处理指令：结构化命令已执行，自由文本没法理解
      if (b.commands.length) {
        const free = b.commands.filter((c) => !c.startsWith("/"));
        if (free.length) g.log("内置战术 AI 听不懂自由提示词，只执行 /命令。换成 LLM 大脑就能理解。", "error", p.id);
        b.commands = [];
      }
      if (thought !== b.lastThought) {
        b.lastThought = thought;
        this.setThought(thought, true);
      }
      return;
    }
    if (this.opts.thinkBudget > 0 && this.llmCalls >= this.opts.thinkBudget) {
      if (!this.budgetWarned) {
        this.budgetWarned = true;
        g.log(`本局思考预算（${this.opts.thinkBudget} 次）用完了，大脑停止思考，只剩反射层。`, "error", p.id);
      }
      return;
    }
    void this.thinkLLM(b, reasons);
  }

  private async thinkLLM(b: Brain, reasons: string[]): Promise<void> {
    const g = this.game!;
    const p = this.player!;
    const profile = this.profiles.get(String(b.cfg.profile));
    if (!profile || !profile.apiKey && profile.provider === "anthropic") {
      if (b.errorStreak++ === 0) g.log(`LLM 大脑没有可用的模型配置「${b.cfg.profile}」，请在「模型 Key」里填写。`, "error", p.id);
      return;
    }
    b.busy = true;
    const abort = new AbortController();
    b.abort = abort;
    const rounds = 1 + (g.hasPassive(p, "second_opinion") > 0 ? 1 : 0);
    try {
      for (let round = 0; round < rounds; round++) {
        if (this.disposed || abort.signal.aborted) break;
        const system = this.systemPrompt(b);
        const user = this.observation(b, reasons, round > 0);
        this.llmCalls++;
        const res = await callLLM(profile, system, user, Number(b.cfg.maxTokens) || 600, abort.signal);
        if (this.disposed || abort.signal.aborted) return;
        this.tokensIn += res.tokensIn;
        this.tokensOut += res.tokensOut;
        let parsed: { thought?: unknown; actions?: unknown };
        try {
          parsed = extractJson(res.text) as typeof parsed;
        } catch (e) {
          b.lastResults = [`✗ 你上次的输出不是合法 JSON：${(e as Error).message}。只输出一个 JSON 对象。`];
          g.log(`大脑输出解析失败：${(e as Error).message}`, "error", p.id);
          break;
        }
        const thought = String(parsed.thought ?? "").slice(0, 120);
        const actions = Array.isArray(parsed.actions) ? parsed.actions.slice(0, 12) : [];
        const host = this.host(b.allowed);
        const results: string[] = [];
        for (const a of actions) {
          if (a && typeof a === "object") results.push(applyAction(host, a as Record<string, unknown>));
        }
        b.lastResults = results;
        b.commands = [];
        b.errorStreak = 0;
        if (thought) {
          b.lastThought = thought;
          b.history.push(`[${fmtTime(g.t)}] ${thought}`);
          if (b.history.length > 6) b.history.shift();
          this.setThought(thought, true);
        }
        const failed = results.filter((r) => r.startsWith("✗"));
        if (failed.length) g.log(failed.join("；"), "error", p.id);
        const ok = results.filter((r) => r.startsWith("✓"));
        if (ok.length) g.log(ok.join("；"), "action", p.id, p.id);
      }
    } catch (e) {
      if (!abort.signal.aborted && !this.disposed) {
        b.errorStreak++;
        g.log(`大脑思考失败：${(e as Error).message}`, "error", p.id);
        // 连续失败就放慢，避免刷接口
        b.lastStart = g.t + Math.min(10, b.errorStreak * 2);
      }
    } finally {
      if (b.abort === abort) {
        b.busy = false;
        b.abort = null;
      }
    }
  }

  private systemPrompt(b: Brain): string {
    const g = this.game!;
    const p = this.player!;
    const w = WEAPONS[p.weapon.id];
    const roster = g.players.filter((o) => o !== p).map((o) => o.name).join("、");
    return [
      "你是多人对战游戏「Prompt Commander」里的 AI Agent，控制一辆像素小战车，目标是成为最后存活的人。",
      `规则：2D 俯视角网格地图，坐标单位是格，x 向右、y 向下。有战争迷雾，只能看到视野内的东西（砖墙、钢墙、草丛挡视线）。砖墙能打碎，钢墙和水不行，草丛里的人只有贴身才看得见。常规时间 ${fmtTime(g.regularTime)}，之后进入加时，所有人每秒扣 1% 最大血量直到决出胜者。每 60 秒有一轮道具三选一。站在补给点上 3 秒可以拿一个道具。`,
      "你是「大脑」，每隔几秒才思考一次；真正逐帧操作的是「反射层」：它会自动寻路、按你设定的目标瞄准开火、执行你写的规则和战术脚本。所以你要下达持续有效的指令，而不是一步一步的操作。",
      `你的武器：${w.name}——${w.agentHint}`,
      `对手：${roster}`,
      "",
      "你能用的动作：",
      actionsPrompt(b.allowed),
      "",
      "输出格式：只输出一个 JSON 对象，不要输出别的内容：",
      `{"thought":"一句话说明你的判断（不超过 30 字，会显示在你头顶）","actions":[{"tool":"...", ...}]}`,
      "actions 按顺序执行，可以为空数组。玩家（你的主人）的指令优先级最高，要认真执行并在 thought 里回应。",
      b.cfg.prompt ? `\n你的性格和策略（主人写的）：\n${String(b.cfg.prompt)}` : "",
    ].join("\n");
  }

  private observation(b: Brain, reasons: string[], review: boolean): string {
    const g = this.game!;
    const p = this.player!;
    const parts: string[] = [];
    parts.push(`本次思考原因：${reasons.join("、")}${review ? "（第二意见：复核上一轮的动作结果，可以修正）" : ""}`);
    parts.push(timeText(g));
    if (p.offer && b.allowed.has("pick_card")) parts.push(offerText(g, p, p.offer));
    parts.push(selfText(g, p, this.rx));
    for (const n of b.obs) {
      if (n.type === "obs_vision") parts.push(visionText(g, p, this.rx));
      if (n.type === "obs_ascii") parts.push(asciiText(g, p, this.rx, Number(nodeConfig(n).radius) || 10));
      if (n.type === "obs_sound") parts.push(soundText(g, p));
      if (n.type === "obs_map") parts.push(mapText(g, p, this.rx));
    }
    const memMul = g.hasPassive(p, "memory_up") ? 1.5 : 1;
    for (const n of b.mem) {
      if (n.type === "mem_short") {
        const size = Math.round((Number(nodeConfig(n).size) || 12) * memMul);
        const ev = this.memory.slice(-size).map((m) => `[${fmtTime(m.t)}] ${m.text}`);
        if (ev.length) parts.push(`最近发生的事：\n${ev.join("\n")}`);
        if (b.history.length) parts.push(`你之前的想法：\n${b.history.slice(-Math.round(4 * memMul)).join("\n")}`);
      }
      if (n.type === "mem_enemy") {
        const rows = [...this.rx.enemies.values()].map(
          (e) => `${e.name}：武器 ${WEAPONS[e.weapon as WeaponId]?.name ?? e.weapon}，血量 ${Math.round((e.hp / e.maxHp) * 100)}%，${e.visible ? "现在可见" : `最后在 (${e.x.toFixed(1)}, ${e.y.toFixed(1)})，${(g.t - e.seenAt).toFixed(0)}s 前`}`,
        );
        parts.push(rows.length ? `敌人档案：\n${rows.join("\n")}` : "敌人档案：还没见过任何敌人。");
      }
      if (n.type === "mem_kb" && this.kbText) parts.push(`赛前知识库：\n${this.kbText.slice(0, 2000)}`);
    }
    if (b.allowed.has("note") && this.notes.length) parts.push(`你的笔记：\n${this.notes.map((x) => `- ${x}`).join("\n")}`);
    if (g.chat.length) parts.push(`公共频道：\n${g.chat.slice(-5).map((c) => `${c.from}：${c.text}`).join("\n")}`);
    if (b.lastResults.length) parts.push(`上次动作的结果：\n${b.lastResults.join("\n")}`);
    if (b.commands.length) parts.push(`⚠ 玩家指令（优先执行）：\n${b.commands.join("\n")}`);
    return parts.join("\n\n");
  }

  // ---------------- 辅助 ----------------

  private host(allowed: Set<string>): ActionHost {
    const g = this.game!;
    const p = this.player!;
    return {
      game: g,
      p,
      rx: this.rx,
      allowed,
      notes: this.notes,
      setPickSuggestion: (i) => this.setPickSuggestion(i),
      say: (text) => {
        g.chat.push({ t: g.t, from: p.name, text });
        g.log(`${p.name}：${text}`, "chat", "all", p.id);
        for (const o of g.players) if (o !== p && o.alive) g.emit(o, { type: "chat", from: p.name, text });
      },
      queueUse: (u) => this.queuedUses.push(u),
      queueSwitch: () => {
        this.queuedSwitch = true;
      },
    };
  }

  setPickSuggestion(i: number): string | null {
    const g = this.game;
    const p = this.player;
    if (!g || !p || !p.offer) return "现在没有可选的卡";
    if (i < 0 || i >= p.offer.options.length) return "没有这张卡";
    if (p.autoPick && !p.offer.hacked) return g.pick(p, i, "agent");
    p.offer.agentSuggestion = i;
    const id = p.offer.options[i];
    const name = p.offer.hidden ? `第 ${i + 1} 张` : p.offer.kind === "weapon" ? WEAPONS[id as WeaponId].name : ITEMS[id].name;
    g.log(`Agent 建议选「${name}」（你没选的话到时间就用它）`, "event", p.id);
    return null;
  }

  private setThought(text: string, log: boolean): void {
    const g = this.game!;
    const p = this.player!;
    this.lastThought = text;
    this.lastThoughtAt = g.t;
    p.thought = text;
    if (log) {
      const entry: LogEntry = { t: Math.max(0, g.t), kind: "thought", text, who: p.id };
      this.thoughtLog.push(entry);
      g.log(text, "thought", p.id, p.id);
    }
  }

  private remember(g: Game, text: string): void {
    this.memory.push({ t: g.t, text });
    if (this.memory.length > 80) this.memory.shift();
  }
}
