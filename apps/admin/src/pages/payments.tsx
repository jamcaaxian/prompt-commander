import { Button } from "@pc/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@pc/ui/components/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@pc/ui/components/field";
import { Input } from "@pc/ui/components/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@pc/ui/components/select";
import { Switch } from "@pc/ui/components/switch";
import { Textarea } from "@pc/ui/components/textarea";
import { errorText } from "@pc/ui/lib/error-text";
import {
    alipaySettingsView,
    channelEnvironments,
    getJson,
    paddleSettingsView,
    sendJson,
    type AlipaySettingsView,
    type ChannelEnvironment,
    type PaddleSettingsView
} from "@pc/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { PageTitle } from "../layout";

const environmentText: Record<ChannelEnvironment, string> = { sandbox: "沙箱", production: "正式" };

export function Payments() {
    const alipay = useQuery({
        queryKey: ["admin-alipay"],
        queryFn: () => getJson("/admin/payments/alipay", alipaySettingsView)
    });
    const paddle = useQuery({
        queryKey: ["admin-paddle"],
        queryFn: () => getJson("/admin/payments/paddle", paddleSettingsView)
    });
    return (
        <>
            <PageTitle
                title="付款方式"
                description="密钥加密存库，保存后不再显示。停用只是不再接新订单，已有订单照常查单、收通知。"
            />
            <div className="grid max-w-3xl gap-5">
                {alipay.data && <AlipayCard saved={alipay.data} />}
                {paddle.data && <PaddleCard saved={paddle.data} />}
            </div>
        </>
    );
}

function EnvironmentSelect({
    id,
    value,
    onChange
}: {
    id: string;
    value: ChannelEnvironment;
    onChange: (v: ChannelEnvironment) => void;
}) {
    return (
        <Select items={environmentText} value={value} onValueChange={v => v && onChange(v)}>
            <SelectTrigger id={id} className="w-40">
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <SelectGroup>
                    {channelEnvironments.map(e => (
                        <SelectItem key={e} value={e}>
                            {environmentText[e]}
                        </SelectItem>
                    ))}
                </SelectGroup>
            </SelectContent>
        </Select>
    );
}

function Saving(props: { dirty: boolean; pending: boolean; error: unknown; saved: boolean }) {
    return (
        <div className="flex items-center gap-3">
            <Button type="submit" disabled={!props.dirty || props.pending}>
                保存
            </Button>
            {props.error !== null && <span className="text-sm text-destructive">{errorText(props.error)}</span>}
            {props.saved && !props.dirty && <span className="text-sm text-muted-foreground">已保存</span>}
        </div>
    );
}

function AlipayCard({ saved }: { saved: AlipaySettingsView }) {
    const queryClient = useQueryClient();
    const initial = { ...saved, privateKey: "", alipayPublicKey: "" };
    const [draft, setDraft] = useState(initial);
    const save = useMutation({
        mutationFn: () =>
            sendJson(
                "PUT",
                "/admin/payments/alipay",
                {
                    enabled: draft.enabled,
                    environment: draft.environment,
                    appId: draft.appId,
                    sellerId: draft.sellerId,
                    ...(draft.privateKey ? { privateKey: draft.privateKey } : {}),
                    ...(draft.alipayPublicKey ? { alipayPublicKey: draft.alipayPublicKey } : {})
                },
                alipaySettingsView
            ),
        onSuccess: data => {
            queryClient.setQueryData(["admin-alipay"], data);
            setDraft({ ...data, privateKey: "", alipayPublicKey: "" });
        }
    });
    const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

    return (
        <Card>
            <CardHeader>
                <CardTitle>支付宝</CardTitle>
                <CardDescription>电脑网站支付：一次买 N 个月，不自动续费。只收人民币。</CardDescription>
                <CardAction>
                    <Field orientation="horizontal">
                        <Switch
                            id="alipay-enabled"
                            checked={draft.enabled}
                            onCheckedChange={v => setDraft({ ...draft, enabled: v })}
                        />
                        <FieldLabel htmlFor="alipay-enabled">启用</FieldLabel>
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
                        <Field>
                            <FieldLabel htmlFor="alipay-env">环境</FieldLabel>
                            <EnvironmentSelect
                                id="alipay-env"
                                value={draft.environment}
                                onChange={environment => setDraft({ ...draft, environment })}
                            />
                            <FieldDescription>
                                沙箱用支付宝开放平台「沙箱应用」的 AppID 和密钥，付款用沙箱买家账号。
                            </FieldDescription>
                        </Field>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Field>
                                <FieldLabel htmlFor="alipay-app">AppID</FieldLabel>
                                <Input
                                    id="alipay-app"
                                    inputMode="numeric"
                                    value={draft.appId}
                                    onChange={e => setDraft({ ...draft, appId: e.target.value })}
                                />
                            </Field>
                            <Field>
                                <FieldLabel htmlFor="alipay-seller">收款方 UID</FieldLabel>
                                <Input
                                    id="alipay-seller"
                                    inputMode="numeric"
                                    placeholder="2088 开头的 16 位数字"
                                    value={draft.sellerId}
                                    onChange={e => setDraft({ ...draft, sellerId: e.target.value })}
                                />
                            </Field>
                        </div>
                        <Field>
                            <FieldLabel htmlFor="alipay-private">应用私钥</FieldLabel>
                            <Textarea
                                id="alipay-private"
                                rows={3}
                                className="font-mono text-xs"
                                placeholder={
                                    saved.privateKeySet ? "已录入，留空表示不改" : (
                                        "尚未录入（RSA2，PKCS1 或 PKCS8 都行）"
                                    )
                                }
                                value={draft.privateKey}
                                onChange={e => setDraft({ ...draft, privateKey: e.target.value })}
                            />
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="alipay-public">支付宝公钥</FieldLabel>
                            <Textarea
                                id="alipay-public"
                                rows={3}
                                className="font-mono text-xs"
                                placeholder={saved.alipayPublicKeySet ? "已录入，留空表示不改" : "尚未录入"}
                                value={draft.alipayPublicKey}
                                onChange={e => setDraft({ ...draft, alipayPublicKey: e.target.value })}
                            />
                            <FieldDescription>
                                是「支付宝公钥」，不是「应用公钥」。用来核对支付宝发来的通知和查单结果。
                            </FieldDescription>
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="alipay-notify">异步通知地址</FieldLabel>
                            <Input id="alipay-notify" readOnly value={saved.notifyUrl} className="font-mono text-xs" />
                            <FieldDescription>
                                按站点地址推出来的。局域网部署收不到支付宝的通知，付款结果靠主动查单确认，不影响开通。
                            </FieldDescription>
                        </Field>
                        <Saving dirty={dirty} pending={save.isPending} error={save.error} saved={save.isSuccess} />
                    </FieldGroup>
                </form>
            </CardContent>
        </Card>
    );
}

function PaddleCard({ saved }: { saved: PaddleSettingsView }) {
    const queryClient = useQueryClient();
    const initial = { ...saved, apiKey: "", webhookSecret: "" };
    const [draft, setDraft] = useState(initial);
    const save = useMutation({
        mutationFn: () =>
            sendJson(
                "PUT",
                "/admin/payments/paddle",
                {
                    enabled: draft.enabled,
                    environment: draft.environment,
                    clientToken: draft.clientToken,
                    ...(draft.apiKey ? { apiKey: draft.apiKey } : {}),
                    ...(draft.webhookSecret ? { webhookSecret: draft.webhookSecret } : {})
                },
                paddleSettingsView
            ),
        onSuccess: data => {
            queryClient.setQueryData(["admin-paddle"], data);
            setDraft({ ...data, apiKey: "", webhookSecret: "" });
        }
    });
    const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

    return (
        <Card>
            <CardHeader>
                <CardTitle>Paddle</CardTitle>
                <CardDescription>按月或按年自动续费，收美元；税和发票由 Paddle 处理。</CardDescription>
                <CardAction>
                    <Field orientation="horizontal">
                        <Switch
                            id="paddle-enabled"
                            checked={draft.enabled}
                            onCheckedChange={v => setDraft({ ...draft, enabled: v })}
                        />
                        <FieldLabel htmlFor="paddle-enabled">启用</FieldLabel>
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
                        <Field>
                            <FieldLabel htmlFor="paddle-env">环境</FieldLabel>
                            <EnvironmentSelect
                                id="paddle-env"
                                value={draft.environment}
                                onChange={environment => setDraft({ ...draft, environment })}
                            />
                            <FieldDescription>
                                沙箱账号在 sandbox-vendors.paddle.com
                                注册，和正式账号是两套；结账设置里的默认付款链接沙箱可以填 https://localhost/。
                            </FieldDescription>
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="paddle-key">API Key</FieldLabel>
                            <Input
                                id="paddle-key"
                                type="password"
                                autoComplete="off"
                                placeholder={saved.apiKeySet ? "已录入，留空表示不改" : "尚未录入"}
                                value={draft.apiKey}
                                onChange={e => setDraft({ ...draft, apiKey: e.target.value })}
                            />
                            <FieldDescription>要能读写产品、价格、交易、订阅和事件。</FieldDescription>
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="paddle-token">客户端 Token</FieldLabel>
                            <Input
                                id="paddle-token"
                                className="font-mono text-xs"
                                placeholder="test_ 或 live_ 开头"
                                value={draft.clientToken}
                                onChange={e => setDraft({ ...draft, clientToken: e.target.value })}
                            />
                            <FieldDescription>浏览器里打开结账弹窗用，本来就是公开的。</FieldDescription>
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="paddle-secret">Webhook 密钥</FieldLabel>
                            <Input
                                id="paddle-secret"
                                type="password"
                                autoComplete="off"
                                placeholder={
                                    saved.webhookSecretSet ? "已录入，留空表示不改" : "尚未录入（局域网部署可以不填）"
                                }
                                value={draft.webhookSecret}
                                onChange={e => setDraft({ ...draft, webhookSecret: e.target.value })}
                            />
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="paddle-webhook">Webhook 地址</FieldLabel>
                            <Input
                                id="paddle-webhook"
                                readOnly
                                value={saved.webhookUrl}
                                className="font-mono text-xs"
                            />
                            <FieldDescription>
                                局域网部署收不到 Webhook，服务端每 30 秒从 Paddle 拉一次事件补上。
                                {saved.lastEventAt
                                    && ` 最近一次拉到事件：${new Date(saved.lastEventAt).toLocaleString("zh-CN")}。`}
                            </FieldDescription>
                        </Field>
                        <Saving dirty={dirty} pending={save.isPending} error={save.error} saved={save.isSuccess} />
                    </FieldGroup>
                </form>
            </CardContent>
        </Card>
    );
}
