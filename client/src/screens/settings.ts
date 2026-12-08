// 声音设置。

import { h, modal } from "../dom.ts";
import { sound } from "../audio.ts";

export function openSettings(): void {
  const p = sound.prefs;
  const toggle = (label: string, key: "sfx" | "bgm") => {
    const box = h("input", { type: "checkbox", checked: p[key] });
    box.addEventListener("change", () => {
      p[key] = box.checked;
      sound.save();
    });
    return h("label", { class: "switch-row" }, h("span", {}, label), box);
  };
  const vol = h("input", { type: "range", min: 0, max: 1, step: 0.05, value: p.volume });
  vol.addEventListener("input", () => {
    p.volume = Number(vol.value);
    sound.save();
  });
  modal(
    "声音",
    h("div", { class: "settings" }, toggle("音效", "sfx"), toggle("背景音乐", "bgm"), h("label", { class: "switch-row" }, h("span", {}, "音量"), vol)),
  );
}
