// 数据库：用 Node 自带的 SQLite 存账号、登录会话、战绩、成就和管理员设置。
// 数据文件默认在项目的 data/ 目录（已被 git 忽略），可以用环境变量 DATA_DIR 改位置。

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_LOADOUT, isPersonalityId, isTacticId, type PersonalityId, type TacticId } from "../shared/tactics.ts";
import type { LeaderRow, LlmSettings, MatchSummary, UserPublic, UserSelf } from "../shared/protocol.ts";
import type { GameMode } from "../shared/constants.ts";

export interface UserRow {
  id: number;
  username: string;
  pass_hash: string;
  salt: string;
  face: string;
  color: number;
  title: string;
  is_admin: number;
  loadout: string;
  personality: string;
  created_at: number;
  matches: number;
  wins: number;
  kills: number;
  points: number;
  crates: number;
  streak: number;
}

export const DEFAULT_LLM: LlmSettings = {
  baseUrl: "https://api.deepseek.com",
  apiKey: "",
  model: "deepseek-v4-flash",
  disableThinking: true,
  maxCallsPerMatch: 0,
  thinkInterval: 5,
};

export class Db {
  db: DatabaseSync;

  constructor(file?: string) {
    let path = file;
    if (!path) {
      const dir = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(fileURLToPath(new URL("../data", import.meta.url)));
      mkdirSync(dir, { recursive: true });
      path = join(dir, "prompt-commander.db");
    }
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        pass_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        face TEXT NOT NULL DEFAULT 'round',
        color INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL DEFAULT '',
        is_admin INTEGER NOT NULL DEFAULT 0,
        loadout TEXT NOT NULL DEFAULT '[]',
        personality TEXT NOT NULL DEFAULT 'brute',
        created_at INTEGER NOT NULL,
        matches INTEGER NOT NULL DEFAULT 0,
        wins INTEGER NOT NULL DEFAULT 0,
        kills INTEGER NOT NULL DEFAULT 0,
        points INTEGER NOT NULL DEFAULT 0,
        crates INTEGER NOT NULL DEFAULT 0,
        streak INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS achievements (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      );
      CREATE TABLE IF NOT EXISTS matches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ended_at INTEGER NOT NULL,
        mode TEXT NOT NULL,
        map TEXT NOT NULL,
        players INTEGER NOT NULL,
        duration INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS match_players (
        match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        place INTEGER NOT NULL,
        kills INTEGER NOT NULL,
        damage INTEGER NOT NULL,
        points INTEGER NOT NULL,
        team INTEGER NOT NULL,
        PRIMARY KEY (match_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS match_players_user ON match_players(user_id);
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  // ---------------- 用户 ----------------

  userCount(): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n);
  }

  createUser(username: string, passHash: string, salt: string, color: number, isAdmin: boolean): UserRow {
    const r = this.db
      .prepare("INSERT INTO users (username, pass_hash, salt, color, is_admin, loadout, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(username, passHash, salt, color, isAdmin ? 1 : 0, JSON.stringify(DEFAULT_LOADOUT), Date.now());
    return this.userById(Number(r.lastInsertRowid))!;
  }

  userById(id: number): UserRow | null {
    return (this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined) ?? null;
  }

  userByName(name: string): UserRow | null {
    return (this.db.prepare("SELECT * FROM users WHERE username = ?").get(name) as UserRow | undefined) ?? null;
  }

  updateProfile(id: number, p: { face?: string; color?: number; title?: string; loadout?: TacticId[]; personality?: PersonalityId }): void {
    if (p.face !== undefined) this.db.prepare("UPDATE users SET face = ? WHERE id = ?").run(p.face, id);
    if (p.color !== undefined) this.db.prepare("UPDATE users SET color = ? WHERE id = ?").run(p.color, id);
    if (p.title !== undefined) this.db.prepare("UPDATE users SET title = ? WHERE id = ?").run(p.title, id);
    if (p.loadout !== undefined) this.db.prepare("UPDATE users SET loadout = ? WHERE id = ?").run(JSON.stringify(p.loadout), id);
    if (p.personality !== undefined) this.db.prepare("UPDATE users SET personality = ? WHERE id = ?").run(p.personality, id);
  }

  setPassword(id: number, passHash: string, salt: string): void {
    this.db.prepare("UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?").run(passHash, salt, id);
    this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
  }

  achievementsOf(id: number): string[] {
    return (this.db.prepare("SELECT id FROM achievements WHERE user_id = ? ORDER BY at").all(id) as { id: string }[]).map((r) => r.id);
  }

  grant(userId: number, ids: string[]): void {
    const st = this.db.prepare("INSERT OR IGNORE INTO achievements (user_id, id, at) VALUES (?, ?, ?)");
    for (const id of ids) st.run(userId, id, Date.now());
  }

  publicUser(u: UserRow): UserPublic {
    return {
      id: u.id, username: u.username, face: u.face, color: u.color, title: u.title, isAdmin: !!u.is_admin,
      stats: { matches: u.matches, wins: u.wins, kills: u.kills, points: u.points, crates: u.crates },
      achievements: this.achievementsOf(u.id),
    };
  }

  selfUser(u: UserRow): UserSelf {
    let loadout: TacticId[] = [];
    try {
      loadout = (JSON.parse(u.loadout) as unknown[]).filter(isTacticId);
    } catch {
      /* 用默认 */
    }
    if (loadout.length !== 4) loadout = [...DEFAULT_LOADOUT];
    return { ...this.publicUser(u), loadout, personality: isPersonalityId(u.personality) ? u.personality : "brute" };
  }

  // ---------------- 会话 ----------------

  createSession(token: string, userId: number): void {
    const now = Date.now();
    this.db.prepare("INSERT INTO sessions (token, user_id, created_at, last_seen) VALUES (?, ?, ?, ?)").run(token, userId, now, now);
  }

  sessionUser(token: string, maxAgeMs: number): UserRow | null {
    const row = this.db.prepare("SELECT user_id, last_seen FROM sessions WHERE token = ?").get(token) as { user_id: number; last_seen: number } | undefined;
    if (!row) return null;
    const now = Date.now();
    if (now - row.last_seen > maxAgeMs) {
      this.deleteSession(token);
      return null;
    }
    if (now - row.last_seen > 60_000) this.db.prepare("UPDATE sessions SET last_seen = ? WHERE token = ?").run(now, token);
    return this.userById(row.user_id);
  }

  deleteSession(token: string): void {
    this.db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
  }

  // ---------------- 战绩 ----------------

  recordMatch(m: { mode: GameMode; map: string; players: number; duration: number }, rows: { userId: number; place: number; kills: number; damage: number; points: number; team: number; crates: number }[]): number {
    this.db.exec("BEGIN");
    try {
      const r = this.db.prepare("INSERT INTO matches (ended_at, mode, map, players, duration) VALUES (?, ?, ?, ?, ?)").run(Date.now(), m.mode, m.map, m.players, Math.round(m.duration));
      const matchId = Number(r.lastInsertRowid);
      const ins = this.db.prepare("INSERT INTO match_players (match_id, user_id, place, kills, damage, points, team) VALUES (?, ?, ?, ?, ?, ?, ?)");
      const upd = this.db.prepare(
        "UPDATE users SET matches = matches + 1, wins = wins + ?, kills = kills + ?, points = points + ?, crates = crates + ?, streak = CASE WHEN ? THEN streak + 1 ELSE 0 END WHERE id = ?",
      );
      for (const row of rows) {
        ins.run(matchId, row.userId, row.place, row.kills, Math.round(row.damage), row.points, row.team);
        const won = row.place === 1 ? 1 : 0;
        upd.run(won, row.kills, row.points, row.crates, won, row.userId);
      }
      this.db.exec("COMMIT");
      return matchId;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  recentMatches(userId: number, limit = 10): MatchSummary[] {
    const rows = this.db
      .prepare(
        `SELECT m.id, m.ended_at, m.mode, m.map, m.players, mp.place, mp.kills, mp.points
         FROM match_players mp JOIN matches m ON m.id = mp.match_id
         WHERE mp.user_id = ? ORDER BY m.ended_at DESC LIMIT ?`,
      )
      .all(userId, limit) as { id: number; ended_at: number; mode: GameMode; map: string; players: number; place: number; kills: number; points: number }[];
    return rows.map((r) => ({ id: r.id, endedAt: r.ended_at, mode: r.mode, map: r.map, place: r.place, players: r.players, kills: r.kills, points: r.points }));
  }

  leaderboard(limit = 50): LeaderRow[] {
    const rows = this.db
      .prepare("SELECT username, face, color, title, points, wins, matches, kills FROM users WHERE matches > 0 ORDER BY points DESC, wins DESC, kills DESC, id LIMIT ?")
      .all(limit) as Omit<LeaderRow, "rank">[];
    return rows.map((r, i) => ({ rank: i + 1, ...r }));
  }

  // ---------------- 设置 ----------------

  llmSettings(): LlmSettings {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'llm'").get() as { value: string } | undefined;
    if (!row) return { ...DEFAULT_LLM };
    try {
      return { ...DEFAULT_LLM, ...(JSON.parse(row.value) as Partial<LlmSettings>) };
    } catch {
      return { ...DEFAULT_LLM };
    }
  }

  saveLlmSettings(s: LlmSettings): void {
    this.db.prepare("INSERT INTO settings (key, value) VALUES ('llm', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(s));
  }
}
