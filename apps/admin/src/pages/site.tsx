import { Button } from "@pc/ui/components/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@pc/ui/components/field";
import { Input } from "@pc/ui/components/input";
import { Switch } from "@pc/ui/components/switch";
import { errorText } from "@pc/ui/lib/error-text";
import { getJson, sendJson, siteSettingsSchema, type SiteSettings } from "@pc/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { PageTitle } from "../layout";

const siteKey = ["admin-site"];

export function Site() {
    const current = useQuery({ queryKey: siteKey, queryFn: () => getJson("/admin/site", siteSettingsSchema) });
    if (!current.data) return <PageTitle title="站点设置" />;
    return <SiteForm saved={current.data} />;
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
