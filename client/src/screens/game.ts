// 对局画面：Phaser 战场 + 一层 HTML 界面（战术按钮、说话、道具、选卡、记录、结算）。

import { TEAM_NAMES } from "../../../shared/constants.ts";
import { CATEGORY_NAMES, ITEMS, RARITY_COLORS, RARITY_NAMES } from "../../../shared/items.ts";
import { MAX_WEAPON_LEVEL, WEAPONS, type WeaponId } from "../../../shared/weapons.ts";
import { PERSONALITY_MAP, TACTIC_MAP, type TacticId } from "../../../shared/tactics.ts";
import { ACHIEVEMENT_MAP } from "../../../shared/profile.ts";
import { MAP_NAMES, type EndResult, type GameInit, type LogEntry, type PickOffer, type RosterEntry, type ServerMsg, type Snapshot } from "../../../shared/protocol.ts";
import { fill, fmtTime, glyph, h, modal } from "../dom.ts";
import { faceSvg, itemGlyph, TACTIC_GLYPH, teamColor, WEAPON_GLYPH } from "../look.ts";
import { net } from "../net.ts";
import { sound } from "../audio.ts";
import { state } from "../store.ts";
import { createBattle } from "../scene/battle.ts";
import { openSettings } from "./settings.ts";

export interface GameView {
  onMessage(msg: ServerMsg): void;
  destroy(): void;
}

const SLOT_COUNT = 3;

export function mountGame(app: HTMLElement, init: GameInit, onBack: () => void): GameView {
  const you = init.you;
  const team = init.mode !== "ffa";
  const me = init.roster.find((r) => r.id === you) ?? null;
  let snap: Snapshot | null = null;
  let offer: PickOffer | null = null;
  let result: EndResult | null = null;
  let follow: string | null = null;
  let lastPhase = "";
  const logs: LogEntry[] = [];
  const dead = new Set<string>();

  // ---------------- 骨架 ----------------
  const stage = h("div", { class: "stage" });
  const clock = h("div", { class: "hud-clock card" });
  const tip = h(
    "div",
    { class: "hud-tip" },
    h("b", {}, "怎么玩："),
    "点下面的战术按钮指挥它 · 在输入框里跟它说话 · 点地图让它跑过去 · 点道具让它用",
  );
  const roster = h("div", { class: "roster card" });
  const logBox = h("div", { class: "log-lines" });
  const logPanel = h(
    "div",
    { class: "hud-log card" },
    h(
      "button",
      { class: "log-toggle", onclick: () => logPanel.classList.toggle("folded") },
      h("span", {}, team ? "战况 · 队伍频道" : "战况"),
      h("i", {}, "▾"),
    ),
    logBox,
  );
  const meCard = h("div", { class: "me-card card" });
  const tacticRow = h("div", { class: "tactic-row" });
  const sayInput = h("input", {
    class: "input say-input",
    maxlength: 120,
    placeholder: state.room?.llmReady ? "跟你的角色说话，比如「绕到右边草丛偷袭他」" : "说关键词：冲 / 撤 / 找补给 / 去左上 / 开盾…",
  });
  const sayForm = h("form", { class: "say-form" }, sayInput, h("button", { class: "btn primary", type: "submit" }, "说"));
  const slots = h("div", { class: "slots" });
  const passives = h("div", { class: "passives" });
  const bar = h(
    "div",
    { class: "hud-bar" },
    meCard,
    h("div", { class: "command card" }, tacticRow, sayForm),
    h("div", { class: "items card" }, h("div", { class: "items-title" }, "道具", h("span", {}, "点一下让它用")), slots, passives),
  );
  const specBanner = h("div", { class: "spec-banner card" });
  const pickLayer = h("div", { class: "pick-layer" });
  const endLayer = h("div", { class: "end-layer" });
  const actions = h(
    "div",
    { class: "hud-actions" },
    h("button", { class: "icon-btn round", title: "声音", onclick: () => openSettings() }, "♪"),
    h("button", { class: "btn ghost small", onclick: () => confirmLeave() }, "离开"),
  );
  const root = h(
    "div",
    { class: `game theme-${init.theme}` },
    stage,
    h("div", { class: "hud-top-left" }, clock, tip),
    h("div", { class: "hud-top-right" }, actions, roster),
    logPanel,
    specBanner,
    bar,
    pickLayer,
    endLayer,
  );
  if (!you) root.classList.add("spectator");
  app.replaceChildren(root);

  sayForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = sayInput.value.trim();
    if (!text) return;
    net.send({ t: "say", text });
    sayInput.value = "";
  });
  const onKey = (e: KeyboardEvent) => {
    const typing = document.activeElement === sayInput;
    if (e.key === "Enter" && !typing && !document.querySelector(".modal-bg") && you) {
      e.preventDefault();
      sayInput.focus();
    } else if (e.key === "Escape" && typing) sayInput.blur();
  };
  document.addEventListener("keydown", onKey);

  // ---------------- 战场 ----------------
  /** 自己没在打（倒下或观战）时镜头跟谁：点过的人 → 活着的队友 → 场上随便一个活人；拖地图就改成自由看 */
  let freeCam = false;
  const autoFollow = (): string | null => {
    const s = snap;
    if (!s || s.self?.alive || freeCam) return null;
    const alive = (id: string) => !dead.has(id) && s.players.some((p) => p.id === id && p.alive);
    if (follow && alive(follow)) return follow;
    if (team && me) {
      const mate = s.players.find((p) => p.alive && p.team === me.team && p.id !== you);
      if (mate) return mate.id;
    }
    return s.players.find((p) => p.alive)?.id ?? null;
  };
  const { game, scene } = createBattle(stage, init, {
    onClick: (x, y) => {
      const s = snap;
      if (!s) return;
      if (s.self?.alive && s.phase !== "weapon_pick" && s.phase !== "ended") {
        net.send({ t: "moveTo", x, y });
        return;
      }
      // 观战：点到谁就跟谁
      let best: string | null = null;
      let bd = 1.3;
      for (const p of s.players) {
        const d = Math.hypot(p.x - x, p.y - y);
        if (p.alive && d < bd) {
          bd = d;
          best = p.id;
        }
      }
      if (best) setFollow(best);
    },
    follow: autoFollow,
    release: () => {
      if (snap?.self?.alive) return;
      freeCam = true;
      drawRoster();
    },
  });

  const setFollow = (id: string | null) => {
    if (snap?.self?.alive) return;
    follow = id === you ? null : id;
    freeCam = false;
    drawRoster();
  };

  // ---------------- 右上：人员 ----------------
  const rosterEls = new Map<string, { el: HTMLElement; hp: HTMLElement }>();
  const rosterEntry = (r: RosterEntry) => {
    const hp = h("i", {});
    const el = h(
      "button",
      { class: `ro ${r.id === you ? "self" : ""}`, title: `${r.name} · ${PERSONALITY_MAP[r.personality]?.name ?? ""}${r.isBot ? " · Bot" : ""}`, onclick: () => setFollow(r.id) },
      h("span", { class: "ro-face", html: faceSvg(r.face, r.color, 26, team ? teamColor(r.team) : undefined) }),
      h("span", { class: "ro-name" }, r.name),
      h("span", { class: "ro-hp" }, hp),
    );
    rosterEls.set(r.id, { el, hp });
    return el;
  };
  if (team) {
    const teams = [...new Set(init.roster.map((r) => r.team))].sort((a, b) => (me ? (a === me.team ? -1 : b === me.team ? 1 : a - b) : a - b));
    fill(
      roster,
      ...teams.map((t) =>
        h(
          "div",
          { class: "ro-team", style: `--team:${teamColor(t)}` },
          h("div", { class: "ro-team-name" }, TEAM_NAMES[t] ?? `队伍 ${t + 1}`, me?.team === t && h("span", {}, "我方")),
          ...init.roster.filter((r) => r.team === t).map(rosterEntry),
        ),
      ),
    );
  } else {
    fill(roster, h("div", { class: "ro-team" }, ...init.roster.map(rosterEntry)));
  }
  const drawRoster = () => {
    const s = snap;
    const watching = autoFollow();
    for (const [id, { el, hp }] of rosterEls) {
      const p = s?.players.find((x) => x.id === id);
      el.classList.toggle("dead", dead.has(id));
      el.classList.toggle("follow", watching === id);
      el.classList.toggle("unseen", !p && !dead.has(id));
      if (p) hp.style.width = `${Math.max(0, (p.hp / p.maxHp) * 100)}%`;
      else if (dead.has(id)) hp.style.width = "0%";
    }
  };

  // ---------------- 左上：时间 ----------------
  const drawClock = () => {
    const s = snap;
    if (!s) return;
    let label = "";
    let time = "";
    if (s.phase === "weapon_pick") {
      label = "选武器";
      time = fmtTime(-s.t);
    } else if (s.phase === "battle") {
      label = "缩圈倒计时";
      time = fmtTime(init.regularTime - s.t);
    } else if (s.phase === "zone") {
      label = s.zone?.shrinking ? "安全区缩小中" : "安全区";
      time = fmtTime(s.t);
      const self = s.self;
      if (self?.alive && s.zone && Math.hypot(self.x - s.zone.x, self.y - s.zone.y) > s.zone.r) label = "你在圈外！快进圈";
    } else {
      label = "对局结束";
      time = fmtTime(s.t);
    }
    fill(
      clock,
      h("div", { class: `clock-phase ${s.phase} ${label.startsWith("你在圈外") ? "outside" : ""}` }, label),
      h("div", { class: "clock-time" }, time),
      h("div", { class: "clock-sub" }, `${MAP_NAMES[init.theme]} · 剩 ${s.alive} 人`),
    );
    tip.classList.toggle("gone", (s.phase !== "weapon_pick" && s.t > 40) || !s.self?.alive);
  };

  // ---------------- 底部：自己 ----------------
  let meKey = "";
  const drawMe = () => {
    const s = snap;
    const self = s?.self;
    if (!self) {
      bar.classList.add("hidden");
      return;
    }
    bar.classList.toggle("hidden", false);
    root.classList.toggle("self-dead", !self.alive);
    const w = WEAPONS[self.weapon as WeaponId];
    const [wch, wcol] = WEAPON_GLYPH[self.weapon as WeaponId] ?? ["?", "#ddd"];
    const hp = Math.max(0, self.hp);
    const key = [self.face, self.color, Math.round(hp), self.maxHp, self.weapon, self.weaponLevel, Math.round(self.heat / 5), self.kills, self.alive, self.flags.includes("overheat")].join("|");
    if (key === meKey) return;
    meKey = key;
    const ratio = hp / self.maxHp;
    fill(
      meCard,
      h("div", { class: "me-face", html: faceSvg(self.face, self.color, 54, team ? teamColor(self.team) : undefined) }),
      h(
        "div",
        { class: "me-body" },
        h("div", { class: "me-name" }, self.name, h("span", { class: "kills" }, `击败 ${self.kills}`)),
        h(
          "div",
          { class: `hpbar ${ratio < 0.25 ? "low" : ratio < 0.5 ? "mid" : ""}` },
          h("i", { style: `width:${ratio * 100}%` }),
          h("span", {}, self.alive ? `${Math.ceil(hp)} / ${self.maxHp}` : "已倒下"),
        ),
        h(
          "div",
          { class: "weapon-row", title: w?.desc ?? "" },
          glyph(wch, wcol, "sm"),
          h("b", {}, w?.name ?? self.weapon),
          h("span", { class: "stars" }, "★".repeat(self.weaponLevel) + "☆".repeat(Math.max(0, MAX_WEAPON_LEVEL - self.weaponLevel))),
          self.weapon === "laser" &&
            h("span", { class: `heat ${self.flags.includes("overheat") ? "over" : ""}` }, h("i", { style: `width:${self.flags.includes("overheat") ? 100 : self.heat}%` })),
        ),
      ),
    );
  };

  // ---------------- 底部：战术按钮 ----------------
  const tacticBtns = new Map<TacticId | null, HTMLButtonElement>();
  const freeHint = h("span", { class: "tbtn-sub" }, "它自己决定");
  {
    const free = h(
      "button",
      { class: "tbtn free", title: "不指挥，让智能体按自己的性格和判断打", onclick: () => net.send({ t: "tactic", id: null }) },
      glyph("自", "#c9c4dc"),
      h("span", { class: "tbtn-text" }, h("b", {}, "自由发挥"), freeHint),
    );
    tacticBtns.set(null, free);
    const list = init.loadout.map((id) => {
      const def = TACTIC_MAP[id];
      const [ch, color] = TACTIC_GLYPH[id];
      const off = !!def.teamOnly && !team;
      const b = h(
        "button",
        { class: `tbtn ${off ? "off" : ""}`, title: off ? "混战里没有队友，这个用不了" : def.desc, disabled: off, onclick: () => net.send({ t: "tactic", id }) },
        glyph(ch, color),
        h("span", { class: "tbtn-text" }, h("b", {}, def.name), h("span", { class: "tbtn-sub" }, def.desc)),
      );
      tacticBtns.set(id, b);
      return b;
    });
    fill(tacticRow, free, ...list);
  }
  const drawTactics = () => {
    const self = snap?.self;
    if (!self) return;
    for (const [id, b] of tacticBtns) {
      const on = id === null ? !self.tacticByPlayer : self.tacticByPlayer && self.tactic === id;
      b.classList.toggle("on", on);
      b.classList.toggle("auto", id !== null && !self.tacticByPlayer && self.tactic === id);
    }
    const tName = self.tactic ? TACTIC_MAP[self.tactic]?.name : null;
    const offLoadout = self.tacticByPlayer && self.tactic && !init.loadout.includes(self.tactic);
    freeHint.textContent = self.moveTarget
      ? "先跑到你点的地方"
      : offLoadout
        ? `按你说的：${tName}`
        : !self.tacticByPlayer && tName
          ? `它在用：${tName}`
          : "它自己决定";
    const locked = !self.alive || snap?.phase === "weapon_pick" || snap?.phase === "ended";
    tacticRow.classList.toggle("locked", locked);
    sayInput.disabled = !self.alive;
  };

  // ---------------- 底部：道具 ----------------
  let slotKey = "";
  const drawSlots = () => {
    const self = snap?.self;
    if (!self) return;
    const key = JSON.stringify([self.slots.map((s) => (s ? [s.itemId, s.charges, Math.ceil(s.cooldown * 4)] : 0)), self.passives]);
    if (key === slotKey) return;
    slotKey = key;
    const cells: HTMLElement[] = [];
    for (let i = 0; i < Math.max(SLOT_COUNT, self.slots.length); i++) {
      const s = self.slots[i];
      if (!s) {
        cells.push(h("div", { class: "slot empty", title: "空道具槽：每分钟能抽一次道具" }, h("span", {}, "空")));
        continue;
      }
      const def = ITEMS[s.itemId];
      const [ch, col] = itemGlyph(s.itemId);
      const cdTotal = def?.cooldown ?? 1;
      const cd = s.cooldown > 0.05 ? Math.min(1, s.cooldown / cdTotal) : 0;
      cells.push(
        h(
          "button",
          {
            class: `slot ${cd ? "cd" : ""}`,
            style: `--g:${col};--cd:${cd * 360}deg`,
            title: `${def?.name ?? s.itemId}：${def?.desc ?? ""}`,
            onclick: () => net.send({ t: "useItem", slot: i }),
          },
          h("span", { class: "slot-glyph" }, ch),
          h("span", { class: "slot-name" }, def?.name ?? s.itemId),
          s.charges > 0 && h("span", { class: "slot-n" }, `×${s.charges}`),
          cd > 0 && h("span", { class: "slot-cd" }, s.cooldown.toFixed(s.cooldown < 3 ? 1 : 0)),
        ),
      );
    }
    fill(slots, ...cells);
    const ps = Object.entries(self.passives).filter(([, n]) => n > 0);
    fill(
      passives,
      ...ps.map(([id, n]) => {
        const [ch, col] = itemGlyph(id);
        return h("span", { class: "pchip", title: `${ITEMS[id]?.name ?? id}：${ITEMS[id]?.desc ?? ""}` }, glyph(ch, col, "xs"), ITEMS[id]?.name ?? id, n > 1 && h("i", {}, `×${n}`));
      }),
    );
  };

  // ---------------- 观战提示 ----------------
  const drawSpec = () => {
    const s = snap;
    const self = s?.self;
    const show = !!s && s.phase !== "ended" && (!self || !self.alive);
    specBanner.classList.toggle("show", show);
    if (!show) return;
    const watching = autoFollow();
    const name = watching ? init.roster.find((r) => r.id === watching)?.name : null;
    fill(
      specBanner,
      h("b", {}, self ? "你的角色倒下了" : "观战中"),
      h("span", {}, name ? `正在看 ${name}` : "自由视角"),
      h("span", { class: "muted" }, "点名字或地图上的人切换 · 拖动地图自由看"),
    );
  };

  // ---------------- 战况记录 ----------------
  const pushLogs = (entries: LogEntry[]) => {
    for (const e of entries) {
      logs.push(e);
      if (me && e.kind === "event" && e.text.startsWith(`${me.name} 击败了`)) sound.play("kill", 0.8);
    }
    if (logs.length > 150) logs.splice(0, logs.length - 150);
    const atBottom = logBox.scrollHeight - logBox.scrollTop - logBox.clientHeight < 40;
    fill(
      logBox,
      ...logs.slice(-60).map((e) => h("div", { class: `log-line k-${e.kind}` }, h("time", {}, fmtTime(e.t)), h("span", {}, e.text))),
    );
    if (atBottom) logBox.scrollTop = logBox.scrollHeight;
  };

  // ---------------- 选卡 ----------------
  const drawPick = () => {
    const o = offer;
    if (!o || result) {
      pickLayer.className = "pick-layer";
      pickLayer.replaceChildren();
      return;
    }
    pickLayer.className = `pick-layer show ${o.kind}`;
    const cards = o.options.map((opt, i) => {
      const sug = o.agentSuggestion === i;
      if (o.kind === "weapon") {
        const w = WEAPONS[opt.id as WeaponId];
        const [ch, col] = WEAPON_GLYPH[opt.id as WeaponId] ?? ["?", "#ddd"];
        return h(
          "button",
          { class: `pcard ${sug ? "sug" : ""}`, style: `--g:${col}`, onclick: () => net.send({ t: "pick", index: i }) },
          sug && h("span", { class: "sug-tag" }, "智能体推荐"),
          h("span", { class: "pcard-glyph" }, ch),
          h("b", { class: "pcard-name" }, w?.name ?? opt.id),
          h("span", { class: "pcard-tag" }, w?.tagline ?? ""),
          h("span", { class: "pcard-desc" }, w?.desc ?? ""),
        );
      }
      const def = ITEMS[opt.id];
      const [ch, col] = itemGlyph(opt.id);
      return h(
        "button",
        { class: `pcard ${sug ? "sug" : ""}`, style: `--g:${col};--rar:${def ? RARITY_COLORS[def.rarity] : "#ccc"}`, onclick: () => net.send({ t: "pick", index: i }) },
        sug && h("span", { class: "sug-tag" }, "智能体推荐"),
        h("span", { class: "pcard-rar" }, def ? `${RARITY_NAMES[def.rarity]} · ${CATEGORY_NAMES[def.category]} · ${def.kind === "active" ? "主动" : "被动"}` : ""),
        h("span", { class: "pcard-glyph" }, ch),
        h("b", { class: "pcard-name" }, def?.name ?? opt.id),
        h("span", { class: "pcard-desc" }, def?.desc ?? ""),
      );
    });
    fill(
      pickLayer,
      h(
        "div",
        { class: "pick card" },
        h(
          "div",
          { class: "pick-head" },
          h("h3", {}, o.kind === "weapon" ? "选一把武器" : `第 ${o.round} 轮道具`, o.picksLeft > 1 && h("span", { class: "badge" }, `还能拿 ${o.picksLeft} 张`)),
          h("span", { class: "pick-timer" }),
        ),
        h("div", { class: "cards" }, ...cards),
        h(
          "div",
          { class: "pick-foot" },
          h("span", { class: "muted small" }, o.kind === "weapon" ? "时间到了会按智能体的推荐自动选" : "不选的话，时间到了智能体会替你挑"),
          o.rerolls > 0 && h("button", { class: "btn", onclick: () => net.send({ t: "reroll" }) }, `重抽（${o.rerolls}）`),
        ),
      ),
    );
    drawPickTimer();
  };
  const drawPickTimer = () => {
    const el = pickLayer.querySelector(".pick-timer");
    if (!el || !offer || !snap) return;
    const left = Math.max(0, offer.deadline - snap.t);
    el.textContent = `${Math.ceil(left)} 秒`;
    el.classList.toggle("hurry", left < 5);
  };

  // ---------------- 结算 ----------------
  const drawEnd = () => {
    const r = result;
    if (!r) return;
    const mine = r.standings.find((s) => s.id === you);
    let title = "对局结束";
    let good = false;
    if (team) {
      if (r.winnerTeam === null) title = "平局";
      else if (mine) {
        good = mine.team === r.winnerTeam;
        title = good ? "我们赢了！" : `${TEAM_NAMES[r.winnerTeam]}赢了`;
      } else title = `${TEAM_NAMES[r.winnerTeam]}获胜`;
    } else if (mine) {
      good = mine.place === 1;
      title = good ? "第一名！" : `第 ${mine.place} 名`;
    } else {
      const w = r.standings.find((s) => s.place === 1);
      title = w ? `${w.name} 获胜` : "平局";
    }
    if (good) sound.play("win", 1);
    const myUnlocks = (you && r.unlocked[you]) || [];
    const sorted = [...r.standings].sort((a, b) => a.place - b.place || b.points - a.points);
    const showLlm = sorted.some((s) => s.llmCalls > 0);
    const thoughtIds = Object.keys(r.thoughts).filter((id) => r.thoughts[id].length > 0);
    let tab = you && thoughtIds.includes(you) ? you : thoughtIds[0];
    const thoughtList = h("div", { class: "thought-list" });
    const tabs = h("div", { class: "seg tabs" });
    const drawThoughts = () => {
      fill(
        tabs,
        ...thoughtIds.map((id) =>
          h("button", { class: id === tab ? "on" : "", onclick: () => ((tab = id), drawThoughts()) }, init.roster.find((x) => x.id === id)?.name ?? id),
        ),
      );
      const list = tab ? r.thoughts[tab] : [];
      fill(
        thoughtList,
        ...list.map((e) => h("div", { class: `log-line k-${e.kind}` }, h("time", {}, fmtTime(e.t)), h("span", {}, e.text))),
        !list.length && h("div", { class: "muted small" }, "这一局没有记录"),
      );
    };
    drawThoughts();
    fill(
      endLayer,
      h(
        "div",
        { class: `end-card card ${good ? "win" : ""}` },
        h("div", { class: "end-title" }, mine && h("span", { class: "end-face", html: faceSvg(mine.face, mine.color, 72) }), h("h1", {}, title)),
        myUnlocks.length > 0 &&
          h(
            "div",
            { class: "unlocks" },
            h("b", {}, "解锁成就"),
            ...myUnlocks.map((id) => h("span", { class: "ach on", title: ACHIEVEMENT_MAP[id]?.desc ?? "" }, ACHIEVEMENT_MAP[id]?.name ?? id)),
          ),
        h(
          "table",
          { class: "table standings" },
          h("thead", {}, h("tr", {}, h("th", {}, "名次"), h("th", {}, "玩家"), h("th", {}, "击败"), h("th", {}, "伤害"), h("th", {}, "存活"), showLlm && h("th", {}, "模型调用"), h("th", {}, "积分"))),
          h(
            "tbody",
            {},
            ...sorted.map((s) =>
              h(
                "tr",
                { class: s.id === you ? "me" : "" },
                h("td", { class: "place" }, s.place === 1 ? "🏆" : String(s.place)),
                h(
                  "td",
                  { class: "who" },
                  h("span", { html: faceSvg(s.face, s.color, 28, team ? teamColor(s.team) : undefined) }),
                  h("span", {}, s.name),
                ),
                h("td", {}, String(s.kills)),
                h("td", {}, String(Math.round(s.damage))),
                h("td", {}, fmtTime(s.survived)),
                showLlm && h("td", {}, String(s.llmCalls)),
                h("td", { class: "pts" }, s.points > 0 ? `+${s.points}` : "—"),
              ),
            ),
          ),
        ),
        thoughtIds.length > 0 && h("div", { class: "replay" }, h("h3", {}, "智能体的心路历程"), tabs, thoughtList),
        h(
          "div",
          { class: "row end" },
          h("button", { class: "btn", onclick: () => endLayer.classList.remove("show") }, "再看看战场"),
          h("button", { class: "btn primary big", onclick: () => onBack() }, "回到房间"),
        ),
      ),
    );
    endLayer.classList.add("show");
    drawPick();
  };

  // ---------------- 消息 ----------------
  const onSnap = (s: Snapshot) => {
    for (const id of s.dead) dead.add(id);
    snap = s;
    scene.applyTiles(s.tileChanges);
    scene.onSnap(s);
    if (s.phase !== lastPhase) {
      if (s.phase === "zone") sound.play("zone", 1);
      lastPhase = s.phase;
    }
    drawClock();
    drawRoster();
    drawMe();
    drawTactics();
    drawSlots();
    drawSpec();
    drawPickTimer();
  };

  const confirmLeave = () => {
    if (result || !you || !snap?.self?.alive) {
      net.send({ t: "leaveGame" });
      return;
    }
    const close = modal(
      "离开对局？",
      h(
        "div",
        { class: "confirm" },
        h("p", {}, "离开后你的角色会交给智能体继续打完，战绩照常记录。"),
        h(
          "div",
          { class: "row end" },
          h("button", { class: "btn", onclick: () => close() }, "继续玩"),
          h("button", { class: "btn danger", onclick: () => (close(), net.send({ t: "leaveGame" })) }, "离开"),
        ),
      ),
    );
  };

  return {
    onMessage(msg) {
      switch (msg.t) {
        case "snap":
          onSnap(msg.snap);
          break;
        case "log":
          pushLogs(msg.entries);
          break;
        case "offer":
          if (msg.offer && JSON.stringify(msg.offer.options) !== JSON.stringify(offer?.options)) sound.play("card", 0.8);
          offer = msg.offer;
          drawPick();
          break;
        case "end":
          result = msg.result;
          offer = null;
          drawEnd();
          break;
        default:
          break;
      }
    },
    destroy() {
      document.removeEventListener("keydown", onKey);
      game.destroy(true);
      root.remove();
    },
  };
}
