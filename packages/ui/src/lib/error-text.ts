import { ApiFailure, type ClientErrorCode, type PlayErrorCode } from "@pc/protocol";

const text: Record<ClientErrorCode, string> = {
    bad_request: "填写的内容不符合要求",
    unauthorized: "请先登录",
    forbidden: "无权限",
    not_found: "找不到这项内容",
    rate_limited: "操作太频繁，请稍后再试",
    email_taken: "这个邮箱已经注册过了",
    nickname_taken: "这个昵称已经有人用了",
    invalid_credentials: "邮箱或密码不对",
    account_banned: "这个账号已被封禁",
    registration_closed: "暂时不开放注册",
    setup_not_needed: "管理员已经创建过了",
    setup_token_invalid: "设置链接无效或已过期，请重启服务后用日志里的新链接",
    last_admin: "至少要保留一个管理员",
    network: "连不上服务器，请检查网络后再试",
    internal: "服务出了点问题，请稍后再试"
};

/** 把任何错误转成给人看的一句话。 */
export function errorText(error: unknown): string {
    return error instanceof ApiFailure ? text[error.code] : text.internal;
}

const playText: Record<PlayErrorCode, string> = {
    rooms_full: "同时开着的对局太多了，请稍后再试",
    room_not_found: "房间号不存在，或者这一局已经结束",
    team_full: "这一队已经没有空位",
    unreachable: "无法到达该位置",
    model_not_configured: "尚未配置大模型，打字指令暂不可用，请用战术按钮或点地面指挥",
    model_failed: "队员没听清，请再说一次",
    too_fast: "指令太快了，请稍等片刻",
    unknown_place: "队员不知道那是哪里，请换一个地名"
};

/** 对局服务发来的错误码转成给人看的一句话。 */
export const playErrorText = (code: PlayErrorCode): string => playText[code];
