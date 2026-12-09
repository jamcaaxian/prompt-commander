import { Badge } from "@pc/ui/components/badge";
import { Button } from "@pc/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@pc/ui/components/card";
import { Input } from "@pc/ui/components/input";
import { cn } from "@pc/ui/lib/utils";
import { roomCodeSchema, type TeamId } from "@pc/protocol";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { meQuery } from "../lib/session";
import { useMatchLink } from "../lib/play";
import { membershipQuery } from "../lib/billing";

export function Lobby() {
    const { data: me } = useSuspenseQuery(meQuery);
    const [attempt, setAttempt] = useState(0);

    return (
        <div className="animate-in duration-500 fade-in-0">
            <p className="text-sm text-muted-foreground">大厅</p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight">欢迎回来，{me?.nickname}</h1>

            <div className="mt-10 grid gap-5 md:grid-cols-[1.4fr_1fr]">
                <Card className="min-h-64">
                    <CardHeader>
                        <CardTitle>5v5 爆破</CardTitle>
                        <CardDescription>进攻方在 A 或 B 下包，防守方拆包。每回合一条命，先赢 7 回合。</CardDescription>
                        <CardAction>
                            <Badge variant="secondary">测试中</Badge>
                        </CardAction>
                    </CardHeader>
                    <CardContent className="mt-auto flex flex-col items-start gap-5">
                        <p className="text-sm text-muted-foreground">
                            你指挥一名队员，其余 9
                            名是机器人；把房间号发给好友，好友加入后接管一名机器人。用战术按钮、点地面、画路线指挥，会员还能直接打字。
                        </p>
                        <TypingQuota />
                        <div className="flex flex-wrap gap-2">
                            <Button render={<Link to="/game" />} nativeButton={false}>
                                开一局
                            </Button>
                            <Button variant="outline" render={<Link to="/watch" />} nativeButton={false}>
                                看机器人对打
                            </Button>
                        </div>
                        <JoinRoom />
                    </CardContent>
                </Card>

                <MatchServerCard key={attempt} onRetry={() => setAttempt(n => n + 1)} />
            </div>
        </div>
    );
}

/** 今天还能打字指挥几局；没有会员时引导去开通。 */
function TypingQuota() {
    const membership = useQuery(membershipQuery);
    const m = membership.data;
    if (!m) return null;
    if (m.quota.limit === 0) {
        return (
            <Link to="/membership" className="text-sm text-amber-200 underline-offset-4 hover:underline">
                开通会员，打字指挥队员
            </Link>
        );
    }
    const left = Math.max(0, m.quota.limit - m.quota.used);
    return (
        <p className="text-sm text-muted-foreground">
            今天还能打字指挥 <span className="text-foreground tabular">{left}</span> 局
        </p>
    );
}

/** 凭好友给的房间号加入：和房主同队，或者做对手。 */
function JoinRoom() {
    const navigate = useNavigate();
    const [code, setCode] = useState("");
    const [invalid, setInvalid] = useState(false);
    const join = (team: TeamId) => (event?: FormEvent) => {
        event?.preventDefault();
        const room = roomCodeSchema.safeParse(code.trim().toUpperCase());
        if (!room.success) return setInvalid(true);
        void navigate({ to: "/game", search: { room: room.data, team } });
    };
    return (
        <form className="flex w-full flex-col gap-2" onSubmit={join(0)}>
            <label htmlFor="room-code" className="text-sm font-medium">
                加入好友的对局
            </label>
            <div className="flex flex-wrap items-center gap-2">
                <Input
                    id="room-code"
                    className="w-28 font-mono tracking-widest uppercase placeholder:font-sans placeholder:tracking-normal"
                    placeholder="房间号"
                    maxLength={4}
                    autoComplete="off"
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? "room-code-error" : undefined}
                    value={code}
                    onChange={e => {
                        setCode(e.target.value);
                        setInvalid(false);
                    }}
                />
                <Button type="submit" variant="secondary">
                    同队加入
                </Button>
                <Button type="button" variant="outline" onClick={join(1)}>
                    做对手
                </Button>
            </div>
            {invalid && (
                <p id="room-code-error" className="text-sm text-destructive">
                    房间号是 4 位字母或数字
                </p>
            )}
        </form>
    );
}

// 重新连接时换 key 重新挂载，连接状态从头开始。
function MatchServerCard({ onRetry }: { onRetry: () => void }) {
    const link = useMatchLink();
    return (
        <Card>
            <CardHeader>
                <CardTitle>对局服务器</CardTitle>
                <CardDescription>大厅和对局走的是同一条链路。</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
                <div className="flex items-center gap-2.5 text-sm">
                    <span
                        className={cn(
                            "size-2 rounded-full",
                            link.state === "online" && "bg-success shadow-[0_0_12px] shadow-success/60",
                            link.state === "connecting" && "animate-pulse bg-muted-foreground",
                            link.state === "offline" && "bg-destructive"
                        )}
                    />
                    {link.state === "online" && "已连接"}
                    {link.state === "connecting" && "连接中…"}
                    {link.state === "offline" && `未连接：${link.reason}`}
                </div>
                {link.state === "online" && (
                    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
                        <dt className="text-muted-foreground">延迟</dt>
                        <dd className="tabular">{link.latency === null ? "—" : `${link.latency} ms`}</dd>
                        <dt className="text-muted-foreground">服务器</dt>
                        <dd className="truncate font-mono text-xs leading-5">{link.server}</dd>
                        <dt className="text-muted-foreground">版本</dt>
                        <dd className="font-mono text-xs leading-5">{link.version}</dd>
                    </dl>
                )}
                {link.state === "offline" && (
                    <Button variant="outline" size="sm" className="self-start" onClick={onRetry}>
                        重新连接
                    </Button>
                )}
            </CardContent>
        </Card>
    );
}
