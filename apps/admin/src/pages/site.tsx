import { Button } from "@pc/ui/components/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@pc/ui/components/field";
import { Input } from "@pc/ui/components/input";
import { Switch } from "@pc/ui/components/switch";
import { errorText } from "@pc/ui/lib/error-text";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@pc/ui/components/card";
import {
    getJson,
    sendJson,
    sendOnly,
    siteSettingsSchema,
    smtpSettingsView,
    type SiteSettings,
    type SmtpSettingsView
} from "@pc/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { PageTitle } from "../layout";

const siteKey = ["admin-site"];

export function Site() {
    const current = useQuery({ queryKey: siteKey, queryFn: () => getJson("/admin/site", siteSettingsSchema) });
    const smtp = useQuery({ queryKey: ["admin-smtp"], queryFn: () => getJson("/admin/smtp", smtpSettingsView) });
    if (!current.data) return <PageTitle title="站点设置" />;
    return (
        <>
            <SiteForm saved={current.data} />
            {smtp.data && <SmtpCard saved={smtp.data} />}
        </>
    );
}

// 表单拿到数据后才挂载，草稿直接用已保存的值做初始值。
function SiteForm({ saved }: { saved: SiteSettings }) {
    const queryClient = useQueryClient();
    const [draft, setDraft] = useState(saved);
    const save = useMutation({
        mutationFn: (input: SiteSettings) => sendJson("PUT", "/admin/site", input, siteSettingsSchema),
        onSuccess: data => queryClient.setQueryData(siteKey, data)
    });
    const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

    return (
        <>
            <PageTitle title="站点设置" description="改完立即对所有玩家生效。" />
            <form
                className="max-w-lg"
                onSubmit={e => {
                    e.preventDefault();
                    save.mutate(draft);
                }}
            >
                <FieldGroup>
                    <Field>
                        <FieldLabel htmlFor="name">站点名称</FieldLabel>
                        <Input
                            id="name"
                            value={draft.name}
                            maxLength={40}
                            onChange={e => setDraft({ ...draft, name: e.target.value })}
                        />
                    </Field>
                    <Field>
                        <FieldLabel htmlFor="icp">ICP 备案号</FieldLabel>
                        <Input
                            id="icp"
                            value={draft.icp}
                            maxLength={60}
                            placeholder="例如 粤ICP备 2026000000 号"
                            onChange={e => setDraft({ ...draft, icp: e.target.value })}
                        />
                        <FieldDescription>
                            填了就显示在首页底部，链接到工信部备案查询；局域网部署不用填。
                        </FieldDescription>
                    </Field>
                    <Field orientation="horizontal">
                        <Switch
                            id="registration"
                            checked={draft.registrationOpen}
                            onCheckedChange={v => setDraft({ ...draft, registrationOpen: v })}
                        />
                        <FieldLabel htmlFor="registration">开放注册</FieldLabel>
                    </Field>
                    <div className="flex items-center gap-3">
                        <Button type="submit" disabled={!dirty || save.isPending}>
                            保存
                        </Button>
                        {save.isError && <span className="text-sm text-destructive">{errorText(save.error)}</span>}
                        {save.isSuccess && !dirty && <span className="text-sm text-muted-foreground">已保存</span>}
                    </div>
                </FieldGroup>
            </form>
        </>
    );
}

/** 发信：邮箱验证、找回密码、会员到期提醒和收据。没开时注册不要求验证邮箱，找回密码不可用。 */
function SmtpCard({ saved }: { saved: SmtpSettingsView }) {
    const queryClient = useQueryClient();
    const initial = { ...saved, password: "" };
    const [draft, setDraft] = useState(initial);
    const [to, setTo] = useState("");
    const save = useMutation({
        mutationFn: () =>
            sendJson(
                "PUT",
                "/admin/smtp",
                {
                    enabled: draft.enabled,
                    host: draft.host,
                    port: draft.port,
                    secure: draft.secure,
                    username: draft.username,
                    fromName: draft.fromName,
                    fromAddress: draft.fromAddress,
                    ...(draft.password ? { password: draft.password } : {})
                },
                smtpSettingsView
            ),
        onSuccess: data => {
            queryClient.setQueryData(["admin-smtp"], data);
            setDraft({ ...data, password: "" });
        }
    });
    const test = useMutation({ mutationFn: () => sendOnly("POST", "/admin/smtp/test", { to }) });
    const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
    const text = (key: "host" | "username" | "fromName" | "fromAddress", label: string, placeholder?: string) => (
        <Field>
            <FieldLabel htmlFor={`smtp-${key}`}>{label}</FieldLabel>
            <Input
                id={`smtp-${key}`}
                value={draft[key]}
                placeholder={placeholder}
                onChange={e => setDraft({ ...draft, [key]: e.target.value })}
            />
        </Field>
    );

    return (
        <Card className="mt-10 max-w-2xl">
            <CardHeader>
                <CardTitle>发信（SMTP）</CardTitle>
                <CardDescription>
                    用于邮箱验证、找回密码、会员到期提醒和收据。没开时注册不要求验证邮箱，找回密码不可用。
                </CardDescription>
                <CardAction>
                    <Field orientation="horizontal">
                        <Switch
                            id="smtp-enabled"
                            checked={draft.enabled}
                            onCheckedChange={v => setDraft({ ...draft, enabled: v })}
                        />
                        <FieldLabel htmlFor="smtp-enabled">启用</FieldLabel>
                    </Field>
                </CardAction>
            </CardHeader>
            <CardContent>
                <form
                    onSubmit={e => {
                        e.preventDefault();
                        save.mutate();
                    }}
                >
                    <FieldGroup>
                        <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
                            {text("host", "服务器", "例如 smtp.qq.com")}
                            <Field>
                                <FieldLabel htmlFor="smtp-port">端口</FieldLabel>
                                <Input
                                    id="smtp-port"
                                    type="number"
                                    value={draft.port}
                                    onChange={e => setDraft({ ...draft, port: Math.floor(Number(e.target.value)) })}
                                />
                            </Field>
                        </div>
                        <Field orientation="horizontal">
                            <Switch
                                id="smtp-secure"
                                checked={draft.secure}
                                onCheckedChange={v => setDraft({ ...draft, secure: v, port: v ? 465 : 587 })}
                            />
                            <FieldLabel htmlFor="smtp-secure">
                                直接 TLS（465 端口）；关掉是 587 端口 STARTTLS
                            </FieldLabel>
                        </Field>
                        <div className="grid gap-4 sm:grid-cols-2">
                            {text("username", "账号")}
                            <Field>
                                <FieldLabel htmlFor="smtp-password">密码或授权码</FieldLabel>
                                <Input
                                    id="smtp-password"
                                    type="password"
                                    autoComplete="off"
                                    placeholder={saved.passwordSet ? "已录入，留空表示不改" : "尚未录入"}
                                    value={draft.password}
                                    onChange={e => setDraft({ ...draft, password: e.target.value })}
                                />
                            </Field>
                        </div>
                        <div className="grid gap-4 sm:grid-cols-2">
                            {text("fromName", "发件人名称", "例如 Prompt Commander")}
                            {text("fromAddress", "发件地址", "通常和账号相同")}
                        </div>
                        <div className="flex items-center gap-3">
                            <Button type="submit" disabled={!dirty || save.isPending}>
                                保存
                            </Button>
                            {save.isError && <span className="text-sm text-destructive">{errorText(save.error)}</span>}
                            {save.isSuccess && !dirty && <span className="text-sm text-muted-foreground">已保存</span>}
                        </div>
                        <Field>
                            <FieldLabel htmlFor="smtp-test">发一封测试邮件</FieldLabel>
                            <div className="flex gap-2">
                                <Input
                                    id="smtp-test"
                                    type="email"
                                    placeholder="收件邮箱"
                                    value={to}
                                    onChange={e => setTo(e.target.value)}
                                />
                                <Button
                                    type="button"
                                    variant="outline"
                                    disabled={!to || dirty || test.isPending}
                                    onClick={() => test.mutate()}
                                >
                                    发送
                                </Button>
                            </div>
                            <FieldDescription>
                                {test.isSuccess ?
                                    "已发出，请查收。"
                                : test.isError ?
                                    errorText(test.error)
                                :   "先保存再测试，用的是已保存的设置。"}
                            </FieldDescription>
                        </Field>
                    </FieldGroup>
                </form>
            </CardContent>
        </Card>
    );
}
