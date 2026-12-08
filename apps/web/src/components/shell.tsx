import { AvatarMark } from "@pc/ui/components/avatar-mark";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger
} from "@pc/ui/components/dropdown-menu";
import { sendOnly } from "@pc/protocol";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, Outlet, useNavigate } from "@tanstack/react-router";
import { LogOut, Settings2, UserRound } from "lucide-react";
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
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="min-w-44">
                            <DropdownMenuItem onClick={() => void navigate({ to: "/me" })}>
                                <UserRound />
                                个人资料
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
            <main className="mx-auto max-w-6xl px-6 py-10">
                <Outlet />
            </main>
        </div>
    );
}
