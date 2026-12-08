// 平台大模型：OpenAI 兼容的 Chat Completions 接口（DeepSeek 官方、火山方舟等）。
// Key 由管理员配置，只在服务端使用，不会发给浏览器，也不会打印到日志。

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  disableThinking: boolean;
}

export interface LLMResult {
  text: string;
  tokensIn: number;
  tokensOut: number;
}

export async function callLLM(cfg: LlmConfig, system: string, user: string, maxTokens: number, signal?: AbortSignal): Promise<LLMResult> {
  const timeout = AbortSignal.timeout(20_000);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const base = cfg.baseUrl.trim().replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    signal: sig,
    headers: {
      "content-type": "application/json",
      ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: cfg.model,
      max_tokens: maxTokens,
      temperature: 0.8,
      stream: false,
      ...(cfg.disableThinking ? { thinking: { type: "disabled" } } : {}),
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
    throw new Error(`模型接口返回 ${res.status}：${(msg ?? "未知错误").slice(0, 200)}`);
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
  throw new Error("JSON 不完整（可能被截断了）");
}
