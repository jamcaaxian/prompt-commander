import { maps } from "@pc/maps";
import type { AgentSnapshot, MatchSnapshot, Phase, RoundEndReason, RosterEntry } from "@pc/protocol";
import { Badge } from "@pc/ui/components/badge";
import { Button } from "@pc/ui/components/button";
import { Card, CardContent } from "@pc/ui/components/card";
import { cn } from "@pc/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { MatchMap } from "../components/match-map";
import { useWatch, type Kill, type RoundResult, type Speed, type Watch as WatchState } from "../lib/watch";

const phaseText: Record<Phase, string> = {
    buy: "购买",
    live: "进行中",
    planted: "炸弹已安放",
    over: "回合结束",
    done: "整局结束"
};
const reasonText: Record<RoundEndReason, string> = {
    eliminated: "全歼",
    time: "时间到",
    exploded: "爆炸",
    defused: "拆除"
};
const weaponText = { pistol: "手枪", smg: "冲锋枪", rifle: "步枪", sniper: "狙击枪", bomb: "炸弹" } as const;
const speeds: readonly Speed[] = [1, 2, 4];

/** 第 2 步的调试观战：看一局机器人对打，确认模拟、机器人和同步都对。 */
export function Watch() {
    const [attempt, setAttempt] = useState(0);
    return <WatchMatch key={attempt} onRetry={() => setAttempt(n => n + 1)} />;
}

function WatchMatch({ onRetry }: { onRetry: () => void }) {
    const { watch, live, restart } = useWatch();
    const map = watch.status === "watching" ? maps[watch.map] : undefined;

    return (
        <div className="animate-in duration-500 fade-in-0">
            <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                    <Link
                        to="/lobby"
                        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
                    >
                        <ArrowLeft className="size-4" />
                        大厅
                    </Link>
                    <h1 className="mt-1 text-3xl font-semibold tracking-tight">机器人对打</h1>
                    <p className="mt-1 text-sm text-muted-foreground">
                        调试视图：两层地图并排的俯视图。正式的 3D 画面在下一步做。
                    </p>
                </div>
                {watch.status === "watching" && (
                    <div className="flex items-center gap-2">
                        <span className="text-sm text-muted-foreground">重开一局</span>
                        {speeds.map(s => (
                            <Button
                                key={s}
                                size="sm"
                                variant={watch.speed === s ? "secondary" : "outline"}
                                onClick={() => restart(s)}
                            >
                                {s} 倍速
                            </Button>
                        ))}
                    </div>
                )}
            </div>

            {watch.status === "connecting" && <p className="mt-10 text-sm text-muted-foreground">连接对局服务器…</p>}
            {watch.status === "offline" && (
                <div className="mt-10 flex items-center gap-4">
                    <p className="text-sm text-destructive">{watch.reason}</p>
                    <Button variant="outline" size="sm" onClick={onRetry}>
                        重新连接
                    </Button>
                </div>
            )}
            {watch.status === "watching" && (
                <>
                    <Scoreboard watch={watch} />
                    <Card className="mt-4">
                        <CardContent>
                            {map ?
                                <MatchMap map={map} live={live} />
                            :   <p>不认识的地图：{watch.map}</p>}
                        </CardContent>
                    </Card>
                    <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_1fr_18rem]">
                        <TeamCard watch={watch} team={0} />
                        <TeamCard watch={watch} team={1} />
                        <Feed kills={watch.kills} rounds={watch.rounds} roster={watch.roster} />
                    </div>
                </>
            )}
        </div>
    );
}

type Watching = Extract<WatchState, { status: "watching" }>;

const sideOf = (snapshot: MatchSnapshot | null, team: number) =>
    snapshot === null ? null
    : snapshot.attackTeam === team ? "attack"
    : "defend";

function Scoreboard({ watch }: { watch: Watching }) {
    const s = watch.snapshot;
    const bomb = s?.bomb;
    return (
        <Card className="mt-6">
            <CardContent className="flex flex-wrap items-center justify-between gap-6">
                <div className="flex items-center gap-6">
                    <TeamScore snapshot={s} team={0} />
                    <span className="text-muted-foreground">:</span>
                    <TeamScore snapshot={s} team={1} />
                </div>
                <div className="flex items-center gap-6 text-sm">
                    <span className="text-muted-foreground">第 {s?.round ?? 0} 回合</span>
                    <span>{s ? phaseText[s.phase] : "—"}</span>
                    <span className="tabular w-12 text-right text-lg font-semibold">
                        {s ? Math.ceil(s.clock) : "—"}
                    </span>
                    {bomb?.state === "planted" && (
                        <Badge variant="destructive">
                            {bomb.site} 点 {bomb.defusing ? "正在拆" : "已安放"}
                        </Badge>
                    )}
                    {bomb?.state === "dropped" && <Badge variant="outline">炸弹掉在地上</Badge>}
                </div>
                <span className="font-mono text-xs text-muted-foreground">种子 {watch.seed}</span>
            </CardContent>
        </Card>
    );
}

function TeamScore({ snapshot, team }: { snapshot: MatchSnapshot | null; team: 0 | 1 }) {
    const side = sideOf(snapshot, team);
    return (
        <div className="flex items-baseline gap-3">
            <span className={cn("text-sm", side === "attack" ? "text-attack" : "text-defend")}>
                {team === 0 ? "一队" : "二队"} · {side === "attack" ? "进攻" : "防守"}
            </span>
            <span className="tabular text-3xl font-semibold">{snapshot?.score[team] ?? 0}</span>
        </div>
    );
}

function TeamCard({ watch, team }: { watch: Watching; team: 0 | 1 }) {
    const agents = watch.snapshot?.agents.filter(a => a.team === team) ?? [];
    const side = sideOf(watch.snapshot, team);
    return (
        <Card>
            <CardContent>
                <p className={cn("mb-3 text-sm font-medium", side === "attack" ? "text-attack" : "text-defend")}>
                    {team === 0 ? "一队" : "二队"}
                </p>
                <table className="w-full text-sm">
                    <tbody>
                        {agents.map(a => (
                            <AgentRow key={a.id} agent={a} />
                        ))}
                    </tbody>
                </table>
            </CardContent>
        </Card>
    );
}

function AgentRow({ agent: a }: { agent: AgentSnapshot }) {
    return (
        <tr className={cn("h-7", !a.alive && "text-muted-foreground line-through decoration-1")}>
            <td>
                {a.name}
                {a.bomb && <span className="ml-1.5 text-destructive">●</span>}
            </td>
            <td className="tabular w-10 text-right">{a.alive ? a.hp : 0}</td>
            <td className="w-20 pl-3 text-muted-foreground">
                {weaponText[a.weapon]}
                {a.armor ? " · 甲" : ""}
            </td>
            <td className="tabular w-16 text-right text-muted-foreground">{a.money ?? "—"}</td>
        </tr>
    );
}

function Feed({ kills, rounds, roster }: { kills: Kill[]; rounds: RoundResult[]; roster: RosterEntry[] }) {
    const name = (id: string) => roster.find(r => r.id === id)?.name ?? id;
    return (
        <Card>
            <CardContent className="flex flex-col gap-4 text-sm">
                <div>
                    <p className="mb-2 text-muted-foreground">击杀</p>
                    {kills.length === 0 && <p className="text-muted-foreground">—</p>}
                    <ul className="flex flex-col gap-1">
                        {kills.map(k => (
                            <li key={k.key} className="flex items-center gap-1.5">
                                <span>{name(k.killer)}</span>
                                <span className="text-xs text-muted-foreground">
                                    {weaponText[k.weapon]}
                                    {k.headshot ? " 爆头" : ""}
                                </span>
                                <span>{name(k.victim)}</span>
                            </li>
                        ))}
                    </ul>
                </div>
                <div>
                    <p className="mb-2 text-muted-foreground">回合</p>
                    <div className="flex flex-wrap gap-1">
                        {rounds.map(r => (
                            <Badge
                                key={r.round}
                                variant="outline"
                                className={r.side === "attack" ? "text-attack" : "text-defend"}
                                title={`第 ${r.round} 回合：${r.side === "attack" ? "进攻方" : "防守方"}赢（${reasonText[r.reason]}）`}
                            >
                                {r.round} {reasonText[r.reason]}
                            </Badge>
                        ))}
                    </div>
                </div>
            </CardContent>
        </Card>
    );
}
