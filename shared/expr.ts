// 战术脚本（智能体现场写的连招）用的条件表达式：一个很小、安全的表达式语言。
// 支持：数字、true/false、变量名、比较 < > <= >= == !=、逻辑 && || ! 以及 and/or/not、括号、+ - * /。

export type Expr =
  | { k: "num"; v: number }
  | { k: "var"; name: string }
  | { k: "not"; a: Expr }
  | { k: "neg"; a: Expr }
  | { k: "bin"; op: string; a: Expr; b: Expr };

export const EXPR_VARS: Record<string, string> = {
  hp: "自己的血量比例 0–1",
  hp_abs: "自己的血量数值",
  enemy_visible: "是否看到敌人（0/1）",
  enemies_visible: "看到的敌人数",
  enemy_dist: "最近可见敌人的距离（没有则 999）",
  enemy_hp: "最近可见敌人的血量比例",
  target_visible: "当前目标是否可见",
  target_dist: "当前目标距离（看不到则 999）",
  target_hp: "当前目标血量比例",
  bullets_incoming: "正朝自己飞来的子弹数",
  in_grass: "自己是否在草丛里",
  weapon_ready: "武器是否冷却完毕",
  time: "对局已进行秒数",
  alive: "存活人数",
  hurt_recently: "最近 1 秒内是否受过伤",
  zone: "是否已开始缩圈（0/1）",
  in_zone: "自己是否在安全区里（0/1）",
};

const TOKEN = /\s*(\d+\.?\d*|\.\d+|[A-Za-z_][A-Za-z0-9_]*|&&|\|\||<=|>=|==|!=|[<>!()+\-*/%])/y;

function tokenize(src: string): string[] {
  const out: string[] = [];
  TOKEN.lastIndex = 0;
  let pos = 0;
  while (pos < src.length) {
    if (/^\s*$/.test(src.slice(pos))) break;
    TOKEN.lastIndex = pos;
    const m = TOKEN.exec(src);
    if (!m) throw new Error(`无法解析：${src.slice(pos, pos + 10)}`);
    out.push(m[1]);
    pos = TOKEN.lastIndex;
  }
  return out;
}

const PREC: Record<string, number> = {
  "||": 1, or: 1,
  "&&": 2, and: 2,
  "==": 3, "!=": 3,
  "<": 4, ">": 4, "<=": 4, ">=": 4,
  "+": 5, "-": 5,
  "*": 6, "/": 6, "%": 6,
};

export function parseExpr(src: string): Expr {
  if (src.length > 300) throw new Error("表达式太长");
  const toks = tokenize(src);
  let i = 0;
  const peek = () => toks[i];
  const next = () => toks[i++];
  function primary(): Expr {
    const t = next();
    if (t === undefined) throw new Error("表达式不完整");
    if (t === "(") {
      const e = binary(0);
      if (next() !== ")") throw new Error("缺少右括号");
      return e;
    }
    if (t === "!" || t === "not") return { k: "not", a: primary() };
    if (t === "-") return { k: "neg", a: primary() };
    if (/^[\d.]/.test(t)) return { k: "num", v: Number(t) };
    if (t === "true") return { k: "num", v: 1 };
    if (t === "false") return { k: "num", v: 0 };
    if (/^[A-Za-z_]/.test(t)) {
      if (!(t in EXPR_VARS)) throw new Error(`未知变量 ${t}，可用：${Object.keys(EXPR_VARS).join(", ")}`);
      return { k: "var", name: t };
    }
    throw new Error(`意外的符号 ${t}`);
  }
  function binary(minPrec: number): Expr {
    let left = primary();
    for (;;) {
      const op = peek();
      const p = op !== undefined ? PREC[op] : undefined;
      if (p === undefined || p <= minPrec - 1 || p < minPrec) break;
      next();
      const right = binary(p + 1);
      left = { k: "bin", op, a: left, b: right };
    }
    return left;
  }
  const e = binary(0);
  if (i < toks.length) throw new Error(`多余的内容：${toks.slice(i).join(" ")}`);
  return e;
}

export function evalExpr(e: Expr, vars: Record<string, number>): number {
  switch (e.k) {
    case "num":
      return e.v;
    case "var":
      return vars[e.name] ?? 0;
    case "not":
      return evalExpr(e.a, vars) ? 0 : 1;
    case "neg":
      return -evalExpr(e.a, vars);
    case "bin": {
      const a = evalExpr(e.a, vars);
      if ((e.op === "&&" || e.op === "and") && !a) return 0;
      if ((e.op === "||" || e.op === "or") && a) return 1;
      const b = evalExpr(e.b, vars);
      switch (e.op) {
        case "&&": case "and": return b ? 1 : 0;
        case "||": case "or": return b ? 1 : 0;
        case "==": return a === b ? 1 : 0;
        case "!=": return a !== b ? 1 : 0;
        case "<": return a < b ? 1 : 0;
        case ">": return a > b ? 1 : 0;
        case "<=": return a <= b ? 1 : 0;
        case ">=": return a >= b ? 1 : 0;
        case "+": return a + b;
        case "-": return a - b;
        case "*": return a * b;
        case "/": return b === 0 ? 0 : a / b;
        case "%": return b === 0 ? 0 : a % b;
      }
    }
  }
  return 0;
}
