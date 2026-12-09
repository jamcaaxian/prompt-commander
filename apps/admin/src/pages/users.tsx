import { AvatarMark } from "@pc/ui/components/avatar-mark";
import { Badge } from "@pc/ui/components/badge";
import { Button } from "@pc/ui/components/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle
} from "@pc/ui/components/dialog";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger
} from "@pc/ui/components/dropdown-menu";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@pc/ui/components/field";
import { Input } from "@pc/ui/components/input";
import { MemberBadge } from "@pc/ui/components/member-badge";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@pc/ui/components/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@pc/ui/components/table";
import { errorText } from "@pc/ui/lib/error-text";
import {
    adminTiersView,
    adminUserView,
    getJson,
    page as pageOf,
    roles,
    sendJson,
    sendOnly,
    type AdminUserView,
    type Role,
    type UserStatus
} from "@pc/protocol";
import { Ellipsis } from "lucide-react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { PageTitle } from "../layout";

const roleText: Record<Role, string> = { player: "玩家", operator: "运营", admin: "管理员" };
const size = 20;
const date = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" }) : "—";
const day = (iso: string) => new Date(iso).toLocaleDateString("zh-CN");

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
    const [gifting, setGifting] = useState<AdminUserView | null>(null);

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
                            <TableHead>会员</TableHead>
                            <TableHead>状态</TableHead>
                            <TableHead>注册</TableHead>
                            <TableHead>最近登录</TableHead>
                            <TableHead className="pr-5">
                                <span className="sr-only">操作</span>
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {list.data?.items.map(u => (
                            <TableRow key={u.id}>
                                <TableCell className="pl-5">
                                    <div className="flex items-center gap-3">
                                        <AvatarMark avatar={u.avatar} className="size-8" />
                                        <div className="min-w-0">
                                            <p className="flex items-center gap-1.5 font-medium">
                                                {u.nickname}
                                                {u.badge && <MemberBadge />}
                                            </p>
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
                                <TableCell className="text-muted-foreground tabular">
                                    {u.membership ?
                                        <>
                                            <span className="text-foreground">{u.membership.tier.name}</span> 到{" "}
                                            {day(u.membership.endsAt)}
                                            {u.membership.autoRenew && " · 自动续费"}
                                        </>
                                    :   "—"}
                                </TableCell>
                                <TableCell>
                                    {u.status === "banned" ?
                                        <Badge variant="destructive">已封禁</Badge>
                                    :   <Badge variant="secondary">正常</Badge>}
                                </TableCell>
                                <TableCell className="text-muted-foreground tabular">{day(u.createdAt)}</TableCell>
                                <TableCell className="text-muted-foreground tabular">{date(u.lastLoginAt)}</TableCell>
                                <TableCell className="pr-5 text-right">
                                    <DropdownMenu>
                                        <DropdownMenuTrigger
                                            render={<Button variant="ghost" size="icon-sm" aria-label="操作" />}
                                        >
                                            <Ellipsis />
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="end" className="min-w-36">
                                            <DropdownMenuItem onClick={() => setGifting(u)}>赠送会员</DropdownMenuItem>
                                            <DropdownMenuSeparator />
                                            <DropdownMenuItem
                                                variant={u.status === "banned" ? "default" : "destructive"}
                                                disabled={update.isPending}
                                                onClick={() =>
                                                    update.mutate({
                                                        id: u.id,
                                                        status: u.status === "banned" ? "active" : "banned"
                                                    })
                                                }
                                            >
                                                {u.status === "banned" ? "解封" : "封禁"}
                                            </DropdownMenuItem>
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </div>
            {gifting && <GiftDialog user={gifting} onClose={() => setGifting(null)} />}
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

const giftPresets = [7, 30, 90, 365];

/** 赠送会员：记成一笔「赠送」订单，审计日志里有。自动续费中的人不能送（会和 Paddle 的扣款周期打架）。 */
function GiftDialog({ user, onClose }: { user: AdminUserView; onClose: () => void }) {
    const queryClient = useQueryClient();
    const tiers = useQuery({ queryKey: ["admin-tiers"], queryFn: () => getJson("/admin/tiers", adminTiersView) });
    const [days, setDays] = useState(30);
    const [note, setNote] = useState("");
    const tier = tiers.data?.tiers[0];
    const gift = useMutation({
        mutationFn: () => sendOnly("POST", `/admin/users/${user.id}/gift`, { tierId: tier?.id, days, note }),
        onSuccess: async () => {
            await queryClient.invalidateQueries({ queryKey: ["admin-users"] });
            onClose();
        }
    });
    const recurring = user.membership?.kind === "recurring";

    return (
        <Dialog open onOpenChange={open => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>赠送会员</DialogTitle>
                    <DialogDescription>
                        给 {user.nickname}（{user.email}）
                        {user.membership ? `，现在的会员到 ${day(user.membership.endsAt)}，会接着往后顺延` : ""}。
                    </DialogDescription>
                </DialogHeader>
                <FieldGroup>
                    <Field>
                        <FieldLabel htmlFor="gift-days">天数</FieldLabel>
                        <div className="flex flex-wrap gap-2">
                            {giftPresets.map(n => (
                                <Button
                                    key={n}
                                    type="button"
                                    size="sm"
                                    variant={days === n ? "default" : "outline"}
                                    onClick={() => setDays(n)}
                                >
                                    {n} 天
                                </Button>
                            ))}
                            <Input
                                id="gift-days"
                                type="number"
                                min={1}
                                max={3650}
                                value={days}
                                onChange={e => setDays(Number(e.target.value))}
                                className="w-24"
                            />
                        </div>
                    </Field>
                    <Field>
                        <FieldLabel htmlFor="gift-note">备注</FieldLabel>
                        <Input
                            id="gift-note"
                            value={note}
                            maxLength={200}
                            placeholder="例如 内测"
                            onChange={e => setNote(e.target.value)}
                        />
                        <FieldDescription>只有后台看得到，记在订单和审计日志里。</FieldDescription>
                    </Field>
                </FieldGroup>
                {recurring && <p className="text-sm text-muted-foreground">这个人开着 Paddle 自动续费，不能再赠送。</p>}
                {gift.isError && <p className="text-sm text-destructive">{errorText(gift.error)}</p>}
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>
                        取消
                    </Button>
                    <Button
                        disabled={!tier || recurring || !(days >= 1 && days <= 3650) || gift.isPending}
                        onClick={() => gift.mutate()}
                    >
                        赠送 {days} 天{tier ? tier.name : ""}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
