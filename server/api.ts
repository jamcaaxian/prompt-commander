// HTTP 接口：注册、登录、个人资料、排行榜、管理员设置。全部是 JSON。

import type { IncomingMessage, ServerResponse } from "node:http";
import { AVATAR_COLORS, LOADOUT_SIZE } from "../shared/constants.ts";
import { ACHIEVEMENT_MAP, FACE_MAP } from "../shared/profile.ts";
import { isPersonalityId, isTacticId, type TacticId } from "../shared/tactics.ts";
import type { AdminSettings, LlmSettings } from "../shared/protocol.ts";
import { checkPassword, checkUsername, hashPassword, newToken, SESSION_MAX_AGE, verifyPassword } from "./auth.ts";
import type { Db, UserRow } from "./db.ts";
import { callLLM } from "./agent/llm.ts";

export interface ApiHost {
  db: Db;
  /** 资料变了：通知这个人的游戏连接 */
  userChanged(userId: number): void;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const failures = new Map<string, { n: number; until: number }>();

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64 * 1024) throw new HttpError(413, "请求太大了");
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "请求格式不对");
  }
}

export function tokenOf(req: IncomingMessage): string {
  const h = req.headers.authorization ?? "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
}

export function maskKey(key: string): string {
  if (!key) return "";
  return key.length <= 8 ? "••••" : `${key.slice(0, 3)}••••${key.slice(-4)}`;
}

function adminView(s: LlmSettings): AdminSettings {
  return { llm: { ...s, apiKey: maskKey(s.apiKey) }, hasKey: !!s.apiKey };
}

export async function handleApi(req: IncomingMessage, res: ServerResponse, path: string, host: ApiHost): Promise<void> {
  const { db } = host;
  const method = req.method ?? "GET";
  const ip = req.socket.remoteAddress ?? "";
  const auth = (): UserRow => {
    const u = db.sessionUser(tokenOf(req), SESSION_MAX_AGE);
    if (!u) throw new HttpError(401, "请先登录");
    return u;
  };
  const admin = (): UserRow => {
    const u = auth();
    if (!u.is_admin) throw new HttpError(403, "只有管理员可以改这个");
    return u;
  };
  try {
    if (method === "POST" && (path === "/api/register" || path === "/api/login")) {
      const f = failures.get(ip);
      if (f && f.n >= 10 && Date.now() < f.until) throw new HttpError(429, "试太多次了，过 5 分钟再来");
      const body = await readBody(req);
      const username = String(body.username ?? "").trim();
      const password = String(body.password ?? "");
      let user: UserRow | null;
      if (path === "/api/register") {
        const bad = checkUsername(username) ?? checkPassword(password);
        if (bad) throw new HttpError(400, bad);
        if (db.userByName(username)) throw new HttpError(409, "这个名字已经被注册了");
        const { hash, salt } = hashPassword(password);
        const first = db.userCount() === 0;
        user = db.createUser(username, hash, salt, Math.floor(Math.random() * AVATAR_COLORS.length), first);
      } else {
        user = db.userByName(username);
        if (!user || !verifyPassword(password, user.pass_hash, user.salt)) {
          const cur = failures.get(ip);
          failures.set(ip, { n: (cur && Date.now() < cur.until ? cur.n : 0) + 1, until: Date.now() + 5 * 60_000 });
          throw new HttpError(401, "用户名或密码不对");
        }
      }
      failures.delete(ip);
      const token = newToken();
      db.createSession(token, user.id);
      return json(res, 200, { token, user: db.selfUser(user) });
    }
    if (method === "POST" && path === "/api/logout") {
      db.deleteSession(tokenOf(req));
      return json(res, 200, { ok: true });
    }
    if (method === "GET" && path === "/api/me") return json(res, 200, { user: db.selfUser(auth()) });
    if (method === "PATCH" && path === "/api/me") {
      const u = auth();
      const body = await readBody(req);
      const have = new Set(db.achievementsOf(u.id));
      const patch: Parameters<Db["updateProfile"]>[1] = {};
      if (body.face !== undefined) {
        const f = FACE_MAP[String(body.face)];
        if (!f) throw new HttpError(400, "没有这张脸");
        if (f.unlock && !have.has(f.unlock)) throw new HttpError(400, `「${f.name}」要先解锁成就「${ACHIEVEMENT_MAP[f.unlock].name}」`);
        patch.face = f.id;
      }
      if (body.color !== undefined) {
        const c = Number(body.color);
        if (!Number.isInteger(c) || c < 0 || c >= AVATAR_COLORS.length) throw new HttpError(400, "没有这个颜色");
        patch.color = c;
      }
      if (body.title !== undefined) {
        const t = String(body.title);
        if (t && !have.has(t)) throw new HttpError(400, "还没有拿到这个称号");
        patch.title = t;
      }
      if (body.loadout !== undefined) {
        const l = Array.isArray(body.loadout) ? body.loadout.filter(isTacticId) : [];
        const uniq = [...new Set(l)] as TacticId[];
        if (uniq.length !== LOADOUT_SIZE) throw new HttpError(400, `要正好选 ${LOADOUT_SIZE} 个不同的战术`);
        patch.loadout = uniq;
      }
      if (body.personality !== undefined) {
        if (!isPersonalityId(body.personality)) throw new HttpError(400, "没有这种性格");
        patch.personality = body.personality;
      }
      db.updateProfile(u.id, patch);
      host.userChanged(u.id);
      return json(res, 200, { user: db.selfUser(db.userById(u.id)!) });
    }
    if (method === "POST" && path === "/api/me/password") {
      const u = auth();
      const body = await readBody(req);
      if (!verifyPassword(String(body.old ?? ""), u.pass_hash, u.salt)) throw new HttpError(400, "原密码不对");
      const pw = String(body.new ?? "");
      const bad = checkPassword(pw);
      if (bad) throw new HttpError(400, bad);
      const { hash, salt } = hashPassword(pw);
      db.setPassword(u.id, hash, salt);
      const token = newToken();
      db.createSession(token, u.id);
      return json(res, 200, { token });
    }
    if (method === "GET" && path.startsWith("/api/users/")) {
      auth();
      const name = decodeURIComponent(path.slice("/api/users/".length));
      const u = db.userByName(name);
      if (!u) throw new HttpError(404, "没有这个人");
      return json(res, 200, { user: db.publicUser(u), recent: db.recentMatches(u.id) });
    }
    if (method === "GET" && path === "/api/leaderboard") {
      auth();
      return json(res, 200, { rows: db.leaderboard() });
    }
    if (method === "GET" && path === "/api/admin/settings") {
      admin();
      return json(res, 200, adminView(db.llmSettings()));
    }
    if (method === "PUT" && path === "/api/admin/settings") {
      admin();
      const body = await readBody(req);
      const cur = db.llmSettings();
      const inp = (body.llm ?? {}) as Partial<LlmSettings>;
      const next: LlmSettings = { ...cur };
      if (inp.baseUrl !== undefined) {
        const b = String(inp.baseUrl).trim();
        if (b && !/^https?:\/\//.test(b)) throw new HttpError(400, "接口地址要以 http:// 或 https:// 开头");
        next.baseUrl = b;
      }
      if (inp.model !== undefined) next.model = String(inp.model).trim().slice(0, 100);
      // 打码后的 Key 原样发回来时不改；发空字符串表示清掉
      if (inp.apiKey !== undefined && !String(inp.apiKey).includes("••")) next.apiKey = String(inp.apiKey).trim();
      if (inp.disableThinking !== undefined) next.disableThinking = !!inp.disableThinking;
      if (inp.maxCallsPerMatch !== undefined) next.maxCallsPerMatch = Math.max(0, Math.min(10000, Math.round(Number(inp.maxCallsPerMatch) || 0)));
      if (inp.thinkInterval !== undefined) next.thinkInterval = Math.max(2, Math.min(60, Number(inp.thinkInterval) || 5));
      db.saveLlmSettings(next);
      return json(res, 200, adminView(next));
    }
    if (method === "POST" && path === "/api/admin/test-llm") {
      admin();
      const s = db.llmSettings();
      if (!s.baseUrl || !s.apiKey || !s.model) throw new HttpError(400, "先填好接口地址、Key 和模型");
      const t0 = Date.now();
      try {
        const r = await callLLM(s, "你是游戏里的角色。只输出一个 JSON 对象。", '用 {"say":"一句 10 字以内的开场白"} 回答。', 60);
        return json(res, 200, { ok: true, ms: Date.now() - t0, reply: r.text.slice(0, 200) });
      } catch (e) {
        return json(res, 200, { ok: false, ms: Date.now() - t0, error: (e as Error).message });
      }
    }
    throw new HttpError(404, "没有这个接口");
  } catch (e) {
    if (e instanceof HttpError) return json(res, e.status, { error: e.message });
    console.error(e);
    return json(res, 500, { error: "服务器出错了" });
  }
}
