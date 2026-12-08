import { ticketTtlSeconds, type PlayTicket } from "@pc/protocol";
import type { Redis } from "ioredis";
import type { UserRow } from "./accounts";
import { hashToken, newToken } from "./tokens";

/** 签发进入对局服务的一次性票据。对局服务不读账号库：api 用登录态换一张票据，match 凭票据认人。 */
export async function issueTicket(redis: Redis, user: UserRow): Promise<string> {
    const token = newToken();
    const ticket: PlayTicket = { userId: user.id, nickname: user.nickname, avatar: user.avatar };
    await redis.set(`ticket:${hashToken(token)}`, JSON.stringify(ticket), "EX", ticketTtlSeconds);
    return token;
}
