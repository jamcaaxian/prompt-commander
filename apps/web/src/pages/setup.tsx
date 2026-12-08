import { getJson, sendJson, setupStatus, userView } from "@pc/protocol";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { AuthLayout } from "../components/auth-layout";
import { SimpleForm } from "@pc/ui/components/simple-form";

const route = getRouteApi("/setup");

export function Setup() {
    const { token } = route.useSearch();
    const status = useQuery({ queryKey: ["setup"], queryFn: () => getJson("/setup", setupStatus) });

    if (status.data && !status.data.needed) {
        return (
            <AuthLayout title="管理员已经创建过了" description="用管理员账号登录后进入后台。">
                <a href="/admin/" className="text-sm underline-offset-4 hover:underline">
                    打开管理后台
                </a>
            </AuthLayout>
        );
    }
    if (!token) {
        return (
            <AuthLayout title="缺少设置链接" description="请用 api 服务启动日志里打印的完整链接打开这个页面。">
                <p className="text-sm text-muted-foreground">链接 24 小时内有效，重启服务会生成新的链接。</p>
            </AuthLayout>
        );
    }
    return (
        <AuthLayout title="创建第一个管理员" description="这个账号可以进入管理后台，配置站点、用户和以后的订阅。">
            <SimpleForm
                submit="创建并进入后台"
                fields={[
                    { name: "email", label: "邮箱", type: "email", autoComplete: "email" },
                    { name: "nickname", label: "代号", autoComplete: "nickname", minLength: 2, maxLength: 16 },
                    {
                        name: "password",
                        label: "密码",
                        type: "password",
                        autoComplete: "new-password",
                        hint: "至少 8 位",
                        minLength: 8,
                        maxLength: 128
                    }
                ]}
                onSubmit={async values => {
                    await sendJson("POST", "/setup", { ...values, token }, userView);
                    window.location.assign("/admin/");
                }}
            />
        </AuthLayout>
    );
}
