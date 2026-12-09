import type { ModelSettings } from "@pc/protocol";
import { z } from "zod";

/** 一个能用的模型：设置加上解开的 key。 */
export type ModelConfig = ModelSettings & { apiKey: string };

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

/** 一次调用的结果：拿到的文字和用掉的 token。失败时 kind 说明原因，token 能拿到多少记多少。 */
export type ChatResult =
    | { kind: "ok"; content: string; inputTokens: number; outputTokens: number }
    | { kind: "failed" | "timeout"; inputTokens: number; outputTokens: number; detail: string };

const completion = z.object({
    choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1),
    usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }).optional()
});

/**
 * 调 OpenAI 兼容的对话接口（火山方舟、DeepSeek 都是这一套）：要 JSON 输出、低温度；
 * 设置里关了深度思考就带上 thinking: disabled（不认这个参数的服务会忽略它）。
 */
export async function chat(config: ModelConfig, messages: ChatMessage[], timeoutMs: number): Promise<ChatResult> {
    const url = `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const body: Record<string, unknown> = {
        model: config.model,
        messages,
        temperature: 0.2,
        max_tokens: 300,
        response_format: { type: "json_object" },
        stream: false
    };
    if (config.disableThinking) body.thinking = { type: "disabled" };
    let res: Response;
    try {
        res = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json", "authorization": `Bearer ${config.apiKey}` },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs)
        });
    } catch (error) {
        const timeout = error instanceof Error && error.name === "TimeoutError";
        return { kind: timeout ? "timeout" : "failed", inputTokens: 0, outputTokens: 0, detail: String(error) };
    }
    const json: unknown = await res.json().catch(() => null);
    const parsed = completion.safeParse(json);
    const usage = parsed.success ? parsed.data.usage : undefined;
    const inputTokens = usage?.prompt_tokens ?? 0;
    const outputTokens = usage?.completion_tokens ?? 0;
    if (!res.ok || !parsed.success) {
        return { kind: "failed", inputTokens, outputTokens, detail: `HTTP ${res.status}` };
    }
    return { kind: "ok", content: parsed.data.choices[0]?.message.content ?? "", inputTokens, outputTokens };
}
