// 节点式 Agent 搭建器：像拼拼图一样把节点连起来。接口形状不同就接不上。

import {
  CATEGORY_INFO, NODE_DEFS, NODE_DEF_MAP, PORT_TYPES, TEMPLATES, canConnect, newNodeId, nodeConfig, validateGraph,
  type AgentGraph, type GraphNode, type NodeCategory, type ConfigField,
} from "../../shared/nodes.ts";
import { CHIP_BUDGET } from "../../shared/constants.ts";
import { EXPR_VARS, parseExpr } from "../../shared/expr.ts";
import { fill, h, modal, toast } from "./dom.ts";
import { store, type SavedAgent } from "./store.ts";
import { openProfiles } from "./profiles.ts";

type Sel = { kind: "node"; id: string } | { kind: "edge"; id: string } | null;

export function openEditor(root: HTMLElement, startAgent: SavedAgent, onExit: () => void): void {
  let agent: SavedAgent = structuredClone(startAgent);
  let graph: AgentGraph = agent.graph;
  let sel: Sel = null;
  const view = { x: 20, y: 20, zoom: 1 };
  let pending: { nodeId: string; portId: string; dir: "in" | "out" } | null = null;

  const save = (bump = false) => {
    agent.graph = graph;
    agent.updatedAt = Date.now();
    if (bump) agent.version++;
    store.saveAgent(agent);
    store.selectedId = agent.id;
  };

  // ---------- 布局 ----------
  const top = h("div", { class: "top" });
  const palette = h("div", { class: "palette" });
  const wrap = h("div", { class: "canvas-wrap" });
  const inner = h("div", { class: "canvas-inner" });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "wires");
  svg.setAttribute("width", "4000");
  svg.setAttribute("height", "3000");
  inner.append(svg);
  wrap.append(inner, h("div", { class: "hint" }, "拖动空白处平移 · 滚轮缩放 · 从接口拖到另一个接口连线 · 点连线后按 Delete 删除"));
  const inspector = h("div", { class: "inspector" });
  fill(root, h("div", { class: "editor" }, top, palette, wrap, inspector));

  // ---------- 顶栏 ----------
  function renderTop(): void {
    const v = validateGraph(graph, store.profiles().map((p) => p.name));
    const pct = Math.min(100, (v.cost / CHIP_BUDGET) * 100);
    const agents = store.agents();
    fill(top, 
      h("button", { class: "btn", onclick: () => { save(); onExit(); } }, "← 返回大厅"),
      h("select", {
        onchange: (e: Event) => {
          save();
          const a = store.agents().find((x) => x.id === (e.target as HTMLSelectElement).value);
          if (a) load(a);
        },
      }, ...agents.map((a) => h("option", { value: a.id, selected: a.id === agent.id }, `${a.graph.name}（v${a.version}）`))),
      h("input", {
        value: graph.name, style: "width:160px", maxlength: 24,
        oninput: (e: Event) => { graph.name = (e.target as HTMLInputElement).value || "未命名"; save(); },
      }),
      h("span", { class: `chip-meter ${v.cost > CHIP_BUDGET ? "over" : ""}`, title: "芯片点数：每个节点有成本，总共不能超过上限" },
        "芯片", h("span", { class: "bar" }, h("div", { style: `width:${pct}%` })), `${v.cost}/${CHIP_BUDGET}`),
      v.errors.length ? h("span", { class: "err small" }, `✗ ${v.errors.length} 个问题`) : h("span", { class: "okc small" }, "✓ 可以出战"),
      h("span", { class: "grow" }),
      h("select", {
        onchange: (e: Event) => {
          const id = (e.target as HTMLSelectElement).value;
          const t = TEMPLATES.find((x) => x.id === id);
          if (id === "blank") newAgent({ version: 1, name: "空白 Agent", nodes: [], edges: [] });
          else if (t) newAgent(t.make());
          (e.target as HTMLSelectElement).value = "";
        },
      }, h("option", { value: "" }, "＋ 新建…"), h("option", { value: "blank" }, "空白"), ...TEMPLATES.map((t) => h("option", { value: t.id }, `模板：${t.name}`))),
      h("button", { class: "btn small", onclick: () => newAgent({ ...structuredClone(graph), name: `${graph.name} 副本` }) }, "复制"),
      h("button", { class: "btn small", onclick: () => { save(true); toast(`已保存为 v${agent.version}`, 1500); renderTop(); } }, "存为新版本"),
      h("button", { class: "btn small", onclick: exportAgent }, "导出"),
      h("button", { class: "btn small", onclick: importAgent }, "导入"),
      h("button", { class: "btn small", onclick: () => openProfiles(() => { renderTop(); renderInspector(); }) }, "模型 Key"),
      h("button", {
        class: "btn small warn",
        onclick: () => {
          if (store.agents().length <= 1) return toast("至少保留一个 Agent");
          if (!confirm(`删除 Agent「${graph.name}」？`)) return;
          store.deleteAgent(agent.id);
          load(store.agents()[0]);
        },
      }, "删除"),
    );
  }

  function newAgent(g: AgentGraph): void {
    save();
    load({ id: `a${Date.now()}`, graph: g, updatedAt: Date.now(), version: 1 });
    save();
    renderTop();
  }

  function load(a: SavedAgent): void {
    agent = structuredClone(a);
    graph = agent.graph;
    sel = null;
    pending = null;
    store.selectedId = agent.id;
    renderAll();
  }

  function exportAgent(): void {
    const text = JSON.stringify(graph, null, 2);
    const ta = h("textarea", { style: "height:50vh;font-size:12px" }, text);
    modal(h("div", {}, h("h2", {}, "导出 Agent"), h("p", { class: "muted small" }, "复制这段 JSON 发给朋友，对方用「导入」就能得到同样的 Agent（不含模型 Key）。"), ta));
    ta.select();
  }

  function importAgent(): void {
    const ta = h("textarea", { style: "height:40vh;font-size:12px", placeholder: "粘贴 Agent JSON" });
    const close = modal(h("div", {}, h("h2", {}, "导入 Agent"), ta, h("div", { class: "row", style: "justify-content:flex-end" },
      h("button", { class: "btn primary", onclick: () => {
        try {
          const g = JSON.parse(ta.value) as AgentGraph;
          if (!Array.isArray(g.nodes) || !Array.isArray(g.edges)) throw new Error("格式不对");
          g.nodes = g.nodes.filter((n) => NODE_DEF_MAP[n.type]);
          g.version = 1;
          close();
          newAgent(g);
        } catch (e) {
          toast(`导入失败：${(e as Error).message}`);
        }
      } }, "导入"))));
  }

  // ---------- 节点库 ----------
  function renderPalette(): void {
    const cats = Object.keys(CATEGORY_INFO) as NodeCategory[];
    fill(palette, 
      h("h3", {}, "节点库（点击添加）"),
      ...cats.flatMap((c) => [
        h("div", { class: "cat" }, CATEGORY_INFO[c].name),
        ...NODE_DEFS.filter((d) => d.category === c).map((d) =>
          h("div", {
            class: "pal-item", style: `border-color:${CATEGORY_INFO[c].color}`, title: d.desc,
            onclick: () => addNode(d.type),
          }, h("span", {}, d.name), h("span", { class: "muted small" }, `${d.cost}`)),
        ),
      ]),
      h("div", { class: "legend", style: "margin-top:12px" },
        h("div", {}, "接口形状："),
        ...Object.values(PORT_TYPES).map((p) => h("div", {}, h("span", { class: `swatch shape-${p.shape}`, style: `background:${p.color}` }), p.name)),
      ),
    );
  }

  function addNode(type: string): void {
    const def = NODE_DEF_MAP[type];
    if (def.category === "reflex" && graph.nodes.some((n) => n.type === type)) return toast("同一种反射节点只需要一个");
    const r = wrap.getBoundingClientRect();
    const x = (r.width / 2 - view.x) / view.zoom - 90 + (Math.random() - 0.5) * 60;
    const y = (r.height / 2 - view.y) / view.zoom - 40 + (Math.random() - 0.5) * 60;
    const n: GraphNode = { id: newNodeId(), type, x: Math.round(x), y: Math.round(y), config: {} };
    graph.nodes.push(n);
    sel = { kind: "node", id: n.id };
    save();
    renderAll();
  }

  // ---------- 画布 ----------
  const nodeEls = new Map<string, HTMLElement>();

  function summary(n: GraphNode): string {
    const c = nodeConfig(n);
    switch (n.type) {
      case "brain_llm": return c.profile ? `模型：${c.profile}` : "⚠ 未选模型";
      case "brain_builtin": return `风格：${({ balanced: "均衡", aggressive: "激进", sneaky: "潜行" } as Record<string, string>)[String(c.style)]}`;
      case "trig_timer": return `每 ${c.interval} 秒`;
      case "trig_event": return (c.events as string[]).length ? `${(c.events as string[]).length} 种事件` : "⚠ 没选事件";
      case "logic_switch": return `如果 ${c.cond}`;
      case "rx_lowhp": return `血量 < ${Math.round(Number(c.threshold) * 100)}%`;
      case "rx_kite": return `保持 ${c.distance} 格`;
      case "obs_ascii": return `半径 ${c.radius}`;
      case "mem_short": return `${c.size} 条`;
      default: return NODE_DEF_MAP[n.type].actions?.join(" ") ?? "";
    }
  }

  function renderCanvas(): void {
    for (const el of nodeEls.values()) el.remove();
    nodeEls.clear();
    for (const n of graph.nodes) {
      const def = NODE_DEF_MAP[n.type];
      if (!def) continue;
      const cat = CATEGORY_INFO[def.category];
      const port = (p: (typeof def.inputs)[number], dir: "in" | "out") => {
        const pt = PORT_TYPES[p.type];
        const isPending = pending && pending.nodeId === n.id && pending.portId === p.id && pending.dir === dir;
        const el = h("div", { class: `port ${dir} ${isPending ? "pending" : ""}`, style: `color:${pt.color}`, title: `${pt.name}接口${p.multi ? "（可接多根）" : ""}` },
          h("span", { class: `knob shape-${pt.shape}`, "data-node": n.id, "data-port": p.id, "data-dir": dir }),
          h("span", {}, p.label),
        );
        el.addEventListener("mousedown", (e) => startWire(e, n.id, p.id, dir));
        return el;
      };
      const el = h("div", {
        class: `node ${sel?.kind === "node" && sel.id === n.id ? "sel" : ""}`,
        style: `left:${n.x}px;top:${n.y}px`,
      },
        h("div", { class: "head", style: `background:${cat.color}` }, h("span", {}, def.name), h("span", { class: "cost" }, `◆${def.cost}`)),
        h("div", { class: "ports" },
          h("div", { class: "side" }, ...def.inputs.map((p) => port(p, "in"))),
          h("div", { class: "side" }, ...def.outputs.map((p) => port(p, "out"))),
        ),
        h("div", { class: "summary" }, summary(n)),
      );
      const head = el.querySelector(".head") as HTMLElement;
      head.addEventListener("mousedown", (e) => dragNode(e, n, el));
      el.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        if (sel?.kind !== "node" || sel.id !== n.id) {
          sel = { kind: "node", id: n.id };
          for (const [id, x] of nodeEls) x.classList.toggle("sel", id === n.id);
          renderInspector();
          drawWires();
        }
      });
      inner.append(el);
      nodeEls.set(n.id, el);
    }
    applyView();
    requestAnimationFrame(drawWires);
  }

  function applyView(): void {
    inner.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
  }

  function knobPos(nodeId: string, portId: string, dir: string): { x: number; y: number } | null {
    const k = inner.querySelector(`.knob[data-node="${nodeId}"][data-port="${portId}"][data-dir="${dir}"]`) as HTMLElement | null;
    if (!k) return null;
    const r = k.getBoundingClientRect();
    const ir = inner.getBoundingClientRect();
    return { x: (r.left + r.width / 2 - ir.left) / view.zoom, y: (r.top + r.height / 2 - ir.top) / view.zoom };
  }

  function curve(a: { x: number; y: number }, b: { x: number; y: number }): string {
    const dx = Math.max(40, Math.abs(b.x - a.x) / 2);
    return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`;
  }

  let tempPath: SVGPathElement | null = null;

  function drawWires(): void {
    svg.querySelectorAll("path.wire").forEach((p) => p.remove());
    for (const e of graph.edges) {
      const a = knobPos(e.from, e.fromPort, "out");
      const b = knobPos(e.to, e.toPort, "in");
      if (!a || !b) continue;
      const from = graph.nodes.find((n) => n.id === e.from);
      const type = from ? NODE_DEF_MAP[from.type].outputs.find((p) => p.id === e.fromPort)?.type : undefined;
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", curve(a, b));
      path.setAttribute("stroke", type ? PORT_TYPES[type].color : "#888");
      path.setAttribute("class", `wire ${sel?.kind === "edge" && sel.id === e.id ? "sel" : ""}`);
      path.addEventListener("mousedown", (ev) => {
        ev.stopPropagation();
        sel = { kind: "edge", id: e.id };
        renderInspector();
        drawWires();
        for (const [, x] of nodeEls) x.classList.remove("sel");
      });
      svg.append(path);
    }
  }

  function dragNode(e: MouseEvent, n: GraphNode, el: HTMLElement): void {
    if (e.button !== 0) return;
    e.preventDefault();
    const sx = e.clientX;
    const sy = e.clientY;
    const ox = n.x;
    const oy = n.y;
    const move = (ev: MouseEvent) => {
      n.x = Math.round(ox + (ev.clientX - sx) / view.zoom);
      n.y = Math.round(oy + (ev.clientY - sy) / view.zoom);
      el.style.left = `${n.x}px`;
      el.style.top = `${n.y}px`;
      drawWires();
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      save();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  function tryConnect(a: { nodeId: string; portId: string; dir: "in" | "out" }, b: { nodeId: string; portId: string; dir: "in" | "out" }): void {
    if (a.dir === b.dir) return toast(a.dir === "out" ? "要从输出口连到输入口" : "要从输入口连到输出口", 2000);
    const out = a.dir === "out" ? a : b;
    const inn = a.dir === "out" ? b : a;
    const err = canConnect(graph, out.nodeId, out.portId, inn.nodeId, inn.portId);
    if (err) return toast(err, 2500);
    graph.edges.push({ id: newNodeId(), from: out.nodeId, fromPort: out.portId, to: inn.nodeId, toPort: inn.portId });
    save();
  }

  function startWire(e: MouseEvent, nodeId: string, portId: string, dir: "in" | "out"): void {
    e.stopPropagation();
    e.preventDefault();
    const start = knobPos(nodeId, portId, dir);
    if (!start) return;
    // 点击式连线：已有待连接口时，点第二个口完成
    if (pending && !(pending.nodeId === nodeId && pending.portId === portId && pending.dir === dir)) {
      const p = pending;
      pending = null;
      tryConnect(p, { nodeId, portId, dir });
      renderAll();
      return;
    }
    tempPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
    tempPath.setAttribute("stroke", "#fff");
    tempPath.setAttribute("stroke-dasharray", "6 4");
    svg.append(tempPath);
    let moved = false;
    const move = (ev: MouseEvent) => {
      moved = true;
      const ir = inner.getBoundingClientRect();
      const p = { x: (ev.clientX - ir.left) / view.zoom, y: (ev.clientY - ir.top) / view.zoom };
      tempPath?.setAttribute("d", dir === "out" ? curve(start, p) : curve(p, start));
    };
    const up = (ev: MouseEvent) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      tempPath?.remove();
      tempPath = null;
      const target = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest(".port")?.querySelector(".knob") as HTMLElement | null;
      if (target && moved) {
        const b = { nodeId: target.dataset.node!, portId: target.dataset.port!, dir: target.dataset.dir as "in" | "out" };
        if (!(b.nodeId === nodeId && b.portId === portId)) {
          tryConnect({ nodeId, portId, dir }, b);
          renderAll();
          return;
        }
      }
      if (!moved) {
        pending = pending ? null : { nodeId, portId, dir };
        renderCanvas();
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  // 平移与缩放
  wrap.addEventListener("mousedown", (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    const sx = e.clientX;
    const sy = e.clientY;
    const ox = view.x;
    const oy = view.y;
    let moved = false;
    wrap.classList.add("panning");
    const move = (ev: MouseEvent) => {
      moved = true;
      view.x = ox + ev.clientX - sx;
      view.y = oy + ev.clientY - sy;
      applyView();
    };
    const up = () => {
      wrap.classList.remove("panning");
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      if (!moved) {
        sel = null;
        pending = null;
        renderAll();
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  });
  wrap.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = wrap.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    const z = Math.max(0.4, Math.min(1.8, view.zoom * (e.deltaY < 0 ? 1.1 : 0.9)));
    view.x = mx - ((mx - view.x) / view.zoom) * z;
    view.y = my - ((my - view.y) / view.zoom) * z;
    view.zoom = z;
    applyView();
    drawWires();
  }, { passive: false });

  const onKey = (e: KeyboardEvent) => {
    if (!document.body.contains(wrap)) return window.removeEventListener("keydown", onKey);
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if ((e.key === "Delete" || e.key === "Backspace") && sel) {
      e.preventDefault();
      deleteSel();
    }
  };
  window.addEventListener("keydown", onKey);

  function deleteSel(): void {
    if (!sel) return;
    if (sel.kind === "node") {
      const id = sel.id;
      graph.nodes = graph.nodes.filter((n) => n.id !== id);
      graph.edges = graph.edges.filter((e) => e.from !== id && e.to !== id);
    } else {
      const id = sel.id;
      graph.edges = graph.edges.filter((e) => e.id !== id);
    }
    sel = null;
    save();
    renderAll();
  }

  // ---------- 检查器 ----------
  function fieldEl(n: GraphNode, f: ConfigField): HTMLElement {
    const c = nodeConfig(n);
    const set = (v: unknown) => {
      n.config[f.key] = v;
      save();
      const el = nodeEls.get(n.id)?.querySelector(".summary");
      if (el) el.textContent = summary(n);
      renderTop();
    };
    let input: HTMLElement;
    switch (f.type) {
      case "textarea":
        input = h("textarea", { oninput: (e: Event) => set((e.target as HTMLTextAreaElement).value), style: "min-height:120px" }, String(c[f.key] ?? ""));
        break;
      case "number":
        input = h("input", { type: "number", value: c[f.key], min: f.min, max: f.max, step: f.step ?? 1, oninput: (e: Event) => {
          const v = Number((e.target as HTMLInputElement).value);
          if (Number.isFinite(v)) set(Math.max(f.min ?? -Infinity, Math.min(f.max ?? Infinity, v)));
        } });
        break;
      case "select":
        input = h("select", { onchange: (e: Event) => set((e.target as HTMLSelectElement).value) },
          ...(f.options ?? []).map((o) => h("option", { value: o.value, selected: c[f.key] === o.value }, o.label)));
        break;
      case "multiselect": {
        const cur = new Set((c[f.key] as string[]) ?? []);
        input = h("div", { class: "col", style: "gap:2px" }, ...(f.options ?? []).map((o) =>
          h("label", { style: "flex-direction:row;margin:0;color:var(--text)" }, h("input", { type: "checkbox", checked: cur.has(o.value), onchange: (e: Event) => {
            if ((e.target as HTMLInputElement).checked) cur.add(o.value);
            else cur.delete(o.value);
            set([...cur]);
          } }), o.label)));
        break;
      }
      case "profile": {
        const profiles = store.profiles();
        input = h("div", { class: "col" },
          h("select", { onchange: (e: Event) => set((e.target as HTMLSelectElement).value) },
            h("option", { value: "" }, "（请选择）"),
            ...profiles.map((p) => h("option", { value: p.name, selected: c[f.key] === p.name }, `${p.name}（${p.model}）`))),
          profiles.length ? null : h("span", { class: "warnc small" }, "还没有模型，先点顶栏「模型 Key」添加"),
        );
        break;
      }
      default: {
        const errEl = h("span", { class: "err small" });
        const check = (v: string) => {
          if (n.type !== "logic_switch") return;
          try {
            parseExpr(v);
            errEl.textContent = "";
          } catch (e) {
            errEl.textContent = (e as Error).message;
          }
        };
        input = h("div", { class: "col", style: "gap:2px" }, h("input", { value: c[f.key], oninput: (e: Event) => {
          const v = (e.target as HTMLInputElement).value;
          check(v);
          set(v);
        } }), errEl);
        check(String(c[f.key]));
      }
    }
    return h("label", {}, f.label, input, f.help ? h("span", { class: "small" }, f.help) : null);
  }

  function renderInspector(): void {
    renderTop();
    if (sel?.kind === "node") {
      const n = graph.nodes.find((x) => x.id === (sel as { id: string }).id);
      if (n) {
        const def = NODE_DEF_MAP[n.type];
        fill(inspector, 
          h("h2", {}, def.name),
          h("div", { class: "small muted" }, `${CATEGORY_INFO[def.category].name} · 芯片 ${def.cost}`),
          h("p", { class: "small" }, def.desc),
          def.actions ? h("p", { class: "small muted" }, `提供动作：${def.actions.join("、")}`) : null,
          ...def.config.map((f) => fieldEl(n, f)),
          n.type === "logic_switch" ? h("div", { class: "legend" }, "可用变量：", ...Object.entries(EXPR_VARS).map(([k, v]) => h("div", {}, h("b", {}, k), ` ${v}`))) : null,
          h("button", { class: "btn warn", onclick: deleteSel }, "删除节点"),
        );
        return;
      }
    }
    if (sel?.kind === "edge") {
      fill(inspector, h("h2", {}, "连线"), h("button", { class: "btn warn", onclick: deleteSel }, "删除这根线"));
      return;
    }
    const v = validateGraph(graph, store.profiles().map((p) => p.name));
    fill(inspector, 
      h("h2", {}, graph.name),
      h("p", { class: "small muted" }, `版本 v${agent.version} · ${graph.nodes.length} 个节点 · 芯片 ${v.cost}/${CHIP_BUDGET}`),
      v.errors.length ? h("div", {}, h("h3", {}, "必须修复"), ...v.errors.map((e) => h("div", { class: "err small" }, `✗ ${e}`))) : h("div", { class: "okc" }, "✓ 这个 Agent 可以出战"),
      v.warnings.length ? h("div", { style: "margin-top:8px" }, h("h3", {}, "提醒"), ...v.warnings.map((e) => h("div", { class: "warnc small" }, `! ${e}`))) : null,
      h("div", { class: "small", style: "margin-top:14px;line-height:1.7" },
        h("h3", {}, "怎么搭"),
        h("div", {}, "1. 「感知」节点把战场信息接到大脑的「观察」口。"),
        h("div", {}, "2. 「触发」节点决定大脑什么时候思考（定时 / 事件）。"),
        h("div", {}, "3. 大脑的「工具」口接到工具节点，决定它能做哪些动作。"),
        h("div", {}, "4. 「反射」节点不用接线，每秒执行 20 次，大脑慢的时候靠它们保命。"),
        h("div", {}, "5. LLM 大脑要在「模型 Key」里配置你自己的模型；没有 Key 就用「内置战术 AI」。"),
        h("div", {}, "6. 「战术脚本」和「反射规则」工具让大模型写出离谱操作。"),
      ),
    );
  }

  function renderAll(): void {
    renderTop();
    renderPalette();
    renderCanvas();
    renderInspector();
  }

  renderAll();
}
