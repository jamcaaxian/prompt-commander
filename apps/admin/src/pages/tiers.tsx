import { Badge } from "@pc/ui/components/badge";
import { Button } from "@pc/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@pc/ui/components/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@pc/ui/components/field";
import { Input } from "@pc/ui/components/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@pc/ui/components/select";
import { Switch } from "@pc/ui/components/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@pc/ui/components/table";
import { Textarea } from "@pc/ui/components/textarea";
import { errorText } from "@pc/ui/lib/error-text";
import {
    adminTiersView,
    adminTierView,
    channelCurrency,
    entitlementsSchema,
    getJson,
    noEntitlements,
    sendJson,
    type AdminTierView,
    type Entitlements,
    type PaymentChannel,
    type TierInput
} from "@pc/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { PageTitle } from "../layout";

const tiersKey = ["admin-tiers"];

export function Tiers() {
    const tiers = useQuery({ queryKey: tiersKey, queryFn: () => getJson("/admin/tiers", adminTiersView) });
    const [creating, setCreating] = useState(false);
    if (!tiers.data) return <PageTitle title="订阅档位" />;
    return (
        <>
            <PageTitle
                title="订阅档位"
                description="档位、权益和价格保存后立即生效。Paddle 的产品和价格在保存时自动同步，不用去 Paddle 后台建。"
            />
            <div className="grid max-w-4xl gap-5">
                <FreeCard saved={tiers.data.free} />
                {tiers.data.tiers.map(tier => (
                    <TierCard key={tier.id} saved={tier} />
                ))}
                {creating ?
                    <TierCard saved={null} onDone={() => setCreating(false)} />
                :   <Button variant="outline" className="justify-self-start" onClick={() => setCreating(true)}>
                        <Plus />
                        新建档位
                    </Button>
                }
            </div>
        </>
    );
}

/** 没有会员时的权益。「只有付费档」时全是 0 和关。 */
function FreeCard({ saved }: { saved: Entitlements }) {
    const queryClient = useQueryClient();
    const [draft, setDraft] = useState(saved);
    const save = useMutation({
        mutationFn: () => sendJson("PUT", "/admin/tiers/free", draft, adminTiersView),
        onSuccess: data => queryClient.setQueryData(tiersKey, data)
    });
    const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
    return (
        <Card>
            <CardHeader>
                <CardTitle>未开通会员时</CardTitle>
                <CardDescription>没有有效会员的人按这里的权益。全部关掉就是只有付费档。</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-5">
                <EntitlementsEditor value={draft} onChange={setDraft} />
                <SaveRow
                    dirty={dirty}
                    pending={save.isPending}
                    error={save.error}
                    saved={save.isSuccess}
                    onSave={() => save.mutate()}
                />
            </CardContent>
        </Card>
    );
}

function EntitlementsEditor({ value, onChange }: { value: Entitlements; onChange: (e: Entitlements) => void }) {
    const toggles = [
        { key: "memberBadge", label: "会员标识", hint: "名字旁显示会员标识" },
        { key: "memberAvatars", label: "专属头像", hint: "能选三款会员头像" },
        { key: "coachMode", label: "教练模式", hint: "M2 上线后生效" },
        { key: "voice", label: "语音指挥", hint: "M2 上线后生效" }
    ] as const;
    return (
        <FieldGroup className="gap-4">
            <Field className="max-w-xs">
                <FieldLabel htmlFor="quota">每天打字指挥对局数</FieldLabel>
                <Input
                    id="quota"
                    type="number"
                    min={0}
                    max={10000}
                    value={value.llmMatchesPerDay}
                    onChange={e =>
                        onChange({ ...value, llmMatchesPerDay: Math.max(0, Math.floor(Number(e.target.value))) })
                    }
                />
                <FieldDescription>一局里第一次打字时扣 1 次，北京时间 0 点重置；0 表示不能打字指挥。</FieldDescription>
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
                {toggles.map(t => (
                    <Field key={t.key} orientation="horizontal">
                        <Switch
                            id={t.key}
                            checked={value[t.key]}
                            onCheckedChange={v => onChange({ ...value, [t.key]: v })}
                        />
                        <FieldLabel htmlFor={t.key} className="flex-col items-start gap-0">
                            {t.label}
                            <span className="text-xs font-normal text-muted-foreground">{t.hint}</span>
                        </FieldLabel>
                    </Field>
                ))}
            </div>
        </FieldGroup>
    );
}

type PriceDraft = {
    id?: string;
    channel: PaymentChannel;
    /** 输入框里的金额（元、美元），保存时换成分 */
    amount: string;
    months: number;
    listed: boolean;
    paddle: AdminTierView["prices"][number]["paddle"];
};

const toDraft = (tier: AdminTierView | null) => ({
    name: tier?.name ?? "",
    description: tier?.description ?? "",
    listed: tier?.listed ?? false,
    entitlements: tier?.entitlements ?? entitlementsSchema.parse({ ...noEntitlements, llmMatchesPerDay: 50 }),
    prices: (tier?.prices ?? []).map<PriceDraft>(p => ({
        id: p.id,
        channel: p.channel,
        amount: String(p.amount / 100),
        months: p.months,
        listed: p.listed,
        paddle: p.paddle
    }))
});

const cents = (amount: string) => Math.round(Number(amount) * 100);

function TierCard({ saved, onDone }: { saved: AdminTierView | null; onDone?: () => void }) {
    const queryClient = useQueryClient();
    const [draft, setDraft] = useState(() => toDraft(saved));
    const save = useMutation({
        mutationFn: () => {
            const input: TierInput = {
                name: draft.name,
                description: draft.description,
                listed: draft.listed,
                entitlements: draft.entitlements,
                prices: draft.prices.map(p => ({
                    id: p.id,
                    channel: p.channel,
                    amount: cents(p.amount),
                    months: p.months,
                    listed: p.listed
                }))
            };
            return saved ?
                    sendJson("PUT", `/admin/tiers/${saved.id}`, input, adminTierView)
                :   sendJson("POST", "/admin/tiers", input, adminTierView);
        },
        onSuccess: async tier => {
            setDraft(toDraft(tier));
            await queryClient.invalidateQueries({ queryKey: tiersKey });
            onDone?.();
        }
    });
    const dirty = JSON.stringify(draft) !== JSON.stringify(toDraft(saved));
    const valid =
        draft.name.trim() !== ""
        && draft.prices.every(
            p => cents(p.amount) >= 1 && p.months >= 1 && (p.channel === "alipay" || [1, 12].includes(p.months))
        );
    const setPrice = (i: number, patch: Partial<PriceDraft>) =>
        setDraft(d => ({ ...d, prices: d.prices.map((p, j) => (j === i ? { ...p, ...patch } : p)) }));
    const addPrice = (channel: PaymentChannel) =>
        setDraft(d => ({
            ...d,
            prices: [...d.prices, { channel, amount: "", months: 1, listed: true, paddle: null }]
        }));

    return (
        <Card>
            <CardHeader>
                <CardTitle>{saved ? saved.name : "新档位"}</CardTitle>
                <CardDescription>{saved ? `档位 ID：${saved.id}` : "保存后才会出现在会员页。"}</CardDescription>
                <CardAction>
                    <Field orientation="horizontal">
                        <Switch
                            id={`listed-${saved?.id ?? "new"}`}
                            checked={draft.listed}
                            onCheckedChange={v => setDraft({ ...draft, listed: v })}
                        />
                        <FieldLabel htmlFor={`listed-${saved?.id ?? "new"}`}>上架</FieldLabel>
                    </Field>
                </CardAction>
            </CardHeader>
            <CardContent className="grid gap-8">
                <FieldGroup className="grid gap-4 sm:grid-cols-[14rem_1fr]">
                    <Field>
                        <FieldLabel htmlFor="tier-name">名称</FieldLabel>
                        <Input
                            id="tier-name"
                            value={draft.name}
                            maxLength={20}
                            onChange={e => setDraft({ ...draft, name: e.target.value })}
                        />
                    </Field>
                    <Field>
                        <FieldLabel htmlFor="tier-description">介绍</FieldLabel>
                        <Textarea
                            id="tier-description"
                            value={draft.description}
                            maxLength={200}
                            rows={2}
                            onChange={e => setDraft({ ...draft, description: e.target.value })}
                        />
                    </Field>
                </FieldGroup>
                <div className="grid gap-4">
                    <p className="text-sm font-medium">权益</p>
                    <EntitlementsEditor
                        value={draft.entitlements}
                        onChange={entitlements => setDraft({ ...draft, entitlements })}
                    />
                </div>
                <div className="grid gap-3">
                    <p className="text-sm font-medium">价格</p>
                    <div className="overflow-x-auto rounded-3xl ring-1 ring-foreground/10">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead className="pl-5">方式</TableHead>
                                    <TableHead>时长</TableHead>
                                    <TableHead>金额</TableHead>
                                    <TableHead>上架</TableHead>
                                    <TableHead>Paddle 同步</TableHead>
                                    <TableHead className="pr-5" />
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {draft.prices.map((p, i) => (
                                    <TableRow key={p.id ?? `new-${i}`}>
                                        <TableCell className="pl-5">
                                            {p.channel === "alipay" ? "支付宝 · 一次买断" : "Paddle · 自动续费"}
                                        </TableCell>
                                        <TableCell>
                                            {p.channel === "paddle" ?
                                                <Select
                                                    items={{ "1": "每月", "12": "每年" }}
                                                    value={String(p.months)}
                                                    disabled={!!p.id}
                                                    onValueChange={v => v && setPrice(i, { months: Number(v) })}
                                                >
                                                    <SelectTrigger size="sm" className="w-24" aria-label="扣款周期">
                                                        <SelectValue />
                                                    </SelectTrigger>
                                                    <SelectContent>
                                                        <SelectGroup>
                                                            <SelectItem value="1">每月</SelectItem>
                                                            <SelectItem value="12">每年</SelectItem>
                                                        </SelectGroup>
                                                    </SelectContent>
                                                </Select>
                                            :   <div className="flex items-center gap-2">
                                                    <Input
                                                        type="number"
                                                        min={1}
                                                        max={36}
                                                        value={p.months}
                                                        disabled={!!p.id}
                                                        aria-label="月数"
                                                        className="h-8 w-16"
                                                        onChange={e =>
                                                            setPrice(i, { months: Math.floor(Number(e.target.value)) })
                                                        }
                                                    />
                                                    <span className="text-sm text-muted-foreground">个月</span>
                                                </div>
                                            }
                                        </TableCell>
                                        <TableCell>
                                            <div className="flex items-center gap-2">
                                                <span className="text-sm text-muted-foreground">
                                                    {channelCurrency[p.channel] === "CNY" ? "¥" : "$"}
                                                </span>
                                                <Input
                                                    inputMode="decimal"
                                                    value={p.amount}
                                                    aria-label="金额"
                                                    className="h-8 w-24 tabular"
                                                    onChange={e => setPrice(i, { amount: e.target.value })}
                                                />
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <Switch
                                                checked={p.listed}
                                                aria-label="上架"
                                                onCheckedChange={v => setPrice(i, { listed: v })}
                                            />
                                        </TableCell>
                                        <TableCell className="text-sm">
                                            {p.channel === "alipay" ?
                                                <span className="text-muted-foreground">不需要</span>
                                            : p.paddle?.error ?
                                                <span className="text-destructive" title={p.paddle.error}>
                                                    同步失败
                                                </span>
                                            : p.paddle?.priceId ?
                                                <Badge variant="secondary">已同步</Badge>
                                            :   <span className="text-muted-foreground">保存时同步</span>}
                                        </TableCell>
                                        <TableCell className="pr-5 text-right">
                                            {!p.id && (
                                                <Button
                                                    variant="ghost"
                                                    size="icon-sm"
                                                    aria-label="移除"
                                                    onClick={() =>
                                                        setDraft(d => ({
                                                            ...d,
                                                            prices: d.prices.filter((_, j) => j !== i)
                                                        }))
                                                    }
                                                >
                                                    <X />
                                                </Button>
                                            )}
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <Button variant="outline" size="sm" onClick={() => addPrice("alipay")}>
                            <Plus />
                            支付宝价格
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => addPrice("paddle")}>
                            <Plus />
                            Paddle 价格
                        </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">
                        已经卖过的价格不能删、不能改时长，只能下架；改金额只影响以后的订单，Paddle
                        上会新建一个价格并下架旧的。
                    </p>
                </div>
                <div className="flex items-center gap-3">
                    <SaveRow
                        dirty={dirty && valid}
                        pending={save.isPending}
                        error={save.error}
                        saved={save.isSuccess && !dirty}
                        onSave={() => save.mutate()}
                    />
                    {onDone && (
                        <Button variant="ghost" onClick={onDone}>
                            取消
                        </Button>
                    )}
                </div>
            </CardContent>
        </Card>
    );
}

function SaveRow(props: { dirty: boolean; pending: boolean; error: unknown; saved: boolean; onSave: () => void }) {
    return (
        <div className="flex items-center gap-3">
            <Button disabled={!props.dirty || props.pending} onClick={props.onSave}>
                保存
            </Button>
            {props.error !== null && <span className="text-sm text-destructive">{errorText(props.error)}</span>}
            {props.saved && !props.dirty && <span className="text-sm text-muted-foreground">已保存</span>}
        </div>
    );
}
