import type { QueryClient } from "@tanstack/react-query";
import {
    createRootRouteWithContext,
    createRoute,
    createRouter,
    lazyRouteComponent,
    Outlet,
    redirect
} from "@tanstack/react-router";
import { Shell } from "./components/shell";
import { meQuery } from "./lib/session";
import { Landing } from "./pages/landing";
import { Lobby } from "./pages/lobby";
import { Login } from "./pages/login";
import { gameSearch } from "./pages/game-search";
import { Me } from "./pages/me";
import { Register } from "./pages/register";
import { Setup } from "./pages/setup";
import { Watch } from "./pages/watch";

type Context = { queryClient: QueryClient };

const root = createRootRouteWithContext<Context>()({ component: Outlet });

// 已登录就不该再看到首页和登录注册页
const guestOnly = async ({ context }: { context: Context }) => {
    if (await context.queryClient.ensureQueryData(meQuery)) throw redirect({ to: "/lobby" });
};

const landing = createRoute({ getParentRoute: () => root, path: "/", beforeLoad: guestOnly, component: Landing });
const login = createRoute({ getParentRoute: () => root, path: "/login", beforeLoad: guestOnly, component: Login });
const register = createRoute({
    getParentRoute: () => root,
    path: "/register",
    beforeLoad: guestOnly,
    component: Register
});
const setup = createRoute({
    getParentRoute: () => root,
    path: "/setup",
    validateSearch: (search: Record<string, unknown>) => ({
        token: typeof search.token === "string" ? search.token : ""
    }),
    component: Setup
});

const requireSignIn = async ({ context }: { context: Context }) => {
    if (!(await context.queryClient.ensureQueryData(meQuery))) throw redirect({ to: "/login" });
};

const signedIn = createRoute({
    getParentRoute: () => root,
    id: "signed-in",
    beforeLoad: requireSignIn,
    component: Shell
});
const lobby = createRoute({ getParentRoute: () => signedIn, path: "/lobby", component: Lobby });
const me = createRoute({ getParentRoute: () => signedIn, path: "/me", component: Me });
const watch = createRoute({ getParentRoute: () => signedIn, path: "/watch", component: Watch });
// 对局是全屏画面，不套大厅的外壳；3D 引擎比较大，进对局时才下载
const game = createRoute({
    getParentRoute: () => root,
    path: "/game",
    beforeLoad: requireSignIn,
    validateSearch: gameSearch,
    component: lazyRouteComponent(() => import("./pages/game"), "GamePage")
});

const routeTree = root.addChildren([landing, login, register, setup, game, signedIn.addChildren([lobby, me, watch])]);

export const createAppRouter = (queryClient: QueryClient) =>
    createRouter({ routeTree, context: { queryClient }, defaultPreload: "intent" });

declare module "@tanstack/react-router" {
    interface Register {
        router: ReturnType<typeof createAppRouter>;
    }
}
