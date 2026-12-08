import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import { Db } from "../server/db.ts";
import { Lobby } from "../server/lobby.ts";
import { handleApi } from "../server/api.ts";
import type { ServerMsg } from "../shared/protocol.ts";

async function startServer() {
  const db = new Db(":memory:");
  const lobby = new Lobby(db);
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    void handleApi(req, res, url.pathname, { db, userChanged: (id) => lobby.userChanged(id) });
  });
  const wss = new WebSocketServer({ server, path: "/ws" });
  wss.on("connection", (ws) => lobby.connect(ws));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const close = () => {
    for (const r of lobby.rooms.values()) r.dispose();
    wss.close();
    server.close();
    db.close();
  };
  return { db, lobby, base, api, close };
}

test("账号：注册、登录、改资料、管理员设置", async () => {
  const s = await startServer();
  try {
    const a = await s.api("POST", "/api/register", { username: "阿明", password: "123456" });
    assert.equal(a.status, 200);
    assert.equal(a.body.user.isAdmin, true, "第一个注册的人是管理员");
    assert.equal(a.body.user.loadout.length, 4);
    const b = await s.api("POST", "/api/register", { username: "xiaohong", password: "abcdef" });
    assert.equal(b.body.user.isAdmin, false);
    assert.equal((await s.api("POST", "/api/register", { username: "阿明", password: "123456" })).status, 409);
    assert.equal((await s.api("POST", "/api/register", { username: "x", password: "123456" })).status, 400);
    assert.equal((await s.api("POST", "/api/login", { username: "阿明", password: "wrong!" })).status, 401);
    const login = await s.api("POST", "/api/login", { username: "阿明", password: "123456" });
    assert.equal(login.status, 200);
    const token = login.body.token as string;
    assert.equal((await s.api("GET", "/api/me", undefined, token)).body.user.username, "阿明");
    assert.equal((await s.api("GET", "/api/me")).status, 401);
    // 改资料
    assert.equal((await s.api("PATCH", "/api/me", { loadout: ["charge", "charge", "kite", "hold"] }, token)).status, 400);
    const ok = await s.api("PATCH", "/api/me", { loadout: ["kite", "ambush", "flank", "zone"], color: 3, personality: "sneaky" }, token);
    assert.deepEqual(ok.body.user.loadout, ["kite", "ambush", "flank", "zone"]);
    assert.equal(ok.body.user.personality, "sneaky");
    assert.equal((await s.api("PATCH", "/api/me", { face: "star" }, token)).status, 400, "没解锁的脸不能用");
    // 管理员设置：Key 读出来是打码的，原样存回去不会被覆盖
    assert.equal((await s.api("GET", "/api/admin/settings", undefined, b.body.token)).status, 403);
    const put = await s.api("PUT", "/api/admin/settings", { llm: { apiKey: "sk-1234567890abcdef", model: "deepseek-v4-flash" } }, token);
    assert.equal(put.body.hasKey, true);
    assert.ok(!String(put.body.llm.apiKey).includes("1234567890"));
    await s.api("PUT", "/api/admin/settings", { llm: { apiKey: put.body.llm.apiKey, thinkInterval: 8 } }, token);
    assert.equal(s.db.llmSettings().apiKey, "sk-1234567890abcdef");
    assert.equal(s.db.llmSettings().thinkInterval, 8);
    // 改密码后旧令牌失效
    const pw = await s.api("POST", "/api/me/password", { old: "123456", new: "654321" }, token);
    assert.equal(pw.status, 200);
    assert.equal((await s.api("GET", "/api/me", undefined, token)).status, 401);
    assert.equal((await s.api("GET", "/api/me", undefined, pw.body.token)).status, 200);
  } finally {
    s.close();
  }
});

test("大厅：建房、加 Bot、开局、收到画面、打完记战绩", async () => {
  const s = await startServer();
  const ws = new WebSocket(s.base.replace("http", "ws") + "/ws");
  const opened = new Promise((r) => ws.once("open", r));
  try {
    const reg = await s.api("POST", "/api/register", { username: "房主", password: "123456" });
    const msgs: ServerMsg[] = [];
    const waitFor = (pred: (m: ServerMsg) => boolean, ms = 5000) =>
      new Promise<ServerMsg>((resolve, reject) => {
        const found = msgs.find(pred);
        if (found) return resolve(found);
        const timer = setTimeout(() => reject(new Error("等消息超时")), ms);
        ws.on("message", function on(raw) {
          const m = JSON.parse(String(raw)) as ServerMsg;
          if (pred(m)) {
            clearTimeout(timer);
            ws.off("message", on);
            resolve(m);
          }
        });
      });
    ws.on("message", (raw) => msgs.push(JSON.parse(String(raw))));
    await opened;
    ws.send(JSON.stringify({ t: "hello", token: reg.body.token }));
    await waitFor((m) => m.t === "welcome");
    ws.send(JSON.stringify({ t: "createRoom", name: "测试房", mode: "2v2" }));
    const room = (await waitFor((m) => m.t === "room" && !!m.room)) as Extract<ServerMsg, { t: "room" }>;
    assert.equal(room.room!.members.length, 1);
    assert.equal(room.room!.members[0].isHost, true);
    ws.send(JSON.stringify({ t: "roomSettings", settings: { regularTime: 60 } }));
    ws.send(JSON.stringify({ t: "start" }));
    const init = (await waitFor((m) => m.t === "init")) as Extract<ServerMsg, { t: "init" }>;
    assert.equal(init.init.roster.length, 4, "2v2 应该用 Bot 补满 4 人");
    assert.equal(init.init.you, "u1");
    await waitFor((m) => m.t === "snap");
    await waitFor((m) => m.t === "offer" && !!m.offer);
    ws.send(JSON.stringify({ t: "pick", index: 0 }));
    ws.send(JSON.stringify({ t: "tactic", id: "charge" }));
    await waitFor((m) => m.t === "snap" && m.snap.phase === "battle");
    // 快进：直接把对局时间拨到最后
    const r = [...s.lobby.rooms.values()][0];
    const g = r.game!;
    for (const p of g.players) if (p.team === 1) p.hp = 0;
    const end = (await waitFor((m) => m.t === "end")) as Extract<ServerMsg, { t: "end" }>;
    assert.equal(end.result.winnerTeam, 0);
    const me = end.result.standings.find((x) => x.id === "u1")!;
    assert.equal(me.place, 1);
    assert.ok(me.points >= 10);
    assert.ok(end.result.unlocked.u1?.includes("debut"));
    assert.ok(end.result.unlocked.u1?.includes("first_win"));
    const prof = await s.api("GET", "/api/me", undefined, reg.body.token);
    assert.equal(prof.body.user.stats.matches, 1);
    assert.equal(prof.body.user.stats.wins, 1);
    const lb = await s.api("GET", "/api/leaderboard", undefined, reg.body.token);
    assert.equal(lb.body.rows[0].username, "房主");
  } finally {
    ws.close();
    s.close();
  }
});
