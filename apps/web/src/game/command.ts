// 指挥栏：战术按钮（按攻守和阶段换，数字键 1 到 5）和打字框（Enter 开始输入，再按 Enter 发出，Esc 取消）。
import type { Phase, PlanView, Side, TacticId } from "@pc/protocol";

const $ = (id: string): HTMLElement => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`页面上缺少 #${id}`);
    return el;
};
const input = (id: string): HTMLInputElement => {
    const el = $(id);
    if (!(el instanceof HTMLInputElement)) throw new Error(`#${id} 不是输入框`);
    return el;
};

const tacticText: Record<TacticId, string> = {
    "go-a": "去 A",
    "go-b": "去 B",
    "follow": "跟队友",
    "hold": "架枪",
    "plant": "下包",
    "guard": "守包",
    "hold-a": "守 A",
    "hold-b": "守 B",
    "retake": "回防",
    "defuse": "拆包"
};

/** 这一刻能用的战术按钮：进攻方下包前后、防守方下包前后各一套。 */
function tacticsFor(side: Side, planted: boolean): TacticId[] {
    if (side === "attack") return planted ? ["guard", "follow", "hold"] : ["go-a", "go-b", "follow", "hold", "plant"];
    return planted ? ["defuse", "retake", "hold"] : ["hold-a", "hold-b", "retake", "hold", "defuse"];
}

export type CommandState = { side: Side; phase: Phase; alive: boolean; bomb: boolean; thinking: boolean };

export type CommandActions = { tactic: (id: TacticId) => void; say: (text: string) => void };

/** 计划显示成一行：做完的不显示，正在做的加粗，后面的淡一点；连着一样的只留一个，最多显示 3 步。 */
export function planHtml(plan: PlanView, esc: (s: string) => string): string {
    const rest = plan.steps.slice(plan.index).filter((s, i, all) => i === 0 || s !== all[i - 1]);
    const shown = rest
        .slice(0, 3)
        .map((s, i) => (i === 0 ? `<b>${esc(s)}</b>` : `<span class="next">${esc(s)}</span>`))
        .join('<span class="next"> → </span>');
    return rest.length > 3 ? `${shown}<span class="next"> → …</span>` : shown;
}

export class CommandBar {
    private readonly tactics = $("tactics");
    private readonly field = input("sayInput");
    private readonly state = $("sayState");
    private readonly actions: CommandActions;
    private shown: TacticId[] = [];
    private drawn = "";
    /** 不能打字时的原因（没有会员、今天次数用完）；null 表示能打 */
    private typingLock: string | null = null;
    private readonly off: (() => void)[] = [];

    constructor(actions: CommandActions) {
        this.actions = actions;
        const onClick = (e: MouseEvent) => {
            const b = e.target instanceof Element ? e.target.closest<HTMLButtonElement>("button[data-tactic]") : null;
            const id = this.shown.find(t => t === b?.dataset.tactic);
            if (id && b && !b.disabled) actions.tactic(id);
        };
        this.tactics.addEventListener("click", onClick);
        this.off.push(() => this.tactics.removeEventListener("click", onClick));
        const form = $("sayForm");
        const onSubmit = (e: SubmitEvent) => {
            e.preventDefault();
            const text = this.field.value.trim();
            if (text) actions.say(text);
            this.field.value = "";
            this.field.blur();
        };
        const onFieldKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                this.field.value = "";
                this.field.blur();
            }
            // 打字时别把按键交给镜头和快捷键
            e.stopPropagation();
        };
        form.addEventListener("submit", onSubmit);
        this.field.addEventListener("keydown", onFieldKey);
        this.off.push(() => {
            form.removeEventListener("submit", onSubmit);
            this.field.removeEventListener("keydown", onFieldKey);
        });
    }

    /** 快捷键：Enter 开始打字，1 到 5 按战术按钮。处理了返回 true。 */
    handleKey(e: KeyboardEvent): boolean {
        if (e.key === "Enter") {
            e.preventDefault();
            this.field.focus();
            return true;
        }
        const n = Number(e.key);
        if (Number.isInteger(n) && n >= 1 && n <= this.shown.length && !e.altKey && !e.ctrlKey && !e.metaKey) {
            const id = this.shown[n - 1];
            const b = this.tactics.querySelector<HTMLButtonElement>(`button[data-tactic="${id}"]`);
            if (id && b && !b.disabled) {
                b.classList.add("hit");
                window.setTimeout(() => b.classList.remove("hit"), 160);
                this.actions.tactic(id);
            }
            return true;
        }
        return false;
    }

    /** 每秒几次：按局面换按钮、灰掉用不了的、显示在想。 */
    update(s: CommandState) {
        const planted = s.phase === "planted";
        const list = tacticsFor(s.side, planted);
        const disabled = (id: TacticId) =>
            !s.alive
            || s.phase === "over"
            || s.phase === "done"
            || (id === "plant" && !s.bomb)
            || (id === "defuse" && !planted);
        const key = `${list.join()}|${list.map(disabled).join()}`;
        if (key !== this.drawn) {
            this.drawn = key;
            this.shown = list;
            this.tactics.innerHTML = list
                .map(
                    (id, i) =>
                        `<button type="button" class="btn tac" data-tactic="${id}"${disabled(id) ? " disabled" : ""}><kbd>${i + 1}</kbd>${tacticText[id]}</button>`
                )
                .join("");
        }
        this.field.disabled = !s.alive || this.typingLock !== null;
        this.field.placeholder =
            !s.alive ? "队员已阵亡，下回合恢复指挥" : (
                (this.typingLock ?? "按 Enter 输入指令，例如：从 A小道静步摸过去下包")
            );
        this.state.classList.toggle("on", s.thinking);
    }

    /** 锁住打字框并写上原因；战术按钮、点地面和画路线不受影响。 */
    lockTyping(reason: string) {
        this.typingLock = reason;
        this.field.blur();
    }

    dispose() {
        for (const fn of this.off) fn();
    }
}
