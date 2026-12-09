import { Alert, AlertAction, AlertDescription, AlertTitle } from "@pc/ui/components/alert";
import { Badge } from "@pc/ui/components/badge";
import { Button } from "@pc/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@pc/ui/components/card";
import { Progress } from "@pc/ui/components/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@pc/ui/components/table";
import { errorText } from "@pc/ui/lib/error-text";
import { cn } from "@pc/ui/lib/utils";
import {
    checkoutView,
    getJson,
    membershipView,
    sendJson,
    sendOnly,
    type CheckoutView,
    type Entitlements,
    type MembershipView,
    type OrderStatus,
    type PaymentChannel,
    type TierPriceView,
    type TierView,
    type StoreView
} from "@pc/protocol";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Check, Crown, MailWarning } from "lucide-react";
import { useState } from "react";
import { AlipayDialog, PaddleDialog } from "../components/checkout";
import {
    channelName,
    daysLeft,
    longDate,
    membershipQuery,
    money,
    myOrdersQuery,
    orderTitle,
    periodText,
    storeQuery
} from "../lib/billing";
import { openPaddleCheckout } from "../lib/paddle";
import { meQuery } from "../lib/session";

export function Membership() {
    const queryClient = useQueryClient();
    const [checkout, setCheckout] = useState<CheckoutView | null>(null);
    const refresh = () =>
        Promise.all(
            [membershipQuery, myOrdersQuery, meQuery].map(q => queryClient.invalidateQueries({ queryKey: q.queryKey }))
        );

    return (
        <div className="grid animate-in gap-5 duration-500 fade-in-0">
            <div>
                <p className="text-sm text-muted-foreground">会员</p>
                <h1 className="mt-1 text-3xl font-semibold tracking-tight">打字指挥你的队员</h1>
            </div>
            <Status />
            <Tiers onCheckout={setCheckout} />
            <Orders onResume={setCheckout} />
            {checkout?.channel === "alipay" && (
                <AlipayDialog
                    checkout={checkout}
                    onClose={() => {
                        setCheckout(null);
                        void refresh();
                    }}
                    onPaid={() => void refresh()}
                />
            )}
            {checkout?.channel === "paddle" && (
                <PaddleDialog
                    checkout={checkout}
                    onClose={() => {
                        setCheckout(null);
                        void refresh();
                    }}
                    onPaid={() => void refresh()}
                />
            )}
        </div>
    );
}

/** 当前会员状态和今天的次数。 */
function Status() {
    const queryClient = useQueryClient();
    const { data: m } = useSuspenseQuery(membershipQuery);
    const renewal = useMutation({
        mutationFn: (action: "cancel" | "resume") =>
            sendJson("POST", `/membership/${action}-renewal`, {}, membershipView),
        onSuccess: data => queryClient.setQueryData(membershipQuery.queryKey, data)
    });

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2">
                    {m.tier ?
                        <>
                            <Crown className="size-4 text-amber-200" />
                            {m.tier.name}
                        </>
                    :   "尚未开通会员"}
                </CardTitle>
                <CardDescription>{statusLine(m)}</CardDescription>
                {m.kind === "recurring" && (
                    <CardAction>
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={renewal.isPending}
                            onClick={() => renewal.mutate(m.autoRenew ? "cancel" : "resume")}
                        >
                            {m.autoRenew ? "取消自动续费" : "恢复自动续费"}
                        </Button>
                    </CardAction>
                )}
            </CardHeader>
            <CardContent className="grid gap-3">
                {m.quota.limit > 0 ?
                    <div className="grid max-w-md gap-2">
                        <div className="flex items-baseline justify-between text-sm">
                            <span>今天的打字指挥</span>
                            <span className="text-muted-foreground tabular">
                                已用 {m.quota.used} / {m.quota.limit} 局
                            </span>
                        </div>
                        <Progress value={Math.min(100, (m.quota.used / m.quota.limit) * 100)} />
                        <p className="text-xs text-muted-foreground">
                            一局里第一次打字时扣 1 次，之后这一局随便打。北京时间 0 点重置。
                        </p>
                    </div>
                :   <p className="text-sm text-muted-foreground">
                        战术按钮、点地面和画路线随时可以用；打字指挥队员需要会员。
                    </p>
                }
                {renewal.isError && <p className="text-sm text-destructive">{errorText(renewal.error)}</p>}
            </CardContent>
        </Card>
    );
}

function statusLine(m: MembershipView): string {
    if (!m.tier || !m.endsAt) return "开通后每天可以用打字指挥队员，名字旁有会员标识，还能选会员专属头像。";
    if (m.kind === "recurring") {
        return m.autoRenew ?
                `Paddle 自动续费中，下次扣款 ${longDate(m.endsAt)}`
            :   `已取消自动续费，会员到 ${longDate(m.endsAt)} 为止`;
    }
    const left = daysLeft(m.endsAt);
    return `${longDate(m.endsAt)} 到期${left <= 7 ? `（还剩 ${left} 天）` : ""}，到期前用支付宝续费会接着往后顺延`;
}

const perkLines = (e: Entitlements) =>
    [
        e.llmMatchesPerDay > 0 && `每天 ${e.llmMatchesPerDay} 局可以打字指挥队员`,
        e.memberBadge && "名字旁的会员标识",
        e.memberAvatars && "会员专属头像",
        e.coachMode && "教练模式：一个人指挥整队",
        e.voice && "按住说话的语音指挥"
    ].filter(line => typeof line === "string");

function Tiers({ onCheckout }: { onCheckout: (c: CheckoutView) => void }) {
    const { data: store } = useSuspenseQuery(storeQuery);
    if (store.tiers.length === 0) {
        return (
            <Card>
                <CardHeader>
                    <CardTitle>暂未开放购买</CardTitle>
                    <CardDescription>管理员还没有上架会员。</CardDescription>
                </CardHeader>
            </Card>
        );
    }
    return store.tiers.map(tier => <TierCard key={tier.id} tier={tier} store={store} onCheckout={onCheckout} />);
}

function TierCard({
    tier,
    store,
    onCheckout
}: {
    tier: TierView;
    store: StoreView;
    onCheckout: (c: CheckoutView) => void;
}) {
    const { data: me } = useSuspenseQuery(meQuery);
    const { data: m } = useSuspenseQuery(membershipQuery);
    const queryClient = useQueryClient();
    const groups = (
        [
            { channel: "alipay", open: store.alipay },
            { channel: "paddle", open: store.paddle !== null }
        ] as const
    )
        .map(g => ({ ...g, prices: tier.prices.filter(p => p.channel === g.channel) }))
        .filter(g => g.open && g.prices.length > 0);
    const [picked, setPicked] = useState<string | null>(null);
    const price = tier.prices.find(p => p.id === picked) ?? null;
    const [waitingPaddle, setWaitingPaddle] = useState(false);

    const buy = useMutation({
        mutationFn: (p: TierPriceView) => sendJson("POST", "/orders", { priceId: p.id }, checkoutView),
        onSuccess: async c => {
            if (c.channel === "alipay" || !store.paddle) return onCheckout(c);
            setWaitingPaddle(true);
            await openPaddleCheckout(store.paddle, c.transactionId, {
                // 弹窗里付完或关掉，都交给等待框按服务端的订单状态收尾
                completed: () => onCheckout(c),
                closed: () => onCheckout(c)
            }).finally(() => setWaitingPaddle(false));
        },
        onSettled: () => queryClient.invalidateQueries({ queryKey: myOrdersQuery.queryKey })
    });
    const verify = useMutation({ mutationFn: () => sendOnly("POST", "/me/verify-email") });
    const blocked = price && !m.canBuy[price.channel];

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2">
                    {tier.name}
                    {m.tier?.id === tier.id && <Badge variant="secondary">当前</Badge>}
                </CardTitle>
                {tier.description && <CardDescription>{tier.description}</CardDescription>}
            </CardHeader>
            <CardContent className="grid gap-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
                <ul className="grid content-start gap-3">
                    {perkLines(tier.entitlements).map(line => (
                        <li key={line} className="flex items-start gap-2.5 text-sm">
                            <Check className="mt-0.5 size-4 shrink-0 text-emerald-300" />
                            {line}
                        </li>
                    ))}
                </ul>
                <div className="grid gap-6">
                    {groups.map(g => (
                        <PriceGroup
                            key={g.channel}
                            channel={g.channel}
                            prices={g.prices}
                            picked={picked}
                            onPick={setPicked}
                            disabled={!m.canBuy[g.channel]}
                        />
                    ))}
                    {!me?.emailVerified && (
                        <Alert>
                            <MailWarning />
                            <AlertTitle>购买前请先验证邮箱</AlertTitle>
                            <AlertDescription>
                                到期提醒和收据会发到 {me?.email}。{verify.isSuccess && " 验证邮件已发送，请查收。"}
                                {verify.isError && ` ${errorText(verify.error)}`}
                            </AlertDescription>
                            <AlertAction>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={verify.isPending}
                                    onClick={() => verify.mutate()}
                                >
                                    发送验证邮件
                                </Button>
                            </AlertAction>
                        </Alert>
                    )}
                    <div className="flex flex-wrap items-center gap-3">
                        <Button
                            size="lg"
                            disabled={!price || !!blocked || !me?.emailVerified || buy.isPending || waitingPaddle}
                            onClick={() => price && buy.mutate(price)}
                        >
                            {buyLabel(price)}
                        </Button>
                        {blocked && (
                            <span className="text-sm text-muted-foreground">{blockedText(m, price.channel)}</span>
                        )}
                        {buy.isError && <span className="text-sm text-destructive">{errorText(buy.error)}</span>}
                    </div>
                </div>
            </CardContent>
        </Card>
    );
}

function buyLabel(price: TierPriceView | null): string {
    if (!price) return "选一个时长";
    const amount = money(price.amount, price.currency);
    return price.channel === "alipay" ?
            `用支付宝付 ${amount}`
        :   `用 Paddle 订阅 ${amount}/${price.months === 12 ? "年" : "月"}`;
}

function blockedText(m: MembershipView, channel: PaymentChannel): string {
    if (m.kind === "recurring") {
        return channel === "paddle" ? "已经在自动续费，到期会自动扣下一期。" : (
                "自动续费期间不能用支付宝买；取消自动续费，到期后可以换支付宝。"
            );
    }
    return "支付宝会员期内不能开自动续费；到期后可以换 Paddle。";
}

const groupText: Record<PaymentChannel, { title: string; note: string }> = {
    alipay: { title: "支付宝", note: "人民币，一次买断，不自动续费，到期前提醒" },
    paddle: { title: "Paddle", note: "美元，自动续费，随时可以取消" }
};

function PriceGroup({
    channel,
    prices,
    picked,
    onPick,
    disabled
}: {
    channel: PaymentChannel;
    prices: TierPriceView[];
    picked: string | null;
    onPick: (id: string) => void;
    disabled: boolean;
}) {
    // 以最短的那档为基准算每月多少钱、省多少
    const base = prices.reduce<TierPriceView | null>((a, p) => (!a || p.months < a.months ? p : a), null);
    return (
        <div className={cn("grid gap-3", disabled && "opacity-50")}>
            <div className="flex items-baseline gap-2">
                <p className="text-sm font-medium">{groupText[channel].title}</p>
                <p className="text-xs text-muted-foreground">{groupText[channel].note}</p>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
                {prices.map(p => {
                    const monthly = Math.round(p.amount / p.months);
                    const saving =
                        base && p.months > base.months ? 1 - p.amount / ((base.amount / base.months) * p.months) : 0;
                    return (
                        <button
                            key={p.id}
                            type="button"
                            disabled={disabled}
                            aria-pressed={picked === p.id}
                            onClick={() => onPick(p.id)}
                            className={cn(
                                "grid gap-1 rounded-3xl bg-muted/40 p-4 text-left ring-1 ring-foreground/10 transition-[background-color,box-shadow] hover:bg-muted/70 disabled:pointer-events-none",
                                picked === p.id && "bg-muted ring-2 ring-foreground/70"
                            )}
                        >
                            <span className="text-xs text-muted-foreground">{periodText(p)}</span>
                            <span className="text-2xl font-semibold tracking-tight tabular">
                                {money(p.amount, p.currency)}
                            </span>
                            <span className="text-xs text-muted-foreground tabular">
                                {p.months > 1 ? `约 ${money(monthly, p.currency)}/月` : " "}
                                {saving >= 0.05 && (
                                    <span className="ml-1.5 text-emerald-300">省 {Math.round(saving * 100)}%</span>
                                )}
                            </span>
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

const statusText: Record<OrderStatus, string> = {
    pending: "待付款",
    paid: "已付款",
    closed: "已关闭",
    refunded: "已退款"
};

function Orders({ onResume }: { onResume: (c: CheckoutView) => void }) {
    const orders = useQuery(myOrdersQuery);
    const resume = useMutation({
        mutationFn: (id: string) => getJson(`/orders/${id}/checkout`, checkoutView),
        onSuccess: onResume
    });
    if (!orders.data?.length) return null;

    return (
        <Card>
            <CardHeader>
                <CardTitle>订单记录</CardTitle>
                <CardDescription>需要退款请联系管理员。</CardDescription>
            </CardHeader>
            <CardContent>
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>时间</TableHead>
                            <TableHead>内容</TableHead>
                            <TableHead>方式</TableHead>
                            <TableHead className="text-right">金额</TableHead>
                            <TableHead>状态</TableHead>
                            <TableHead />
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {orders.data.map(o => (
                            <TableRow key={o.id}>
                                <TableCell className="text-muted-foreground tabular">
                                    {new Date(o.createdAt).toLocaleString("zh-CN")}
                                </TableCell>
                                <TableCell>{orderTitle(o)}</TableCell>
                                <TableCell>{channelName[o.channel]}</TableCell>
                                <TableCell className="text-right tabular">
                                    {o.channel === "gift" ? "—" : money(o.amount, o.currency)}
                                </TableCell>
                                <TableCell>
                                    <Badge variant={o.status === "paid" ? "secondary" : "outline"}>
                                        {statusText[o.status]}
                                    </Badge>
                                </TableCell>
                                <TableCell className="text-right">
                                    {o.status === "pending" && o.channel === "alipay" && (
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            disabled={resume.isPending}
                                            onClick={() => resume.mutate(o.id)}
                                        >
                                            继续付款
                                        </Button>
                                    )}
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </CardContent>
        </Card>
    );
}
