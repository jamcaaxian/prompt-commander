import type { z } from "zod";
import { apiError, type ClientErrorCode } from "./errors";

/** 接口返回错误时抛出，界面按 code 显示文案。连不上服务器时 status 为 0。 */
export class ApiFailure extends Error {
    readonly code: ClientErrorCode;
    readonly status: number;
    constructor(code: ClientErrorCode, status: number) {
        super(code);
        this.code = code;
        this.status = status;
    }
}

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

// 浏览器端调用 /api 的唯一入口：同源请求，登录态在 httpOnly Cookie 里，前端拿不到也不用管。
async function send(method: Method, path: string, body?: unknown): Promise<Response> {
    const init: RequestInit =
        body === undefined ?
            { method, credentials: "same-origin" }
        :   {
                method,
                credentials: "same-origin",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body)
            };
    let res: Response;
    try {
        res = await fetch(`/api${path}`, init);
    } catch {
        throw new ApiFailure("network", 0);
    }
    if (!res.ok) {
        const parsed = apiError.safeParse(await res.json().catch(() => null));
        throw new ApiFailure(parsed.success ? parsed.data.error.code : "internal", res.status);
    }
    return res;
}

/** 读接口，并按 schema 校验返回：服务端和前端对不上时在这里就报错，不带着错数据往下走。 */
export async function getJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    return schema.parse(await (await send("GET", path)).json());
}

/** 写接口并读返回。 */
export async function sendJson<T>(
    method: Exclude<Method, "GET">,
    path: string,
    body: unknown,
    schema: z.ZodType<T>
): Promise<T> {
    return schema.parse(await (await send(method, path, body)).json());
}

/** 只关心成功与否的写接口（204 或忽略返回体）。 */
export async function sendOnly(method: Exclude<Method, "GET">, path: string, body?: unknown): Promise<void> {
    await send(method, path, body);
}
