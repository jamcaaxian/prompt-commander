import {
    getJson,
    membershipView,
    purchaseList,
    storeView,
    type Currency,
    type PurchaseView,
    type PaymentChannel,
    type TierPriceView
} from "@pc/protocol";
import { queryOptions } from "@tanstack/react-query";

export const membershipQuery = queryOptions({
    queryKey: ["membership"],
    queryFn: () => getJson("/membership", membershipView),
    staleTime: 30_000
});

export const storeQuery = queryOptions({
    queryKey: ["store"],
    queryFn: () => getJson("/store", storeView),
    staleTime: 60_000
});

export const myOrdersQuery = queryOptions({
    queryKey: ["my-orders"],
    queryFn: () => getJson("/me/orders", purchaseList)
});

const symbols: Record<Currency, string> = { CNY: "¥", USD: "$" };

/** 金额（分）显示成「¥18」「¥16.50」「$2.99」。 */
export function money(amount: number, currency: Currency): string {
    const value = amount / 100;
    return `${symbols[currency]}${Number.isInteger(value) ? value : value.toFixed(2)}`;
}

export const channelName: Record<PaymentChannel | "gift", string> = {
    alipay: "支付宝",
    paddle: "Paddle",
    gift: "赠送"
};

/** 支付宝：「3 个月」；Paddle：「每月」「每年」。 */
export function periodText(price: Pick<TierPriceView, "channel" | "months">): string {
    if (price.channel === "paddle")
        return (
            price.months === 12 ? "每年"
            : price.months === 1 ? "每月"
            : `每 ${price.months} 个月`
        );
    return `${price.months} 个月`;
}

/** 订单内容：「会员 · 3 个月」「会员 · 赠送 30 天」「会员 · 年付」。 */
export function orderTitle(order: PurchaseView): string {
    if (order.channel === "gift") return `${order.tier.name} · 赠送 ${order.days ?? 0} 天`;
    if (order.channel === "paddle") return `${order.tier.name} · ${order.months === 12 ? "年付" : "月付"}`;
    return `${order.tier.name} · ${order.months ?? 0} 个月`;
}

export function longDate(iso: string): string {
    return new Date(iso).toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" });
}

export function daysLeft(iso: string, now = Date.now()): number {
    return Math.ceil((new Date(iso).getTime() - now) / 86_400_000);
}
