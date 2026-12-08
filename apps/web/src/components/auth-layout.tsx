import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@pc/ui/components/card";
import { Link } from "@tanstack/react-router";
import { Backdrop } from "./backdrop";
import { Brand } from "./brand";

export function AuthLayout(props: {
    title: string;
    description?: string;
    children: React.ReactNode;
    footer?: React.ReactNode;
}) {
    return (
        <div className="relative flex min-h-svh flex-col items-center justify-center px-5 py-16">
            <Backdrop />
            <Link to="/" className="mb-8 rounded-full">
                <Brand />
            </Link>
            <Card className="w-full max-w-sm animate-in duration-300 fade-in-0 slide-in-from-bottom-2">
                <CardHeader>
                    <CardTitle className="text-lg">{props.title}</CardTitle>
                    {props.description && <CardDescription>{props.description}</CardDescription>}
                </CardHeader>
                <CardContent>{props.children}</CardContent>
            </Card>
            {props.footer && <div className="mt-6 text-sm text-muted-foreground">{props.footer}</div>}
        </div>
    );
}
