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
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

let toastTimer = 0;
export function toast(msg: string, ms = 4000): void {
  document.querySelector(".toast")?.remove();
  const t = h("div", { class: "toast" }, msg);
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.remove(), ms);
}

export function modal(content: HTMLElement, onClose?: () => void): () => void {
  const bg = h("div", { class: "modal-bg" });
  const box = h("div", { class: "modal px" }, content);
  bg.append(box);
  const close = () => {
    bg.remove();
    onClose?.();
  };
  bg.addEventListener("mousedown", (e) => {
    if (e.target === bg) close();
  });
  document.body.append(bg);
  return close;
}

/** replaceChildren，但会忽略 null/false（条件渲染用） */
export function fill(el: Element, ...children: (Node | string | null | undefined | false)[]): void {
  el.replaceChildren(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
}
