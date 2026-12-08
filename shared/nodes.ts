// Agent 节点目录、图结构、模板与校验（客户端搭建器和服务端运行时共用）。

import { CHIP_BUDGET } from "./constants.ts";

/** 接口类型：形状和颜色不同，类型不同的接口接不上（拼图式）。 */
export type PortType = "obs" | "mem" | "cmd" | "trigger" | "tool";

export const PORT_TYPES: Record<PortType, { name: string; color: string; shape: string }> = {
  obs: { name: "观察", color: "#4aa8ff", shape: "circle" },
  mem: { name: "记忆", color: "#b070f0", shape: "diamond" },
  cmd: { name: "指令", color: "#f0c040", shape: "square" },
  trigger: { name: "触发", color: "#50d070", shape: "triangle" },
  tool: { name: "工具", color: "#f06050", shape: "hex" },
};

export type NodeCategory = "input" | "trigger" | "memory" | "brain" | "logic" | "tool" | "reflex";

export const CATEGORY_INFO: Record<NodeCategory, { name: string; color: string }> = {
  input: { name: "感知", color: "#3a6ea5" },
  trigger: { name: "触发", color: "#2f8f4e" },
  memory: { name: "记忆", color: "#7a4fb0" },
  brain: { name: "大脑", color: "#c07a20" },
  logic: { name: "逻辑", color: "#5a6a7a" },
  tool: { name: "工具", color: "#b04040" },
  reflex: { name: "反射", color: "#a03070" },
};

export interface ConfigField {
  key: string;
  label: string;
  type: "text" | "textarea" | "number" | "select" | "profile" | "multiselect";
  default: unknown;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  step?: number;
  help?: string;
}

export interface PortDef {
  id: string;
  type: PortType;
  label: string;
  multi?: boolean; // 输入口是否可以接多根线
}

export interface NodeDef {
  type: string;
  name: string;
  category: NodeCategory;
  cost: number;
  desc: string;
  inputs: PortDef[];
  outputs: PortDef[];
  config: ConfigField[];
  /** 工具节点给大脑提供的动作名 */
  actions?: string[];
}

const toolIn: PortDef[] = [{ id: "brain", type: "tool", label: "被调用", multi: true }];

export const NODE_DEFS: NodeDef[] = [
  // ---------- 感知 ----------
  {
    type: "obs_vision", name: "视野观察", category: "input", cost: 0,
    desc: "把迷雾内看得到的敌人、子弹、自身状态整理成文字交给大脑。几乎每个大脑都需要。",
    inputs: [], outputs: [{ id: "out", type: "obs", label: "观察" }], config: [],
  },
  {
    type: "obs_ascii", name: "小地图文本化", category: "input", cost: 5,
    desc: "把你周围的地形渲染成字符网格，大模型更容易理解墙、草和掩体在哪。",
    inputs: [], outputs: [{ id: "out", type: "obs", label: "观察" }],
    config: [{ key: "radius", label: "半径（格）", type: "number", default: 10, min: 5, max: 16 }],
  },
  {
    type: "obs_sound", name: "声音线索", category: "input", cost: 3,
    desc: "迷雾外的枪声、爆炸的大致方向和距离。",
    inputs: [], outputs: [{ id: "out", type: "obs", label: "观察" }], config: [],
  },
  {
    type: "obs_map", name: "战场概况", category: "input", cost: 3,
    desc: "地图大小、补给点位置、存活人数、剩余时间、各对手最后出现的位置。",
    inputs: [], outputs: [{ id: "out", type: "obs", label: "观察" }], config: [],
  },
  {
    type: "in_command", name: "玩家指令", category: "input", cost: 0,
    desc: "接收你在对局中发的命令和提示词。没有连到大脑时，简单命令会由反射层直接执行。",
    inputs: [], outputs: [{ id: "out", type: "cmd", label: "指令" }], config: [],
  },
  // ---------- 触发 ----------
  {
    type: "trig_timer", name: "定时器", category: "trigger", cost: 0,
    desc: "每隔一段时间让大脑思考一次。",
    inputs: [], outputs: [{ id: "out", type: "trigger", label: "触发" }],
    config: [{ key: "interval", label: "间隔（秒）", type: "number", default: 3, min: 0.5, max: 30, step: 0.5 }],
  },
  {
    type: "trig_event", name: "事件触发器", category: "trigger", cost: 2,
    desc: "发生指定事件时立刻让大脑思考。",
    inputs: [], outputs: [{ id: "out", type: "trigger", label: "触发" }],
    config: [{
      key: "events", label: "事件", type: "multiselect",
      default: ["hurt", "enemy_seen", "command"],
      options: [
        { value: "hurt", label: "受到伤害" },
        { value: "enemy_seen", label: "发现新敌人" },
        { value: "enemy_lost", label: "敌人消失" },
        { value: "command", label: "收到玩家指令" },
        { value: "item_got", label: "拿到道具" },
        { value: "pick_start", label: "选卡开始" },
        { value: "kill", label: "击杀敌人" },
        { value: "low_hp", label: "血量低于 30%" },
      ],
    }],
  },
  // ---------- 记忆 ----------
  {
    type: "mem_short", name: "短期记忆", category: "memory", cost: 5,
    desc: "记住最近发生的事件和自己之前的想法。",
    inputs: [], outputs: [{ id: "out", type: "mem", label: "记忆" }],
    config: [{ key: "size", label: "条数", type: "number", default: 12, min: 4, max: 40 }],
  },
  {
    type: "mem_enemy", name: "敌人档案", category: "memory", cost: 8,
    desc: "为每个对手记录武器、血量、最后出现的位置和时间。",
    inputs: [], outputs: [{ id: "out", type: "mem", label: "记忆" }], config: [],
  },
  {
    type: "mem_kb", name: "赛前知识库", category: "memory", cost: 3,
    desc: "你赛前写好的攻略和心得，每次思考都会带上。",
    inputs: [], outputs: [{ id: "out", type: "mem", label: "记忆" }],
    config: [{ key: "text", label: "内容", type: "textarea", default: "对付散弹枪：保持 6 格以上距离。\n残血时先找草丛躲起来。" }],
  },
  // ---------- 大脑 ----------
  {
    type: "brain_llm", name: "LLM 大脑", category: "brain", cost: 20,
    desc: "用你的模型 Key 思考，输出想法和动作。连上的工具节点决定它能做什么。",
    inputs: [
      { id: "obs", type: "obs", label: "观察", multi: true },
      { id: "mem", type: "mem", label: "记忆", multi: true },
      { id: "cmd", type: "cmd", label: "指令" },
      { id: "trigger", type: "trigger", label: "触发", multi: true },
    ],
    outputs: [{ id: "tools", type: "tool", label: "工具" }],
    config: [
      { key: "profile", label: "模型", type: "profile", default: "", help: "在「模型 Key」里配置" },
      {
        key: "prompt", label: "性格 / 策略提示词", type: "textarea",
        default: "你是一个冷静的坦克指挥官。优先打血少的敌人，残血时撤退找掩体。",
      },
      { key: "minInterval", label: "最短思考间隔（秒）", type: "number", default: 1.5, min: 0.5, max: 30, step: 0.5 },
      { key: "maxTokens", label: "最大输出 token", type: "number", default: 600, min: 100, max: 4000 },
    ],
  },
  {
    type: "brain_builtin", name: "内置战术 AI", category: "brain", cost: 5,
    desc: "不用 Key 的规则脑：会找人、开火、捡补给、按套路用道具。适合新手和测试。",
    inputs: [
      { id: "obs", type: "obs", label: "观察", multi: true },
      { id: "mem", type: "mem", label: "记忆", multi: true },
      { id: "cmd", type: "cmd", label: "指令" },
      { id: "trigger", type: "trigger", label: "触发", multi: true },
    ],
    outputs: [{ id: "tools", type: "tool", label: "工具" }],
    config: [{
      key: "style", label: "风格", type: "select", default: "balanced",
      options: [
        { value: "balanced", label: "均衡" },
        { value: "aggressive", label: "激进" },
        { value: "sneaky", label: "潜行" },
      ],
    }],
  },
  // ---------- 逻辑 ----------
  {
    type: "logic_switch", name: "条件路由", category: "logic", cost: 3,
    desc: "触发信号经过时判断条件，满足走「是」，否则走「否」。可以让不同大脑负责不同局面。",
    inputs: [{ id: "in", type: "trigger", label: "触发", multi: true }],
    outputs: [
      { id: "yes", type: "trigger", label: "是" },
      { id: "no", type: "trigger", label: "否" },
    ],
    config: [{ key: "cond", label: "条件表达式", type: "text", default: "enemy_visible", help: "例如 hp < 0.5 && enemy_dist < 6" }],
  },
  // ---------- 工具 ----------
  {
    type: "tool_move", name: "移动原语", category: "tool", cost: 3,
    desc: "移动到坐标、跟随、撤退、原地防守、巡逻、自动探索、切换姿态。",
    inputs: toolIn, outputs: [], config: [],
    actions: ["move_to", "follow", "retreat", "hold", "patrol", "explore", "set_stance"],
  },
  {
    type: "tool_combat", name: "战斗原语", category: "tool", cost: 3,
    desc: "选择攻击目标、开火模式、朝某个点瞄准。",
    inputs: toolIn, outputs: [], config: [],
    actions: ["set_target", "fire_mode", "aim_at"],
  },
  {
    type: "tool_items", name: "道具使用", category: "tool", cost: 2,
    desc: "使用道具、切换副武器、指挥无人机。",
    inputs: toolIn, outputs: [], config: [],
    actions: ["use_item", "switch_weapon", "drone"],
  },
  {
    type: "tool_rules", name: "反射规则", category: "tool", cost: 6,
    desc: "让大脑安装「条件 → 动作」规则，规则每秒检查 20 次，比大脑快得多。",
    inputs: toolIn, outputs: [], config: [],
    actions: ["add_rule", "remove_rule"],
  },
  {
    type: "tool_tactic", name: "战术脚本", category: "tool", cost: 10,
    desc: "让大脑现场写一段战术小程序（绕圈、走位、连招），交给反射层逐帧执行。离谱操作的源头。",
    inputs: toolIn, outputs: [], config: [],
    actions: ["run_tactic", "stop_tactics"],
  },
  {
    type: "tool_path", name: "路径规划", category: "tool", cost: 4,
    desc: "找掩体、绕后包抄这类需要计算的走位。",
    inputs: toolIn, outputs: [], config: [],
    actions: ["find_cover", "flank"],
  },
  {
    type: "tool_picker", name: "选卡器", category: "tool", cost: 3,
    desc: "让大脑帮你选武器和道具；你没在时限内选时用它的选择。",
    inputs: toolIn, outputs: [], config: [],
    actions: ["pick_card"],
  },
  {
    type: "tool_taunt", name: "嘴炮", category: "tool", cost: 2,
    desc: "在公共频道发消息，其他 Agent 能读到（可以骗人）。",
    inputs: toolIn, outputs: [], config: [],
    actions: ["say"],
  },
  {
    type: "tool_memory", name: "记事本", category: "tool", cost: 2,
    desc: "让大脑写下笔记，之后每次思考都能看到。",
    inputs: toolIn, outputs: [], config: [],
    actions: ["note"],
  },
  // ---------- 反射（不需要大脑，每 tick 运行） ----------
  {
    type: "rx_autofire", name: "自动开火", category: "reflex", cost: 4,
    desc: "看到射程内的敌人就自动瞄准开火（没有指定目标时打最近的）。",
    inputs: [], outputs: [], config: [],
  },
  {
    type: "rx_dodge", name: "躲子弹", category: "reflex", cost: 6,
    desc: "有子弹飞来时自动横向闪避。",
    inputs: [], outputs: [], config: [],
  },
  {
    type: "rx_lowhp", name: "残血撤退", category: "reflex", cost: 4,
    desc: "血量低于阈值时远离最近的敌人，有修理包就用。",
    inputs: [], outputs: [],
    config: [{ key: "threshold", label: "血量阈值（0–1）", type: "number", default: 0.3, min: 0.05, max: 0.9, step: 0.05 }],
  },
  {
    type: "rx_kite", name: "保持距离", category: "reflex", cost: 4,
    desc: "交战时自动保持理想距离（太近后退，太远靠近）。",
    inputs: [], outputs: [],
    config: [{ key: "distance", label: "理想距离（格）", type: "number", default: 6, min: 1, max: 20 }],
  },
  {
    type: "rx_explore", name: "自动探索", category: "reflex", cost: 2,
    desc: "没有移动目标时自动去没去过的地方和补给点。",
    inputs: [], outputs: [], config: [],
  },
];

export const NODE_DEF_MAP: Record<string, NodeDef> = Object.fromEntries(NODE_DEFS.map((d) => [d.type, d]));

// ---------------- 图结构 ----------------

export interface GraphNode {
  id: string;
  type: string;
  x: number;
  y: number;
  config: Record<string, unknown>;
}
export interface GraphEdge {
  id: string;
  from: string; // node id
  fromPort: string;
  to: string;
  toPort: string;
}
export interface AgentGraph {
  version: 1;
  name: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface ModelProfile {
  name: string;
  provider: "anthropic" | "openai";
  baseUrl: string;
  apiKey: string;
  model: string;
}

export function nodeConfig(n: GraphNode): Record<string, unknown> {
  const def = NODE_DEF_MAP[n.type];
  const out: Record<string, unknown> = {};
  if (def) for (const f of def.config) out[f.key] = n.config?.[f.key] ?? f.default;
  return out;
}

export function graphCost(g: AgentGraph): number {
  return g.nodes.reduce((s, n) => s + (NODE_DEF_MAP[n.type]?.cost ?? 0), 0);
}

export function canConnect(g: AgentGraph, from: string, fromPort: string, to: string, toPort: string): string | null {
  if (from === to) return "不能连到自己";
  const a = g.nodes.find((n) => n.id === from);
  const b = g.nodes.find((n) => n.id === to);
  if (!a || !b) return "节点不存在";
  const op = NODE_DEF_MAP[a.type]?.outputs.find((p) => p.id === fromPort);
  const ip = NODE_DEF_MAP[b.type]?.inputs.find((p) => p.id === toPort);
  if (!op || !ip) return "接口不存在";
  if (op.type !== ip.type) return `形状不匹配：${PORT_TYPES[op.type].name} 接不上 ${PORT_TYPES[ip.type].name}`;
  if (g.edges.some((e) => e.from === from && e.fromPort === fromPort && e.to === to && e.toPort === toPort)) return "已经连过了";
  if (!ip.multi && g.edges.some((e) => e.to === to && e.toPort === toPort)) return "这个接口只能接一根线";
  return null;
}

export interface Validation {
  errors: string[];
  warnings: string[];
  cost: number;
}

export function validateGraph(g: AgentGraph, profiles: string[] | null = null): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const cost = graphCost(g);
  if (cost > CHIP_BUDGET) errors.push(`芯片点数超出上限：${cost}/${CHIP_BUDGET}`);
  for (const n of g.nodes) if (!NODE_DEF_MAP[n.type]) errors.push(`未知节点类型 ${n.type}`);
  for (const e of g.edges) {
    const a = g.nodes.find((n) => n.id === e.from);
    const b = g.nodes.find((n) => n.id === e.to);
    if (!a || !b) errors.push("存在悬空的连线");
  }
  const brains = g.nodes.filter((n) => NODE_DEF_MAP[n.type]?.category === "brain");
  const reflexes = g.nodes.filter((n) => NODE_DEF_MAP[n.type]?.category === "reflex");
  if (brains.length === 0 && reflexes.length === 0) errors.push("至少需要一个大脑或一个反射节点，否则角色不会动");
  for (const b of brains) {
    const def = NODE_DEF_MAP[b.type];
    const label = `「${def.name}」`;
    const ins = g.edges.filter((e) => e.to === b.id);
    if (!ins.some((e) => e.toPort === "trigger")) warnings.push(`${label}没有连触发器，只会在收到指令时思考`);
    if (!ins.some((e) => e.toPort === "obs")) warnings.push(`${label}没有连任何观察，等于闭着眼睛思考`);
    if (!g.edges.some((e) => e.from === b.id)) warnings.push(`${label}没有连任何工具，想了也做不了事`);
    if (b.type === "brain_llm") {
      const p = String(nodeConfig(b).profile ?? "");
      if (!p) errors.push(`${label}还没有选择模型`);
      else if (profiles && !profiles.includes(p)) errors.push(`${label}使用的模型「${p}」不在你的模型 Key 列表里`);
    }
  }
  return { errors, warnings, cost };
}

// ---------------- 模板 ----------------

let seq = 0;
function nid(): string {
  seq += 1;
  return `n${Date.now().toString(36)}${seq}`;
}

type TplNode = [key: string, type: string, x: number, y: number, config?: Record<string, unknown>];
type TplEdge = [from: string, fromPort: string, to: string, toPort: string];

function build(name: string, nodes: TplNode[], edges: TplEdge[]): AgentGraph {
  const ids: Record<string, string> = {};
  const gn: GraphNode[] = nodes.map(([k, type, x, y, config]) => {
    ids[k] = nid();
    return { id: ids[k], type, x, y, config: config ?? {} };
  });
  const ge: GraphEdge[] = edges.map(([f, fp, t, tp]) => ({ id: nid(), from: ids[f], fromPort: fp, to: ids[t], toPort: tp }));
  return { version: 1, name, nodes: gn, edges: ge };
}

export interface Template {
  id: string;
  name: string;
  desc: string;
  needsKey: boolean;
  make: () => AgentGraph;
}

export const TEMPLATES: Template[] = [
  {
    id: "rookie",
    name: "新手·内置 AI（无需 Key）",
    desc: "内置规则脑 + 四个反射，开箱就能打。适合先熟悉玩法、当陪练 Bot。",
    needsKey: false,
    make: () =>
      build("新手机甲", [
        ["vis", "obs_vision", 40, 40],
        ["cmd", "in_command", 40, 160],
        ["tim", "trig_timer", 40, 260, { interval: 1 }],
        ["brain", "brain_builtin", 320, 120],
        ["mv", "tool_move", 620, 30],
        ["cb", "tool_combat", 620, 130],
        ["it", "tool_items", 620, 230],
        ["pk", "tool_picker", 620, 330],
        ["af", "rx_autofire", 40, 400],
        ["dg", "rx_dodge", 220, 400],
        ["lh", "rx_lowhp", 400, 400],
        ["ex", "rx_explore", 580, 450],
      ], [
        ["vis", "out", "brain", "obs"],
        ["cmd", "out", "brain", "cmd"],
        ["tim", "out", "brain", "trigger"],
        ["brain", "tools", "mv", "brain"],
        ["brain", "tools", "cb", "brain"],
        ["brain", "tools", "it", "brain"],
        ["brain", "tools", "pk", "brain"],
      ]),
  },
  {
    id: "commander",
    name: "LLM 指挥官",
    desc: "一个大模型大脑，能写反射规则和战术脚本，配自动开火和躲子弹兜底。",
    needsKey: true,
    make: () =>
      build("LLM 指挥官", [
        ["vis", "obs_vision", 30, 20],
        ["asc", "obs_ascii", 30, 110],
        ["snd", "obs_sound", 30, 200],
        ["cmd", "in_command", 30, 290],
        ["tim", "trig_timer", 30, 380, { interval: 3 }],
        ["evt", "trig_event", 30, 470],
        ["mem", "mem_short", 260, 470],
        ["brain", "brain_llm", 330, 150],
        ["mv", "tool_move", 650, 10],
        ["cb", "tool_combat", 650, 100],
        ["it", "tool_items", 650, 190],
        ["ru", "tool_rules", 650, 280],
        ["tc", "tool_tactic", 650, 370],
        ["pk", "tool_picker", 650, 460],
        ["af", "rx_autofire", 450, 560],
        ["dg", "rx_dodge", 650, 560],
      ], [
        ["vis", "out", "brain", "obs"],
        ["asc", "out", "brain", "obs"],
        ["snd", "out", "brain", "obs"],
        ["cmd", "out", "brain", "cmd"],
        ["tim", "out", "brain", "trigger"],
        ["evt", "out", "brain", "trigger"],
        ["mem", "out", "brain", "mem"],
        ["brain", "tools", "mv", "brain"],
        ["brain", "tools", "cb", "brain"],
        ["brain", "tools", "it", "brain"],
        ["brain", "tools", "ru", "brain"],
        ["brain", "tools", "tc", "brain"],
        ["brain", "tools", "pk", "brain"],
      ]),
  },
  {
    id: "duo",
    name: "双脑：战术家 + 选卡顾问",
    desc: "主脑打架，另一个小脑只在选卡时思考。演示多大脑和条件路由。",
    needsKey: true,
    make: () =>
      build("双脑战术家", [
        ["vis", "obs_vision", 20, 20],
        ["asc", "obs_ascii", 20, 110],
        ["cmd", "in_command", 20, 200],
        ["tim", "trig_timer", 20, 290, { interval: 2.5 }],
        ["sw", "logic_switch", 220, 290, { cond: "enemy_visible" }],
        ["ene", "mem_enemy", 20, 380],
        ["brain", "brain_llm", 420, 80, { prompt: "你是激进的近战专家，看到敌人就压上去，用战术脚本绕圈打。" }],
        ["evt", "trig_event", 220, 470, { events: ["pick_start"] }],
        ["adv", "brain_llm", 420, 430, { prompt: "你只负责选卡。优先选能提升当前武器的卡，其次是生存类。", minInterval: 3 }],
        ["mv", "tool_move", 720, 10],
        ["cb", "tool_combat", 720, 100],
        ["it", "tool_items", 720, 190],
        ["tc", "tool_tactic", 720, 280],
        ["pk", "tool_picker", 720, 450],
        ["af", "rx_autofire", 220, 560],
        ["ex", "rx_explore", 400, 600],
      ], [
        ["vis", "out", "brain", "obs"],
        ["asc", "out", "brain", "obs"],
        ["cmd", "out", "brain", "cmd"],
        ["tim", "out", "sw", "in"],
        ["sw", "yes", "brain", "trigger"],
        ["ene", "out", "brain", "mem"],
        ["vis", "out", "adv", "obs"],
        ["evt", "out", "adv", "trigger"],
        ["brain", "tools", "mv", "brain"],
        ["brain", "tools", "cb", "brain"],
        ["brain", "tools", "it", "brain"],
        ["brain", "tools", "tc", "brain"],
        ["adv", "tools", "pk", "brain"],
      ]),
  },
];

export function newNodeId(): string {
  return nid();
}
