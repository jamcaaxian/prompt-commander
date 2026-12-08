import { adminUserView, page, sessionList, ticketView, userView } from "@pc/protocol";
import { describe, expect, it } from "vitest";
import { issueSetupToken } from "../src/setup";
import { harness } from "./harness";

const h = harness();

describe("管理员初始化", () => {
    it("空库需要初始化，用日志里的令牌建出第一个管理员，之后不能再建", async () => {
        const c = h.client();
        expect((await c.get("/api/setup")).json).toEqual({ needed: true });

        const token = await issueSetupToken(h.db);
        const input = { email: "Boss@Example.com", password: "password-1", nickname: "指挥官" };
        expect((await c.post("/api/setup", { ...input, token: "wrong" })).json.error.code).toBe("setup_token_invalid");

        const done = await c.post("/api/setup", { ...input, token });
        expect(done.status).toBe(201);
        expect(done.json).toMatchObject({ email: "boss@example.com", role: "admin" });
        expect((await c.get("/api/me")).json.role).toBe("admin");

        expect((await c.get("/api/setup")).json).toEqual({ needed: false });
        const again = await h.client().post("/api/setup", { ...input, email: "x@example.com", nickname: "x2", token });
        expect(again.json.error.code).toBe("setup_not_needed");
        expect(await issueSetupToken(h.db)).toBeNull();
    });
});

describe("注册和登录", () => {
    it("注册后直接登录，查重邮箱和昵称（昵称不分大小写）", async () => {
        const c = h.client();
        const res = await c.post("/api/auth/register", {
            email: "a@example.com",
            password: "password-1",
            nickname: "Rook"
        });
        expect(res.status).toBe(201);
        expect(res.headers.get("set-cookie")).toMatch(
            /pc_session=.+; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax/
        );
        expect((await c.get("/api/me")).json).toMatchObject({
            email: "a@example.com",
            nickname: "Rook",
            role: "player"
        });

        const dupEmail = await h
            .client()
            .post("/api/auth/register", { email: "A@example.com", password: "password-1", nickname: "Nova" });
        expect(dupEmail.json.error.code).toBe("email_taken");
        const dupNick = await h
            .client()
            .post("/api/auth/register", { email: "b@example.com", password: "password-1", nickname: "rook" });
        expect(dupNick.json.error.code).toBe("nickname_taken");
    });

    it("格式不对的输入返回 bad_request", async () => {
        const res = await h.client().post("/api/auth/register", { email: "nope", password: "short", nickname: "x" });
        expect(res.status).toBe(400);
        expect(res.json.error.code).toBe("bad_request");
    });

    it("密码错误和账号不存在返回同一个错误；登出后登录态失效", async () => {
        await h.player(1);
        const c = h.client();
        expect(
            (await c.post("/api/auth/login", { email: "p1@example.com", password: "wrong-pass" })).json.error.code
        ).toBe("invalid_credentials");
        expect(
            (await c.post("/api/auth/login", { email: "nobody@example.com", password: "wrong-pass" })).json.error.code
        ).toBe("invalid_credentials");

        expect((await c.post("/api/auth/login", { email: "P1@example.com", password: "password-1" })).status).toBe(200);
        expect((await c.get("/api/me")).status).toBe(200);
        expect((await c.post("/api/auth/logout")).status).toBe(204);
        expect((await c.get("/api/me")).status).toBe(401);
    });

    it("同一邮箱连续登录失败 10 次后限流", async () => {
        await h.player(1);
        for (let i = 0; i < 10; i++)
            await h.client().post("/api/auth/login", { email: "p1@example.com", password: "wrong-pass" });
        const res = await h.client().post("/api/auth/login", { email: "p1@example.com", password: "password-1" });
        expect(res.status).toBe(429);
        expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    });

    it("后台关闭注册后不能注册", async () => {
        const admin = await h.admin();
        expect((await admin.put("/api/admin/site", { name: "内测服", icp: "", registrationOpen: false })).status).toBe(
            200
        );
        expect((await h.client().get("/api/site")).json).toEqual({ name: "内测服", icp: "", registrationOpen: false });
        const res = await h
            .client()
            .post("/api/auth/register", { email: "a@example.com", password: "password-1", nickname: "Rook" });
        expect(res.json.error.code).toBe("registration_closed");
    });

    it("跨站提交的表单被拒绝", async () => {
        const res = await h
            .client()
            .post("/api/auth/logout", undefined, {
                "origin": "https://evil.example",
                "content-type": "application/x-www-form-urlencoded"
            });
        expect(res.status).toBe(403);
    });
});

describe("会话", () => {
    it("列出自己的登录设备，可以踢掉其他设备，不能动别人的", async () => {
        const phone = await h.player(1);
        const laptop = h.client();
        await laptop.post("/api/auth/login", { email: "p1@example.com", password: "password-1" });

        const list = sessionList.parse((await laptop.get("/api/me/sessions")).json);
        expect(list).toHaveLength(2);
        expect(list.filter(s => s.current)).toHaveLength(1);

        const other = await h.player(2);
        const stranger = list.find(s => !s.current)!.id;
        expect((await other.delete(`/api/me/sessions/${stranger}`)).status).toBe(404);

        expect((await laptop.post("/api/me/sessions/revoke-others")).status).toBe(204);
        expect((await phone.get("/api/me")).status).toBe(401);
        expect((await laptop.get("/api/me/sessions")).json).toHaveLength(1);
    });

    it("可以改昵称和头像", async () => {
        const c = await h.player(1);
        const res = await c.patch("/api/me", { nickname: "老六", avatar: { face: "visor", color: "#8fd3ff" } });
        expect(res.json).toMatchObject({ nickname: "老六", avatar: { face: "visor", color: "#8fd3ff" } });
    });
});

describe("后台", () => {
    it("普通玩家进不了后台", async () => {
        const c = await h.player(1);
        expect((await c.get("/api/admin/users")).status).toBe(403);
        expect((await h.client().get("/api/admin/users")).status).toBe(401);
    });

    it("搜索用户、封禁后立即下线并不能再登录，留下审计记录", async () => {
        const admin = await h.admin();
        const victim = await h.player(1);
        await h.player(2);

        const found = page(adminUserView).parse((await admin.get("/api/admin/users?q=p1%40")).json);
        expect(found.total).toBe(1);
        const id = found.items[0]!.id;
        // 注册即登录，最近登录时间不是空的
        expect(found.items[0]!.lastLoginAt).not.toBeNull();

        expect((await admin.patch(`/api/admin/users/${id}`, { status: "banned" })).json.status).toBe("banned");
        expect((await victim.get("/api/me")).status).toBe(401);
        const relogin = await h.client().post("/api/auth/login", { email: "p1@example.com", password: "password-1" });
        expect(relogin.json.error.code).toBe("account_banned");

        const logs = (await admin.get("/api/admin/audit-logs")).json;
        expect(logs.items[0]).toMatchObject({ action: "user.update", target: id, actor: { nickname: "指挥官" } });
    });

    it("不能撤掉或封禁最后一个管理员", async () => {
        const admin = await h.admin();
        const self = userView.parse((await admin.get("/api/me")).json).id;
        expect((await admin.patch(`/api/admin/users/${self}`, { role: "player" })).json.error.code).toBe("last_admin");
        expect((await admin.patch(`/api/admin/users/${self}`, { status: "banned" })).json.error.code).toBe(
            "last_admin"
        );
    });
});

describe("对局票据", () => {
    it("登录后换一张 30 秒有效的票据", async () => {
        expect((await h.client().post("/api/play/ticket")).status).toBe(401);
        const c = await h.player(1);
        const { ticket } = ticketView.parse((await c.post("/api/play/ticket")).json);
        const { hashToken } = await import("../src/tokens");
        const key = `ticket:${hashToken(ticket)}`;
        expect(JSON.parse((await h.redis.get(key))!)).toMatchObject({ nickname: "玩家1" });
        expect(await h.redis.ttl(key)).toBeGreaterThan(25);
    });
});
