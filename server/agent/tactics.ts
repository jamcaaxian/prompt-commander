// 战术脚本：Agent 现场写的 JSON 小程序，由反射层逐 tick 安全执行（没有任意代码）。
//
// 一个战术是一个步骤数组，每一步是一个对象，例如：
//   [{"fire":"on"}, {"orbit":{"radius":4,"dir":"cw"},"for":3}, {"use":"冲刺","at":"target"}, {"retreat":true,"for":1.5}]

import { parseExpr, type Expr } from "../../shared/expr.ts";

export type Step =
  | { k: "move"; to: "target" | "cover" | [number, number]; dur: number }
  | { k: "orbit"; radius: number; dir: 1 | -1; dur: number }
  | { k: "strafe"; dir: 1 | -1; dur: number }
  | { k: "charge"; dur: number }
  | { k: "retreat"; dur: number }
  | { k: "hold"; dur: number }
  | { k: "fire"; mode: "on" | "off" | "burst"; dur: number }
  | { k: "aim"; at: "target" | "lead" | [number, number] | number }
  | { k: "use"; item: string; at: "target" | "self" | "front" | [number, number] }
  | { k: "switch" }
  | { k: "say"; text: string }
  | { k: "repeat"; n: number; body: Step[] }
  | { k: "if"; cond: Expr; src: string; then: Step[]; else: Step[] };

export const TACTIC_DOC = `战术脚本 = 步骤数组，按顺序执行，整段最长 20 秒。每一步是下面之一（"for" 是持续秒数）：
  {"move_to":[x,y]} 或 {"move_to":"target"} 或 {"move_to":"cover"}   走过去（到达或超时结束，可加 "for"）
  {"orbit":{"radius":4,"dir":"cw"},"for":3}   绕当前目标转圈（cw 顺时针 / ccw 逆时针）
  {"strafe":"left","for":1}                   面朝目标横移（left/right）
  {"charge":true,"for":2}                     冲向目标
  {"retreat":true,"for":2}                    远离目标
  {"hold":true,"for":1} 或 {"wait":1}         原地不动
  {"fire":"on"} / {"fire":"off"} / {"fire":"burst","for":1}   开火开关（on 会持续到战术结束）
  {"aim":"target"} / {"aim":"lead"} / {"aim":[x,y]} / {"aim":90}   瞄准方式（lead=预判，数字=角度，0 向右 90 向下）
  {"use":"道具名或槽位号","at":"target"|"self"|"front"|[x,y]}   使用道具（瞬间）
  {"switch_weapon":true}                      切换主副武器
  {"say":"文字"}                              头顶冒一句话
  {"repeat":3,"steps":[...]}                  重复
  {"if":"hp < 0.4","then":[...],"else":[...]} 条件分支（表达式见变量表）`;

const MAX_STEPS = 80;

function num(v: unknown, def: number, min: number, max: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, n));
}

function point(v: unknown): [number, number] | null {
  if (Array.isArray(v) && v.length >= 2 && Number.isFinite(Number(v[0])) && Number.isFinite(Number(v[1]))) return [Number(v[0]), Number(v[1])];
  if (v && typeof v === "object" && "x" in v && "y" in v) return [Number((v as { x: unknown }).x), Number((v as { y: unknown }).y)];
  return null;
}

/** 把模型写的 JSON 编译成内部步骤；出错时抛出中文说明。 */
export function compileTactic(raw: unknown, depth = 0, counter = { n: 0 }): Step[] {
  if (!Array.isArray(raw)) throw new Error("战术必须是步骤数组");
  if (depth > 4) throw new Error("嵌套太深（最多 4 层）");
  const out: Step[] = [];
  for (const r of raw) {
    if (++counter.n > MAX_STEPS) throw new Error(`步骤太多（最多 ${MAX_STEPS} 步）`);
    if (!r || typeof r !== "object") throw new Error(`无效步骤：${JSON.stringify(r)}`);
    const s = r as Record<string, unknown>;
    const dur = num(s.for, 0, 0, 20);
    if ("move_to" in s) {
      const p = point(s.move_to);
      const to = p ?? (s.move_to === "cover" ? "cover" : "target");
      out.push({ k: "move", to, dur: dur || 6 });
    } else if ("orbit" in s) {
      const o = (s.orbit && typeof s.orbit === "object" ? s.orbit : {}) as Record<string, unknown>;
      out.push({ k: "orbit", radius: num(o.radius, 4, 1, 12), dir: o.dir === "ccw" ? -1 : 1, dur: dur || 3 });
    } else if ("strafe" in s) {
      out.push({ k: "strafe", dir: s.strafe === "right" ? 1 : -1, dur: dur || 1 });
    } else if ("charge" in s) {
      out.push({ k: "charge", dur: dur || 2 });
    } else if ("retreat" in s) {
      out.push({ k: "retreat", dur: dur || 2 });
    } else if ("hold" in s) {
      out.push({ k: "hold", dur: dur || 1 });
    } else if ("wait" in s) {
      out.push({ k: "hold", dur: num(s.wait, 1, 0, 20) });
    } else if ("fire" in s) {
      const mode = s.fire === "off" || s.fire === false ? "off" : s.fire === "burst" ? "burst" : "on";
      out.push({ k: "fire", mode, dur: mode === "burst" ? dur || 1 : 0 });
    } else if ("aim" in s) {
      const p = point(s.aim);
      const at = p ?? (typeof s.aim === "number" ? s.aim : s.aim === "lead" ? "lead" : "target");
      out.push({ k: "aim", at });
    } else if ("use" in s) {
      const p = point(s.at);
      const at = p ?? (s.at === "self" ? "self" : s.at === "front" ? "front" : "target");
      out.push({ k: "use", item: String(s.use), at });
    } else if ("switch_weapon" in s) {
      out.push({ k: "switch" });
    } else if ("say" in s) {
      out.push({ k: "say", text: String(s.say).slice(0, 60) });
    } else if ("repeat" in s) {
      out.push({ k: "repeat", n: Math.round(num(s.repeat, 2, 1, 30)), body: compileTactic(s.steps, depth + 1, counter) });
    } else if ("if" in s) {
      const src = String(s.if);
      let cond: Expr;
      try {
        cond = parseExpr(src);
      } catch (e) {
        throw new Error(`条件「${src}」有误：${(e as Error).message}`);
      }
      out.push({
        k: "if", cond, src,
        then: compileTactic(s.then ?? [], depth + 1, counter),
        else: compileTactic(s.else ?? [], depth + 1, counter),
      });
    } else {
      throw new Error(`不认识的步骤：${JSON.stringify(s).slice(0, 80)}`);
    }
  }
  return out;
}

export function describeSteps(steps: Step[]): string {
  return steps
    .map((s) => {
      switch (s.k) {
        case "move": return `移动到${Array.isArray(s.to) ? `(${s.to.join(",")})` : s.to === "cover" ? "掩体" : "目标"}`;
        case "orbit": return `绕圈${s.dur}s`;
        case "strafe": return `横移${s.dur}s`;
        case "charge": return `冲锋${s.dur}s`;
        case "retreat": return `后撤${s.dur}s`;
        case "hold": return `停${s.dur}s`;
        case "fire": return `开火:${s.mode}`;
        case "aim": return `瞄准:${Array.isArray(s.at) ? s.at.join(",") : s.at}`;
        case "use": return `用${s.item}`;
        case "switch": return "切武器";
        case "say": return `说「${s.text}」`;
        case "repeat": return `重复${s.n}次[${describeSteps(s.body)}]`;
        case "if": return `如果(${s.src})`;
      }
    })
    .join(" → ");
}

/** 一个正在运行的战术 */
export interface TacticOutput {
  move?: { x: number; y: number } | "stop";
  moveTo?: [number, number] | "target" | "cover";
  aim?: "target" | "lead" | [number, number] | number;
  fire?: boolean;
  uses: { item: string; at: "target" | "self" | "front" | [number, number] }[];
  say?: string;
  switchWeapon?: boolean;
}

export interface TacticContext {
  dt: number;
  vars: Record<string, number>;
  self: { x: number; y: number };
  target: { x: number; y: number } | null;
  evalCond: (e: Expr) => boolean;
}

interface Frame {
  steps: Step[];
  i: number;
  left: number; // repeat 剩余次数
}

export class Tactic {
  name: string;
  source: "brain" | "rule" | "command";
  desc: string;
  private stack: Frame[];
  private elapsed = 0; // 当前步骤已用时间
  private total = 0;
  private fireOn = false;
  private aimMode: TacticOutput["aim"] = undefined;
  done = false;

  constructor(name: string, steps: Step[], source: Tactic["source"]) {
    this.name = name;
    this.source = source;
    this.desc = describeSteps(steps);
    this.stack = [{ steps, i: 0, left: 1 }];
  }

  private current(): Step | null {
    while (this.stack.length) {
      const f = this.stack[this.stack.length - 1];
      if (f.i < f.steps.length) return f.steps[f.i];
      if (f.left > 1) {
        f.left--;
        f.i = 0;
        continue;
      }
      this.stack.pop();
      if (this.stack.length) this.stack[this.stack.length - 1].i++;
    }
    return null;
  }

  private advance(): void {
    this.elapsed = 0;
    const f = this.stack[this.stack.length - 1];
    if (f) f.i++;
  }

  tick(ctx: TacticContext): TacticOutput {
    const out: TacticOutput = { uses: [] };
    this.total += ctx.dt;
    if (this.total > 20) {
      this.done = true;
      return out;
    }
    // 瞬时步骤在同一 tick 内连续执行
    for (let guard = 0; guard < 30; guard++) {
      const s = this.current();
      if (!s) {
        this.done = true;
        break;
      }
      if (s.k === "repeat") {
        // 推入循环体；循环体结束时 pop 会让父 frame 前进一步
        this.stack.push({ steps: s.body, i: 0, left: s.n });
        continue;
      }
      if (s.k === "if") {
        const branch = ctx.evalCond(s.cond) ? s.then : s.else;
        this.stack.push({ steps: branch, i: 0, left: 1 });
        continue;
      }
      if (s.k === "fire") {
        if (s.mode === "burst") {
          out.fire = true;
          this.elapsed += ctx.dt;
          if (this.elapsed >= s.dur) {
            this.advance();
          }
          break;
        }
        this.fireOn = s.mode === "on";
        this.advance();
        continue;
      }
      if (s.k === "aim") {
        this.aimMode = s.at;
        this.advance();
        continue;
      }
      if (s.k === "use") {
        out.uses.push({ item: s.item, at: s.at });
        this.advance();
        continue;
      }
      if (s.k === "switch") {
        out.switchWeapon = true;
        this.advance();
        continue;
      }
      if (s.k === "say") {
        out.say = s.text;
        this.advance();
        continue;
      }
      // 持续步骤
      this.elapsed += ctx.dt;
      const t = ctx.target;
      const me = ctx.self;
      switch (s.k) {
        case "move":
          out.moveTo = s.to;
          if (Array.isArray(s.to) && Math.hypot(s.to[0] - me.x, s.to[1] - me.y) < 0.5) this.advance();
          else if (s.to === "target" && t && Math.hypot(t.x - me.x, t.y - me.y) < 1.2) this.advance();
          break;
        case "orbit": {
          if (t) {
            const dx = me.x - t.x;
            const dy = me.y - t.y;
            const d = Math.hypot(dx, dy) || 1;
            // 切向 + 半径修正
            const tx = (-dy / d) * s.dir;
            const ty = (dx / d) * s.dir;
            const radial = (s.radius - d) * 0.8;
            out.move = { x: tx + (dx / d) * radial, y: ty + (dy / d) * radial };
          } else out.move = "stop";
          break;
        }
        case "strafe": {
          if (t) {
            const a = Math.atan2(t.y - me.y, t.x - me.x) + (Math.PI / 2) * s.dir;
            out.move = { x: Math.cos(a), y: Math.sin(a) };
          } else out.move = "stop";
          break;
        }
        case "charge":
          if (t) out.move = { x: t.x - me.x, y: t.y - me.y };
          break;
        case "retreat":
          if (t) out.move = { x: me.x - t.x, y: me.y - t.y };
          break;
        case "hold":
          out.move = "stop";
          break;
      }
      if (this.elapsed >= s.dur) this.advance();
      break;
    }
    if (out.fire === undefined && this.fireOn) out.fire = true;
    if (this.aimMode !== undefined) out.aim = this.aimMode;
    return out;
  }
}
