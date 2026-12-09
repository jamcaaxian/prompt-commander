import { Button } from "@pc/ui/components/button";
import { SimpleForm } from "@pc/ui/components/simple-form";
import { errorText } from "@pc/ui/lib/error-text";
import { sendOnly } from "@pc/protocol";
import { useMutation } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AuthLayout } from "../components/auth-layout";

const backToLogin = (
    <Link to="/login" className="text-foreground underline-offset-4 hover:underline">
        返回登录
    </Link>
);

/** 找回密码：不论邮箱有没有注册都回同一句话，不让人拿这里试探谁注册过。 */
export function ForgotPassword() {
    const [sent, setSent] = useState(false);
    return (
        <AuthLayout title="找回密码" description="我们会把重设密码的链接发到你的邮箱。" footer={backToLogin}>
            {sent ?
                <p className="text-sm text-muted-foreground">如果这个邮箱注册过，重设链接已经发出，30 分钟内有效。</p>
            :   <SimpleForm
                    submit="发送重设链接"
                    fields={[{ name: "email", label: "邮箱", type: "email", autoComplete: "email" }]}
                    onSubmit={async values => {
                        await sendOnly("POST", "/auth/forgot-password", values);
                        setSent(true);
                    }}
                />
            }
        </AuthLayout>
    );
}

export function ResetPassword() {
    const { token } = useSearch({ from: "/reset-password" });
    const [done, setDone] = useState(false);
    return (
        <AuthLayout title="重设密码" description="设置新密码后，其他设备上的登录会全部退出。" footer={backToLogin}>
            {done ?
                <div className="grid gap-4">
                    <p className="text-sm text-muted-foreground">密码已重设，请用新密码登录。</p>
                    <Button render={<Link to="/login" />} nativeButton={false}>
                        去登录
                    </Button>
                </div>
            :   <SimpleForm
                    submit="保存新密码"
                    fields={[{ name: "password", label: "新密码", type: "password", autoComplete: "new-password" }]}
                    onSubmit={async values => {
                        await sendOnly("POST", "/auth/reset-password", { token, password: values.password });
                        setDone(true);
                    }}
                />
            }
        </AuthLayout>
    );
}

/** 邮件里的验证链接打开这一页，自动提交一次。 */
export function VerifyEmail() {
    const { token } = useSearch({ from: "/verify-email" });
    const verify = useMutation({ mutationFn: () => sendOnly("POST", "/auth/verify-email", { token }) });
    const { mutate } = verify;
    useEffect(() => mutate(), [mutate]);
    return (
        <AuthLayout
            title="验证邮箱"
            footer={
                <Link to="/lobby" className="text-foreground underline-offset-4 hover:underline">
                    进入大厅
                </Link>
            }
        >
            <p className="text-sm text-muted-foreground">
                {verify.isSuccess ?
                    "邮箱已验证。"
                : verify.isError ?
                    errorText(verify.error)
                :   "正在验证…"}
            </p>
        </AuthLayout>
    );
}
