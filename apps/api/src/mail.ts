import { createTransport } from "nodemailer";
import type { SmtpConfig } from "./billing/config";

// 发信：后台配的 SMTP。邮件不多（验证邮箱、找回密码、会员到期提醒），每封现建连接，不留连接池。

export type Mail = { to: string; subject: string; text: string; html: string };
export type SendMail = (smtp: SmtpConfig, mail: Mail) => Promise<void>;

export const smtpSend: SendMail = async (smtp, mail) => {
    const transport = createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        requireTLS: !smtp.secure,
        auth: smtp.username ? { user: smtp.username, pass: smtp.password ?? "" } : undefined,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000
    });
    try {
        await transport.sendMail({ from: { name: smtp.fromName, address: smtp.fromAddress }, ...mail });
    } finally {
        transport.close();
    }
};

const escape = (s: string) =>
    s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** 一封只有几段话、最多一个按钮的邮件：纯文本和 HTML 各一份。 */
function letter(
    site: string,
    to: string,
    subject: string,
    lines: string[],
    action?: { label: string; url: string }
): Mail {
    const text = [...lines, ...(action ? ["", `${action.label}：${action.url}`] : []), "", `—— ${site}`].join("\n");
    const html = [
        `<div style="font:15px/1.7 -apple-system,'PingFang SC','Microsoft YaHei',sans-serif;color:#1d2430;max-width:520px">`,
        ...lines.map(l => `<p style="margin:0 0 12px">${escape(l)}</p>`),
        action ?
            `<p style="margin:20px 0"><a href="${escape(action.url)}" style="display:inline-block;padding:10px 20px;border-radius:999px;background:#1d2430;color:#fff;text-decoration:none">${escape(action.label)}</a></p><p style="margin:0 0 12px;color:#6b7686;font-size:13px">按钮打不开时，复制这个地址到浏览器：<br>${escape(action.url)}</p>`
        :   "",
        `<p style="margin:24px 0 0;color:#6b7686;font-size:13px">—— ${escape(site)}</p>`,
        `</div>`
    ].join("");
    return { to, subject, text, html };
}

export const verifyMail = (site: string, to: string, nickname: string, url: string) =>
    letter(
        site,
        to,
        `验证你的邮箱 · ${site}`,
        [`${nickname}，你好：`, "点下面的按钮验证这个邮箱。验证以后可以开通会员、找回密码。", "链接 24 小时内有效。"],
        { label: "验证邮箱", url }
    );

export const resetMail = (site: string, to: string, nickname: string, url: string) =>
    letter(
        site,
        to,
        `重设密码 · ${site}`,
        [
            `${nickname}，你好：`,
            "有人（希望是你）申请重设这个账号的密码。点下面的按钮设置新密码，链接 30 分钟内有效。",
            "如果不是你申请的，忽略这封邮件即可，密码不会改变。"
        ],
        { label: "重设密码", url }
    );

export const reminderMail = (
    site: string,
    to: string,
    nickname: string,
    tier: string,
    endsAt: string,
    url: string | null
) =>
    letter(
        site,
        to,
        `${tier}将于 ${endsAt} 到期 · ${site}`,
        [
            `${nickname}，你好：`,
            `你的${tier}将于 ${endsAt} 到期，到期后不能再打字指挥队员。`,
            url ? "需要的话可以提前续费，续费时间接着往后顺延。" : (
                "需要的话可以在网站的会员页提前续费，续费时间接着往后顺延。"
            )
        ],
        url ? { label: "去续费", url } : undefined
    );

export const testMail = (site: string, to: string) =>
    letter(site, to, `测试邮件 · ${site}`, ["这是一封测试邮件。收到说明发信设置可以用。"]);
