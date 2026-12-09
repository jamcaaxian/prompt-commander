import { Button } from "@pc/ui/components/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle
} from "@pc/ui/components/dialog";
import { errorText } from "@pc/ui/lib/error-text";
import { getJson, purchaseView, sendOnly, type CheckoutView, type PurchaseView } from "@pc/protocol";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CircleCheck, ExternalLink, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { longDate, membershipQuery, money, orderTitle } from "../lib/billing";

/** 每 2 秒问一次服务端订单状态；服务端顺手去渠道查单。付款结果只认服务端。 */
function useOrder(initial: PurchaseView, onPaid: () => void) {
    const order = useQuery({
        queryKey: ["order", initial.id],
        queryFn: () => getJson(`/orders/${initial.id}`, purchaseView),
        initialData: initial,
        refetchInterval: q => (q.state.data?.status === "pending" ? 2000 : false)
    });
    const told = useRef(false);
    useEffect(() => {
        if (order.data.status === "paid" && !told.current) {
            told.current = true;
            onPaid();
        }
    }, [order.data.status, onPaid]);
    return order.data;
}

function useCountdown(deadline: string | null) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, []);
    if (!deadline) return null;
    const left = Math.max(0, Math.floor((new Date(deadline).getTime() - now) / 1000));
    return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

function Paid({ onClose }: { onClose: () => void }) {
    const membership = useQuery(membershipQuery);
    return (
        <>
            <div className="grid justify-items-center gap-3 py-6 text-center">
                <CircleCheck className="size-12 text-emerald-300" />
                <p className="text-base font-medium">会员已开通</p>
                <p className="text-sm text-muted-foreground">
                    {membership.data?.endsAt ? `有效期到 ${longDate(membership.data.endsAt)}` : "马上就能打字指挥了"}
                </p>
            </div>
            <DialogFooter>
                <Button onClick={onClose}>好的</Button>
            </DialogFooter>
        </>
    );
}

/** 支付宝：弹窗里嵌支付宝的二维码页，手机扫码付；也能打开完整收银台登录账号付。 */
export function AlipayDialog({
    checkout,
    onClose,
    onPaid
}: {
    checkout: Extract<CheckoutView, { channel: "alipay" }>;
    onClose: () => void;
    onPaid: () => void;
}) {
    const order = useOrder(checkout.order, onPaid);
    const countdown = useCountdown(order.expiresAt);
    const cancel = useMutation({
        mutationFn: () => sendOnly("POST", `/orders/${order.id}/cancel`),
        onSuccess: onClose
    });

    return (
        <Dialog open onOpenChange={open => !open && onClose()}>
            <DialogContent className="sm:max-w-sm">
                <DialogHeader>
                    <DialogTitle>支付宝付款</DialogTitle>
                    <DialogDescription>
                        {orderTitle(order)} · {money(order.amount, order.currency)}
                    </DialogDescription>
                </DialogHeader>
                {order.status === "paid" ?
                    <Paid onClose={onClose} />
                : order.status === "pending" ?
                    <>
                        <div className="grid justify-items-center gap-4">
                            <div className="grid size-[212px] place-items-center overflow-hidden rounded-3xl bg-white">
                                {/*
                                  支付宝的二维码页实际高 193px，视口给 200 不出滚动条。
                                  它是支付宝域名下的页面，要跑脚本、带自己的 Cookie 轮询扫码结果，所以同时放开 scripts 和 same-origin：
                                  这两个一起放开只对同源页面危险，跨源页面拿不到我们的页面。和 waao-studio 的做法一致。
                                */}
                                <iframe
                                    title="支付宝付款二维码"
                                    src={checkout.qrUrl}
                                    width={188}
                                    height={200}
                                    className="-mb-3 border-0"
                                    // oxlint-disable-next-line react/iframe-missing-sandbox
                                    sandbox="allow-scripts allow-same-origin allow-forms"
                                />
                            </div>
                            <p className="text-sm">打开支付宝扫一扫</p>
                            <p className="text-xs text-muted-foreground tabular">
                                请在 {countdown} 内付款，超时订单自动关闭
                            </p>
                        </div>
                        <DialogFooter className="sm:justify-between">
                            <Button variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
                                取消订单
                            </Button>
                            <Button
                                variant="outline"
                                render={
                                    <a
                                        href={checkout.pageUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        aria-label="在支付宝网页付款"
                                    />
                                }
                                nativeButton={false}
                            >
                                在支付宝网页付款
                                <ExternalLink />
                            </Button>
                        </DialogFooter>
                        {cancel.isError && <p className="text-sm text-destructive">{errorText(cancel.error)}</p>}
                    </>
                :   <>
                        <p className="py-6 text-center text-sm text-muted-foreground">
                            订单已关闭{order.status === "refunded" ? "并退款" : ""}。没有付款的话不会扣钱。
                        </p>
                        <DialogFooter>
                            <Button onClick={onClose}>关闭</Button>
                        </DialogFooter>
                    </>
                }
            </DialogContent>
        </Dialog>
    );
}

/** Paddle 的结账弹窗关掉以后，等服务端从 Paddle 拉到这笔交易。 */
export function PaddleDialog({
    checkout,
    onClose,
    onPaid
}: {
    checkout: Extract<CheckoutView, { channel: "paddle" }>;
    onClose: () => void;
    onPaid: () => void;
}) {
    const order = useOrder(checkout.order, onPaid);
    return (
        <Dialog open onOpenChange={open => !open && onClose()}>
            <DialogContent className="sm:max-w-sm">
                <DialogHeader>
                    <DialogTitle>Paddle 订阅</DialogTitle>
                    <DialogDescription>
                        {orderTitle(order)} · {money(order.amount, order.currency)}
                    </DialogDescription>
                </DialogHeader>
                {order.status === "paid" ?
                    <Paid onClose={onClose} />
                :   <>
                        <div className="grid justify-items-center gap-3 py-6 text-center">
                            <LoaderCircle className="size-8 animate-spin text-muted-foreground" />
                            <p className="text-sm">正在确认付款</p>
                            <p className="text-xs text-muted-foreground">
                                付完通常几秒内开通。没有付款就关掉，不会扣钱。
                            </p>
                        </div>
                        <DialogFooter>
                            <Button variant="outline" onClick={onClose}>
                                关闭
                            </Button>
                        </DialogFooter>
                    </>
                }
            </DialogContent>
        </Dialog>
    );
}
