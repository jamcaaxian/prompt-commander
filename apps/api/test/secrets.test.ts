import { describe, expect, it } from "vitest";
import { Secrets } from "../src/secrets";

const key = (n: number) => Buffer.alloc(32, n).toString("base64");

describe("密钥加密", () => {
    it("能解开自己加密的内容，同一明文每次密文不同", () => {
        const s = new Secrets(key(1));
        const a = s.encrypt("sk-live-123");
        expect(a).toMatch(/^v1:/);
        expect(a).not.toBe(s.encrypt("sk-live-123"));
        expect(s.decrypt(a)).toBe("sk-live-123");
    });

    it("改过的密文和换了的主密钥都解不开", () => {
        const sealed = new Secrets(key(1)).encrypt("secret");
        const raw = Buffer.from(sealed.slice(3), "base64");
        raw[raw.length - 1]! ^= 1;
        expect(() => new Secrets(key(1)).decrypt(`v1:${raw.toString("base64")}`)).toThrow("密文解不开");
        expect(() => new Secrets(key(2)).decrypt(sealed)).toThrow("密文解不开");
    });
});
