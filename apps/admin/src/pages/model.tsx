import { Button } from "@pc/ui/components/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@pc/ui/components/field";
import { Input } from "@pc/ui/components/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@pc/ui/components/select";
import { Switch } from "@pc/ui/components/switch";
import { errorText } from "@pc/ui/lib/error-text";
import {
    getJson,
    modelPresets,
    modelProviders,
    modelSettingsView,
    sendJson,
    type ModelSettingsView
} from "@pc/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { PageTitle } from "../layout";

const modelKey = ["admin-model"];
type Provider = (typeof modelProviders)[number];
const providerText: Record<Provider, string> = {
    ark: "火山方舟",
    deepseek: "DeepSeek 官方",
    custom: "其他（OpenAI 兼容）"
};

export function Model() {
    const current = useQuery({ queryKey: modelKey, queryFn: () => getJson("/admin/model", modelSettingsView) });
    if (!current.data) return <PageTitle title="模型设置" />;
    return <ModelForm saved={current.data} />;
}

type Draft = Omit<ModelSettingsView, "hasKey" | "configured"> & { apiKey: string };

const draftOf = (v: ModelSettingsView): Draft => ({
    provider: v.provider,
    baseUrl: v.baseUrl,
    model: v.model,
    disableThinking: v.disableThinking,
    inputPrice: v.inputPrice,
    outputPrice: v.outputPrice,
    apiKey: ""
});

function ModelForm({ saved }: { saved: ModelSettingsView }) {
    const queryClient = useQueryClient();
    const [draft, setDraft] = useState(() => draftOf(saved));
    const save = useMutation({
        mutationFn: ({ apiKey, ...rest }: Draft) =>
            sendJson("PUT", "/admin/model", { ...rest, ...(apiKey ? { apiKey } : {}) }, modelSettingsView),
        onSuccess: data => {
            queryClient.setQueryData(modelKey, data);
            setDraft(draftOf(data));
        }
    });
    const clear = useMutation({
        mutationFn: () => sendJson("DELETE", "/admin/model/key", undefined, modelSettingsView),
        onSuccess: data => queryClient.setQueryData(modelKey, data)
    });
    const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(saved));
    const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft(d => ({ ...d, [key]: value }));
    const price = (key: "inputPrice" | "outputPrice", value: string) => {
        const n = Number(value);
        if (Number.isFinite(n) && n >= 0) set(key, n);
    };

    return (
        <>
            <PageTitle
                title="模型设置"
                description="玩家打字下的指令交给这里设置的大模型翻译成计划。改完 5 秒内生效。"
            />
            <form
                className="max-w-lg"
                onSubmit={e => {
                    e.preventDefault();
                    save.mutate(draft);
                }}
            >
                <FieldGroup>
                    <Field>
                        <FieldLabel htmlFor="provider">服务商</FieldLabel>
                        <Select
                            items={providerText}
                            value={draft.provider}
                            onValueChange={p => {
                                if (!p) return;
                                // 换服务商时填上它的默认地址和模型；选「其他」时保留原来的，自己改
                                setDraft(d => ({ ...d, provider: p, ...(p === "custom" ? {} : modelPresets[p]) }));
                            }}
                        >
                            <SelectTrigger id="provider" className="w-full">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectGroup>
                                    {modelProviders.map(p => (
                                        <SelectItem key={p} value={p}>
                                            {providerText[p]}
                                        </SelectItem>
                                    ))}
                                </SelectGroup>
                            </SelectContent>
                        </Select>
                    </Field>
                    <Field>
                        <FieldLabel htmlFor="baseUrl">接口地址</FieldLabel>
                        <Input
                            id="baseUrl"
                            value={draft.baseUrl}
                            maxLength={200}
                            onChange={e => set("baseUrl", e.target.value)}
                        />
                        <FieldDescription>OpenAI 兼容接口的地址，后面会接上 /chat/completions。</FieldDescription>
                    </Field>
                    <Field>
                        <FieldLabel htmlFor="model">模型</FieldLabel>
                        <Input
                            id="model"
                            value={draft.model}
                            maxLength={100}
                            onChange={e => set("model", e.target.value)}
                        />
                        <FieldDescription>
                            火山方舟填模型 ID（例如 deepseek-v4-1-flash-261017）或推理接入点 ID。
                        </FieldDescription>
                    </Field>
                    <Field>
                        <FieldLabel htmlFor="apiKey">API Key</FieldLabel>
                        <Input
                            id="apiKey"
                            type="password"
                            autoComplete="off"
                            value={draft.apiKey}
                            maxLength={400}
                            placeholder={saved.hasKey ? "已录入，留空表示不改" : "尚未录入"}
                            onChange={e => set("apiKey", e.target.value)}
                        />
                        <FieldDescription>加密后存进数据库，录入后不再显示。</FieldDescription>
                    </Field>
                    <Field orientation="horizontal">
                        <Switch
                            id="thinking"
                            checked={draft.disableThinking}
                            onCheckedChange={v => set("disableThinking", v)}
                        />
                        <FieldLabel htmlFor="thinking">关闭深度思考</FieldLabel>
                    </Field>
                    <div className="grid grid-cols-2 gap-4">
                        <Field>
                            <FieldLabel htmlFor="inputPrice">输入价格</FieldLabel>
                            <Input
                                id="inputPrice"
                                type="number"
                                min={0}
                                step="0.01"
                                value={draft.inputPrice}
                                onChange={e => price("inputPrice", e.target.value)}
                            />
                        </Field>
                        <Field>
                            <FieldLabel htmlFor="outputPrice">输出价格</FieldLabel>
                            <Input
                                id="outputPrice"
                                type="number"
                                min={0}
                                step="0.01"
                                value={draft.outputPrice}
                                onChange={e => price("outputPrice", e.target.value)}
                            />
                        </Field>
                    </div>
                    <FieldDescription className="-mt-4">
                        单位是元 / 百万 token，按服务商控制台上这个模型的价格填写，用来算每次调用的花费。
                    </FieldDescription>
                    <div className="flex flex-wrap items-center gap-3">
                        <Button type="submit" disabled={!dirty || save.isPending}>
                            保存
                        </Button>
                        {saved.hasKey && (
                            <Button
                                type="button"
                                variant="outline"
                                disabled={clear.isPending}
                                onClick={() => clear.mutate()}
                            >
                                清除 Key
                            </Button>
                        )}
                        {(save.isError || clear.isError) && (
                            <span className="text-sm text-destructive">{errorText(save.error ?? clear.error)}</span>
                        )}
                        {save.isSuccess && !dirty && <span className="text-sm text-muted-foreground">已保存</span>}
                        {!saved.configured && !save.isError && (
                            <span className="text-sm text-muted-foreground">尚未录入 Key，打字指令暂不可用</span>
                        )}
                    </div>
                </FieldGroup>
            </form>
        </>
    );
}
