import { sendJson, userView } from "@pc/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { AuthLayout } from "../components/auth-layout";
import { SimpleForm } from "@pc/ui/components/simple-form";
import { meQuery } from "../lib/session";

export function Login() {
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    return (
        <AuthLayout
            title="登录"
            description="回到你的指挥位。"
            footer={
                <div className="flex justify-between gap-4">
                    <span>
                        尚无账号？
                        <Link to="/register" className="text-foreground underline-offset-4 hover:underline">
                            立即注册
                        </Link>
                    </span>
                    <Link to="/forgot-password" className="text-foreground underline-offset-4 hover:underline">
                        忘记密码
                    </Link>
                </div>
            }
        >
            <SimpleForm
                submit="登录"
                fields={[
                    { name: "email", label: "邮箱", type: "email", autoComplete: "email" },
                    { name: "password", label: "密码", type: "password", autoComplete: "current-password" }
                ]}
                onSubmit={async values => {
                    const user = await sendJson("POST", "/auth/login", values, userView);
                    queryClient.setQueryData(meQuery.queryKey, user);
                    await navigate({ to: "/lobby" });
                }}
            />
        </AuthLayout>
    );
}
