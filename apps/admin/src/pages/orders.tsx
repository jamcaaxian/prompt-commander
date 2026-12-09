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
    DropdownMenuTrigger
} from "@pc/ui/components/dropdown-menu";
import { Field, FieldDescription, FieldLabel } from "@pc/ui/components/field";
import { Input } from "@pc/ui/components/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@pc/ui/components/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@pc/ui/components/table";
import { Textarea } from "@pc/ui/components/textarea";
import { errorText } from "@pc/ui/lib/error-text";
import {
    adminPurchaseView,
    getJson,
    orderChannels,
    orderStatuses,
    page as pageOf,
    sendJson,
    type AdminPurchaseView,
    type Currency,
    type OrderChannel,
    type OrderStatus
} from "@pc/protocol";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ellipsis } from "lucide-react";
import { useState } from "react";
import { PageTitle } from "../layout";

const size = 20;
const statusText: Record<OrderStatus, string> = {
    pending: "待付款",
    paid: "已付款",
    closed: "已关闭",
    refunded: "已退款"
};
const channelText: Record<OrderChannel, string> = { alipay: "支付宝", paddle: "Paddle", gift: "赠送" };
const statusItems = { all: "全部状态", ...statusText };
const channelItems = { all: "全部方式", ...channelText };
const statusVariant: Record<OrderStatus, "secondary" | "outline" | "destructive"> = {
    pending: "outline",
    paid: "secondary",
    closed: "outline",
    refunded: "destructive"
};
const money = (amount: number, currency: Currency) => `${currency === "CNY" ? "¥" : "$"}${(amount / 100).toFixed(2)}`;
const date = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" }) : "—";

function content(o: AdminPurchaseView): string {
    if (o.channel === "gift") return `${o.tier.name} · 赠送 ${o.days ?? 0} 天`;
    if (o.channel === "paddle") return `${o.tier.name} · ${o.months === 12 ? "年付" : "月付"}`;
    return `${o.tier.name} · ${o.months ?? 0} 个月`;
}

export function Orders() {
    const queryClient = useQueryClient();
    const [q, setQ] = useState("");
    const [status, setStatus] = useState<OrderStatus | "all">("all");
    const [channel, setChannel] = useState<OrderChannel | "all">("all");
    const [page, setPage] = useState(1);
    const [refunding, setRefunding] = useState<AdminPurchaseView | null>(null);
    const list = useQuery({
        queryKey: ["admin-orders", q, status, channel, page],
        queryFn: () =>
            getJson(
                `/admin/orders?${new URLSearchParams({ q, status, channel, page: String(page), size: String(size) })}`,
                pageOf(adminPurchaseView)
            ),
        placeholderData: keepPreviousData
    });
    const act = useMutation({
        mutationFn: (v: { id: string; action: "query" | "close" }) =>
            sendJson("POST", `/admin/orders/${v.id}/${v.action}`, {}, adminPurchaseView),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin-orders"] })
    });
    const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / size));

    return (
        <>
            <PageTitle title="订单" description={list.data ? `共 ${list.data.total} 笔` : undefined} />
            <div className="mb-5 flex flex-wrap items-center gap-2">
                <form
                    className="flex min-w-72 flex-1 gap-2 sm:max-w-md"
                    onSubmit={e => {
                        e.preventDefault();
                        const value = new FormData(e.currentTarget).get("q");
                        setQ(typeof value === "string" ? value.trim() : "");
                        setPage(1);
                    }}
                >
                    <Input name="q" placeholder="搜索订单号、邮箱或代号" aria-label="搜索订单号、邮箱或代号" />
                    <Button type="submit" variant="secondary">
                        搜索
                    </Button>
                </form>
                <Select
                    items={statusItems}
                    value={status}
                    onValueChange={v => {
                        if (!v) return;
                        setStatus(v);
                        setPage(1);
                    }}
                >
                    <SelectTrigger className="w-32" aria-label="状态">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectGroup>
                            <SelectItem value="all">全部状态</SelectItem>
                            {orderStatuses.map(s => (
                                <SelectItem key={s} value={s}>
                                    {statusText[s]}
                                </SelectItem>
                            ))}
                        </SelectGroup>
                    </SelectContent>
                </Select>
                <Select
                    items={channelItems}
                    value={channel}
                    onValueChange={v => {
                        if (!v) return;
                        setChannel(v);
                        setPage(1);
                    }}
                >
                    <SelectTrigger className="w-32" aria-label="方式">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectGroup>
                            <SelectItem value="all">全部方式</SelectItem>
                            {orderChannels.map(c => (
                                <SelectItem key={c} value={c}>
                                    {channelText[c]}
                                </SelectItem>
                            ))}
                        </SelectGroup>
                    </SelectContent>
                </Select>
            </div>
            {act.isError && <p className="mb-4 text-sm text-destructive">{errorText(act.error)}</p>}
            <div className="overflow-x-auto rounded-3xl ring-1 ring-foreground/10">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="pl-5">订单</TableHead>
                            <TableHead>用户</TableHead>
                            <TableHead>方式</TableHead>
                            <TableHead className="text-right">金额</TableHead>
                            <TableHead>状态</TableHead>
                            <TableHead>下单</TableHead>
                            <TableHead>付款</TableHead>
                            <TableHead className="pr-5" />
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {list.data?.items.map(o => (
                            <TableRow key={o.id}>
                                <TableCell className="pl-5">
                                    <p className="font-medium">{content(o)}</p>
                                    <p className="font-mono text-xs text-muted-foreground">{o.id}</p>
                                </TableCell>
                                <TableCell>
                                    <p>{o.user.nickname}</p>
                                    <p className="text-xs text-muted-foreground">{o.user.email}</p>
                                </TableCell>
                                <TableCell>{channelText[o.channel]}</TableCell>
                                <TableCell className="text-right tabular">
                                    {o.channel === "gift" ? "—" : money(o.amount, o.currency)}
                                </TableCell>
                                <TableCell>
                                    <Badge variant={statusVariant[o.status]}>{statusText[o.status]}</Badge>
                                </TableCell>
                                <TableCell className="text-muted-foreground tabular">{date(o.createdAt)}</TableCell>
                                <TableCell className="text-muted-foreground tabular">{date(o.paidAt)}</TableCell>
                                <TableCell className="pr-5 text-right">
                                    <DropdownMenu>
                                        <DropdownMenuTrigger
                                            render={<Button variant="ghost" size="icon-sm" aria-label="操作" />}
                                        >
                                            <Ellipsis />
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="end" className="min-w-36">
                                            {o.channel !== "gift" && (
                                                <DropdownMenuItem
                                                    onClick={() => act.mutate({ id: o.id, action: "query" })}
                                                >
                                                    向渠道查单
                                                </DropdownMenuItem>
                                            )}
                                            {o.status === "pending" && (
                                                <DropdownMenuItem
                                                    onClick={() => act.mutate({ id: o.id, action: "close" })}
                                                >
                                                    关单
                                                </DropdownMenuItem>
                                            )}
                                            {o.status === "paid" && (
                                                <DropdownMenuItem onClick={() => setRefunding(o)}>
                                                    记录退款
                                                </DropdownMenuItem>
                                            )}
                                            {o.note && (
                                                <p className="px-3 py-2 text-xs text-muted-foreground">
                                                    备注：{o.note}
                                                </p>
                                            )}
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </div>
            {refunding && <RefundDialog order={refunding} onClose={() => setRefunding(null)} />}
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

/** 退款先在渠道后台手工退，这里只记一笔，并收回这笔订单给的会员时间。 */
function RefundDialog({ order, onClose }: { order: AdminPurchaseView; onClose: () => void }) {
    const queryClient = useQueryClient();
    const [note, setNote] = useState("");
    const refund = useMutation({
        mutationFn: () => sendJson("POST", `/admin/orders/${order.id}/refund`, { note }, adminPurchaseView),
        onSuccess: async () => {
            await queryClient.invalidateQueries({ queryKey: ["admin-orders"] });
            onClose();
        }
    });
    return (
        <Dialog open onOpenChange={open => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>记录退款</DialogTitle>
                    <DialogDescription>
                        {content(order)} · {money(order.amount, order.currency)} · {order.user.nickname}
                    </DialogDescription>
                </DialogHeader>
                <p className="text-sm text-muted-foreground">
                    这里不会真的退钱：先在{channelText[order.channel]}
                    后台退款，再回来记录。记录后这笔订单给的会员时间会收回
                    {order.channel === "paddle" ? "，Paddle 的自动续费也会取消" : ""}。
                </p>
                <Field>
                    <FieldLabel htmlFor="refund-note">说明</FieldLabel>
                    <Textarea
                        id="refund-note"
                        rows={2}
                        maxLength={200}
                        placeholder="例如 玩家误购，已在支付宝后台全额退款"
                        value={note}
                        onChange={e => setNote(e.target.value)}
                    />
                    <FieldDescription>记在订单和审计日志里。</FieldDescription>
                </Field>
                {refund.isError && <p className="text-sm text-destructive">{errorText(refund.error)}</p>}
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>
                        取消
                    </Button>
                    <Button
                        variant="destructive"
                        disabled={note.trim() === "" || refund.isPending}
                        onClick={() => refund.mutate()}
                    >
                        记录退款
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
