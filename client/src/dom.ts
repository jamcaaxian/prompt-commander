// 极简 DOM 工具。

type Child = Node | string | number | null | undefined | false;
type Props = Record<string, unknown> & { class?: string; style?: string };

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k === "style") el.setAttribute("style", String(v));
    else if (k === "value") (el as unknown as { value: unknown }).value = v;
    else if (k === "checked") (el as unknown as { checked: boolean }).checked = !!v;
    else if (k === "html") el.innerHTML = String(v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

/** 把一段受信任的 SVG 字符串变成节点 */
export function svg(markup: string): Element {
  const t = document.createElement("template");
  t.innerHTML = markup.trim();
  return t.content.firstElementChild!;
}

let toastTimer = 0;
export function toast(msg: string, kind: "info" | "error" | "good" = "info", ms = 3500): void {
  document.querySelector(".toast")?.remove();
  const t = h("div", { class: `toast ${kind}` }, msg);
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.remove(), ms);
}

export function modal(title: string, content: HTMLElement, opts: { wide?: boolean; onClose?: () => void } = {}): () => void {
  const bg = h("div", { class: "modal-bg" });
  const close = () => {
    bg.remove();
    document.removeEventListener("keydown", onKey);
    opts.onClose?.();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  const box = h(
    "div",
    { class: `modal${opts.wide ? " wide" : ""}` },
    h("div", { class: "modal-head" }, h("h2", {}, title), h("button", { class: "icon-btn", title: "关闭", onclick: close }, "✕")),
    content,
  );
  bg.append(box);
  bg.addEventListener("mousedown", (e) => {
    if (e.target === bg) close();
  });
  document.addEventListener("keydown", onKey);
  document.body.append(bg);
  return close;
}

/** replaceChildren，但会忽略 null/false（条件渲染用） */
export function fill(el: Element, ...children: (Node | string | null | undefined | false)[]): void {
  el.replaceChildren(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
}

export function glyph(ch: string, color: string, cls = ""): HTMLElement {
  return h("span", { class: `glyph ${cls}`, style: `--g:${color}` }, ch);
}

export function fmtTime(t: number): string {
  const s = Math.max(0, Math.floor(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
