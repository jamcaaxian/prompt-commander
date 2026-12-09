import type { StoreView } from "@pc/protocol";

// Paddle.js 只在点 Paddle 结账时才加载：脚本来自 Paddle 的 CDN，不打进我们的包。
// 下面只声明用到的那一点接口。

type PaddleEvent = { name?: string };

type PaddleGlobal = {
    Environment: { set: (environment: "sandbox" | "production") => void };
    Initialize: (options: { token: string; eventCallback?: (event: PaddleEvent) => void }) => void;
    Checkout: {
        open: (options: {
            transactionId: string;
            settings?: { displayMode?: "overlay"; theme?: "light" | "dark"; locale?: string };
        }) => void;
    };
};

declare global {
    interface Window {
        Paddle?: PaddleGlobal;
    }
}

const source = "https://cdn.paddle.com/paddle/v2/paddle.js";
let loading: Promise<PaddleGlobal> | null = null;
let listener: ((event: PaddleEvent) => void) | null = null;

function load(config: NonNullable<StoreView["paddle"]>): Promise<PaddleGlobal> {
    loading ??= new Promise((resolve, reject) => {
        const ready = () => {
            const paddle = window.Paddle;
            if (!paddle) return reject(new Error("paddle.js 没有加载出来"));
            if (config.environment === "sandbox") paddle.Environment.set("sandbox");
            paddle.Initialize({ token: config.clientToken, eventCallback: event => listener?.(event) });
            resolve(paddle);
        };
        if (window.Paddle) return ready();
        const script = document.createElement("script");
        script.src = source;
        script.async = true;
        script.addEventListener("load", ready, { once: true });
        script.addEventListener(
            "error",
            () => {
                loading = null;
                reject(new Error("paddle.js 加载失败"));
            },
            { once: true }
        );
        document.head.append(script);
    });
    return loading;
}

/**
 * 打开 Paddle 的结账弹窗。付款结果不认这里的事件，只认服务端从 Paddle 拉到的交易；
 * 这里的回调只用来知道弹窗关了还是付完了，好开始等服务端确认。
 */
export async function openPaddleCheckout(
    config: NonNullable<StoreView["paddle"]>,
    transactionId: string,
    on: { completed: () => void; closed: () => void }
): Promise<void> {
    const paddle = await load(config);
    listener = event => {
        if (event.name === "checkout.completed") on.completed();
        if (event.name === "checkout.closed") on.closed();
    };
    paddle.Checkout.open({ transactionId, settings: { displayMode: "overlay", theme: "dark", locale: "zh-Hans" } });
}
