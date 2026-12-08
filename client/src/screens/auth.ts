// 登录 / 注册。

import { api, setToken } from "../api.ts";
import { h, svg } from "../dom.ts";
import { faceSvg } from "../look.ts";
import type { UserSelf } from "../../../shared/protocol.ts";

export function renderAuth(root: HTMLElement, onDone: (u: UserSelf) => void): void {
  let mode: "login" | "register" = "login";
  const user = h("input", { class: "input", placeholder: "用户名", autocomplete: "username", maxlength: 12 });
  const pass = h("input", { class: "input", placeholder: "密码", type: "password", autocomplete: "current-password" });
  const pass2 = h("input", { class: "input", placeholder: "再输一次密码", type: "password", autocomplete: "new-password" });
  const err = h("div", { class: "form-error" });
  const submit = h("button", { class: "btn primary big", type: "submit" }, "登录");
  const switcher = h("button", { class: "link", type: "button" });
  const hint = h("div", { class: "muted small" });
  const form = h("form", { class: "auth-form" }, user, pass, pass2, err, submit, h("div", { class: "auth-switch" }, hint, switcher));

  const sync = () => {
    pass2.style.display = mode === "register" ? "" : "none";
    pass.setAttribute("autocomplete", mode === "register" ? "new-password" : "current-password");
    submit.textContent = mode === "login" ? "登录" : "注册并进入";
    hint.textContent = mode === "login" ? "还没有账号？" : "已经有账号了？";
    switcher.textContent = mode === "login" ? "注册一个" : "去登录";
    err.textContent = "";
  };
  switcher.addEventListener("click", () => {
    mode = mode === "login" ? "register" : "login";
    sync();
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    err.textContent = "";
    if (mode === "register" && pass.value !== pass2.value) {
      err.textContent = "两次输入的密码不一样";
      return;
    }
    submit.setAttribute("disabled", "");
    try {
      const r = await api<{ token: string; user: UserSelf }>("POST", mode === "login" ? "/api/login" : "/api/register", {
        username: user.value.trim(),
        password: pass.value,
      });
      setToken(r.token);
      onDone(r.user);
    } catch (e2) {
      err.textContent = (e2 as Error).message;
    } finally {
      submit.removeAttribute("disabled");
    }
  });
  sync();

  const crowd = h(
    "div",
    { class: "auth-crowd" },
    ...[
      ["happy", 0],
      ["round", 4],
      ["wink", 2],
      ["star", 5],
      ["dot", 3],
    ].map(([f, c], i) => h("span", { class: "bob", style: `animation-delay:${i * 0.18}s` }, svg(faceSvg(String(f), Number(c), 54)))),
  );
  root.append(
    h(
      "div",
      { class: "auth-wrap" },
      h(
        "div",
        { class: "auth-card card" },
        crowd,
        h("h1", { class: "logo" }, "Prompt Commander"),
        h("p", { class: "muted" }, "动动嘴，指挥你的小圆球打赢这一局"),
        form,
      ),
    ),
  );
  user.focus();
}
