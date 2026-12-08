import { useId, useState } from "react";
import { errorText } from "@pc/ui/lib/error-text";
import { Button } from "@pc/ui/components/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@pc/ui/components/field";
import { Input } from "@pc/ui/components/input";

export type FieldSpec = {
    name: string;
    label: string;
    type?: "email" | "password" | "text";
    autoComplete?: string;
    hint?: string;
    defaultValue?: string;
    minLength?: number;
    maxLength?: number;
};

/** 一列字段 + 提交按钮的表单。提交时把字段按 name 收集成对象交给 onSubmit，出错在按钮上方显示一句话。 */
export function SimpleForm(props: {
    fields: FieldSpec[];
    submit: string;
    onSubmit: (values: Record<string, string>) => Promise<unknown>;
}) {
    const id = useId();
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<unknown>(null);
    return (
        <form
            onSubmit={event => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                const text = (name: string) => {
                    const value = data.get(name);
                    return typeof value === "string" ? value : "";
                };
                const values = Object.fromEntries(props.fields.map(f => [f.name, text(f.name)]));
                setPending(true);
                setError(null);
                props.onSubmit(values).then(
                    () => setPending(false),
                    (e: unknown) => {
                        setPending(false);
                        setError(e);
                    }
                );
            }}
        >
            <FieldGroup className="gap-5">
                {props.fields.map(f => (
                    <Field key={f.name}>
                        <FieldLabel htmlFor={`${id}-${f.name}`}>{f.label}</FieldLabel>
                        <Input
                            id={`${id}-${f.name}`}
                            name={f.name}
                            type={f.type ?? "text"}
                            autoComplete={f.autoComplete}
                            defaultValue={f.defaultValue}
                            minLength={f.minLength}
                            maxLength={f.maxLength}
                            required
                        />
                        {f.hint && <FieldDescription>{f.hint}</FieldDescription>}
                    </Field>
                ))}
                {error !== null && (
                    <p role="alert" className="text-sm text-destructive">
                        {errorText(error)}
                    </p>
                )}
                <Button type="submit" size="lg" disabled={pending} className="w-full">
                    {props.submit}
                </Button>
            </FieldGroup>
        </form>
    );
}
