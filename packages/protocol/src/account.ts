import { z } from "zod";
import { adminMembershipView } from "./billing";

// 头像是预设的面具图案加队伍外的个人色，全部由代码绘制，不存图片。后三种面罩只有会员能选。
export const avatarFaces = ["visor", "slit", "twin", "cross", "dot", "bar", "crown", "fang", "halo"] as const;
export const memberAvatarFaces: readonly (typeof avatarFaces)[number][] = ["crown", "fang", "halo"];
export const avatarColors = ["#e8eef5", "#8fd3ff", "#ffb547", "#7ef0c1", "#c8a6ff", "#ff7a7a"] as const;

export const avatarSchema = z.object({ face: z.enum(avatarFaces), color: z.enum(avatarColors) });
export type AvatarInput = z.infer<typeof avatarSchema>;

export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

// 8–128 位：下限挡住最弱的密码，上限防止超长输入拖慢哈希
export const passwordSchema = z.string().min(8).max(128);

// 2–16 个字符：中英文、数字、下划线和连字符
export const nicknameSchema = z
    .string()
    .trim()
    .regex(/^[\p{L}\p{N}_-]{2,16}$/u);

export const registerInput = z.object({ email: emailSchema, password: passwordSchema, nickname: nicknameSchema });
export const loginInput = z.object({ email: emailSchema, password: z.string().min(1).max(128) });
export const setupInput = registerInput.extend({ token: z.string().min(1).max(200) });
export const updateProfileInput = z.object({ nickname: nicknameSchema.optional(), avatar: avatarSchema.optional() });
export const forgotPasswordInput = z.object({ email: emailSchema });
export const resetPasswordInput = z.object({ token: z.string().min(1).max(200), password: passwordSchema });
export const verifyEmailInput = z.object({ token: z.string().min(1).max(200) });

export const roles = ["player", "operator", "admin"] as const;
export type Role = (typeof roles)[number];

// 接口返回的数据也用 schema 描述：服务端按它输出，前端按它校验，两边改漏了会立刻报错。
export const userView = z.object({
    id: z.string(),
    email: z.string(),
    nickname: z.string(),
    avatar: avatarSchema,
    role: z.enum(roles),
    /** 后台没配发信时不要求验证，这里也是 true */
    emailVerified: z.boolean(),
    /** 有会员标识权益：名字旁显示会员标识 */
    badge: z.boolean(),
    createdAt: z.string()
});
export type UserView = z.infer<typeof userView>;

export const sessionView = z.object({
    id: z.string(),
    current: z.boolean(),
    userAgent: z.string().nullable(),
    ip: z.string().nullable(),
    createdAt: z.string(),
    lastSeenAt: z.string()
});
export type SessionView = z.infer<typeof sessionView>;
export const sessionList = z.array(sessionView);

export const siteSettingsSchema = z.object({
    name: z.string().trim().min(1).max(40),
    icp: z.string().trim().max(60),
    registrationOpen: z.boolean()
});
export type SiteSettings = z.infer<typeof siteSettingsSchema>;
export const defaultSiteSettings: SiteSettings = { name: "Prompt Commander", icp: "", registrationOpen: true };

export const userStatuses = ["active", "banned"] as const;
export type UserStatus = (typeof userStatuses)[number];

export const adminUserView = userView.extend({
    status: z.enum(userStatuses),
    lastLoginAt: z.string().nullable(),
    membership: adminMembershipView.nullable()
});
export type AdminUserView = z.infer<typeof adminUserView>;

export const adminUpdateUserInput = z.object({
    role: z.enum(roles).optional(),
    status: z.enum(userStatuses).optional()
});

export const auditLogView = z.object({
    id: z.number(),
    actor: z.object({ id: z.string(), nickname: z.string() }).nullable(),
    action: z.string(),
    target: z.string().nullable(),
    detail: z.unknown(),
    ip: z.string().nullable(),
    createdAt: z.string()
});
export type AuditLogView = z.infer<typeof auditLogView>;

export const page = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), total: z.number() });
export type Page<T> = { items: T[]; total: number };

export const setupStatus = z.object({ needed: z.boolean() });
export const ticketView = z.object({ ticket: z.string() });
