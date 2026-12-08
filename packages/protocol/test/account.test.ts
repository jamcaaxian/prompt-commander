import { describe, expect, it } from "vitest";
import { emailSchema, nicknameSchema } from "../src";

describe("账号字段", () => {
    it("邮箱去空格并转小写", () => {
        expect(emailSchema.parse("  Foo@Example.COM ")).toBe("foo@example.com");
    });

    it("昵称允许中英文数字下划线连字符，长度 2–16", () => {
        for (const ok of ["老六", "Rook_7", "a-b", "指挥官一号"])
            expect(nicknameSchema.safeParse(ok).success).toBe(true);
        for (const bad of ["a", "有 空格", "x".repeat(17), "<script>"])
            expect(nicknameSchema.safeParse(bad).success).toBe(false);
    });
});
