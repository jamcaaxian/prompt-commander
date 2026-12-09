import { settings, tierPrices, tiers, type Db, type Secrets } from "@pc/db";
import {
    channelEnvironments,
    type AlipaySettingsView,
    type PaddleSettingsView,
    type SmtpSettingsView,
    type alipaySettingsInput,
    type paddleSettingsInput,
    type smtpSettingsInput
} from "@pc/protocol";
import { eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit";
import type { Deps, Meta } from "../deps";
import { AppError } from "../errors";
import { loadPrivateKey, loadPublicKey, type AlipayConfig } from "./alipay";
import type { PaddleConfig } from "./paddle";

// 付款渠道和发信的设置：settings 表里各一行，密钥用 SECRETS_KEY 加密后存（v1: 开头），接口只说录没录过。

type Tx = Pick<Db, "select" | "insert">;

async function read<T extends z.ZodType>(db: Pick<Db, "select">, key: string, schema: T): Promise<z.infer<T> | null> {
    const [row] = await db.select().from(settings).where(eq(settings.key, key));
    const parsed = schema.safeParse(row?.value);
    return parsed.success ? parsed.data : null;
}

async function write(db: Tx, key: string, value: unknown, actorId: string | null) {
    await db
        .insert(settings)
        .values({ key, value, updatedBy: actorId })
        .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: actorId, updatedAt: new Date() } });
}

function open(secrets: Secrets, sealed: string | null): string | null {
    if (!sealed) return null;
    try {
        return secrets.decrypt(sealed);
    } catch {
        // 主密钥换过，旧密文解不开：当作没录过，等管理员重新录入
        return null;
    }
}

// —— 支付宝 ——

const alipayKey = "alipay";
const storedAlipay = z.object({
    enabled: z.boolean(),
    environment: z.enum(channelEnvironments),
    appId: z.string(),
    sellerId: z.string(),
    privateKey: z.string().nullable(),
    alipayPublicKey: z.string().nullable()
});
type StoredAlipay = z.infer<typeof storedAlipay>;
const noAlipay: StoredAlipay = {
    enabled: false,
    environment: "sandbox",
    appId: "",
    sellerId: "",
    privateKey: null,
    alipayPublicKey: null
};

export const alipayNotifyPath = "/api/payments/alipay/notify";
export const paddleWebhookPath = "/api/payments/paddle/webhook";

const alipayView = (s: StoredAlipay, origin: string): AlipaySettingsView => ({
    enabled: s.enabled,
    environment: s.environment,
    appId: s.appId,
    sellerId: s.sellerId,
    privateKeySet: s.privateKey !== null,
    alipayPublicKeySet: s.alipayPublicKey !== null,
    notifyUrl: origin + alipayNotifyPath
});

export async function getAlipaySettings(db: Db, origin: string) {
    return alipayView((await read(db, alipayKey, storedAlipay)) ?? noAlipay, origin);
}

/** 收款 UID：2088 开头的 16 位数字。 */
const validSellerId = (v: string) => /^2088\d{12}$/.test(v);

export async function saveAlipaySettings(
    deps: Deps,
    actorId: string,
    input: z.infer<typeof alipaySettingsInput>,
    meta: Meta,
    origin: string
): Promise<AlipaySettingsView> {
    const { privateKey, alipayPublicKey, ...rest } = input;
    // 粘贴进来的密钥先试着读一遍，读不出来直接拒绝，免得开通以后每单都失败
    if (privateKey && !tryKey(() => loadPrivateKey(privateKey))) throw new AppError("bad_request", "privateKey");
    if (alipayPublicKey && !tryKey(() => loadPublicKey(alipayPublicKey))) {
        throw new AppError("bad_request", "alipayPublicKey");
    }
    return deps.db.transaction(async tx => {
        const old = (await read(tx, alipayKey, storedAlipay)) ?? noAlipay;
        const value: StoredAlipay = {
            ...rest,
            privateKey: privateKey ? deps.secrets.encrypt(privateKey) : old.privateKey,
            alipayPublicKey: alipayPublicKey ? deps.secrets.encrypt(alipayPublicKey) : old.alipayPublicKey
        };
        if (value.enabled) {
            if (!value.appId) throw new AppError("bad_request", "appId");
            if (!validSellerId(value.sellerId)) throw new AppError("bad_request", "sellerId");
            if (!value.privateKey) throw new AppError("bad_request", "privateKey");
            if (!value.alipayPublicKey) throw new AppError("bad_request", "alipayPublicKey");
        }
        await write(tx, alipayKey, value, actorId);
        const detail = { ...rest, privateKeyChanged: Boolean(privateKey), publicKeyChanged: Boolean(alipayPublicKey) };
        await audit(tx, { actorId, action: "payments.alipay.update", detail }, meta);
        return alipayView(value, origin);
    });
}

function tryKey(load: () => unknown): boolean {
    try {
        load();
        return true;
    } catch {
        return false;
    }
}

/**
 * 能调支付宝的配置：录齐了就返回（停用只是不再接新订单，老订单照样查单、收通知），没录齐是 null。
 */
export async function alipayConfig(deps: Deps): Promise<{ config: AlipayConfig; enabled: boolean } | null> {
    const s = await read(deps.db, alipayKey, storedAlipay);
    const privateKey = s && open(deps.secrets, s.privateKey);
    const publicKey = s && open(deps.secrets, s.alipayPublicKey);
    if (!s || !privateKey || !publicKey || !s.appId || !validSellerId(s.sellerId)) return null;
    try {
        return {
            enabled: s.enabled,
            config: {
                environment: s.environment,
                appId: s.appId,
                sellerId: s.sellerId,
                privateKey: loadPrivateKey(privateKey),
                alipayPublicKey: loadPublicKey(publicKey)
            }
        };
    } catch {
        return null;
    }
}

// —— Paddle ——

const paddleKey = "paddle";
const storedPaddle = z.object({
    enabled: z.boolean(),
    environment: z.enum(channelEnvironments),
    apiKey: z.string().nullable(),
    clientToken: z.string(),
    webhookSecret: z.string().nullable()
});
type StoredPaddle = z.infer<typeof storedPaddle>;
const noPaddle: StoredPaddle = {
    enabled: false,
    environment: "sandbox",
    apiKey: null,
    clientToken: "",
    webhookSecret: null
};

/** 拉 Paddle 事件拉到哪了。 */
const cursorKey = "paddle_events";
const storedCursor = z.object({ after: z.string().nullable(), lastEventAt: z.string().nullable() });
export type PaddleCursor = z.infer<typeof storedCursor>;

export const readPaddleCursor = async (db: Pick<Db, "select">): Promise<PaddleCursor> =>
    (await read(db, cursorKey, storedCursor)) ?? { after: null, lastEventAt: null };
export const savePaddleCursor = (db: Tx, cursor: PaddleCursor) => write(db, cursorKey, cursor, null);

export async function getPaddleSettings(db: Db, origin: string): Promise<PaddleSettingsView> {
    const s = (await read(db, paddleKey, storedPaddle)) ?? noPaddle;
    return paddleView(s, origin, (await readPaddleCursor(db)).lastEventAt);
}

const paddleView = (s: StoredPaddle, origin: string, lastEventAt: string | null): PaddleSettingsView => ({
    enabled: s.enabled,
    environment: s.environment,
    apiKeySet: s.apiKey !== null,
    clientToken: s.clientToken,
    webhookSecretSet: s.webhookSecret !== null,
    webhookUrl: origin + paddleWebhookPath,
    lastEventAt
});

export async function savePaddleSettings(
    deps: Deps,
    actorId: string,
    input: z.infer<typeof paddleSettingsInput>,
    meta: Meta,
    origin: string
): Promise<PaddleSettingsView> {
    const { apiKey, webhookSecret, ...rest } = input;
    if (apiKey && !/^pdl_(live|sdbx)_apikey_/.test(apiKey)) throw new AppError("bad_request", "apiKey");
    const view = await deps.db.transaction(async tx => {
        const old = (await read(tx, paddleKey, storedPaddle)) ?? noPaddle;
        const value: StoredPaddle = {
            ...rest,
            apiKey: apiKey ? deps.secrets.encrypt(apiKey) : old.apiKey,
            webhookSecret: webhookSecret ? deps.secrets.encrypt(webhookSecret) : old.webhookSecret
        };
        if (value.enabled && (!value.apiKey || !value.clientToken)) {
            throw new AppError("bad_request", value.apiKey ? "clientToken" : "apiKey");
        }
        // 换了环境或账号：事件从头拉，产品和价格重新同步（沙箱和正式、两个账号之间的 id 互不相通）
        if (old.environment !== value.environment || (apiKey && open(deps.secrets, old.apiKey) !== apiKey)) {
            await savePaddleCursor(tx, { after: null, lastEventAt: null });
            await resetPaddleSync(tx);
        }
        await write(tx, paddleKey, value, actorId);
        const detail = { ...rest, apiKeyChanged: Boolean(apiKey), webhookSecretChanged: Boolean(webhookSecret) };
        await audit(tx, { actorId, action: "payments.paddle.update", detail }, meta);
        return paddleView(value, origin, null);
    });
    return { ...view, lastEventAt: (await readPaddleCursor(deps.db)).lastEventAt };
}

/** 清掉已经同步到 Paddle 的产品和价格 id，之后由 syncPaddlePrices 重新建。 */
async function resetPaddleSync(db: Pick<Db, "update">) {
    await db.update(tiers).set({ paddleProductId: null }).where(isNotNull(tiers.paddleProductId));
    await db
        .update(tierPrices)
        .set({ paddlePriceId: null, paddleAmount: null, paddleError: null })
        .where(eq(tierPrices.channel, "paddle"));
}

export type PaddleSetup = { config: PaddleConfig; enabled: boolean; clientToken: string; webhookSecret: string | null };

/** 能调 Paddle 的配置：录了 API Key 就返回（停用只是不再接新订单），没录是 null。 */
export async function paddleConfig(deps: Deps): Promise<PaddleSetup | null> {
    const s = await read(deps.db, paddleKey, storedPaddle);
    const apiKey = s && open(deps.secrets, s.apiKey);
    if (!s || !apiKey) return null;
    return {
        config: { environment: s.environment, apiKey },
        enabled: s.enabled && s.clientToken !== "",
        clientToken: s.clientToken,
        webhookSecret: open(deps.secrets, s.webhookSecret)
    };
}

// —— 发信 ——

const smtpKey = "smtp";
const storedSmtp = z.object({
    enabled: z.boolean(),
    host: z.string(),
    port: z.number().int(),
    secure: z.boolean(),
    username: z.string(),
    password: z.string().nullable(),
    fromName: z.string(),
    fromAddress: z.string(),
    /** 管理员保存发信设置时所在的网站地址：定时发的到期提醒里的链接用它 */
    origin: z.string().nullable()
});
type StoredSmtp = z.infer<typeof storedSmtp>;
const noSmtp: StoredSmtp = {
    enabled: false,
    host: "",
    port: 465,
    secure: true,
    username: "",
    password: null,
    fromName: "Prompt Commander",
    fromAddress: "",
    origin: null
};

const smtpView = (s: StoredSmtp): SmtpSettingsView => ({
    enabled: s.enabled,
    host: s.host,
    port: s.port,
    secure: s.secure,
    username: s.username,
    passwordSet: s.password !== null,
    fromName: s.fromName,
    fromAddress: s.fromAddress
});

export const getSmtpSettings = async (db: Db) => smtpView((await read(db, smtpKey, storedSmtp)) ?? noSmtp);

export async function saveSmtpSettings(
    deps: Deps,
    actorId: string,
    input: z.infer<typeof smtpSettingsInput>,
    meta: Meta,
    origin: string
): Promise<SmtpSettingsView> {
    const { password, ...rest } = input;
    if (rest.enabled && !rest.host) throw new AppError("bad_request", "host");
    if (rest.enabled && !rest.fromAddress) throw new AppError("bad_request", "fromAddress");
    return deps.db.transaction(async tx => {
        const old = (await read(tx, smtpKey, storedSmtp)) ?? noSmtp;
        const value: StoredSmtp = {
            ...rest,
            password: password ? deps.secrets.encrypt(password) : old.password,
            origin
        };
        await write(tx, smtpKey, value, actorId);
        await audit(
            tx,
            { actorId, action: "smtp.update", detail: { ...rest, passwordChanged: Boolean(password) } },
            meta
        );
        return smtpView(value);
    });
}

export type SmtpConfig = {
    host: string;
    port: number;
    secure: boolean;
    username: string;
    password: string | null;
    fromName: string;
    fromAddress: string;
    origin: string | null;
};

/** 开着而且录齐了才返回。没配发信时：注册不要求验证邮箱，找回密码不可用。 */
export async function smtpConfig(db: Db, secrets: Secrets): Promise<SmtpConfig | null> {
    const s = await read(db, smtpKey, storedSmtp);
    if (!s?.enabled || !s.host || !s.fromAddress) return null;
    return { ...s, password: open(secrets, s.password) };
}
