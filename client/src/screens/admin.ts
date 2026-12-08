// 管理员：配置所有房间共用的大模型（OpenAI 兼容接口）。

import type { AdminSettings, LlmSettings } from "../../../shared/protocol.ts";
import { api } from "../api.ts";
import { h, modal, toast } from "../dom.ts";

const PRESETS: { name: string; baseUrl: string; model: string; hint: string }[] = [
  { name: "DeepSeek 官方", baseUrl: "https://api.deepseek.com", model: "deepseek-v4-flash", hint: "Key 在 platform.deepseek.com 申请" },
  { name: "火山方舟", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", model: "deepseek-v4-1-flash-261017", hint: "Key 和模型名在方舟控制台的「在线推理」里" },
];

export async function openAdmin(): Promise<void> {
  let s: AdminSettings;
  try {
    s = await api<AdminSettings>("GET", "/api/admin/settings");
  } catch (e) {
    toast((e as Error).message, "error");
    return;
  }
  const base = h("input", { class: "input", value: s.llm.baseUrl, placeholder: "https://api.deepseek.com" });
  const key = h("input", { class: "input", value: s.llm.apiKey, placeholder: s.hasKey ? "已保存（不改就留着）" : "sk-…", autocomplete: "off" });
  const model = h("input", { class: "input", value: s.llm.model, placeholder: "deepseek-v4-flash" });
  const noThink = h("input", { type: "checkbox", checked: s.llm.disableThinking });
  const interval = h("input", { class: "input short", type: "number", min: 2, max: 60, value: s.llm.thinkInterval });
  const cap = h("input", { class: "input short", type: "number", min: 0, max: 10000, value: s.llm.maxCallsPerMatch });
  const status = h("div", { class: "muted small" });
  const presets = h(
    "div",
    { class: "row wrap" },
    ...PRESETS.map((p) =>
      h(
        "button",
        {
          class: "btn",
          type: "button",
          onclick: () => {
            base.value = p.baseUrl;
            model.value = p.model;
            status.textContent = p.hint;
          },
        },
        p.name,
      ),
    ),
  );
  const collect = (): Partial<LlmSettings> => ({
    baseUrl: base.value.trim(),
    apiKey: key.value.trim(),
    model: model.value.trim(),
    disableThinking: noThink.checked,
    thinkInterval: Number(interval.value),
    maxCallsPerMatch: Number(cap.value),
  });
  const save = async () => {
    const r = await api<AdminSettings>("PUT", "/api/admin/settings", { llm: collect() });
    key.value = r.llm.apiKey;
    return r;
  };
  const form = h(
    "form",
    { class: "admin-form" },
    h("p", { class: "muted small" }, "这里配置的模型给所有房间的所有玩家共用。没配好时，智能体只按战术按钮和关键词行动，Bot 不受影响。Key 只存在服务器上，不会发到别人的浏览器。"),
    h("label", { class: "field" }, h("span", {}, "常用"), presets),
    h("label", { class: "field" }, h("span", {}, "接口地址"), base),
    h("label", { class: "field" }, h("span", {}, "API Key"), key),
    h("label", { class: "field" }, h("span", {}, "模型"), model),
    h("label", { class: "field check" }, noThink, h("span", {}, "关掉深度思考（推荐：反应快很多）")),
    h("label", { class: "field" }, h("span", {}, "思考间隔"), h("span", { class: "row" }, interval, h("span", { class: "muted small" }, "秒；玩家说话时会立刻思考"))),
    h("label", { class: "field" }, h("span", {}, "每人每局上限"), h("span", { class: "row" }, cap, h("span", { class: "muted small" }, "次调用；0 = 不限"))),
    status,
    h(
      "div",
      { class: "row end" },
      h(
        "button",
        {
          class: "btn",
          type: "button",
          onclick: async () => {
            status.textContent = "保存并测试中…";
            try {
              await save();
              const t = await api<{ ok: boolean; ms: number; reply?: string; error?: string }>("POST", "/api/admin/test-llm");
              status.textContent = t.ok ? `✅ 能用！${t.ms} 毫秒，模型回答：${t.reply}` : `❌ 不行：${t.error}`;
            } catch (e) {
              status.textContent = `❌ ${(e as Error).message}`;
            }
          },
        },
        "保存并测试",
      ),
      h("button", { class: "btn primary", type: "submit" }, "保存"),
    ),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await save();
      toast("已保存，马上生效", "good");
    } catch (e2) {
      toast((e2 as Error).message, "error");
    }
  });
  modal("模型设置（管理员）", form);
}
