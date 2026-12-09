// 转播式界面：顶部比分和两队头像，右上击杀，左下你的队员，右下小地图，开局的购买面板。
import type { AgentSnapshot, MatchSnapshot, Phase, RoundEndReason, TeamId } from "@pc/protocol";
import { rules, weapons, type WeaponId } from "@pc/sim/rules";
import type { Buy } from "./net";

/** 护甲挡掉这把枪多少伤害（百分比） */
const blocked = (id: WeaponId) => Math.round((1 - weapons[id].armorPenetration) * 100);

const $ = (id: string): HTMLElement => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`页面上缺少 #${id}`);
    return el;
};
/** 点到的元素往上找最近的 selector */
const closest = (target: EventTarget | null, selector: string) =>
    target instanceof Element ? target.closest<HTMLElement>(selector) : null;

const phaseText: Record<Phase, string> = {
    buy: "购买阶段",
    live: "进行中",
    planted: "炸弹已安放",
    over: "回合结束",
    done: "比赛结束"
};
export const reasonText: Record<RoundEndReason, string> = {
    eliminated: "全歼",
    time: "时间耗尽",
    exploded: "炸弹爆炸",
    defused: "炸弹已拆除"
};
export const weaponText: Record<WeaponId | "bomb", string> = {
    pistol: "手枪",
    smg: "冲锋枪",
    rifle: "步枪",
    sniper: "狙击枪",
    bomb: "炸弹"
};
const gunOrder: WeaponId[] = ["pistol", "smg", "rifle", "sniper"];

const clockText = (s: number) => {
    const t = Math.max(0, Math.ceil(s));
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};
export const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export type HudActions = { buy: (wish: Buy) => void; release: () => void; watch: (id: string) => void };

export class Hud {
    private readonly chipsMine = $("squadMine");
    private readonly chipsThem = $("squadThem");
    private readonly feed = $("feed");
    private readonly labels = $("labels");
    private readonly tags = new Map<string, HTMLElement>();
    private bannerTimer = 0;
    private toastTimer = 0;
    private lastChips = "";
    private lastBuy = "";

    constructor(actions: HudActions) {
        $("release").addEventListener("click", () => actions.release());
        for (const box of [this.chipsMine, this.chipsThem]) {
            box.addEventListener("click", e => {
                const chip = closest(e.target, ".chip.pick");
                if (chip?.dataset.id) actions.watch(chip.dataset.id);
            });
        }
        const guns = $("guns"),
            gear = $("gear");
        guns.innerHTML = gunOrder
            .map(id => {
                const w = weapons[id];
                return `<button class="card" data-gun="${id}"><b>${esc(w.name)}</b><span class="p">$${w.price}</span><small>伤害 ${w.damage} · 每秒 ${(1 / w.interval).toFixed(1)} 发<br>视野 ${w.sight} 米 · 弹速 ${w.bulletSpeed} 米/秒</small></button>`;
            })
            .join("");
        gear.innerHTML =
            `<button class="card" data-gear="armor"><b>护甲</b><span class="p" id="armorPrice">$${rules.armorPrice.attack}</span><small>挡掉手枪 ${blocked("pistol")}%、步枪 ${blocked("rifle")}% 的伤害<br>活下来留到下回合 · 防守方半价</small></button>`
            + `<button class="card" data-gear="kit"><b>拆弹器</b><span class="p">$${rules.kitPrice}</span><small>防守方专用：拆弹时间 ${rules.defuseSeconds} 秒 → ${rules.defuseKitSeconds} 秒</small></button>`;
        guns.addEventListener("click", e => {
            const id = gunOrder.find(g => g === closest(e.target, "[data-gun]")?.dataset.gun);
            if (id) actions.buy({ weapon: id });
        });
        gear.addEventListener("click", e => {
            const b = closest(e.target, "[data-gear]");
            // 已经有的再点一次是退掉（只有本回合买的能退，模拟里判断）
            const have = b?.classList.contains("have") ?? false;
            if (b?.dataset.gear === "armor") actions.buy({ armor: !have });
            if (b?.dataset.gear === "kit") actions.buy({ kit: !have });
        });
    }

    /** 顶部比分、时钟、两队头像。 */
    top(s: MatchSnapshot, myTeam: TeamId, me: string, watching: string | null, sideColor: (team: TeamId) => string) {
        const them: TeamId = myTeam === 0 ? 1 : 0;
        $("scoreMine").textContent = String(s.score[myTeam]);
        $("scoreThem").textContent = String(s.score[them]);
        $("scoreMine").style.color = sideColor(myTeam);
        $("scoreThem").style.color = sideColor(them);
        $("clock").textContent =
            s.phase === "planted" && s.bomb.state === "planted" ? clockText(s.bomb.left) : clockText(s.clock);
        const mySide = s.attackTeam === myTeam ? "进攻" : "防守";
        $("phase").textContent = `第 ${s.round} 回合 · 我方${mySide} · ${phaseText[s.phase]}`;
        $("mid").classList.toggle("planted", s.phase === "planted");

        const meAlive = s.agents.find(a => a.id === me)?.alive ?? false;
        const mine = s.agents.filter(a => a.team === myTeam);
        const chips = (team: TeamId, list: AgentSnapshot[], own: boolean) => {
            const color = sideColor(team);
            // 敌人只知道活着几个：看不见的不发，按阵亡人数补齐
            const rows: string[] = list.map(a => {
                const dead = !a.alive;
                const cls = [
                    "chip",
                    a.id === me ? "me" : "",
                    dead ? "dead" : "",
                    own && !meAlive && !dead && a.id !== me ? "pick" : "",
                    a.id === watching ? "watching" : ""
                ].join(" ");
                const hp = dead ? 0 : a.hp;
                return `<button class="${cls}" data-id="${esc(a.id)}" style="color:${color}" title="${esc(a.name)}${a.id === me ? "（你）" : ""}"><b>${esc(a.name.slice(0, 1))}</b>${a.bomb ? '<span class="bomb"></span>' : ""}<span class="bar"><i style="width:${own || a.seen ? hp : 100}%"></i></span></button>`;
            });
            return rows;
        };
        const mineRows = chips(myTeam, mine, true);
        const known = s.agents.filter(a => a.team === them);
        const themRows = chips(them, known, false);
        const unseen = 5 - known.length;
        for (let i = 0; i < unseen; i++) {
            themRows.push(
                `<button class="chip unknown" style="color:${sideColor(them)}" title="位置未知"><b>?</b><span class="bar"><i style="width:100%"></i></span></button>`
            );
        }
        const html = mineRows.join("") + "|" + themRows.join("");
        if (html !== this.lastChips) {
            this.lastChips = html;
            this.chipsMine.innerHTML = mineRows.join("");
            this.chipsThem.innerHTML = themRows.join("");
        }
    }

    /** 左下角：你的队员。 */
    me(a: AgentSnapshot | undefined, orderText: string, hasOrder: boolean, color: string) {
        if (!a) return;
        $("meName").innerHTML = `${esc(a.name)}<small>我的队员</small>`;
        $("meName").style.color = color;
        $("meMoney").textContent = `$${(a.money ?? 0).toLocaleString("en-US")}`;
        const hp = a.alive ? a.hp : 0;
        $("meHp").innerHTML = `${hp}<small>${a.alive ? "生命" : "阵亡"}</small>`;
        $("meBar").style.width = `${hp}%`;
        $("meBar").style.background = hp > 40 ? "var(--ink)" : "var(--bad)";
        const kit = [
            `<span class="pill on">${weaponText[a.weapon]}</span>`,
            `<span class="pill ${a.armor ? "on" : ""}">${a.armor ? "护甲" : "无护甲"}</span>`,
            a.kit ? '<span class="pill on">拆弹器</span>' : "",
            a.bomb ? '<span class="pill bomb">携带炸弹</span>' : ""
        ].join("");
        $("meKit").innerHTML = kit;
        $("meOrder").innerHTML = orderText;
        $("release").hidden = !hasOrder;
    }

    /** 购买面板：只在购买阶段、你的队员活着时出现。 */
    buy(
        s: MatchSnapshot,
        a: AgentSnapshot | undefined,
        touched: boolean,
        defending: boolean,
        carried: WeaponId | null
    ) {
        const on = s.phase === "buy" && a !== undefined;
        $("buy").classList.toggle("on", on);
        if (!on || !a) return;
        $("buyLeft").textContent = `剩余 ${Math.ceil(s.clock)} 秒 · 资金 $${(a.money ?? 0).toLocaleString("en-US")}`;
        const key = `${a.money}|${a.weapon}|${a.armor}|${a.kit}|${defending}|${touched}|${carried}`;
        if (key === this.lastBuy) return;
        this.lastBuy = key;
        const money = a.money ?? 0;
        // 手里这把是本回合买的，换枪时先退钱；换回回合开始时那把不花钱
        const weapon = a.weapon;
        const refund = weapon === carried ? 0 : weapons[weapon].price;
        for (const b of document.querySelectorAll<HTMLButtonElement>("#guns [data-gun]")) {
            const id = gunOrder.find(g => g === b.dataset.gun);
            if (!id) continue;
            const have = weapon === id;
            b.classList.toggle("have", have);
            b.disabled = !have && (id === carried ? 0 : weapons[id].price) > money + refund;
        }
        const armor = document.querySelector<HTMLButtonElement>('[data-gear="armor"]');
        if (armor) {
            armor.classList.toggle("have", a.armor);
            const price = rules.armorPrice[defending ? "defend" : "attack"];
            $("armorPrice").textContent = `$${price}`;
            armor.disabled = !a.armor && price > money;
        }
        const kit = document.querySelector<HTMLButtonElement>('[data-gear="kit"]');
        if (kit) {
            kit.hidden = !defending;
            kit.classList.toggle("have", a.kit ?? false);
            kit.disabled = !(a.kit ?? false) && rules.kitPrice > money;
        }
    }

    kill(
        killer: string,
        killerColor: string,
        victim: string,
        victimColor: string,
        weapon: WeaponId | "bomb",
        headshot: boolean,
        mine: boolean
    ) {
        const row = document.createElement("div");
        row.className = `kill glass${mine ? " mine" : ""}`;
        row.innerHTML = `<span style="color:${killerColor}">${esc(killer)}</span><small>${weaponText[weapon]}${headshot ? " · 爆头" : ""}</small><span style="color:${victimColor}">${esc(victim)}</span>`;
        this.feed.prepend(row);
        while (this.feed.children.length > 5) this.feed.lastElementChild?.remove();
        window.setTimeout(() => row.classList.add("out"), 6000);
        window.setTimeout(() => row.remove(), 6700);
    }

    clearFeed() {
        this.feed.innerHTML = "";
    }

    banner(title: string, sub: string, color = "var(--ink)", ms = 2600) {
        $("bannerTitle").textContent = title;
        $("bannerTitle").style.color = color;
        $("bannerSub").textContent = sub;
        const banner = $("banner");
        banner.classList.add("on");
        window.clearTimeout(this.bannerTimer);
        this.bannerTimer = window.setTimeout(() => banner.classList.remove("on"), ms);
    }

    /** 离开对局：停掉还没到点的提示。 */
    dispose() {
        window.clearTimeout(this.bannerTimer);
        window.clearTimeout(this.toastTimer);
    }

    toast(text: string, ms = 1800) {
        const t = $("toast");
        t.textContent = text;
        t.classList.remove("act");
        t.classList.add("on");
        window.clearTimeout(this.toastTimer);
        this.toastTimer = window.setTimeout(() => t.classList.remove("on"), ms);
    }

    /** 带按钮的提示（画面卡的时候问要不要换省电画质）。 */
    ask(text: string, button: string, onClick: () => void) {
        const t = $("toast");
        t.innerHTML = `<span>${esc(text)}</span>`;
        const b = document.createElement("button");
        b.className = "btn";
        b.textContent = button;
        b.addEventListener("click", () => {
            onClick();
            t.classList.remove("on", "act");
        });
        t.append(b);
        t.classList.add("on", "act");
        window.clearTimeout(this.toastTimer);
        this.toastTimer = window.setTimeout(() => t.classList.remove("on", "act"), 9000);
    }

    camera(text: string) {
        const c = $("cam");
        if (text) c.innerHTML = text;
        c.classList.toggle("on", text !== "");
    }

    hit(strength: number) {
        const el = $("hit");
        el.style.transition = "none";
        el.style.opacity = String(Math.min(1, 0.35 + strength));
        void el.offsetWidth;
        el.style.transition = "opacity .7s ease-out";
        el.style.opacity = "0";
    }

    /** 头顶的名字：只给本方。positions 里是屏幕坐标，null 表示这一帧不显示。 */
    tagsUpdate(
        list: {
            id: string;
            name: string;
            x: number;
            y: number;
            color: string;
            me: boolean;
            note: string;
            said: string;
        }[]
    ) {
        const seen = new Set<string>();
        for (const t of list) {
            seen.add(t.id);
            let el = this.tags.get(t.id);
            if (!el) {
                el = document.createElement("div");
                el.className = `tag${t.me ? " me" : ""}`;
                this.labels.append(el);
                this.tags.set(t.id, el);
            }
            const html = `${t.said ? `<span class="said">${esc(t.said)}</span>` : ""}${esc(t.name)}${t.note ? `<i>${esc(t.note)}</i>` : ""}`;
            if (el.dataset.html !== html) {
                el.innerHTML = html;
                el.dataset.html = html;
            }
            el.style.color = t.color;
            el.style.transform = `translate(${t.x.toFixed(1)}px, ${t.y.toFixed(1)}px) translate(-50%, -100%)`;
        }
        for (const [id, el] of this.tags) {
            if (!seen.has(id)) {
                el.remove();
                this.tags.delete(id);
            }
        }
    }
}
