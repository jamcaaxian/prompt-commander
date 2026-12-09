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
    token_invalid: "链接无效或已过期，请重新获取",
    email_unverified: "请先验证邮箱",
    member_only: "这项只有会员能用",
    plan_unavailable: "这个价格已下架，请刷新后重选",
    channel_disabled: "这种付款方式暂未开通",
    channel_conflict: "会员期内只能用原来的付款方式续费",
    order_not_pending: "订单已经不是待付款状态",
    order_not_paid: "订单未付款，无法记录退款",
    payment_failed: "付款渠道暂时无法响应，请稍后再试",
    smtp_not_configured: "尚未配置发信",
    smtp_failed: "邮件发送失败，请检查发信设置",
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
    unknown_place: "队员不知道那是哪里，请换一个地名",
    membership_required: "开通会员后可以打字指挥",
    quota_exhausted: "今天的打字指挥次数已用完，明天 0 点恢复"
};

/** 对局服务发来的错误码转成给人看的一句话。 */
export const playErrorText = (code: PlayErrorCode): string => playText[code];
