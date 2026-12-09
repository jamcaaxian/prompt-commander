import { createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router";
import { Layout } from "./layout";
import { AuditLogs } from "./pages/audit-logs";
import { Model } from "./pages/model";
import { ModelUsage } from "./pages/model-usage";
import { Site } from "./pages/site";
import { Users } from "./pages/users";

const root = createRootRoute({ component: Layout });
const index = createRoute({
    getParentRoute: () => root,
    path: "/",
    beforeLoad: () => {
        throw redirect({ to: "/users" });
    }
});
const users = createRoute({ getParentRoute: () => root, path: "/users", component: Users });
const site = createRoute({ getParentRoute: () => root, path: "/site", component: Site });
const model = createRoute({ getParentRoute: () => root, path: "/model", component: Model });
const usage = createRoute({ getParentRoute: () => root, path: "/model-usage", component: ModelUsage });
const audit = createRoute({ getParentRoute: () => root, path: "/audit-logs", component: AuditLogs });

export const router = createRouter({
    routeTree: root.addChildren([index, users, site, model, usage, audit]),
    basepath: "/admin"
});

declare module "@tanstack/react-router" {
    interface Register {
        router: typeof router;
    }
}
