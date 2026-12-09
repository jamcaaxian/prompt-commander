import { AvatarMark } from "@pc/ui/components/avatar-mark";
import { Badge } from "@pc/ui/components/badge";
import { Button } from "@pc/ui/components/button";
import { Input } from "@pc/ui/components/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@pc/ui/components/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@pc/ui/components/table";
import { errorText } from "@pc/ui/lib/error-text";
import { adminUserView, getJson, page as pageOf, roles, sendJson, type Role, type UserStatus } from "@pc/protocol";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { PageTitle } from "../layout";

const roleText: Record<Role, string> = { player: "玩家", operator: "运营", admin: "管理员" };
const size = 20;
const date = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" }) : "—";

export function Users() {
    const queryClient = useQueryClient();
    const [q, setQ] = useState("");
    const [page, setPage] = useState(1);
    const list = useQuery({
        queryKey: ["admin-users", q, page],
        queryFn: () =>
            getJson(
                `/admin/users?${new URLSearchParams({ q, page: String(page), size: String(size) })}`,
                pageOf(adminUserView)
            ),
        placeholderData: keepPreviousData
    });
    const update = useMutation({
        mutationFn: (v: { id: string; role?: Role; status?: UserStatus }) =>
            sendJson("PATCH", `/admin/users/${v.id}`, { role: v.role, status: v.status }, adminUserView),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin-users"] })
    });
    const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / size));

    return (
        <>
            <PageTitle title="用户" description={list.data ? `共 ${list.data.total} 人` : undefined} />
            <form
                className="mb-5 flex max-w-md gap-2"
                onSubmit={e => {
                    e.preventDefault();
                    const value = new FormData(e.currentTarget).get("q");
                    setQ(typeof value === "string" ? value.trim() : "");
                    setPage(1);
                }}
            >
                <Input name="q" placeholder="搜索邮箱或代号" aria-label="搜索邮箱或代号" />
                <Button type="submit" variant="secondary">
                    搜索
                </Button>
            </form>
            {update.isError && <p className="mb-4 text-sm text-destructive">{errorText(update.error)}</p>}
            <div className="overflow-x-auto rounded-3xl ring-1 ring-foreground/10">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="pl-5">用户</TableHead>
                            <TableHead>角色</TableHead>
                            <TableHead>状态</TableHead>
                            <TableHead>注册</TableHead>
                            <TableHead>最近登录</TableHead>
                            <TableHead className="pr-5 text-right">操作</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {list.data?.items.map(u => (
                            <TableRow key={u.id}>
                                <TableCell className="pl-5">
                                    <div className="flex items-center gap-3">
                                        <AvatarMark avatar={u.avatar} className="size-8" />
                                        <div className="min-w-0">
                                            <p className="font-medium">{u.nickname}</p>
                                            <p className="text-xs text-muted-foreground">{u.email}</p>
                                        </div>
                                    </div>
                                </TableCell>
                                <TableCell>
                                    <Select
                                        items={roleText}
                                        value={u.role}
                                        onValueChange={role => role && update.mutate({ id: u.id, role })}
                                    >
                                        <SelectTrigger size="sm" className="w-28" aria-label={`${u.nickname} 的角色`}>
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectGroup>
                                                {roles.map(r => (
                                                    <SelectItem key={r} value={r}>
                                                        {roleText[r]}
                                                    </SelectItem>
                                                ))}
                                            </SelectGroup>
                                        </SelectContent>
                                    </Select>
                                </TableCell>
                                <TableCell>
                                    {u.status === "banned" ?
                                        <Badge variant="destructive">已封禁</Badge>
                                    :   <Badge variant="secondary">正常</Badge>}
                                </TableCell>
                                <TableCell className="text-muted-foreground tabular">{date(u.createdAt)}</TableCell>
                                <TableCell className="text-muted-foreground tabular">{date(u.lastLoginAt)}</TableCell>
                                <TableCell className="pr-5 text-right">
                                    <Button
                                        size="sm"
                                        variant={u.status === "banned" ? "outline" : "destructive"}
                                        disabled={update.isPending}
                                        onClick={() =>
                                            update.mutate({
                                                id: u.id,
                                                status: u.status === "banned" ? "active" : "banned"
                                            })
                                        }
                                    >
                                        {u.status === "banned" ? "解封" : "封禁"}
                                    </Button>
                                </TableCell>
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
