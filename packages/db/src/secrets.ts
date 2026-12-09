import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// AES-256-GCM。密文格式：v1:<base64(iv 12 字节 | tag 16 字节 | 密文)>，带版本前缀，以后换算法时能区分新旧。
export class Secrets {
    readonly #key: Buffer;

    constructor(base64Key: string) {
        this.#key = Buffer.from(base64Key, "base64");
        if (this.#key.length !== 32) throw new Error("密钥必须是 32 字节");
    }

    encrypt(plain: string): string {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
        const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
        return `v1:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")}`;
    }

    decrypt(sealed: string): string {
        if (!sealed.startsWith("v1:")) throw new Error("不认识的密文格式");
        const raw = Buffer.from(sealed.slice(3), "base64");
        const decipher = createDecipheriv("aes-256-gcm", this.#key, raw.subarray(0, 12));
        decipher.setAuthTag(raw.subarray(12, 28));
        try {
            return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
        } catch (error) {
            throw new Error("密文解不开：被改过，或者主密钥换了", { cause: error });
        }
    }
}
