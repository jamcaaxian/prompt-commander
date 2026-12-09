import { Button } from "@pc/ui/components/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@pc/ui/components/table";
import { auditLogView, getJson, page as pageOf } from "@pc/protocol";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { PageTitle } from "../layout";

const actionText: Record<string, string> = {
    "admin.setup": "创建管理员",
    "user.update": "修改用户",
    "site.update": "修改站点设置",
    "model.update": "修改模型设置",
    "model.clear-key": "清除模型 Key"
};
const size = 50;

export function AuditLogs() {
    const [page, setPage] = useState(1);
    const logs = useQuery({
        queryKey: ["admin-audit", page],
        queryFn: () => getJson(`/admin/audit-logs?page=${page}&size=${size}`, pageOf(auditLogView)),
        placeholderData: keepPreviousData
    });
    const pages = Math.max(1, Math.ceil((logs.data?.total ?? 0) / size));

    return (
        <>
            <PageTitle title="审计日志" description="后台的每一次修改都记在这里，不能删除。" />
            <div className="overflow-x-auto rounded-3xl ring-1 ring-foreground/10">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="pl-5">时间</TableHead>
                            <TableHead>操作人</TableHead>
                            <TableHead>操作</TableHead>
                            <TableHead>内容</TableHead>
                            <TableHead className="pr-5">来源地址</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {logs.data?.items.map(l => (
                            <TableRow key={l.id}>
                                <TableCell className="pl-5 text-muted-foreground tabular">
                                    {new Date(l.createdAt).toLocaleString("zh-CN")}
                                </TableCell>
                                <TableCell>{l.actor?.nickname ?? "—"}</TableCell>
                                <TableCell>{actionText[l.action] ?? l.action}</TableCell>
                                <TableCell className="max-w-md truncate font-mono text-xs text-muted-foreground">
                                    {l.detail ? JSON.stringify(l.detail) : "—"}
                                </TableCell>
                                <TableCell className="pr-5 text-muted-foreground tabular">{l.ip ?? "—"}</TableCell>
                            </TableRow>
                        ))}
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
