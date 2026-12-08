import { Badge } from "@pc/ui/components/badge";
import { Button } from "@pc/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@pc/ui/components/card";
import { cn } from "@pc/ui/lib/utils";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { meQuery } from "../lib/session";
import { useMatchLink } from "../lib/play";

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
                            <Badge variant="secondary">即将开放</Badge>
                        </CardAction>
                    </CardHeader>
                    <CardContent className="mt-auto flex flex-col items-start gap-4">
                        <p className="text-sm text-muted-foreground">
                            地图、对局和机器人已经能打了，画面和指挥正在做。现在可以先看一局机器人对打。
                        </p>
                        <Button render={<Link to="/watch" />} nativeButton={false}>
                            看机器人对打
                        </Button>
                    </CardContent>
                </Card>

                <MatchServerCard key={attempt} onRetry={() => setAttempt(n => n + 1)} />
            </div>
        </div>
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
