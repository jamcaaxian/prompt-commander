import type { Deps } from "../deps";
import { pollPaddleEvents, sendExpiryReminders } from "./events";
import { alipayOrdersToCheck, closeStalePaddleOrders, syncAlipayOrder } from "./orders";
import { syncPaddlePrices } from "./tiers";

// api 进程里的后台任务。起了几个 api 也只有一个在跑（Redis 锁），锁的有效期比任务间隔短，挂掉的进程不会一直占着。

type Task = { name: string; everyMs: number; run: (deps: Deps) => Promise<void> };

const tasks: Task[] = [
    {
        // 局域网里收不到支付宝通知：待付款的单每 20 秒向支付宝查一次，到账、超时关单都在这里
        name: "alipay-orders",
        everyMs: 15_000,
        run: async deps => {
            for (const order of await alipayOrdersToCheck(deps.db)) {
                await syncAlipayOrder(deps, order).catch(error =>
                    console.warn(JSON.stringify({ msg: "alipay query failed", order: order.id, error: String(error) }))
                );
            }
        }
    },
    {
        name: "paddle-events",
        everyMs: 30_000,
        run: async deps => {
            await pollPaddleEvents(deps);
            await closeStalePaddleOrders(deps.db);
        }
    },
    // 保存档位时没同步成功的 Paddle 价格（比如那时还没录密钥），在这里补
    { name: "paddle-prices", everyMs: 5 * 60_000, run: deps => syncPaddlePrices(deps) },
    { name: "expiry-reminders", everyMs: 3600_000, run: deps => sendExpiryReminders(deps) }
];

export function startBillingWorkers(deps: Deps): () => void {
    const timers: NodeJS.Timeout[] = [];
    let stopped = false;
    for (const task of tasks) {
        let running = false;
        const tick = async () => {
            if (running || stopped) return;
            const lock = `worker:${task.name}`;
            const got = await deps.redis
                .set(lock, "1", "PX", Math.max(task.everyMs - 1000, 5000), "NX")
                .catch(() => null);
            if (!got) return;
            running = true;
            try {
                await task.run(deps);
            } catch (error) {
                console.error(JSON.stringify({ msg: "worker failed", task: task.name, error: String(error) }));
            } finally {
                running = false;
            }
        };
        // 启动后错开一点再跑第一次，不和迁移、启动抢
        timers.push(setTimeout(() => void tick(), 5000 + timers.length * 2000));
        timers.push(setInterval(() => void tick(), task.everyMs));
    }
    return () => {
        stopped = true;
        for (const t of timers) clearTimeout(t);
    };
}
