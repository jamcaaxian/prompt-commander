// BYOK 大模型调用：支持 Anthropic Messages API 和 OpenAI 兼容的 Chat Completions API。
// Key 只保存在服务端内存里，不会写盘，也不会打印到日志。

import type { ModelProfile } from "../../shared/nodes.ts";

export interface LLMResult {
  text: string;
  tokensIn: number;
  tokensOut: number;
}

export async function callLLM(
  profile: ModelProfile,
  system: string,
  user: string,
  maxTokens: number,
  signal?: AbortSignal,
): Promise<LLMResult> {
  const timeout = AbortSignal.timeout(30_000);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  if (profile.provider === "anthropic") {
    const base = (profile.baseUrl || "https://api.anthropic.com").replace(/\/+$/, "");
    const res = await fetch(`${base}/v1/messages`, {
      method: "POST",
      signal: sig,
      headers: {
        "content-type": "application/json",
        "x-api-key": profile.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: profile.model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content: user }],
      }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      content?: { type: string; text?: string }[];
      usage?: { input_tokens?: number; output_tokens?: number };
      error?: { message?: string };
    };
    if (!res.ok) throw new Error(`模型接口返回 ${res.status}：${body.error?.message ?? "未知错误"}`);
    const text = (body.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
    return { text, tokensIn: body.usage?.input_tokens ?? 0, tokensOut: body.usage?.output_tokens ?? 0 };
  }
  const base = (profile.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const isOpenAI = /api\.openai\.com/.test(base);
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    signal: sig,
    headers: {
      "content-type": "application/json",
      ...(profile.apiKey ? { authorization: `Bearer ${profile.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: profile.model,
      ...(isOpenAI ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    choices?: { message?: { content?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
    error?: { message?: string } | string;
  };
  if (!res.ok) {
    const msg = typeof body.error === "string" ? body.error : body.error?.message;
    throw new Error(`模型接口返回 ${res.status}：${msg ?? "未知错误"}`);
  }
  return {
    text: body.choices?.[0]?.message?.content ?? "",
    tokensIn: body.usage?.prompt_tokens ?? 0,
    tokensOut: body.usage?.completion_tokens ?? 0,
  };
}

/** 从模型输出里取出第一个完整的 JSON 对象（容忍 ```json 代码块和前后废话）。 */
export function extractJson(text: string): unknown {
  const cleaned = text.replace(/```(?:json)?/gi, "");
  const start = cleaned.indexOf("{");
  if (start < 0) throw new Error("输出里没有 JSON 对象");
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < cleaned.length; i++) {
    const c = cleaned[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return JSON.parse(cleaned.slice(start, i + 1));
    }
  }
  throw new Error("JSON 不完整（可能被截断了，试试调大最大输出 token）");
}
