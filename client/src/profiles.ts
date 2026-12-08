// 「模型 Key」设置：BYOK。Key 保存在你自己浏览器的 localStorage 里，开局时发给房主的服务器去调用模型。

import type { ModelProfile } from "../../shared/nodes.ts";
import { fill, h, modal } from "./dom.ts";
import { store } from "./store.ts";

const PRESETS: { label: string; p: Omit<ModelProfile, "apiKey"> }[] = [
  { label: "Anthropic Claude", p: { name: "Claude Haiku", provider: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-haiku-5-5" } },
  { label: "OpenAI", p: { name: "OpenAI", provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-5-mini" } },
  { label: "DeepSeek", p: { name: "DeepSeek", provider: "openai", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" } },
  { label: "本地 Ollama", p: { name: "Ollama", provider: "openai", baseUrl: "http://localhost:11434/v1", model: "qwen3:8b" } },
  { label: "其他 OpenAI 兼容", p: { name: "自定义", provider: "openai", baseUrl: "https://", model: "" } },
];

export function openProfiles(onSave: () => void): void {
  let profiles: ModelProfile[] = store.profiles().map((p) => ({ ...p }));
  const list = h("div");
  const render = () => {
    fill(list, 
      ...profiles.map((p, i) => {
        const field = (label: string, key: keyof ModelProfile, type = "text", placeholder = "") =>
          h("label", {}, label, h("input", {
            type, value: p[key], placeholder,
            oninput: (e: Event) => {
              (p as unknown as Record<string, string>)[key] = (e.target as HTMLInputElement).value;
            },
          }));
        return h("div", { class: "profile" },
          h("div", { class: "grid" },
            field("名字（在大脑节点里选这个）", "name"),
            h("label", {}, "接口类型", h("select", {
              onchange: (e: Event) => {
                p.provider = (e.target as HTMLSelectElement).value as ModelProfile["provider"];
              },
            },
              h("option", { value: "anthropic", selected: p.provider === "anthropic" }, "Anthropic Messages"),
              h("option", { value: "openai", selected: p.provider === "openai" }, "OpenAI 兼容 Chat Completions"),
            )),
            field("接口地址", "baseUrl", "text", "https://..."),
            field("模型", "model", "text", "例如 claude-haiku-5-5"),
            field("API Key", "apiKey", "password", "sk-..."),
            h("div", { class: "row", style: "align-items:flex-end" },
              h("button", { class: "btn warn small", onclick: () => { profiles.splice(i, 1); render(); } }, "删除"),
            ),
          ),
        );
      }),
    );
  };
  render();
  const close = modal(
    h("div", {},
      h("h2", {}, "模型 Key（BYOK）"),
      h("p", { class: "muted small" },
        "Key 只保存在你这台电脑的浏览器里。开局时会通过局域网发给房主电脑上的游戏服务器，由服务器替你调用模型（不会写进硬盘或日志）。只和信任的朋友一起玩。思考越频繁、越多大脑，花费越多；房主可以设置每局思考次数上限。",
      ),
      h("div", { class: "row" }, h("span", { class: "muted small" }, "添加："),
        ...PRESETS.map((pr) => h("button", { class: "btn small", onclick: () => {
          let name = pr.p.name;
          let k = 2;
          while (profiles.some((x) => x.name === name)) name = `${pr.p.name} ${k++}`;
          profiles.push({ ...pr.p, name, apiKey: "" });
          render();
        } }, pr.label))),
      h("div", { style: "margin-top:10px" }, list),
      h("div", { class: "row", style: "justify-content:flex-end" },
        h("button", { class: "btn", onclick: () => close() }, "取消"),
        h("button", { class: "btn primary", onclick: () => {
          profiles = profiles.filter((p) => p.name.trim());
          store.saveProfiles(profiles);
          close();
          onSave();
        } }, "保存"),
      ),
    ),
  );
}
