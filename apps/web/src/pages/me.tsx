import { AvatarMark } from "@pc/ui/components/avatar-mark";
import { Badge } from "@pc/ui/components/badge";
import { Button } from "@pc/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@pc/ui/components/card";
import { Field, FieldLabel } from "@pc/ui/components/field";
import { Input } from "@pc/ui/components/input";
import { errorText } from "@pc/ui/lib/error-text";
import { cn } from "@pc/ui/lib/utils";
import {
    avatarColors,
    avatarFaces,
    getJson,
    sendJson,
    sendOnly,
    sessionList,
    userView,
    type AvatarInput
} from "@pc/protocol";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { meQuery } from "../lib/session";

export function Me() {
    return (
        <div className="grid animate-in gap-5 duration-500 fade-in-0">
            <div>
                <p className="text-sm text-muted-foreground">个人资料</p>
                <h1 className="mt-1 text-3xl font-semibold tracking-tight">你的指挥官档案</h1>
            </div>
            <Profile />
            <Sessions />
        </div>
    );
}

function Profile() {
    const { data: me } = useSuspenseQuery(meQuery);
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
                <CardTitle>代号和头像</CardTitle>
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
                        <div className="flex flex-wrap gap-2">
                            {avatarFaces.map(face => (
                                <button
                                    key={face}
                                    type="button"
                                    aria-label={face}
                                    aria-pressed={avatar.face === face}
                                    onClick={() => setAvatar(a => ({ ...a, face }))}
                                    className={cn(
                                        "rounded-full ring-2 ring-transparent transition-shadow",
                                        avatar.face === face && "ring-foreground/70"
                                    )}
                                >
                                    <AvatarMark avatar={{ ...avatar, face }} className="size-11" />
                                </button>
                            ))}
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
