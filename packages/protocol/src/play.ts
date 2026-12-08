import { z } from "zod";
import { avatarSchema } from "./account";

// 进入对局服务的一次性票据：api 签发，match 用一次就作废。
export const ticketTtlSeconds = 30;

export const playTicket = z.object({ userId: z.string(), nickname: z.string(), avatar: avatarSchema });
export type PlayTicket = z.infer<typeof playTicket>;

// 对局 WebSocket 的消息。第 1 步只有握手，后面的步骤在这里加。
export const serverMessage = z.discriminatedUnion("type", [
    z.object({ type: z.literal("welcome"), nickname: z.string(), server: z.string(), version: z.string() }),
    z.object({ type: z.literal("pong"), t: z.number() })
]);
export type ServerMessage = z.infer<typeof serverMessage>;

export const clientMessage = z.discriminatedUnion("type", [z.object({ type: z.literal("ping"), t: z.number() })]);
export type ClientMessage = z.infer<typeof clientMessage>;
