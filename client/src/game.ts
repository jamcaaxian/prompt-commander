// 对局画面：像素战场 + 左侧状态 + 右侧日志 + 命令输入 + 非阻塞选卡 + 结算。

import { PLAYER_COLORS } from "../../shared/constants.ts";
import { ITEMS, RARITY_COLORS, RARITY_NAMES, CATEGORY_NAMES } from "../../shared/items.ts";
import { WEAPONS, type WeaponId } from "../../shared/weapons.ts";
import type { GameInit, LogEntry, PickOffer, ServerMsg, Snapshot, Standing } from "../../shared/protocol.ts";
import { fill, h, modal } from "./dom.ts";
import { net } from "./net.ts";
import { Renderer } from "./render.ts";

const COMMANDS: [string, string][] = [
  ["/go <地点>", "去某处：坐标 12,30 / 补给 / 中央 / 北 南 东 西 / 敌人名"],
  ["/attack <目标>", "优先攻击：敌人名、颜色（红）、最近、最弱"],
  ["/avoid <目标>", "回避某个敌人或地点"],
  ["/use <道具> [目标] [时机]", "用道具：/use 护盾、/use 冲刺 敌人名、/use 护盾 受到攻击时"],
  ["/stance <姿态>", "激进 / 保守 / 潜行 / 游击 / 均衡"],
  ["/hold", "原地防守"],
  ["/retreat", "立刻撤退"],
  ["/plan <文本>", "给大脑一个长期计划（需要 LLM 大脑）"],
  ["/rule <条件> -> <动作>", "反射规则：/rule 血量<30% -> 使用 修理包; 撤退"],
  ["/pick <序号>", "选卡"],
  ["/ask <问题>", "问大脑在想什么"],
  ["/cancel", "取消当前目标和战术"],
  ["不带 / 的文字", "直接作为提示词发给大脑（需要 LLM 大脑）"],
];

function fmt(t: number): string {
  const s = Math.max(0, Math.floor(t));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export class GameScreen {
  root: HTMLElement;
  init: GameInit;
  renderer: Renderer;
  canvas: HTMLCanvasElement;
  snap: Snapshot | null = null;
  logs: LogEntry[] = [];
  logFilter: "all" | "thought" | "event" = "all";
  offer: PickOffer | null = null;
  offerMin = false;
  mouse = { x: 0, y: 0 };
  roster: Map<string, { name: string; color: number }>;
  raf = 0;
  unsub: () => void;
  onExit: () => void;
  ended = false;
  private wasDead = false;
  els: Record<string, HTMLElement> = {};
  lastLeft = "";
  history: string[] = [];
  histIdx = -1;

  constructor(root: HTMLElement, init: GameInit, onExit: () => void) {
    this.root = root;
    this.init = init;
    this.onExit = onExit;
    this.roster = new Map(init.roster.map((r) => [r.id, { name: r.name, color: r.color }]));
    this.canvas = h("canvas");
    this.renderer = new Renderer(this.canvas, init);
    if (!init.you) this.renderer.zoom = 1;
    this.build();
    this.unsub = net.on((m) => this.onMsg(m));
    const loop = () => {
      this.frame();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
    window.addEventListener("keydown", this.onKey);
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.unsub();
    window.removeEventListener("keydown", this.onKey);
  }

  private build(): void {
    const left = h("div", { class: "side left" });
    const logBox = h("div", { class: "entries" });
    const tabs = h("div", { class: "tabs" });
    const right = h("div", { class: "side right" }, h("div", { class: "log" }, tabs, logBox));
    const topbar = h("div", { class: "topbar" });
    const input = h("input", { placeholder: "输入 /命令 或提示词，回车发送（按 Enter 聚焦）", maxlength: 500 }) as HTMLInputElement;
    const suggest = h("div", { class: "suggest", style: "display:none" });
    const cmdbox = h("div", { class: "cmdbox" }, suggest, input);
    const pick = h("div", { class: "pickpanel", style: "display:none" });
    const spect = h("div", { class: "spect", style: "display:none" });
    const back = h("button", { class: "btn primary", style: "position:absolute;right:10px;top:8px;z-index:8;display:none", onclick: () => this.onExit() }, "回到大厅");
    const stage = h("div", { class: "stage" }, this.canvas, topbar, spect, pick, cmdbox, back);
    fill(this.root, h("div", { class: "game" }, left, stage, right));
    Object.assign(this.els, { left, logBox, tabs, topbar, input, suggest, pick, spect, stage, back });

    input.addEventListener("input", () => this.updateSuggest());
    input.addEventListener("focus", () => this.updateSuggest());
    input.addEventListener("blur", () => setTimeout(() => (suggest.style.display = "none"), 150));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const text = input.value.trim();
        if (text === "/help") {
          this.showHelp();
          input.value = "";
          return;
        }
        if (text) {
          net.send({ t: "cmd", text });
          this.history.unshift(text);
          this.history = this.history.slice(0, 30);
        }
        input.value = "";
        this.histIdx = -1;
        this.updateSuggest();
      } else if (e.key === "Escape") input.blur();
      else if (e.key === "ArrowUp" && this.history.length) {
        this.histIdx = Math.min(this.history.length - 1, this.histIdx + 1);
        input.value = this.history[this.histIdx];
        e.preventDefault();
      } else if (e.key === "ArrowDown") {
        this.histIdx = Math.max(-1, this.histIdx - 1);
        input.value = this.histIdx >= 0 ? this.history[this.histIdx] : "";
        e.preventDefault();
      }
      e.stopPropagation();
    });
    this.canvas.addEventListener("mousemove", (e) => {
      const r = this.canvas.getBoundingClientRect();
      this.mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
    });
    this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    this.canvas.addEventListener("mousedown", (e) => {
      const r = this.canvas.getBoundingClientRect();
      const w = this.renderer.toWorld(e.clientX - r.left, e.clientY - r.top);
      if (w.x < 0 || w.y < 0 || w.x > this.init.w || w.y > this.init.h) return;
      if (e.button === 2) net.send({ t: "force", x: w.x, y: w.y });
      else if (e.button === 0) net.send({ t: "ping", x: w.x, y: w.y });
    });
    this.canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.renderer.zoom = Math.max(1, Math.min(4, this.renderer.zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
    }, { passive: false });
    this.renderTabs();
  }

  private onKey = (e: KeyboardEvent) => {
    const input = this.els.input as HTMLInputElement;
    if (document.activeElement === input) return;
    if (document.querySelector(".modal-bg")) return;
    if (e.key === "Enter" || e.key === "/") {
      e.preventDefault();
      input.focus();
      if (e.key === "/") input.value = "/";
      this.updateSuggest();
      return;
    }
    if (["1", "2", "3", "4", "5"].includes(e.key)) {
      const w = this.renderer.toWorld(this.mouse.x, this.mouse.y);
      net.send({ t: "slot", slot: Number(e.key) - 1, x: w.x, y: w.y });
    }
    if (e.key === "z" || e.key === "Z") this.renderer.zoom = this.renderer.zoom > 1 ? 1 : 2.2;
    if (e.key === "Tab") {
      e.preventDefault();
      this.offerMin = !this.offerMin;
      this.renderOffer();
    }
    if (this.offer && !this.offerMin && (e.key === "q" || e.key === "w" || e.key === "e" || e.key === "r")) {
      const idx = "qwer".indexOf(e.key);
      if (idx < this.offer.options.length) net.send({ t: "pick", index: idx });
    }
  };

  private updateSuggest(): void {
    const input = this.els.input as HTMLInputElement;
    const s = this.els.suggest;
    const v = input.value;
    if (document.activeElement !== input || (v && !v.startsWith("/"))) {
      s.style.display = "none";
      return;
    }
    const word = v.split(" ")[0];
    const list = COMMANDS.filter(([c]) => !v || c.startsWith(word) || word === "/");
    s.style.display = list.length ? "block" : "none";
    fill(s, ...list.map(([c, d]) => h("div", {}, h("b", {}, c), "  ", h("span", { class: "muted" }, d))));
  }

  private showHelp(): void {
    modal(h("div", {},
      h("h2", {}, "操作说明"),
      h("div", { class: "small", style: "line-height:1.8" },
        h("div", {}, "你不直接开车，是你的 Agent 在开。你可以："),
        ...COMMANDS.map(([c, d]) => h("div", {}, h("b", { style: "color:var(--accent)" }, c), "  ", d)),
        h("h3", { style: "margin-top:10px" }, "少量直接操控"),
        h("div", {}, "右键地图：强制移动（3 秒冷却，Agent 会收到通知）"),
        h("div", {}, "数字键 1/2/3：立刻对鼠标方向使用对应道具槽"),
        h("div", {}, "左键地图：标记一个点给 Agent（/ping）"),
        h("h3", { style: "margin-top:10px" }, "其他"),
        h("div", {}, "Q/W/E/R：选卡；Tab：收起/展开选卡面板；Z：近景 / 全图切换；滚轮：缩放；↑↓：命令历史"),
      )));
  }

  private renderTabs(): void {
    const tabs: [typeof this.logFilter, string][] = [["all", "全部"], ["thought", "Agent 想法"], ["event", "战况"]];
    fill(this.els.tabs, ...tabs.map(([k, label]) => h("button", { class: this.logFilter === k ? "on" : "", onclick: () => {
      this.logFilter = k;
      this.renderTabs();
      this.renderLogs(true);
    } }, label)));
  }

  private onMsg(m: ServerMsg): void {
    switch (m.t) {
      case "snap": {
        const s = m.snap;
        this.renderer.applyChanges(s.tileChanges);
        this.renderer.addEffects(s.effects, performance.now() / 1000);
        this.snap = s;
        break;
      }
      case "log":
        this.logs.push(...m.entries);
        if (this.logs.length > 600) this.logs = this.logs.slice(-500);
        this.renderLogs(false, m.entries);
        break;
      case "offer":
        this.offer = m.offer;
        if (m.offer) this.offerMin = false;
        this.renderOffer();
        break;
      case "end":
        this.showEnd(m.standings, m.thoughts);
        break;
    }
  }

  private logVisible(e: LogEntry): boolean {
    if (this.logFilter === "thought") return e.kind === "thought";
    if (this.logFilter === "event") return e.kind === "event" || e.kind === "system" || e.kind === "chat";
    return true;
  }

  private logEl(e: LogEntry): HTMLElement {
    const who = e.who && e.kind === "thought" && e.who !== this.init.you ? `${this.roster.get(e.who)?.name ?? ""}：` : "";
    const prefix = e.kind === "thought" ? "💭 " : e.kind === "command" ? "› " : "";
    return h("div", { class: `e ${e.kind}` }, h("span", { class: "t" }, fmt(e.t)), prefix, who, e.text);
  }

  private renderLogs(full: boolean, added: LogEntry[] = []): void {
    const box = this.els.logBox;
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    if (full) fill(box, ...this.logs.filter((e) => this.logVisible(e)).slice(-300).map((e) => this.logEl(e)));
    else for (const e of added) if (this.logVisible(e)) box.append(this.logEl(e));
    while (box.childElementCount > 400) box.firstElementChild?.remove();
    if (atBottom || full) box.scrollTop = box.scrollHeight;
  }

  private renderOffer(): void {
    const el = this.els.pick;
    const o = this.offer;
    if (!o || this.ended) {
      el.style.display = "none";
      return;
    }
    el.style.display = "flex";
    el.className = `pickpanel ${this.offerMin ? "min" : ""}`;
    const head = h("div", { class: "head" },
      o.kind === "weapon" ? "选择开局武器" : `第 ${o.round} 轮道具 · 可选 ${o.picksLeft} 张`,
      h("span", { class: "muted small", "data-timer": "1" }, ""),
      o.rerolls > 0 ? h("button", { class: "btn small gold", onclick: () => net.send({ t: "reroll" }) }, `重抽（${o.rerolls}）`) : null,
      h("button", { class: "btn small", onclick: () => { this.offerMin = !this.offerMin; this.renderOffer(); } }, this.offerMin ? "展开 Tab" : "收起 Tab"),
    );
    const cards = o.options.map((c, i) => {
      const key = "QWER"[i];
      if (o.kind === "weapon") {
        const w = WEAPONS[c.id as WeaponId];
        return h("div", { class: `card ${o.agentSuggestion === i ? "sugg" : ""}`, style: "border-color:#f0c040", onclick: () => net.send({ t: "pick", index: i }) },
          h("div", { class: "nm" }, `${key}. ${w.name}`),
          h("div", { class: "rar muted" }, `${w.code} · ${w.style}`),
          h("div", { class: "ds" }, w.desc),
          h("div", { class: "rar muted" }, `伤害 ${w.damage} · 射程 ${w.range}`),
          o.agentSuggestion === i ? h("div", { class: "rar warnc" }, "Agent 建议") : null,
        );
      }
      if (c.hidden) {
        return h("div", { class: `card ${o.agentSuggestion === i ? "sugg" : ""}`, style: "border-color:#666", onclick: () => net.send({ t: "pick", index: i }) },
          h("div", { class: "nm" }, `${key}. ？？？`), h("div", { class: "ds" }, "赌徒：背面朝上，至少稀有"));
      }
      const d = ITEMS[c.id];
      return h("div", { class: `card ${o.agentSuggestion === i ? "sugg" : ""}`, style: `border-color:${RARITY_COLORS[d.rarity]}`, onclick: () => net.send({ t: "pick", index: i }) },
        h("div", { class: "nm", style: `color:${RARITY_COLORS[d.rarity]}` }, `${key}. ${d.name}`),
        h("div", { class: "rar" }, `${RARITY_NAMES[d.rarity]} · ${d.kind === "active" ? "主动" : "被动"} · ${CATEGORY_NAMES[d.category]}`),
        h("div", { class: "ds" }, d.desc),
        o.agentSuggestion === i ? h("div", { class: "rar warnc" }, "Agent 建议") : null,
      );
    });
    const peek = o.peek ? h("div", { class: "head small" }, `偷窥：${o.peek.name} 的选项是 ${o.peek.options.map((id) => ITEMS[id]?.name ?? id).join("、")}${o.peek.chosen ? `，选了 ${ITEMS[o.peek.chosen]?.name}` : ""}`) : null;
    fill(el, head, h("div", { class: "cards" }, ...cards), peek ?? "");
  }

  private renderLeft(s: Snapshot): void {
    const me = s.self;
    const el = this.els.left;
    const key = JSON.stringify([me && { ...me, x: 0, y: 0, aim: 0, thought: "" }, s.alive, Math.floor(s.t * 2)]);
    if (key === this.lastLeft) return;
    this.lastLeft = key;
    const roster = this.init.roster.map((r) => {
      const seen = s.players.find((p) => p.id === r.id);
      return h("div", { class: "small row", style: "gap:4px" },
        h("span", { class: "swatch", style: `background:${PLAYER_COLORS[r.color]}` }), r.name,
        r.usesLLM ? h("span", { class: "badge llm" }, "LLM") : h("span", { class: "badge bot" }, "内置"),
        seen ? h("span", { class: "muted" }, `${Math.round((seen.hp / seen.maxHp) * 100)}%`) : null,
      );
    });
    if (!me) {
      fill(el, h("h2", {}, "观战中"), h("div", { class: "muted small" }, "你在看全图。"), h("h3", {}, "玩家"), ...roster);
      return;
    }
    const w = WEAPONS[me.weapon];
    const slots = me.slots.map((sl, i) => {
      if (!sl) return h("div", { class: "slot empty" }, h("span", { class: "key" }, String(i + 1)), "空");
      const d = ITEMS[sl.itemId];
      return h("div", { class: `slot ${sl.cooldown > 0 ? "cd" : ""}`, title: d.desc, onclick: () => {
        const p = this.renderer.toWorld(this.mouse.x, this.mouse.y);
        net.send({ t: "slot", slot: i, x: p.x, y: p.y });
      } },
        h("span", { class: "key" }, String(i + 1)),
        h("span", { style: `color:${RARITY_COLORS[d.rarity]}` }, d.name),
        h("span", { class: "muted small" }, sl.cooldown > 0 ? `${sl.cooldown.toFixed(0)}s` : "就绪"),
        sl.charges > 0 ? h("span", { class: "muted small" }, `×${sl.charges}`) : null,
      );
    });
    const passives = Object.entries(me.passives).map(([k, n]) => {
      const d = ITEMS[k];
      return h("span", { class: "badge", style: `color:${RARITY_COLORS[d.rarity]}`, title: d.desc }, `${d.name}${n > 1 ? `×${n}` : ""}`);
    });
    fill(el, 
      h("h2", { style: `color:${PLAYER_COLORS[me.color]}` }, me.name),
      me.alive ? h("div", { class: "hpbar" }, h("div", { style: `width:${(me.hp / me.maxHp) * 100}%` }), h("span", {}, `${Math.ceil(me.hp)} / ${me.maxHp}`)) : h("div", { class: "err" }, "已被淘汰 · 正在观战全图"),
      h("div", { class: "small" }, `武器：${w.name} Lv${me.weaponLevel}`, me.weaponCooldown > 0 ? h("span", { class: "muted" }, ` 冷却 ${me.weaponCooldown.toFixed(1)}s`) : null,
        me.weapon === "laser" ? h("span", { class: "muted" }, ` 热量 ${Math.round(me.heat)}%`) : null),
      me.secondWeapon ? h("div", { class: "small muted" }, `副武器：${WEAPONS[me.secondWeapon].name}`) : null,
      h("div", { class: "small muted" }, w.desc),
      h("h3", {}, "道具槽（数字键直接用）"),
      ...slots,
      passives.length ? h("div", {}, h("h3", {}, "被动"), h("div", { class: "row", style: "gap:3px" }, ...passives)) : null,
      h("h3", {}, "Agent 状态"),
      h("div", { class: "small" }, `姿态：${me.stance || "均衡"} · 击杀 ${me.kills}`),
      me.rules.length ? h("div", { class: "small" }, "规则：", ...me.rules.map((r) => h("div", { class: "muted" }, `· ${r}`))) : null,
      me.tactics.length ? h("div", { class: "small" }, "战术：", ...me.tactics.map((r) => h("div", { class: "muted" }, `· ${r}`))) : null,
      h("div", { class: "small muted" }, me.forceCooldown > 0 ? `强制移动冷却 ${me.forceCooldown.toFixed(1)}s` : "右键地图 = 强制移动", me.commandCooldown > 0 ? ` · 命令冷却 ${me.commandCooldown.toFixed(1)}s` : ""),
      h("h3", {}, "玩家"),
      ...roster,
      h("div", { class: "legend" }, "输入 /help 查看全部命令"),
    );
  }

  private frame(): void {
    const s = this.snap;
    if (!s) return;
    const now = performance.now() / 1000;
    this.renderer.draw(s, now, this.roster);
    const tb = this.els.topbar;
    const phase = s.phase === "weapon_pick" ? `选武器 ${Math.ceil(-s.t)}s` : s.phase === "overtime" ? "加时" : s.phase === "ended" ? "结束" : "战斗";
    const timeLeft = s.phase === "battle" ? `剩 ${fmt(this.init.regularTime - s.t)}` : s.phase === "overtime" ? `加时 ${fmt(s.t - this.init.regularTime)}` : "";
    const nextPick = s.phase === "battle" || s.phase === "overtime" ? `下轮选卡 ${Math.ceil(Math.ceil(s.t / 60 + 1e-6) * 60 - s.t)}s` : "";
    fill(tb, 
      h("span", {}, fmt(Math.max(0, s.t))),
      h("span", { class: s.phase === "overtime" ? "ot" : "" }, phase),
      timeLeft ? h("span", { class: "muted" }, timeLeft) : null,
      h("span", {}, `存活 ${s.alive}/${this.init.roster.length}`),
      nextPick ? h("span", { class: "muted" }, nextPick) : null,
    );
    const sp = this.els.spect;
    const dead = !!s.self && !s.self.alive;
    if (dead && !this.wasDead) this.renderer.zoom = 1; // 阵亡后切到全图
    this.wasDead = dead;
    sp.style.display = s.spectating && !this.ended ? "block" : "none";
    sp.textContent = dead ? "你已被淘汰，现在可以看到全图和所有 Agent 的想法" : "观战模式：全图视角";
    this.renderLeft(s);
    if (this.offer) {
      const t = this.els.pick.querySelector("[data-timer]");
      if (t) t.textContent = ` ${Math.max(0, Math.ceil(this.offer.deadline - s.t))}s `;
    }
  }

  private showEnd(standings: Standing[], thoughts: Record<string, LogEntry[]>): void {
    this.ended = true;
    this.els.back.style.display = "block";
    this.offer = null;
    this.renderOffer();
    const winner = standings.find((x) => x.place === 1);
    const sel = h("select", {}, ...standings.map((s) => h("option", { value: s.id }, s.name)));
    const tbox = h("div", { class: "log", style: "height:240px;overflow:auto;background:#0b0e14;padding:6px;font-size:12px" });
    const showThoughts = () => {
      const list = thoughts[sel.value] ?? [];
      fill(tbox, ...(list.length ? list.map((e) => h("div", {}, h("span", { class: "muted" }, `${fmt(e.t)} `), e.text)) : [h("div", { class: "muted" }, "没有记录")]));
    };
    sel.addEventListener("change", showThoughts);
    showThoughts();
    const close = modal(h("div", { class: "endmodal" },
      h("h1", {}, winner ? `🏆 ${winner.name} 获胜！` : "平局"),
      h("table", {},
        h("tr", {}, ...["名次", "玩家", "击杀", "伤害", "存活", "LLM 调用", "tokens 入/出"].map((x) => h("th", { class: "muted" }, x))),
        ...standings.map((s) => h("tr", {},
          h("td", {}, `#${s.place}`),
          h("td", {}, h("span", { class: "swatch", style: `background:${PLAYER_COLORS[s.color]}` }), s.name),
          h("td", {}, s.kills), h("td", {}, s.damage), h("td", {}, fmt(s.survived)),
          h("td", {}, s.llmCalls), h("td", { class: "small" }, `${s.tokensIn} / ${s.tokensOut}`),
        )),
      ),
      h("h3", { style: "margin-top:12px" }, "复盘：看看每个 Agent 都想了什么"),
      sel, tbox,
      h("div", { class: "row", style: "justify-content:flex-end;margin-top:10px" },
        h("button", { class: "btn", onclick: () => close() }, "留在战场看看"),
        h("button", { class: "btn primary", onclick: () => { close(); this.onExit(); } }, "回到大厅"),
      ),
    ));
  }
}
