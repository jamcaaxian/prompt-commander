import type { ErrorCode } from "@pc/protocol";

/** 领域错误：只带错误码，由 HTTP 层映射成状态码。 */
export class AppError extends Error {
    readonly code: ErrorCode;
    readonly detail: string | undefined;
    readonly retryAfter: number | undefined;

    constructor(code: ErrorCode, detail?: string, retryAfter?: number) {
        super(code);
        this.code = code;
        this.detail = detail;
        this.retryAfter = retryAfter;
    }
}

export const statusOf: Record<ErrorCode, 400 | 401 | 403 | 404 | 409 | 429 | 500 | 502> = {
    bad_request: 400,
    unauthorized: 401,
    invalid_credentials: 401,
    forbidden: 403,
    account_banned: 403,
    registration_closed: 403,
    setup_token_invalid: 403,
    not_found: 404,
    email_taken: 409,
    nickname_taken: 409,
    setup_not_needed: 409,
    last_admin: 409,
    rate_limited: 429,
    token_invalid: 400,
    email_unverified: 403,
    member_only: 403,
    plan_unavailable: 409,
    channel_disabled: 409,
    channel_conflict: 409,
    order_not_pending: 409,
    order_not_paid: 409,
    smtp_not_configured: 409,
    payment_failed: 502,
    smtp_failed: 502,
    internal: 500
};

/** PostgreSQL 唯一约束冲突时返回约束名，其他错误返回 null。 */
export function uniqueViolation(error: unknown): string | null {
    // drizzle 把 pg 的错误包在 cause 里
    const cause = error instanceof Error && error.cause !== undefined ? error.cause : error;
    if (typeof cause !== "object" || cause === null || !("code" in cause) || cause.code !== "23505") return null;
    return "constraint" in cause && typeof cause.constraint === "string" ? cause.constraint : "";
}
