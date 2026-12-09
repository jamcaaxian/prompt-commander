import { AvatarMark } from "@pc/ui/components/avatar-mark";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger
} from "@pc/ui/components/dropdown-menu";
import { Button } from "@pc/ui/components/button";
import { MemberBadge } from "@pc/ui/components/member-badge";
import { sendOnly } from "@pc/protocol";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, Outlet, useNavigate } from "@tanstack/react-router";
import { Crown, LogOut, Settings2, UserRound } from "lucide-react";
import { daysLeft, longDate, membershipQuery } from "../lib/billing";
import { meQuery } from "../lib/session";
import { Backdrop } from "./backdrop";
import { Brand } from "./brand";

/** 登录后的页面框架：顶栏 + 内容。 */
export function Shell() {
    const { data: me } = useSuspenseQuery(meQuery);
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    if (!me) return null;

    const logout = async () => {
        await sendOnly("POST", "/auth/logout");
        queryClient.setQueryData(meQuery.queryKey, null);
        await navigate({ to: "/" });
    };

    return (
        <div className="relative min-h-svh">
            <Backdrop />
            <header className="sticky top-0 z-20 border-b border-border bg-background/70 backdrop-blur-xl">
                <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6">
                    <Link to="/lobby" className="rounded-full">
                        <Brand />
                    </Link>
                    <DropdownMenu>
                        <DropdownMenuTrigger className="flex items-center gap-2.5 rounded-full py-1 pr-3 pl-1 text-sm transition-colors hover:bg-muted">
                            <AvatarMark avatar={me.avatar} className="size-8" />
                            {me.nickname}
                            {me.badge && <MemberBadge />}
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="min-w-44">
                            <DropdownMenuItem onClick={() => void navigate({ to: "/me" })}>
                                <UserRound />
                                个人资料
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => void navigate({ to: "/membership" })}>
                                <Crown />
                                会员
                            </DropdownMenuItem>
                            {me.role === "admin" && (
                                <DropdownMenuItem onClick={() => window.location.assign("/admin/")}>
                                    <Settings2 />
                                    管理后台
                                </DropdownMenuItem>
                            )}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onClick={() => void logout()}>
                                <LogOut />
                                退出登录
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            </header>
            <ExpiryBar />
            <main className="mx-auto max-w-6xl px-6 py-10">
                <Outlet />
            </main>
        </div>
    );
}

/** 到期前 7 天起在顶栏下面提醒续费；自动续费开着时不提醒。 */
function ExpiryBar() {
    const membership = useQuery(membershipQuery);
    const m = membership.data;
    if (!m?.endsAt || m.autoRenew) return null;
    const left = daysLeft(m.endsAt);
    if (left > 7) return null;
    return (
        <div className="border-b border-amber-200/15 bg-amber-300/8">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-6 py-2.5 text-sm">
                <p>
                    会员将于 {longDate(m.endsAt)} 到期{left <= 1 ? "，明天起" : "，到期后"}不能再打字指挥队员。
                </p>
                <Button size="sm" variant="outline" render={<Link to="/membership" />} nativeButton={false}>
                    {m.kind === "recurring" ? "恢复自动续费" : "续费"}
                </Button>
            </div>
        </div>
    );
}
