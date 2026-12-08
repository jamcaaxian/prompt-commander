import { hash, verify } from "@node-rs/argon2";

// @node-rs/argon2 默认就是 argon2id；参数用库的默认值（OWASP 推荐的下限之上）。
export const hashPassword = (password: string) => hash(password);

export async function verifyPassword(stored: string, password: string): Promise<boolean> {
    try {
        return await verify(stored, password);
    } catch {
        return false;
    }
}

// 用户不存在时也算一次哈希，响应时间不暴露邮箱是否注册过。
let dummy: Promise<string> | undefined;
export async function burnPasswordCheck(password: string) {
    dummy ??= hash("prompt-commander-timing-guard");
    await verifyPassword(await dummy, password);
}
