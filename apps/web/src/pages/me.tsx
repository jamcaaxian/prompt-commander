import { AvatarMark } from "@pc/ui/components/avatar-mark";
import { Badge } from "@pc/ui/components/badge";
import { Button } from "@pc/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@pc/ui/components/card";
import { Field, FieldLabel } from "@pc/ui/components/field";
import { Input } from "@pc/ui/components/input";
import { MemberBadge } from "@pc/ui/components/member-badge";
import { errorText } from "@pc/ui/lib/error-text";
import { cn } from "@pc/ui/lib/utils";
import {
    avatarColors,
    avatarFaces,
    memberAvatarFaces,
    getJson,
    sendJson,
    sendOnly,
    sessionList,
    userView,
    type AvatarInput
} from "@pc/protocol";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Lock } from "lucide-react";
import { useState } from "react";
import { membershipQuery } from "../lib/billing";
import { meQuery } from "../lib/session";

export function Me() {
    return (
        <div className="grid animate-in gap-5 duration-500 fade-in-0">
            <div>
                <p className="text-sm text-muted-foreground">个人资料</p>
                <h1 className="mt-1 text-3xl font-semibold tracking-tight">你的指挥官档案</h1>
            </div>
            <Profile />
            <Email />
            <Sessions />
        </div>
    );
}

function Profile() {
    const { data: me } = useSuspenseQuery(meQuery);
    const membership = useQuery(membershipQuery);
    const memberAvatars = membership.data?.entitlements.memberAvatars ?? false;
    const queryClient = useQueryClient();
    const [nickname, setNickname] = useState(me!.nickname);
    const [avatar, setAvatar] = useState<AvatarInput>(me!.avatar);
    const save = useMutation({
        mutationFn: () => sendJson("PATCH", "/me", { nickname, avatar }, userView),
        onSuccess: user => queryClient.setQueryData(meQuery.queryKey, user)
    });
    const dirty = nickname !== me!.nickname || avatar.face !== me!.avatar.face || avatar.color !== me!.avatar.color;

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2">
                    代号和头像
                    {me!.badge && <MemberBadge />}
                </CardTitle>
                <CardDescription>队友和对手在对局里看到的就是这些。</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-8 md:grid-cols-[auto_1fr]">
                <AvatarMark avatar={avatar} className="size-28" />
                <div className="grid gap-6">
                    <Field className="max-w-xs">
                        <FieldLabel htmlFor="nickname">代号</FieldLabel>
                        <Input
                            id="nickname"
                            value={nickname}
                            maxLength={16}
                            onChange={e => setNickname(e.target.value)}
                        />
                    </Field>
                    <div className="grid gap-3">
                        <p className="text-sm font-medium">面罩</p>
                        <div className="flex flex-wrap items-center gap-2">
                            {avatarFaces.map(face => {
                                const locked = memberAvatarFaces.includes(face) && !memberAvatars;
                                return (
                                    <button
                                        key={face}
                                        type="button"
                                        aria-label={face}
                                        aria-pressed={avatar.face === face}
                                        disabled={locked}
                                        title={locked ? "会员专属" : undefined}
                                        onClick={() => setAvatar(a => ({ ...a, face }))}
                                        className={cn(
                                            "relative rounded-full ring-2 ring-transparent transition-shadow disabled:cursor-not-allowed",
                                            avatar.face === face && "ring-foreground/70",
                                            memberAvatarFaces.includes(face) && "ring-amber-200/25",
                                            memberAvatarFaces.includes(face)
                                                && avatar.face === face
                                                && "ring-amber-200/80"
                                        )}
                                    >
                                        <AvatarMark
                                            avatar={{ ...avatar, face }}
                                            className={cn("size-11", locked && "opacity-40")}
                                        />
                                        {locked && (
                                            <Lock className="absolute -right-0.5 -bottom-0.5 size-4 rounded-full bg-card p-0.5 text-amber-200" />
                                        )}
                                    </button>
                                );
                            })}
                            {!memberAvatars && (
                                <Link
                                    to="/membership"
                                    className="ml-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                                >
                                    带锁的是会员专属
                                </Link>
                            )}
                        </div>
                        <p className="mt-2 text-sm font-medium">颜色</p>
                        <div className="flex flex-wrap gap-2.5">
                            {avatarColors.map(color => (
                                <button
                                    key={color}
                                    type="button"
                                    aria-label={color}
                                    aria-pressed={avatar.color === color}
                                    onClick={() => setAvatar(a => ({ ...a, color }))}
                                    className={cn(
                                        "size-8 rounded-full ring-2 ring-transparent ring-offset-2 ring-offset-card transition-shadow",
                                        avatar.color === color && "ring-foreground/70"
                                    )}
                                    style={{ backgroundColor: color }}
                                />
                            ))}
                        </div>
                    </div>
                    <div className="flex items-center gap-3">
                        <Button disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
                            保存
                        </Button>
                        {save.isError && <span className="text-sm text-destructive">{errorText(save.error)}</span>}
                        {save.isSuccess && !dirty && <span className="text-sm text-muted-foreground">已保存</span>}
                    </div>
                </div>
            </CardContent>
        </Card>
    );
}

/** 邮箱和验证状态。没配发信时服务端直接当已验证。 */
function Email() {
    const { data: me } = useSuspenseQuery(meQuery);
    const send = useMutation({ mutationFn: () => sendOnly("POST", "/me/verify-email") });
    return (
        <Card>
            <CardHeader>
                <CardTitle>邮箱</CardTitle>
                <CardDescription>用来登录、找回密码，接收会员到期提醒和收据。</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-3">
                <span className="text-sm">{me!.email}</span>
                {me!.emailVerified ?
                    <Badge variant="secondary">已验证</Badge>
                :   <>
                        <Badge variant="outline">未验证</Badge>
                        <Button variant="outline" size="sm" disabled={send.isPending} onClick={() => send.mutate()}>
                            发送验证邮件
                        </Button>
                        {send.isSuccess && <span className="text-sm text-muted-foreground">已发送，请查收</span>}
                        {send.isError && <span className="text-sm text-destructive">{errorText(send.error)}</span>}
                    </>
                }
            </CardContent>
        </Card>
    );
}

// 只认出几种常见浏览器和系统，认不出就显示原文的开头
function describeAgent(ua: string | null) {
    if (!ua) return "未知设备";
    const browser =
        /Edg\//.test(ua) ? "Edge"
        : /Chrome\//.test(ua) ? "Chrome"
        : /Firefox\//.test(ua) ? "Firefox"
        : /Safari\//.test(ua) ? "Safari"
        : null;
    const os =
        /Windows/.test(ua) ? "Windows"
        : /Mac OS X/.test(ua) ? "macOS"
        : /Android/.test(ua) ? "Android"
        : /iPhone|iPad/.test(ua) ? "iOS"
        : /Linux/.test(ua) ? "Linux"
        : null;
    return browser && os ? `${browser} · ${os}` : ua.slice(0, 40);
}

function Sessions() {
    const queryClient = useQueryClient();
    const sessions = useQuery({ queryKey: ["sessions"], queryFn: () => getJson("/me/sessions", sessionList) });
    const refresh = () => queryClient.invalidateQueries({ queryKey: ["sessions"] });
    const revoke = useMutation({
        mutationFn: (id: string) => sendOnly("DELETE", `/me/sessions/${id}`),
        onSuccess: refresh
    });
    const revokeOthers = useMutation({
        mutationFn: () => sendOnly("POST", "/me/sessions/revoke-others"),
        onSuccess: refresh
    });
    const others = sessions.data?.filter(s => !s.current).length ?? 0;

    return (
        <Card>
            <CardHeader>
                <CardTitle>登录的设备</CardTitle>
                <CardDescription>不认识的设备就退出它。</CardDescription>
                <CardAction>
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={others === 0 || revokeOthers.isPending}
                        onClick={() => revokeOthers.mutate()}
                    >
                        退出其他设备
                    </Button>
                </CardAction>
            </CardHeader>
            <CardContent>
                <ul className="divide-y divide-border">
                    {sessions.data?.map(s => (
                        <li key={s.id} className="flex items-center justify-between gap-4 py-3.5">
                            <div className="min-w-0">
                                <p className="flex items-center gap-2 text-sm font-medium">
                                    {describeAgent(s.userAgent)}
                                    {s.current && <Badge variant="secondary">当前设备</Badge>}
                                </p>
                                <p className="mt-0.5 text-xs text-muted-foreground tabular">
                                    {s.ip ?? "未知地址"} · 最近活跃 {new Date(s.lastSeenAt).toLocaleString("zh-CN")}
                                </p>
                            </div>
                            {!s.current && (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    disabled={revoke.isPending}
                                    onClick={() => revoke.mutate(s.id)}
                                >
                                    退出
                                </Button>
                            )}
                        </li>
                    ))}
                </ul>
            </CardContent>
        </Card>
    );
}
