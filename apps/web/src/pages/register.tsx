import { sendJson, userView } from "@pc/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { AuthLayout } from "../components/auth-layout";
import { SimpleForm } from "@pc/ui/components/simple-form";
import { meQuery, siteQuery } from "../lib/session";

export function Register() {
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const site = useQuery(siteQuery);
    const footer = (
        <>
            已经有账号？
            <Link to="/login" className="text-foreground underline-offset-4 hover:underline">
                去登录
            </Link>
        </>
    );
    if (site.data && !site.data.registrationOpen) {
        return (
            <AuthLayout title="暂时不开放注册" description="这个服务器现在只对受邀的玩家开放。" footer={footer}>
                <p className="text-sm text-muted-foreground">有问题请联系服务器的管理员。</p>
            </AuthLayout>
        );
    }
    return (
        <AuthLayout title="注册" description="一个邮箱，一个代号，马上开打。" footer={footer}>
            <SimpleForm
                submit="注册并进入"
                fields={[
                    { name: "email", label: "邮箱", type: "email", autoComplete: "email" },
                    {
                        name: "nickname",
                        label: "代号",
                        autoComplete: "nickname",
                        hint: "2–16 个字，中英文、数字、下划线或连字符",
                        minLength: 2,
                        maxLength: 16
                    },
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
                    const user = await sendJson("POST", "/auth/register", values, userView);
                    queryClient.setQueryData(meQuery.queryKey, user);
                    await navigate({ to: "/lobby" });
                }}
            />
        </AuthLayout>
    );
}
