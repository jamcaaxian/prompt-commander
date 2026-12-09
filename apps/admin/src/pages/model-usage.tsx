import { Badge } from "@pc/ui/components/badge";
import { Button } from "@pc/ui/components/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@pc/ui/components/table";
import { getJson, modelUsageView, type ModelCallStatus } from "@pc/protocol";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { PageTitle } from "../layout";

const statusText: Record<ModelCallStatus, string> = {
    ok: "成功",
    failed: "出错",
    timeout: "超时",
    invalid: "无法识别"
};
const size = 50;
const yuan = (v: number) => `¥${v < 0.01 && v > 0 ? v.toFixed(5) : v.toFixed(4)}`;
const tokens = (n: number) => n.toLocaleString("zh-CN");

export function ModelUsage() {
    const [page, setPage] = useState(1);
    const usage = useQuery({
        queryKey: ["admin-model-usage", page],
        queryFn: () => getJson(`/admin/model/usage?page=${page}&size=${size}`, modelUsageView),
        placeholderData: keepPreviousData,
        refetchInterval: 10_000
    });
    const pages = Math.max(1, Math.ceil((usage.data?.total ?? 0) / size));
    const last = usage.data?.last24h;

    return (
        <>
            <PageTitle
                title="模型用量"
                description="每次调用大模型都记在这里：谁、哪一局、用了多少 token、花了多少钱。"
            />
            <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
                <Stat
                    label="近 24 小时调用"
                    value={last ? `${last.calls} 次` : "—"}
                    note={last?.failed ? `其中 ${last.failed} 次失败` : undefined}
                />
                <Stat
                    label="近 24 小时 token"
                    value={last ? tokens(last.inputTokens + last.outputTokens) : "—"}
                    note={last ? `输入 ${tokens(last.inputTokens)} / 输出 ${tokens(last.outputTokens)}` : undefined}
                />
                <Stat label="近 24 小时花费" value={last ? yuan(last.cost) : "—"} />
                <Stat
                    label="平均耗时"
                    value={last?.avgLatencyMs != null ? `${(last.avgLatencyMs / 1000).toFixed(2)} 秒` : "—"}
                    note="只算成功的调用"
                />
            </div>
            <div className="overflow-x-auto rounded-3xl ring-1 ring-foreground/10">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="pl-5">时间</TableHead>
                            <TableHead>玩家</TableHead>
                            <TableHead>房间</TableHead>
                            <TableHead>指令</TableHead>
                            <TableHead className="text-right">输入 / 输出 token</TableHead>
                            <TableHead className="text-right">花费</TableHead>
                            <TableHead className="text-right">耗时</TableHead>
                            <TableHead className="pr-5">结果</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {usage.data?.items.map(c => (
                            <TableRow key={c.id}>
                                <TableCell className="pl-5 text-muted-foreground tabular">
                                    {new Date(c.createdAt).toLocaleString("zh-CN")}
                                </TableCell>
                                <TableCell>{c.nickname ?? "—"}</TableCell>
                                <TableCell className="font-mono text-xs">{c.room}</TableCell>
                                <TableCell className="max-w-xs truncate" title={c.text}>
                                    {c.text}
                                </TableCell>
                                <TableCell className="text-right tabular">
                                    {tokens(c.inputTokens)} / {tokens(c.outputTokens)}
                                </TableCell>
                                <TableCell className="text-right tabular">{yuan(c.cost)}</TableCell>
                                <TableCell className="text-right tabular">
                                    {(c.latencyMs / 1000).toFixed(2)} 秒
                                </TableCell>
                                <TableCell className="pr-5">
                                    {c.status === "ok" ?
                                        <Badge variant="secondary">{statusText[c.status]}</Badge>
                                    :   <Badge variant="destructive">{statusText[c.status]}</Badge>}
                                </TableCell>
                            </TableRow>
                        ))}
                        {usage.data?.items.length === 0 && (
                            <TableRow>
                                <TableCell colSpan={8} className="py-10 text-center text-muted-foreground">
                                    尚无调用记录
                                </TableCell>
                            </TableRow>
                        )}
                    </TableBody>
                </Table>
            </div>
            <div className="mt-4 flex items-center justify-end gap-3 text-sm text-muted-foreground">
                <span className="tabular">
                    {page} / {pages}
                </span>
                <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>
                    上一页
                </Button>
                <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>
                    下一页
                </Button>
            </div>
        </>
    );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string | undefined }) {
    return (
        <div className="rounded-3xl bg-card p-4 ring-1 ring-foreground/10">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="mt-1 text-xl font-semibold tabular">{value}</p>
            {note && <p className="mt-0.5 text-xs text-muted-foreground">{note}</p>}
        </div>
    );
}
