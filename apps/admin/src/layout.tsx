import { AvatarMark } from "@pc/ui/components/avatar-mark";
import { SimpleForm } from "@pc/ui/components/simple-form";
import { ApiFailure, getJson, sendJson, userView } from "@pc/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet } from "@tanstack/react-router";
import { BrainCircuit, ChartColumn, CreditCard, Gem, ReceiptText, ScrollText, Settings2, Users } from "lucide-react";

const nav = [
    { to: "/users", label: "用户", icon: Users },
    { to: "/orders", label: "订单", icon: ReceiptText },
    { to: "/tiers", label: "订阅档位", icon: Gem },
    { to: "/payments", label: "付款方式", icon: CreditCard },
    { to: "/site", label: "站点设置", icon: Settings2 },
    { to: "/model", label: "模型设置", icon: BrainCircuit },
    { to: "/model-usage", label: "模型用量", icon: ChartColumn },
    { to: "/audit-logs", label: "审计日志", icon: ScrollText }
] as const;

export function Layout() {
    const queryClient = useQueryClient();
    const me = useQuery({
        queryKey: ["me"],
        queryFn: () =>
            getJson("/me", userView).catch((e: unknown) => {
                if (e instanceof ApiFailure && e.status === 401) return null;
                throw e;
            })
    });

    if (me.isPending) return null;
    if (!me.data) {
        return (
            <Centered title="登录管理后台">
                <SimpleForm
                    submit="登录"
                    fields={[
                        { name: "email", label: "邮箱", type: "email", autoComplete: "email" },
                        { name: "password", label: "密码", type: "password", autoComplete: "current-password" }
                    ]}
                    onSubmit={async values => {
                        queryClient.setQueryData(["me"], await sendJson("POST", "/auth/login", values, userView));
                    }}
                />
            </Centered>
        );
    }
    if (me.data.role !== "admin") {
        return (
            <Centered title="无权限">
                <p className="text-sm text-muted-foreground">
                    {me.data.nickname} 不是管理员。
                    <a href="/" className="text-foreground underline-offset-4 hover:underline">
                        返回游戏
                    </a>
                </p>
            </Centered>
        );
    }

    return (
        <div className="grid min-h-svh md:grid-cols-[240px_1fr]">
            <aside className="flex flex-col border-r border-border bg-card/40 p-4">
                <p className="px-3 pt-2 pb-6 text-sm font-semibold tracking-tight">管理后台</p>
                <nav className="grid gap-1">
                    {nav.map(item => (
                        <Link
                            key={item.to}
                            to={item.to}
                            className="flex items-center gap-2.5 rounded-full px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            activeProps={{ className: "bg-muted text-foreground" }}
                        >
                            <item.icon className="size-4" />
                            {item.label}
                        </Link>
                    ))}
                </nav>
                <div className="mt-auto flex items-center gap-2.5 px-2 pt-6 text-sm">
                    <AvatarMark avatar={me.data.avatar} className="size-8" />
                    <span className="truncate">{me.data.nickname}</span>
                    <a href="/" className="ml-auto text-xs text-muted-foreground hover:text-foreground">
                        返回游戏
                    </a>
                </div>
            </aside>
            <main className="min-w-0 px-6 py-8 md:px-10">
                <Outlet />
            </main>
        </div>
    );
}

function Centered({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <div className="flex min-h-svh items-center justify-center px-5">
            <div className="w-full max-w-sm rounded-4xl bg-card p-6 shadow-md ring-1 ring-foreground/10">
                <h1 className="mb-6 text-lg font-medium">{title}</h1>
                {children}
            </div>
        </div>
    );
}

export function PageTitle({ title, description }: { title: string; description?: string }) {
    return (
        <div className="mb-8">
            <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
            {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
        </div>
    );
}
