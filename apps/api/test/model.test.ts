import { modelCalls, readModelSettings, Secrets } from "@pc/db";
import { modelSettingsView, modelUsageView, userView } from "@pc/protocol";
import { describe, expect, it } from "vitest";
import { harness } from "./harness";

const h = harness();
const secrets = new Secrets(Buffer.alloc(32, 7).toString("base64"));
const settings = {
    provider: "ark",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    model: "deepseek-v4-1-flash-261017",
    disableThinking: true,
    inputPrice: 1,
    outputPrice: 4
} as const;

describe("后台的模型设置", () => {
    it("只有管理员能看能改；key 加密存库、永远不返回，留空不改，可以清除", async () => {
        const p = await h.player(1);
        expect((await p.get("/api/admin/model")).status).toBe(403);
        const admin = await h.admin();

        const empty = modelSettingsView.parse((await admin.get("/api/admin/model")).json);
        expect(empty).toMatchObject({ provider: "ark", hasKey: false, configured: false });

        const saved = await admin.put("/api/admin/model", { ...settings, apiKey: "sk-secret-123" });
        expect(saved.status).toBe(200);
        expect(JSON.stringify(saved.json)).not.toContain("sk-secret");
        expect(modelSettingsView.parse(saved.json)).toMatchObject({ ...settings, hasKey: true, configured: true });
        const stored = await readModelSettings(h.db);
        expect(stored?.apiKey).toMatch(/^v1:/);
        expect(secrets.decrypt(stored?.apiKey ?? "")).toBe("sk-secret-123");

        // 不带 key 只改价格：key 不变
        await admin.put("/api/admin/model", { ...settings, inputPrice: 2 });
        const again = await readModelSettings(h.db);
        expect(again?.inputPrice).toBe(2);
        expect(secrets.decrypt(again?.apiKey ?? "")).toBe("sk-secret-123");

        const cleared = modelSettingsView.parse((await admin.delete("/api/admin/model/key")).json);
        expect(cleared).toMatchObject({ hasKey: false, configured: false, inputPrice: 2 });
        expect((await readModelSettings(h.db))?.apiKey).toBeNull();

        const logs = (await admin.get("/api/admin/audit-logs")).json;
        expect(JSON.stringify(logs)).not.toContain("sk-secret");
        expect(logs.items.map((l: { action: string }) => l.action)).toEqual(
            expect.arrayContaining(["model.update", "model.clear-key"])
        );
    });

    it("用量：近 24 小时合计和按时间倒序的记录，带上玩家昵称，花费换算成元", async () => {
        const admin = await h.admin();
        const p = await h.player(2);
        const me = userView.parse((await p.get("/api/me")).json);
        const row = {
            room: "ABCD",
            model: "m",
            text: "去 A",
            inputTokens: 1000,
            outputTokens: 50,
            costMicros: 1200,
            latencyMs: 900
        };
        await h.db.insert(modelCalls).values([
            { ...row, userId: me.id, status: "ok" },
            {
                ...row,
                userId: null,
                status: "timeout",
                latencyMs: 6000,
                inputTokens: 0,
                outputTokens: 0,
                costMicros: 0
            },
            { ...row, userId: me.id, status: "ok", createdAt: new Date(Date.now() - 48 * 3600_000) }
        ]);
        const usage = modelUsageView.parse((await admin.get("/api/admin/model/usage?page=1&size=2")).json);
        expect(usage.total).toBe(3);
        expect(usage.items).toHaveLength(2);
        expect(usage.items[0]).toMatchObject({ status: "ok", nickname: "玩家2", cost: 0.0012 });
        expect(usage.last24h).toEqual({
            calls: 2,
            failed: 1,
            inputTokens: 1000,
            outputTokens: 50,
            cost: 0.0012,
            avgLatencyMs: 900
        });
    });
});
