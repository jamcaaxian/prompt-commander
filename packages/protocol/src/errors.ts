import { z } from "zod";

// 接口只返回错误码，界面按码显示文案（apps/web 的 i18n 字典），服务端不拼用户看的句子。
export const errorCodes = [
    "bad_request",
    "unauthorized",
    "forbidden",
    "not_found",
    "rate_limited",
    "email_taken",
    "nickname_taken",
    "invalid_credentials",
    "account_banned",
    "registration_closed",
    "setup_not_needed",
    "setup_token_invalid",
    "last_admin",
    "token_invalid",
    "email_unverified",
    "member_only",
    "plan_unavailable",
    "channel_disabled",
    "channel_conflict",
    "order_not_pending",
    "order_not_paid",
    "payment_failed",
    "smtp_not_configured",
    "smtp_failed",
    "internal"
] as const;

export type ErrorCode = (typeof errorCodes)[number];

/** 前端多一种：请求根本没到服务器。 */
export type ClientErrorCode = ErrorCode | "network";

export const apiError = z.object({ error: z.object({ code: z.enum(errorCodes), detail: z.string().optional() }) });
export type ApiError = z.infer<typeof apiError>;
