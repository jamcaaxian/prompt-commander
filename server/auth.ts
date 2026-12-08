// 密码和登录令牌：scrypt 加盐哈希，令牌是随机字符串。

import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export const SESSION_MAX_AGE = 90 * 24 * 3600 * 1000; // 90 天没用过就失效

export function hashPassword(password: string, salt = randomBytes(16).toString("hex")): { hash: string; salt: string } {
  const hash = scryptSync(password, salt, 32).toString("hex");
  return { hash, salt };
}

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  const a = Buffer.from(scryptSync(password, salt, 32).toString("hex"));
  const b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function newToken(): string {
  return randomBytes(24).toString("base64url");
}

/** 用户名：2–12 个字，中文、字母、数字、下划线 */
export function checkUsername(name: string): string | null {
  if (name.length < 2 || name.length > 12) return "用户名要 2–12 个字";
  if (!/^[\p{Script=Han}A-Za-z0-9_]+$/u.test(name)) return "用户名只能用中文、字母、数字和下划线";
  if (/^(bot|机器人)/i.test(name)) return "这个名字留给 Bot 用了，换一个吧";
  return null;
}

export function checkPassword(pw: string): string | null {
  if (pw.length < 6) return "密码至少 6 位";
  if (pw.length > 72) return "密码太长了";
  return null;
}
